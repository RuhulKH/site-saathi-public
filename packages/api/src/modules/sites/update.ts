import { setAuditContext, type Transaction } from "@site-saathi/db";

import { notFound } from "../../access/errors";
import { auditContextOf } from "../../index";
import { refuseWhenClosed } from "./closed";
import { PROFILE_SITE_SELECT, profileSiteOf, type ProfileSite } from "./profile";
import { cardReadOf, sameCardRead, type CardRead } from "./rules";
import type { UpdateProfileInput } from "./schema";
import { lockSiteForChange, logSites, type SitesContext } from "./status";

export type UpdateProfileResult =
  | { outcome: "saved"; site: ProfileSite }
  /** Another save changed this card since the caller read it; nothing was written (AC-19). */
  | { outcome: "stale"; current: CardRead }
  /** The site has left Draft, so its launch page address stays (AC-3). */
  | { outcome: "slug_frozen" }
  /** A live site of any builder has this slug. */
  | { outcome: "slug_taken" }
  /** The site has a booking or payment, so its code prints on them (spec 0005). */
  | { outcome: "code_frozen" }
  /** The builder used this code before, on a live or a deleted site. */
  | { outcome: "code_taken" };

type Refused = Exclude<UpdateProfileResult["outcome"], "saved" | "stale">;

/**
 * The refusal a failed site write means, read from the Prisma driver adapter's error: a unique index (SQLSTATE
 * 23505) by its name, or a freeze trigger (23001) by the name its message starts with. Null for anything else.
 */
function refusalOf(error: unknown): Refused | null {
  const cause = (
    error as {
      meta?: {
        driverAdapterError?: {
          cause?: { originalCode?: string; originalMessage?: string; constraint?: { index?: string } };
        };
      };
    }
  )?.meta?.driverAdapterError?.cause;
  if (cause?.originalCode === "23505") {
    if (cause.constraint?.index === "site_tenant_code_key") return "code_taken";
    if (cause.constraint?.index === "site_slug_key") return "slug_taken";
  }
  if (cause?.originalCode === "23001") {
    if (cause.originalMessage?.startsWith("site_code_frozen")) return "code_frozen";
    if (cause.originalMessage?.startsWith("site_slug_frozen")) return "slug_frozen";
  }
  return null;
}

/** What the caller read, as the card it belongs to. */
function readOf(input: UpdateProfileInput): CardRead {
  switch (input.card) {
    case "details":
      return { card: input.card, values: input.expected };
    case "address":
      return { card: input.card, values: input.expected };
    case "land":
      return { card: input.card, values: input.expected };
  }
}

type SiteChanges =
  | { name?: string; code?: string; slug?: string }
  | {
      addressLine: string | null;
      addressLocality: string | null;
      addressTaluka: string | null;
      addressDistrict: string | null;
      addressState: string | null;
      addressPin: string | null;
      lat: string | null;
      lng: string | null;
    }
  | { totalAreaSqft: string | null; surveyNumbers: string[] };

/** The site columns a card's new values write. Details writes only what changed, so an unchanged code never trips its freeze. */
function changesOf(input: UpdateProfileInput, stored: CardRead): SiteChanges {
  switch (input.card) {
    case "details": {
      const before = stored.card === "details" ? stored.values : null;
      const { name, code, slug } = input.values;
      return {
        ...(name !== before?.name ? { name } : {}),
        ...(code !== before?.code ? { code } : {}),
        ...(slug !== before?.slug ? { slug } : {}),
      };
    }
    case "address": {
      const { line, locality, taluka, district, state, pin, lat, lng } = input.values;
      return {
        addressLine: line,
        addressLocality: locality,
        addressTaluka: taluka,
        addressDistrict: district,
        addressState: state,
        addressPin: pin,
        lat,
        lng,
      };
    }
    case "land":
      return { totalAreaSqft: input.values.totalAreaSqft, surveyNumbers: input.values.surveyNumbers };
  }
}

async function siteRowOf(tx: Transaction, siteId: string) {
  const site = await tx.site.findFirst({ where: { id: siteId }, select: PROFILE_SITE_SELECT });
  if (!site) throw notFound();
  return site;
}

/**
 * `sites.updateProfile` (AC-2 to AC-6, AC-19): one card's values in one audited transaction labelled
 * `site.update_profile`. It locks the site row FOR NO KEY UPDATE, so saves and moves on one site run one at a time;
 * then a Closed site is `site_closed`, a card changed since the caller read it is `stale` with the stored values,
 * and a slug change after Draft is `slug_frozen`. A code or slug taken elsewhere, or a frozen code, fails on its
 * unique index or trigger and is answered as its outcome once the transaction has rolled back.
 */
export async function updateProfile(ctx: SitesContext, input: UpdateProfileInput): Promise<UpdateProfileResult> {
  const { siteId } = ctx.access;
  let result: UpdateProfileResult;
  try {
    result = await ctx.db.$transaction(async (tx): Promise<UpdateProfileResult> => {
      await setAuditContext(tx, { ...auditContextOf(ctx.access, ctx.requestId), action: "site.update_profile" });
      const { status } = await lockSiteForChange(tx, ctx.access);
      refuseWhenClosed(status);
      const stored = cardReadOf(input.card, profileSiteOf(await siteRowOf(tx, siteId)));
      if (!sameCardRead(stored, readOf(input))) return { outcome: "stale", current: stored };
      const changes = changesOf(input, stored);
      if ("slug" in changes && status !== "draft") return { outcome: "slug_frozen" };
      if (Object.keys(changes).length > 0) {
        await tx.site.updateMany({ where: { id: siteId }, data: changes });
      }
      return { outcome: "saved", site: profileSiteOf(await siteRowOf(tx, siteId)) };
    });
  } catch (error) {
    const refusal = refusalOf(error);
    if (!refusal) throw error;
    result = { outcome: refusal };
  }
  logSites(ctx, { action: "update_profile", siteId, card: input.card, outcome: result.outcome });
  return result;
}
