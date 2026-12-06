import type { Transaction } from "@site-saathi/db";

import { notFound, unauthorized } from "../../access/errors";
import { readPublicLaunch, type PublicLaunch } from "../../access/public-launch";
import {
  accountName,
  isTeamMember,
  linkedCustomer,
  registrationOf,
  selfRegistrationClient,
  siteOfSlug,
} from "../../access/self-registration";
import type { Context } from "../../context";
import { lockCustomer } from "../bookings/steps";
import { commitOnlySuccess } from "../bookings/transaction";
import { uniqueIndexOf } from "../payments/plans";
import { instantOf } from "../prices/lists";
import { currentLaunchShared, lockSiteShared, logLaunch } from "./launch";
import { insertRegistration, registrationsChangedEvent } from "./registrations";
import { windowRefusal, type ClosedReason, type PageState } from "./rules";

/** Online registrations one account may try in an hour (AC-8): it bounds probing which mobiles a builder has. */
export const REGISTERS_PER_HOUR = 5;

const OPEN_SITE = new Set(["pre_launch", "launched"]);

/** `launches.registerForm`'s answer (AC-7): what the register form shows a signed in person. */
export type RegisterForm = {
  siteId: string;
  /** The site's name, for the form's heading. */
  siteName: string;
  state: PageState;
  launch: PublicLaunch["launch"];
  /** The account's linked customer row (read only), else the account's name and an empty mobile. */
  prefill: { name: string; mobile: string; locked: boolean };
  /** A team account never registers itself (`team_member`). */
  teamMember: boolean;
  /** The account's registration on the site's live launch, if it has one. */
  registration: { id: string } | null;
};

function caller(ctx: Pick<Context, "session">) {
  if (!ctx.session) throw unauthorized();
  return ctx.session.user.id;
}

/**
 * `launches.registerForm` (AC-7): for a signed in person, the slug's site and page state, the launch, the name and
 * mobile to prefill (read only when the account is already linked to a customer of the builder), whether the account
 * is on the builder's team, and their registration if they already have one. NOT_FOUND for an unknown or Draft site.
 */
export async function registerForm(ctx: Context, input: { slug: string }): Promise<RegisterForm> {
  const userId = caller(ctx);
  const site = await siteOfSlug(ctx.resolver, input.slug);
  const page = site ? await readPublicLaunch(ctx.resolver, input.slug, ctx.selfRegistration) : null;
  if (!site || !page) throw notFound();
  const [linked, teamMember, name] = await Promise.all([
    linkedCustomer(ctx.resolver, { userId, tenantId: site.tenantId }),
    isTeamMember(ctx.resolver, { userId, tenantId: site.tenantId, siteId: site.siteId }),
    accountName(ctx.resolver, userId),
  ]);
  const registration =
    linked && page.launch
      ? await registrationOf(ctx.resolver, { launchId: page.launch.id, customerId: linked.id })
      : null;
  logLaunch(ctx, { action: "launches.registerForm", outcome: page.state, launchId: page.launch?.id });
  return {
    siteId: site.siteId,
    siteName: page.site.name,
    state: page.state,
    launch: page.launch,
    prefill: linked ? { name: linked.name, mobile: linked.mobile, locked: true } : { name, mobile: "", locked: false },
    teamMember,
    registration: registration ? { id: registration.id } : null,
  };
}

/** `launches.register`'s answers (AC-7, AC-8). Only `registered` commits. */
export type RegisterOnlineResult =
  | { outcome: "registered"; siteId: string; registrationId: string; number: string }
  | { outcome: "already_registered"; siteId: string; registrationId: string }
  | { outcome: "registration_closed"; reason: ClosedReason }
  | { outcome: "self_registration_off" | "site_not_open" | "mobile_in_use" | "team_member" | "rate_limited" };

/** Index violations a racing registration loses on, each answered as the outcome it stands for. */
const RACE_INDEXES = new Set(["customer_tenant_id_user_id_key", "launch_registration_launch_id_customer_id_key"]);

/**
 * `launches.register` (AC-7, AC-8): a signed in person registers for the slug's published launch while online
 * registration is open and the server switch is on. One audited transaction (`registration.register_online`) finds
 * the account's linked customer, or creates one with the typed name and mobile linked to the account; a mobile the
 * builder already has on another row answers `mobile_in_use`, since nothing has verified it yet (#14). It adds the
 * site's customer role when missing and the registration. Team accounts never register; 5 tries an hour per account.
 */
export async function registerOnline(
  ctx: Context,
  input: { slug: string; name: string; mobile: string },
): Promise<RegisterOnlineResult> {
  const userId = caller(ctx);
  const log = (outcome: string, extra: { launchId?: string; registrationId?: string } = {}) =>
    logLaunch(ctx, { action: "launches.register", outcome, ...extra });
  if (!(await ctx.live.countRegisterAction(userId, REGISTERS_PER_HOUR))) {
    log("rate_limited");
    return { outcome: "rate_limited" };
  }
  if (!ctx.selfRegistration) {
    log("self_registration_off");
    return { outcome: "self_registration_off" };
  }
  const site = await siteOfSlug(ctx.resolver, input.slug);
  if (!site) throw notFound();
  if (await isTeamMember(ctx.resolver, { userId, ...site })) {
    log("team_member");
    return { outcome: "team_member" };
  }

  const scope = { tenantId: site.tenantId, siteId: site.siteId };
  const db = selfRegistrationClient(ctx.resolver, { ...scope, userId, requestId: ctx.requestId });
  let launchId: string | undefined;
  const run = () =>
    commitOnlySuccess<RegisterOnlineResult>(db, async (tx, rollback) => {
      const locked = await lockSiteShared(tx, scope);
      if (!OPEN_SITE.has(locked.status)) return rollback({ outcome: "site_not_open" });
      const customerId = await customerFor(tx, { ...scope, userId, name: input.name, mobile: input.mobile });
      if (customerId === "mobile_in_use") return rollback({ outcome: "mobile_in_use" });
      await lockCustomer(tx, scope, customerId);

      const launch = await currentLaunchShared(tx, scope);
      launchId = launch?.id;
      const refusal = windowRefusal("register_online", launch, await instantOf(tx));
      if (refusal || !launch) return rollback({ outcome: "registration_closed", reason: refusal ?? "not_published" });
      const existing = await tx.launchRegistration.findFirst({
        where: { launchId: launch.id, customerId },
        select: { id: true },
      });
      if (existing) {
        return rollback({ outcome: "already_registered", siteId: site.siteId, registrationId: existing.id });
      }
      // The one self granted role (spec 0018, Security model): customer, on this site only.
      await tx.$executeRaw`
        INSERT INTO site_member (tenant_id, site_id, user_id, role)
        VALUES (${site.tenantId}::uuid, ${site.siteId}::uuid, ${userId}, 'customer'::"SiteRole")
        ON CONFLICT (site_id, user_id, role) WHERE deleted_at IS NULL DO NOTHING`;
      const registration = await insertRegistration(tx, scope, {
        launchId: launch.id,
        customerId,
        siteCode: locked.code,
        channel: "online",
      });
      return {
        result: {
          outcome: "registered",
          siteId: site.siteId,
          registrationId: registration.id,
          number: registration.number,
        },
        changed: [],
      };
    });

  let result: RegisterOnlineResult;
  try {
    ({ result } = await run());
  } catch (error) {
    const index = uniqueIndexOf(error);
    // Another person registered this mobile with the builder a moment ago.
    if (index === "customer_tenant_id_mobile_key") {
      result = { outcome: "mobile_in_use" };
    } else if (index && RACE_INDEXES.has(index)) {
      // The same account registering twice at once: the second run finds what the first wrote.
      ({ result } = await run());
    } else {
      throw error;
    }
  }
  log(result.outcome, {
    launchId,
    registrationId: "registrationId" in result ? result.registrationId : undefined,
  });
  if (result.outcome === "registered" && launchId) {
    // The new customer role counts at once, not only when the access listener catches up.
    await ctx.resolver.accessChanged(userId);
    await ctx.live.publishAfterCommit(site.siteId, [
      registrationsChangedEvent(site.siteId, launchId, result.registrationId),
    ]);
  }
  return result;
}

/**
 * The customer row an online registration is for: the account's own linked row (its saved name and mobile kept),
 * else a new row with the typed name and mobile linked to the account. A live row with that mobile that is not the
 * account's answers `mobile_in_use`: an unverified mobile never links an existing row (spec 0018, Before OTP).
 */
async function customerFor(
  tx: Transaction,
  { tenantId, userId, name, mobile }: { tenantId: string; userId: string; name: string; mobile: string },
): Promise<string | "mobile_in_use"> {
  const [linked] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM customer
    WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId} AND deleted_at IS NULL`;
  if (linked) return linked.id;
  const [taken] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM customer
    WHERE tenant_id = ${tenantId}::uuid AND mobile = ${mobile} AND deleted_at IS NULL`;
  if (taken) return "mobile_in_use";
  const [created] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO customer (tenant_id, name, mobile, user_id)
    VALUES (${tenantId}::uuid, ${name}, ${mobile}, ${userId})
    RETURNING id::text AS id`;
  if (!created) throw new Error("launches.register: the customer insert returned no row");
  return created.id;
}
