import { setAuditContext, type Launch, type Transaction } from "@site-saathi/db";

import { customerOfCaller } from "../../access/customers";
import { findInScopeOrThrow } from "../../access/find";
import { recordAuditEvent } from "../../audit/events";
import { auditContextOf } from "../../index";
import type { RegistrationsChangedEvent } from "../../lib/events";
import { findOrCreateCustomer } from "../../lib/customers";
import { nextNumber } from "../../lib/numbering";
import { isClientRefRace } from "../bookings/client-ref";
import { BookingError } from "../bookings/errors";
import { readReceipt, type ReceiptData } from "../bookings/receipts";
import { lockCustomer } from "../bookings/steps";
import { receiptNumberNow } from "../bookings/tokens";
import { commitOnlySuccess } from "../bookings/transaction";
import { readKycBasics } from "../kyc/basics";
import { personOfCustomer, type PersonKyc } from "../kyc/read";
import { requireAllMode, requireOwnMode } from "../kyc/records";
import { storedJson, type RegistrationFeeSummary } from "../payments/schema";
import { instantOf } from "../prices/lists";
import type { SiteAddress } from "../sites/rules";
import {
  currentLaunchShared,
  latestEndedLaunch,
  lockLaunch,
  lockSiteShared,
  logLaunch,
  type LaunchContext,
} from "./launch";
import {
  feeOf,
  formatRegistrationNumber,
  passClosedReason,
  selectionOpensAt,
  selectionsOfFee,
  windowRefusal,
  type ClosedReason,
  type KycBasic,
} from "./rules";
import type { RecordFeeInput } from "./schema";

/** `registrations.changed` for the site (spec 0018): ids only, never the pass code. */
export function registrationsChangedEvent(
  siteId: string,
  launchId: string,
  registrationId: string,
): RegistrationsChangedEvent {
  return { type: "registrations.changed", siteId, launchId, registrationId, at: new Date().toISOString() };
}

/** A new pass code: 16 random bytes from Web Crypto, base64url with no padding (22 characters). No Bun API. */
export function newPassToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
}

const OPEN_SITE = new Set(["pre_launch", "launched"]);

/**
 * Inserts a registration for a customer on a launch: the launch's next registration number, then the row with a
 * fresh pass code as the transaction's last statements (the number stays gap free on rollback).
 */
export async function insertRegistration(
  tx: Transaction,
  scope: { tenantId: string; siteId: string },
  {
    launchId,
    customerId,
    siteCode,
    channel,
  }: { launchId: string; customerId: string; siteCode: string; channel: "online" | "counter" },
): Promise<{ id: string; number: string }> {
  const { tenantId, siteId } = scope;
  const number = formatRegistrationNumber(
    siteCode,
    await nextNumber(tx, { tenantId, scope: `registration:${launchId}` }),
  );
  return tx.launchRegistration.create({
    data: { tenantId, siteId, launchId, customerId, number, channel, passToken: newPassToken() },
    select: { id: true, number: true },
  });
}

/** `registrations.registerBuyer`'s answers (AC-10). Only `registered` commits. */
export type RegisterBuyerResult =
  | { outcome: "registered"; registrationId: string; number: string }
  | { outcome: "already_registered"; registrationId: string }
  | { outcome: "registration_closed"; reason: ClosedReason }
  | { outcome: "site_not_open" };

/**
 * `registrations.registerBuyer` (AC-10): staff and builder admins register a walk in buyer by mobile at the counter.
 * A known mobile keeps its saved name; the address fills only a blank one. It never creates a login or a site role.
 * Open while the launch is published and before its start, on a Pre launch or Launched site.
 */
export async function registerBuyer(
  ctx: LaunchContext,
  input: { buyer: { mobile: string; name: string; address?: string | undefined } },
): Promise<RegisterBuyerResult> {
  const { access } = ctx;
  let launchId: string | undefined;
  const run = () =>
    commitOnlySuccess<RegisterBuyerResult>(ctx.db, async (tx, rollback) => {
      await setAuditContext(tx, { ...auditContextOf(access, ctx.requestId), action: "registration.register_buyer" });
      const site = await lockSiteShared(tx, access);
      if (!OPEN_SITE.has(site.status)) return rollback({ outcome: "site_not_open" });
      // Locks the customer row (lock order: site, customer, launch, registration).
      const { customer } = await findOrCreateCustomer(tx, {
        tenantId: access.tenantId,
        mobile: input.buyer.mobile,
        name: input.buyer.name,
        by: access.userId,
      });
      if (input.buyer.address && !customer.address) {
        await tx.$executeRaw`
          UPDATE customer SET address = ${input.buyer.address}, updated_at = now()
          WHERE id = ${customer.id}::uuid AND tenant_id = ${access.tenantId}::uuid
            AND (address IS NULL OR btrim(address) = '')`;
      }
      const launch = await currentLaunchShared(tx, access);
      launchId = launch?.id;
      const refusal = windowRefusal("register_counter", launch, await instantOf(tx));
      if (refusal || !launch) return rollback({ outcome: "registration_closed", reason: refusal ?? "not_published" });
      const existing = await tx.launchRegistration.findFirst({
        where: { launchId: launch.id, customerId: customer.id },
        select: { id: true },
      });
      if (existing) return rollback({ outcome: "already_registered", registrationId: existing.id });
      const registration = await insertRegistration(tx, access, {
        launchId: launch.id,
        customerId: customer.id,
        siteCode: site.code,
        channel: "counter",
      });
      return {
        result: { outcome: "registered", registrationId: registration.id, number: registration.number },
        changed: [],
      };
    });

  let result: RegisterBuyerResult;
  try {
    ({ result } = await run());
  } catch (error) {
    // Two counters registering one buyer at once: the customer lock orders them, so this is only the backstop.
    if (!isRegistrationRace(error)) throw error;
    ({ result } = await run());
  }
  logLaunch(ctx, {
    action: "registrations.registerBuyer",
    outcome: result.outcome,
    launchId,
    registrationId: "registrationId" in result ? result.registrationId : undefined,
  });
  if (result.outcome === "registered" && launchId) {
    await ctx.live.publishAfterCommit(access.siteId, [
      registrationsChangedEvent(access.siteId, launchId, result.registrationId),
    ]);
  }
  return result;
}

/** A unique violation on one registration per customer and launch. */
export function isRegistrationRace(error: unknown): boolean {
  const cause = (
    error as { meta?: { driverAdapterError?: { cause?: { originalCode?: string; constraint?: { index?: string } } } } }
  )?.meta?.driverAdapterError?.cause;
  return cause?.originalCode === "23505" && cause.constraint?.index === "launch_registration_launch_id_customer_id_key";
}

/** One fee on a registration, as the screens list them. */
export type FeeRow = {
  paymentId: string;
  receiptNumber: string;
  selections: number;
  amountPaise: bigint;
  receivedAt: Date;
};

/**
 * A registration's live fees (nothing reverses them), oldest first, with what each bought: the amount over its
 * launch's fee per selection, never the stored receipt summary, so one hand edited row cannot break a list.
 */
export async function feesOf(
  tx: Pick<Transaction, "payment">,
  registrationIds: readonly string[],
): Promise<Map<string, FeeRow[]>> {
  const payments = await tx.payment.findMany({
    where: {
      purpose: "registration_fee",
      direction: "incoming",
      reversedBy: { none: {} },
      launchRegistrationId: { in: [...registrationIds] },
    },
    select: {
      id: true,
      launchRegistrationId: true,
      receiptNumber: true,
      amountPaise: true,
      receivedAt: true,
      launchRegistration: { select: { launch: { select: { feePerSelectionPaise: true } } } },
    },
    orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
  });
  const fees = new Map<string, FeeRow[]>(registrationIds.map((id) => [id, []]));
  for (const payment of payments) {
    if (!payment.launchRegistrationId || !payment.receiptNumber) continue;
    const fee = payment.launchRegistration?.launch.feePerSelectionPaise;
    // `launch_fee_frozen` keeps the fee once one is taken, so a fee on a launch with none is broken data.
    if (!fee) throw new Error("registrations.feesOf: a registration fee's launch has no fee per selection");
    fees.get(payment.launchRegistrationId)?.push({
      paymentId: payment.id,
      receiptNumber: payment.receiptNumber,
      selections: selectionsOfFee(payment.amountPaise, fee),
      amountPaise: payment.amountPaise,
      receivedAt: payment.receivedAt,
    });
  }
  return fees;
}

/** A registration on the Launch screen (AC-12, AC-15). */
export type RegistrationDetail = {
  id: string;
  launchId: string;
  number: string;
  channel: "online" | "counter";
  customer: { id: string; name: string; mobile: string };
  kycMissing: KycBasic[];
  selectionsAllowed: number;
  selectionsUsed: number;
  feesPaise: bigint;
  createdAt: Date;
  fees: FeeRow[];
  /** The buyer's KYC record version (null while they have none), for the person sheet's save. */
  kycVersion: number | null;
  /** The buyer's masked KYC, for spec 0017's person sheet aimed at the registration (AC-11). */
  kyc: PersonKyc;
};

/**
 * `registrations.detail` (AC-12): one registration for staff and builder admins, with its buyer, KYC basics, and live
 * fees. A customer gets FORBIDDEN `no_permission`: they read their own through `registrations.mine`.
 */
export async function registrationDetail(
  ctx: LaunchContext,
  input: { registrationId: string },
): Promise<RegistrationDetail> {
  requireAllMode(ctx.access);
  const found = await findInScopeOrThrow(ctx, "launchRegistration", input.registrationId);
  const detail = await ctx.db.$transaction(async (tx) => {
    const registration = await tx.launchRegistration.findUniqueOrThrow({
      where: { id: found.id },
      select: {
        id: true,
        launchId: true,
        number: true,
        channel: true,
        selectionsAllowed: true,
        selectionsUsed: true,
        createdAt: true,
        customer: { select: { id: true, name: true, mobile: true, kycRecord: { select: { version: true } } } },
      },
    });
    const [basics, fees] = await Promise.all([
      readKycBasics(tx, ctx.access.tenantId, [registration.customer.id]),
      feesOf(tx, [registration.id]),
    ]);
    const own = fees.get(registration.id) ?? [];
    const { kycRecord, ...customer } = registration.customer;
    return {
      ...registration,
      customer,
      kycMissing: basics.get(customer.id) ?? [],
      feesPaise: own.reduce((sum, fee) => sum + fee.amountPaise, 0n),
      fees: own,
      kycVersion: kycRecord?.version ?? null,
    };
  });
  const kyc = await personOfCustomer(ctx, detail.customer.id);
  logLaunch(ctx, { action: "registrations.detail", outcome: "read", registrationId: detail.id });
  return { ...detail, kyc };
}

/** `registrations.recordFee`'s answers (AC-12). Only `fee_recorded` (not replayed) commits anything. */
export type RecordFeeResult =
  | {
      outcome: "fee_recorded";
      /** The same `clientRef` sent again: the first fee, nothing new written. */
      replayed: boolean;
      payment: { id: string; receiptNumber: string };
      selectionsAllowed: number;
      receipt: ReceiptData;
    }
  | { outcome: "kyc_basics_missing"; missing: KycBasic[] }
  | { outcome: "over_cap"; cap: number; allowed: number }
  | { outcome: "fee_changed"; feePerSelectionPaise: bigint }
  | { outcome: "registration_closed"; reason: ClosedReason }
  | { outcome: "site_not_open" };

type FeeDecided =
  | { outcome: "taken"; paymentId: string }
  | { outcome: "replay"; paymentId: string }
  | Exclude<RecordFeeResult, { outcome: "fee_recorded" }>;

/** A payment this `clientRef` already made in the tenant, with what binds a fee replay to its first call. */
type PriorFee = { id: string; siteId: string; registrationId: string | null; selections: number | null };

async function priorFee(tx: Transaction, tenantId: string, clientRef: string): Promise<PriorFee | null> {
  // Raw SQL, so the site filter does not hide another site's row (spec 0005, AC-7).
  const [row] = await tx.$queryRaw<PriorFee[]>`
    SELECT id::text AS id, site_id::text AS "siteId", launch_registration_id::text AS "registrationId",
      (receipt_summary ->> 'selections')::int AS selections
    FROM payment WHERE tenant_id = ${tenantId}::uuid AND client_ref = ${clientRef}::uuid`;
  return row ?? null;
}

/**
 * A replay of this site's earlier fee for the same registration and selections; anything else under the same
 * `clientRef` is BAD_REQUEST `client_ref_reused`, as a token's replay is (spec 0016).
 */
function feeReplayOf(siteId: string, prior: PriorFee, input: RecordFeeInput): { paymentId: string } {
  if (
    prior.siteId !== siteId ||
    prior.registrationId !== input.registrationId ||
    prior.selections !== input.selections
  ) {
    throw new BookingError("client_ref_reused");
  }
  return { paymentId: prior.id };
}

/**
 * `registrations.recordFee` (AC-12): staff take the registration fee in cash for some selections. One audited
 * transaction, in the lock order site, customer, launch, registration, then the receipt number: it checks the window,
 * the fee the screen showed, the buyer's KYC basics, and the cap under the registration's row lock, then raises
 * `selections_allowed` in one conditional update and writes one incoming `registration_fee` payment with its receipt.
 * A resent `clientRef` returns the first fee (a duplicate copy) before any window check.
 */
export async function recordFee(ctx: LaunchContext, input: RecordFeeInput): Promise<RecordFeeResult> {
  const { access } = ctx;
  const registration = await findInScopeOrThrow(ctx, "launchRegistration", input.registrationId);

  const decide = () =>
    commitOnlySuccess<FeeDecided>(ctx.db, async (tx, rollback) => {
      const site = await lockSiteShared(tx, access);
      await lockCustomer(tx, access, registration.customerId);
      const prior = await priorFee(tx, access.tenantId, input.clientRef);
      if (prior) return rollback({ outcome: "replay", ...feeReplayOf(access.siteId, prior, input) });
      if (!OPEN_SITE.has(site.status)) return rollback({ outcome: "site_not_open" });

      const launch = await lockLaunch(tx, access, registration.launchId, "share");
      if (!launch) throw new Error("registrations.recordFee: the registration's launch is gone");
      const now = await instantOf(tx);
      const refusal = windowRefusal("record_fee", launch, now);
      if (refusal) return rollback({ outcome: "registration_closed", reason: refusal });
      const fee = launch.feePerSelectionPaise;
      if (fee === null) throw new Error("registrations.recordFee: a published launch has no fee");
      if (fee !== input.expectedFeePerSelectionPaise)
        return rollback({ outcome: "fee_changed", feePerSelectionPaise: fee });

      const [locked] = await tx.$queryRaw<{ allowed: number; customerId: string }[]>`
        SELECT selections_allowed AS allowed, customer_id::text AS "customerId" FROM launch_registration
        WHERE id = ${registration.id}::uuid AND tenant_id = ${access.tenantId}::uuid AND site_id = ${access.siteId}::uuid
        FOR UPDATE`;
      if (!locked || locked.customerId !== registration.customerId) {
        throw new Error("registrations.recordFee: the registration changed hands under its lock");
      }
      const missing = (await readKycBasics(tx, access.tenantId, [registration.customerId])).get(
        registration.customerId,
      );
      if (missing && missing.length > 0) return rollback({ outcome: "kyc_basics_missing", missing });
      if (locked.allowed + input.selections > launch.maxSelections) {
        return rollback({ outcome: "over_cap", cap: launch.maxSelections, allowed: locked.allowed });
      }

      const raised = await tx.$executeRaw`
        UPDATE launch_registration SET selections_allowed = selections_allowed + ${input.selections}::int,
          updated_at = now()
        WHERE id = ${registration.id}::uuid AND tenant_id = ${access.tenantId}::uuid
          AND selections_allowed + ${input.selections}::int <= ${launch.maxSelections}::int`;
      // The cap cannot drop meanwhile: launches.save takes the launch row FOR UPDATE, which waits for this FOR SHARE.
      if (raised !== 1) throw new Error("registrations.recordFee: the locked registration refused a checked raise");

      const { receiptNumber, receivedAt } = await receiptNumberNow(tx, access, { code: site.code, now });
      const summary: RegistrationFeeSummary = {
        kind: "registration_fee",
        registrationNumber: registration.number,
        selections: input.selections,
        feePerSelectionPaise: fee,
        launchStartsAt: launchStart(launch),
      };
      const [payment] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO payment (tenant_id, site_id, customer_id, launch_registration_id, direction, purpose, mode, status,
          amount_paise, received_by, received_at, receipt_number, client_ref, receipt_summary)
        VALUES (${access.tenantId}::uuid, ${access.siteId}::uuid, ${registration.customerId}::uuid,
          ${registration.id}::uuid, 'incoming', 'registration_fee', 'cash', 'cleared', ${feeOf(input.selections, fee)},
          ${access.userId}, ${receivedAt}, ${receiptNumber}, ${input.clientRef}::uuid, ${storedJson(summary)}::jsonb)
        RETURNING id::text AS id`;
      if (!payment) throw new Error("registrations.recordFee: the payment insert returned no row");
      return { result: { outcome: "taken", paymentId: payment.id }, changed: [] };
    });

  let decided: FeeDecided;
  try {
    decided = (await decide()).result;
  } catch (error) {
    // A duplicate that slipped past the customer lock lost on the unique index: answer it as the replay it is.
    if (!isClientRefRace(error)) throw error;
    const prior = await ctx.db.$transaction((tx) => priorFee(tx, access.tenantId, input.clientRef));
    if (!prior) throw error;
    decided = { outcome: "replay", ...feeReplayOf(access.siteId, prior, input) };
  }

  if (decided.outcome !== "taken" && decided.outcome !== "replay") {
    logLaunch(ctx, {
      action: "registrations.recordFee",
      outcome: decided.outcome,
      launchId: registration.launchId,
      registrationId: registration.id,
    });
    return decided;
  }
  const taken = decided.outcome === "taken";
  if (taken) {
    await ctx.live.publishAfterCommit(access.siteId, [
      registrationsChangedEvent(access.siteId, registration.launchId, registration.id),
    ]);
  }
  const receipt = await readReceipt(ctx, decided.paymentId, taken ? "original" : "duplicate");
  const current = await ctx.db.launchRegistration.findUniqueOrThrow({
    where: { id: registration.id },
    select: { selectionsAllowed: true },
  });
  logLaunch(ctx, {
    action: "registrations.recordFee",
    outcome: "fee_recorded",
    launchId: registration.launchId,
    registrationId: registration.id,
    paymentId: decided.paymentId,
    replayed: !taken,
  });
  return {
    outcome: "fee_recorded",
    replayed: !taken,
    payment: { id: decided.paymentId, receiptNumber: receipt.receiptNumber },
    selectionsAllowed: current.selectionsAllowed,
    receipt,
  };
}

/** A published launch's start, which `launch_published_complete` guarantees. */
function launchStart(launch: Launch): Date {
  if (!launch.startsAt) throw new Error("a published launch has no start");
  return launch.startsAt;
}

/** A pass as the screens show and print it (AC-9, AC-14). The code is the QR's; nothing personal rides on it. */
export type PassView = {
  outcome: "pass";
  token: string;
  number: string;
  name: string;
  mobileLast4: string;
  startsAt: Date | null;
  cashDeadlineAt: Date | null;
  venue: { name: string | null; address: string | null };
  selectionsAllowed: number;
  site: { name: string; address: SiteAddress };
};

/** `registrations.pass`'s answers (AC-14). */
export type PassResult =
  PassView | { outcome: "registration_closed"; reason: "cancelled" | "ended" } | { outcome: "no_selections" };

/**
 * `registrations.pass` (AC-14): a registration's QR pass, for staff and builder admins to print, or for the customer
 * whose registration it is (another customer's is FORBIDDEN `not_owner`). Once its own launch is cancelled or closed
 * it answers `registration_closed`, so an old link or bookmark prints nothing; otherwise it shows only while a fee
 * bought at least one selection, and before that answers `no_selections`. A read: it takes no lock.
 */
export async function passOf(ctx: LaunchContext, input: { registrationId: string }): Promise<PassResult> {
  const found = await findInScopeOrThrow(ctx, "launchRegistration", input.registrationId);
  const registration = await ctx.db.launchRegistration.findUniqueOrThrow({
    where: { id: found.id },
    select: {
      number: true,
      passToken: true,
      selectionsAllowed: true,
      customer: { select: { name: true, mobile: true } },
      launch: {
        select: { status: true, startsAt: true, cashDeadlineAt: true, venueName: true, venueAddress: true },
      },
    },
  });
  const closed = passClosedReason(registration.launch.status);
  const outcome = closed ? "registration_closed" : registration.selectionsAllowed === 0 ? "no_selections" : "read";
  logLaunch(ctx, { action: "registrations.pass", outcome, registrationId: found.id });
  if (closed) return { outcome: "registration_closed", reason: closed };
  if (registration.selectionsAllowed === 0) return { outcome: "no_selections" };
  const site = await ctx.db.site.findFirstOrThrow({
    select: {
      name: true,
      addressLine: true,
      addressLocality: true,
      addressTaluka: true,
      addressDistrict: true,
      addressState: true,
      addressPin: true,
    },
  });
  const { launch } = registration;
  return {
    outcome: "pass",
    token: registration.passToken,
    number: registration.number,
    name: registration.customer.name,
    mobileLast4: registration.customer.mobile.slice(-4),
    startsAt: launch.startsAt,
    cashDeadlineAt: launch.cashDeadlineAt,
    venue: { name: launch.venueName, address: launch.venueAddress },
    selectionsAllowed: registration.selectionsAllowed,
    site: {
      name: site.name,
      address: {
        line: site.addressLine,
        locality: site.addressLocality,
        taluka: site.addressTaluka,
        district: site.addressDistrict,
        state: site.addressState,
        pin: site.addressPin,
      },
    },
  };
}

/** The launch columns the public page shows: all a customer reads of a launch (spec 0018, Security model). */
const PUBLIC_LAUNCH = {
  id: true,
  status: true,
  startsAt: true,
  cashDeadlineAt: true,
  venueName: true,
  venueAddress: true,
  feePerSelectionPaise: true,
  maxSelections: true,
  officeMobile: true,
} as const;

type PublicLaunch = Pick<Launch, keyof typeof PUBLIC_LAUNCH>;

/** The launch on My registration: public columns only, with its own status. */
export type MineLaunch = {
  id: string;
  status: Launch["status"];
  startsAt: Date | null;
  cashDeadlineAt: Date | null;
  venue: { name: string | null; address: string | null } | null;
  feePerSelectionPaise: bigint | null;
  maxSelections: number;
  officeMobile: string | null;
};

/** A launch row as My registration shows it. */
function mineLaunchOf(launch: PublicLaunch): MineLaunch {
  return {
    id: launch.id,
    status: launch.status,
    startsAt: launch.startsAt,
    cashDeadlineAt: launch.cashDeadlineAt,
    venue: launch.venueName || launch.venueAddress ? { name: launch.venueName, address: launch.venueAddress } : null,
    feePerSelectionPaise: launch.feePerSelectionPaise,
    maxSelections: launch.maxSelections,
    officeMobile: launch.officeMobile,
  };
}

/** `registrations.mine`'s answer (AC-9, AC-16): a customer's latest registration on the site, and what it needs. */
export type MineView = {
  registration: { id: string; number: string; selectionsAllowed: number; selectionsUsed: number } | null;
  /**
   * The registration's own launch, whatever the site has done since; with no registration, the site's published
   * launch, else its latest ended one. Its `status` tells a cancelled or closed launch apart; it carries no page state.
   */
  launch: MineLaunch | null;
  /** A published launch of the site other than the registration's own; false with no registration. */
  newerLaunchOpen: boolean;
  /**
   * The claim gate (AC-16): the site's published launch while its selection has not opened, by the condition
   * `holds.claim` uses, for every customer with or without a registration. Never the registration's launch: the
   * board reads this field, and `launch` answers a different question.
   */
  selectionGate: { startsAt: Date } | null;
  kycMissing: KycBasic[];
  /**
   * The pass, only once a fee bought at least one selection and only while the registration's launch is published;
   * null both before a fee and once that launch is cancelled or closed (`launch.status` tells them apart).
   */
  pass: { token: string; name: string; mobileLast4: string } | null;
  fees: FeeRow[];
  site: { name: string; address: SiteAddress };
};

/**
 * `registrations.mine` (AC-9, AC-16): a signed in customer's latest registration on the site (by when it was made)
 * with that registration's own launch, its KYC basics, its fees, and the pass while that launch is published and a fee
 * is paid, read through the scoped client (the customer's own rules). It also names whether a newer launch is
 * published, and the site's claim gate, which the board reads in place of the registration's launch.
 */
export async function mine(ctx: LaunchContext): Promise<MineView> {
  requireOwnMode(ctx.access);
  const customer = await customerOfCaller(ctx.resolver, ctx.access);
  const view = await ctx.db.$transaction(async (tx) => {
    const now = await instantOf(tx);
    const site = await tx.site.findFirstOrThrow({
      select: {
        name: true,
        addressLine: true,
        addressLocality: true,
        addressTaluka: true,
        addressDistrict: true,
        addressState: true,
        addressPin: true,
      },
    });
    const published = await tx.launch.findFirst({ where: { status: "published" }, select: PUBLIC_LAUNCH });
    const registration = customer
      ? await tx.launchRegistration.findFirst({
          where: { customerId: customer.id },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: {
            id: true,
            number: true,
            passToken: true,
            selectionsAllowed: true,
            selectionsUsed: true,
            customerId: true,
            customer: { select: { name: true, mobile: true } },
            launch: { select: PUBLIC_LAUNCH },
          },
        })
      : null;
    const launch = registration ? registration.launch : (published ?? (await latestEndedLaunch(tx)));
    const [basics, fees] = registration
      ? await Promise.all([
          readKycBasics(tx, ctx.access.tenantId, [registration.customerId]),
          feesOf(tx, [registration.id]),
        ])
      : [new Map<string, KycBasic[]>(), new Map<string, FeeRow[]>()];
    return {
      registration: registration
        ? {
            id: registration.id,
            number: registration.number,
            selectionsAllowed: registration.selectionsAllowed,
            selectionsUsed: registration.selectionsUsed,
          }
        : null,
      launch: launch ? mineLaunchOf(launch) : null,
      newerLaunchOpen: registration !== null && published !== null && published.id !== registration.launch.id,
      selectionGate:
        published?.startsAt && now.getTime() < selectionOpensAt(published.startsAt).getTime()
          ? { startsAt: published.startsAt }
          : null,
      kycMissing: registration ? (basics.get(registration.customerId) ?? []) : [],
      pass:
        registration && registration.selectionsAllowed > 0 && registration.launch.status === "published"
          ? {
              token: registration.passToken,
              name: registration.customer.name,
              mobileLast4: registration.customer.mobile.slice(-4),
            }
          : null,
      fees: registration ? (fees.get(registration.id) ?? []) : [],
      site: {
        name: site.name,
        address: {
          line: site.addressLine,
          locality: site.addressLocality,
          taluka: site.addressTaluka,
          district: site.addressDistrict,
          state: site.addressState,
          pin: site.addressPin,
        },
      },
    };
  });
  logLaunch(ctx, {
    action: "registrations.mine",
    outcome: view.registration ? "read" : "not_registered",
    launchId: view.launch?.id,
    registrationId: view.registration?.id,
  });
  return view;
}

/** One row of the registrations list (AC-15): never the pass code. */
export type RegistrationRow = {
  id: string;
  number: string;
  channel: "online" | "counter";
  customer: { id: string; name: string; mobile: string };
  kycMissing: KycBasic[];
  selectionsAllowed: number;
  selectionsUsed: number;
  feesPaise: bigint;
  createdAt: Date;
};

/** Where the next page starts: the last row's creation time and id (newest first). */
export type RegistrationCursor = { createdAt: Date; id: string };

/**
 * The search a list call names (AC-15): digits match a mobile prefix or a registration's sequence typed without its
 * leading zeros. Numbers carry at least 4 digits (`formatRegistrationNumber`), so the digits are padded to 4 and
 * matched as trailing digits: "42" finds `AP/REG/0042` but not `AP/REG/0142`. Past 9,999 a sequence has 5 digits, so
 * "345" also finds `AP/REG/10345`, and `AP/REG/12345` is found by "2345" or "12345".
 */
function searchWhere(q: string | undefined) {
  const text = q?.trim() ?? "";
  if (text === "") return {};
  if (/^[0-9]+$/.test(text)) {
    return {
      OR: [{ customer: { is: { mobile: { startsWith: text } } } }, { number: { endsWith: text.padStart(4, "0") } }],
    };
  }
  return {
    OR: [
      { customer: { is: { name: { contains: text, mode: "insensitive" as const } } } },
      { number: { equals: text, mode: "insensitive" as const } },
    ],
  };
}

/**
 * `registrations.list` (AC-15): a launch's registrations for staff and builder admins, newest first, a page at a time
 * with a cursor, searchable by name, mobile prefix, or registration number. Each row carries the buyer's KYC basics
 * (read for the whole page at once) and live fees paid. A customer gets FORBIDDEN `no_permission`.
 */
export async function listRegistrations(
  ctx: LaunchContext,
  input: { launchId: string; q?: string | undefined; cursor?: RegistrationCursor | undefined; limit: number },
): Promise<{ rows: RegistrationRow[]; nextCursor: RegistrationCursor | null }> {
  requireAllMode(ctx.access);
  const launch = await findInScopeOrThrow(ctx, "launch", input.launchId);
  const result = await ctx.db.$transaction(async (tx) => {
    const after = input.cursor
      ? {
          OR: [
            { createdAt: { lt: input.cursor.createdAt } },
            { createdAt: input.cursor.createdAt, id: { lt: input.cursor.id } },
          ],
        }
      : {};
    const found = await tx.launchRegistration.findMany({
      where: { launchId: launch.id, AND: [searchWhere(input.q), after] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
      select: {
        id: true,
        number: true,
        channel: true,
        selectionsAllowed: true,
        selectionsUsed: true,
        createdAt: true,
        customer: { select: { id: true, name: true, mobile: true } },
      },
    });
    const page = found.slice(0, input.limit);
    const [basics, fees] = await Promise.all([
      readKycBasics(
        tx,
        ctx.access.tenantId,
        page.map((row) => row.customer.id),
      ),
      feesOf(
        tx,
        page.map((row) => row.id),
      ),
    ]);
    const last = page.at(-1);
    return {
      rows: page.map((row) => ({
        ...row,
        kycMissing: basics.get(row.customer.id) ?? [],
        feesPaise: (fees.get(row.id) ?? []).reduce((sum, fee) => sum + fee.amountPaise, 0n),
      })),
      nextCursor: found.length > input.limit && last ? { createdAt: last.createdAt, id: last.id } : null,
    };
  });
  logLaunch(ctx, { action: "registrations.list", outcome: "read", launchId: launch.id });
  return result;
}

/** `registrations.reissuePass`'s answers (AC-14). Only `reissued` commits. */
export type ReissueResult =
  { outcome: "reissued" } | { outcome: "no_selections" } | { outcome: "registration_closed"; reason: ClosedReason };

/**
 * `registrations.reissuePass` (AC-14): staff and builder admins replace a registration's pass code while its launch is
 * published, so a leaked or lost copy stops matching. Under the registration's row lock; the audit entry records the
 * action and the time, never the code, and the customer's page shows the new pass after the live event.
 */
export async function reissuePass(ctx: LaunchContext, input: { registrationId: string }): Promise<ReissueResult> {
  const { access } = ctx;
  const registration = await findInScopeOrThrow(ctx, "launchRegistration", input.registrationId);
  const { result } = await commitOnlySuccess<ReissueResult>(ctx.db, async (tx, rollback) => {
    await setAuditContext(tx, { ...auditContextOf(access, ctx.requestId), action: "registration.reissue_pass" });
    await lockSiteShared(tx, access);
    const launch = await lockLaunch(tx, access, registration.launchId, "share");
    const refusal = windowRefusal("reissue_pass", launch, await instantOf(tx));
    if (refusal) return rollback({ outcome: "registration_closed", reason: refusal });
    const [locked] = await tx.$queryRaw<{ allowed: number }[]>`
      SELECT selections_allowed AS allowed FROM launch_registration
      WHERE id = ${registration.id}::uuid AND tenant_id = ${access.tenantId}::uuid AND site_id = ${access.siteId}::uuid
      FOR UPDATE`;
    if (!locked) throw new Error("registrations.reissuePass: the registration the scoped read found is gone");
    if (locked.allowed === 0) return rollback({ outcome: "no_selections" });
    await tx.$executeRaw`
      UPDATE launch_registration SET pass_token = ${newPassToken()}, updated_at = now()
      WHERE id = ${registration.id}::uuid AND tenant_id = ${access.tenantId}::uuid`;
    // The row change leaves the code out of the trail, so it alone records nothing: the reissue is an event of its
    // own, in the same transaction, ids only.
    await recordAuditEvent(tx, {
      tenantId: access.tenantId,
      siteId: access.siteId,
      entityType: "launch_registration",
      entityId: registration.id,
      action: "registration.reissue_pass",
      outcome: "success",
      actor: { type: "user", id: access.userId, superAdmin: access.isSuperAdmin },
      requestId: ctx.requestId,
    });
    return { result: { outcome: "reissued" }, changed: [] };
  });
  logLaunch(ctx, {
    action: "registrations.reissuePass",
    outcome: result.outcome,
    launchId: registration.launchId,
    registrationId: registration.id,
  });
  if (result.outcome === "reissued") {
    await ctx.live.publishAfterCommit(access.siteId, [
      registrationsChangedEvent(access.siteId, registration.launchId, registration.id),
    ]);
  }
  return result;
}
