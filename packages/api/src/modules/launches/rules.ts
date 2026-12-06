// Launch pre registration rules (spec 0018): the limits, the derived phases of a published launch, the time rules,
// the public page's state, the windows each call is open in, KYC basics, and fee arithmetic. Pure, with no server
// dependency: the Launch screen, the register form, and the public page run the same rules the server enforces.

import { indiaDateOf } from "../payments/dates";
import type { SiteStatus } from "../sites/rules";

/** The preview opens at the start; selection opens this many minutes later (#22 replaces the gate behind it). */
export const PREVIEW_MINUTES = 10;
export const MAX_SELECTIONS_LIMIT = 20;
export const DEFAULT_MAX_SELECTIONS = 5;
/** ₹1 to ₹1,00,000 per selection, in whole rupees. */
export const FEE_MIN_PAISE = 100n;
export const FEE_MAX_PAISE = 10_000_000n;
export const VENUE_NAME_MAX_LENGTH = 120;
export const VENUE_ADDRESS_MAX_LENGTH = 500;
export const CANCEL_REASON_MAX_LENGTH = 500;
/** A 10 digit Indian mobile, as PhoneInput emits it. */
export const OFFICE_MOBILE_PATTERN = /^[6-9][0-9]{9}$/;
/** 16 random bytes in base64url, unpadded. */
export const PASS_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;
/** What the QR on a pass encodes before the code; #21's scanner reads it. */
export const PASS_QR_PREFIX = "SSP1:";

export const LAUNCH_STATUSES = ["draft", "published", "closed", "cancelled"] as const;
export type LaunchStatus = (typeof LAUNCH_STATUSES)[number];

/** A published launch's phase, derived from Postgres's clock on every read and never stored. */
export type LaunchPhase = "online" | "counter_only" | "preview" | "selection";

/** The launch fields the rules read; a draft may lack any of them. */
export type LaunchTimes = {
  startsAt: Date | null;
  onlineClosesAt: Date | null;
  cashDeadlineAt: Date | null;
};

/** Every field a launch setup holds (AC-1). */
export type LaunchValues = LaunchTimes & {
  feePerSelectionPaise: bigint | null;
  maxSelections: number;
  venueName: string | null;
  venueAddress: string | null;
  officeMobile: string | null;
};

/** When selection opens: `PREVIEW_MINUTES` after the start. */
export function selectionOpensAt(startsAt: Date): Date {
  return new Date(startsAt.getTime() + PREVIEW_MINUTES * 60_000);
}

/** A published launch's phase at `now` (spec 0018, State transitions). */
export function phaseOf(launch: { startsAt: Date; onlineClosesAt: Date }, now: Date): LaunchPhase {
  const at = now.getTime();
  if (at < launch.onlineClosesAt.getTime()) return "online";
  if (at < launch.startsAt.getTime()) return "counter_only";
  if (at < selectionOpensAt(launch.startsAt).getTime()) return "preview";
  return "selection";
}

/** The fields publish needs (AC-2), in the order the setup form shows them. */
export const PUBLISH_FIELDS = [
  "startsAt",
  "onlineClosesAt",
  "cashDeadlineAt",
  "feePerSelectionPaise",
  "officeMobile",
] as const;
export type PublishField = (typeof PUBLISH_FIELDS)[number];

/** The fields publish needs that a launch still lacks (AC-2). */
export function missingForPublish(values: LaunchValues): PublishField[] {
  return PUBLISH_FIELDS.filter((field) => values[field] === null);
}

export type TimesRule = "start_in_past" | "online_after_start" | "deadline_too_early" | "deadline_other_day";

/**
 * The first broken time rule, or null (AC-2, AC-3). A draft (`complete: false`) checks only the pairs that are set
 * and never the start against now; publish and every save of a published launch check them all, so a postponement
 * cannot move the start into the past. The cash deadline must fall on the start's India date, at least
 * `PREVIEW_MINUTES` after it (after selection opens).
 */
export function launchTimesProblem(
  times: LaunchTimes,
  now: Date,
  { complete }: { complete: boolean },
): TimesRule | null {
  const { startsAt, onlineClosesAt, cashDeadlineAt } = times;
  if (complete && startsAt && startsAt.getTime() <= now.getTime()) return "start_in_past";
  if (!startsAt) return null;
  if (onlineClosesAt && onlineClosesAt.getTime() > startsAt.getTime()) return "online_after_start";
  if (cashDeadlineAt) {
    if (cashDeadlineAt.getTime() < selectionOpensAt(startsAt).getTime()) return "deadline_too_early";
    if (indiaDateOf(cashDeadlineAt) !== indiaDateOf(startsAt)) return "deadline_other_day";
  }
  return null;
}

/** The public page's state (spec 0018, the page state table). */
export const PAGE_STATES = [
  "site_closed",
  "sold_out",
  "open",
  "office_only",
  "online_closed",
  "under_way",
  "not_open",
  "cancelled",
  "ended",
] as const;
export type PageState = (typeof PAGE_STATES)[number];

/** A site's draft or published launch, if any, and how its latest ended one ended. */
export type SiteLaunches = {
  current: { status: "draft" | "published"; startsAt: Date | null; onlineClosesAt: Date | null } | null;
  latestEnded: "closed" | "cancelled" | null;
};

/**
 * The public page's state, the first matching row of the page state table (AC-5). A Draft site never reaches it (the
 * page is not found); here it reads as not open.
 */
export function pageStateOf(
  siteStatus: SiteStatus,
  launches: SiteLaunches,
  now: Date,
  selfRegistrationOn: boolean,
): PageState {
  if (siteStatus === "closed") return "site_closed";
  if (siteStatus === "sold_out") return "sold_out";
  if (siteStatus === "draft") return "not_open";
  const { current, latestEnded } = launches;
  if (current?.status === "published" && current.startsAt && current.onlineClosesAt) {
    const phase = phaseOf({ startsAt: current.startsAt, onlineClosesAt: current.onlineClosesAt }, now);
    if (phase === "online") return selfRegistrationOn ? "open" : "office_only";
    if (phase === "counter_only") return "online_closed";
    return "under_way";
  }
  if (current) return "not_open";
  if (latestEnded === "cancelled") return "cancelled";
  if (latestEnded === "closed") return "ended";
  return "not_open";
}

/**
 * A site's latest ended launch by `coalesce(closed_at, cancelled_at)`, from its latest closed and latest cancelled
 * one: each carries only its own stamp (the `launch_closed_stamped` and `launch_cancelled_stamped` CHECKs), and
 * Prisma cannot order by the coalesce, so readers fetch both and keep the later.
 */
export function laterEnded<T extends { closedAt: Date | null; cancelledAt: Date | null }>(
  closed: T | null,
  cancelled: T | null,
): T | null {
  if (!closed || !cancelled) return closed ?? cancelled;
  return (cancelled.cancelledAt?.getTime() ?? 0) > (closed.closedAt?.getTime() ?? 0) ? cancelled : closed;
}

/** Why a registration or fee call is closed (`registration_closed`, AC-4, AC-8, AC-10, AC-12, AC-14). */
export type ClosedReason = "not_published" | "online_closed" | "started" | "selection_open" | "cancelled" | "ended";

/** The calls the windows and refusals table governs. */
export type WindowCall = "register_online" | "register_counter" | "record_fee" | "reissue_pass";

/**
 * Whether a call is open on this launch at `now`, per the windows and refusals table: null when allowed, else the
 * reason it is closed. The caller checks the site status and the server switch itself.
 */
export function windowRefusal(
  call: WindowCall,
  launch: { status: LaunchStatus; startsAt: Date | null; onlineClosesAt: Date | null } | null,
  now: Date,
): ClosedReason | null {
  if (!launch || launch.status === "draft") return "not_published";
  if (launch.status === "cancelled") return "cancelled";
  if (launch.status === "closed") return "ended";
  if (!launch.startsAt || !launch.onlineClosesAt) return "not_published";
  const phase = phaseOf({ startsAt: launch.startsAt, onlineClosesAt: launch.onlineClosesAt }, now);
  switch (call) {
    case "register_online":
      if (phase === "online") return null;
      return phase === "counter_only" ? "online_closed" : "started";
    case "register_counter":
      return phase === "online" || phase === "counter_only" ? null : "started";
    case "record_fee":
      return phase === "selection" ? "selection_open" : null;
    case "reissue_pass":
      return null;
  }
}

/** Whether a launch's setup can still be edited at `now` (AC-3): a draft always, a published one until its start. */
export function editRefusal(
  launch: { status: LaunchStatus; startsAt: Date | null },
  now: Date,
): "started" | "not_editable" | null {
  if (launch.status === "cancelled" || launch.status === "closed") return "not_editable";
  if (launch.status === "published" && launch.startsAt && launch.startsAt.getTime() <= now.getTime()) {
    return "started";
  }
  return null;
}

/** A buyer's KYC basics, in the order the screens list them (AC-12). */
export const KYC_BASICS = ["address", "aadhaar", "consent"] as const;
export type KycBasic = (typeof KYC_BASICS)[number];

/** The KYC basics a buyer still lacks before a fee can be taken: an address, an Aadhaar, and an active consent. */
export function kycBasicsOf(facts: {
  address: string | null;
  hasAadhaar: boolean;
  consentActive: boolean;
}): KycBasic[] {
  const missing: KycBasic[] = [];
  if (!facts.address || facts.address.trim() === "") missing.push("address");
  if (!facts.hasAadhaar) missing.push("aadhaar");
  if (!facts.consentActive) missing.push("consent");
  return missing;
}

/** A fee's amount: selections times the fee per selection (AC-12). */
export function feeOf(selections: number, feePerSelectionPaise: bigint): bigint {
  return BigInt(selections) * feePerSelectionPaise;
}

/**
 * What a fee bought (AC-9, AC-15): its amount over the launch's fee per selection. Exact, since every fee is
 * `feeOf(selections, fee)` and the fee freezes at the first fee (`launch_fee_frozen`), so no stored JSON is read.
 */
export function selectionsOfFee(amountPaise: bigint, feePerSelectionPaise: bigint): number {
  return Number(amountPaise / feePerSelectionPaise);
}

/** Why a registration's pass no longer shows (AC-14): its launch was cancelled or closed. Null otherwise. */
export function passClosedReason(status: LaunchStatus): "cancelled" | "ended" | null {
  if (status === "cancelled") return "cancelled";
  if (status === "closed") return "ended";
  return null;
}

/** How many more selections a registration may buy under the cap (AC-12); never below 0. */
export function selectionsLeftToBuy(cap: number, allowed: number): number {
  return Math.max(0, cap - allowed);
}

/** The text a pass's QR encodes (AC-14): the prefix and the code, nothing else. */
export function passQrText(token: string): string {
  return `${PASS_QR_PREFIX}${token}`;
}

/** A registration's printed number, `AP/REG/0042`: the site code and at least four digits. */
export function formatRegistrationNumber(siteCode: string, n: bigint): string {
  return `${siteCode}/REG/${n.toString().padStart(4, "0")}`;
}
