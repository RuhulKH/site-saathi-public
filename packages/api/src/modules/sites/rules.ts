// The site's status path, launch check, and record rules (spec 0012). No server dependencies: the web app
// imports this file too, so the Site profile shows the same moves and checks the server enforces.

import { daysBetween, type CalendarDate } from "../payments/dates";

/** Must match the `SiteStatus` enum in packages/db (rules.test.ts compares them). The path, in order (AC-1). */
export const SITE_STATUSES = ["draft", "pre_launch", "launched", "sold_out", "closed"] as const;

export type SiteStatus = (typeof SITE_STATUSES)[number];

/** The moves an admin makes (AC-10). Draft to Pre launch is the first map publish; Sold out to Launched is automatic. */
export const SITE_MOVES = ["launch", "undo_launch", "mark_sold_out", "close", "reopen"] as const;

export type SiteMove = (typeof SITE_MOVES)[number];

/** The one status each move starts from. */
export const MOVE_FROM = {
  launch: "pre_launch",
  undo_launch: "launched",
  mark_sold_out: "launched",
  close: "sold_out",
  reopen: "closed",
} as const satisfies Record<SiteMove, SiteStatus>;

/** Where each move lands; Reopen lands on Launched when a live plot is Available, else on Sold out (AC-14). */
export function moveTarget(move: SiteMove, availablePlots: number): SiteStatus {
  switch (move) {
    case "launch":
      return "launched";
    case "undo_launch":
      return "pre_launch";
    case "mark_sold_out":
      return "sold_out";
    case "close":
      return "closed";
    case "reopen":
      return availablePlots > 0 ? "launched" : "sold_out";
  }
}

/** The moves an admin may make from a status, in the order the status card offers them. */
export function movesFrom(status: SiteStatus): SiteMove[] {
  return SITE_MOVES.filter((move) => MOVE_FROM[move] === status);
}

/** Undo launch and Reopen take a reason; the other moves an optional note (AC-15). */
export const REASON_MOVES: ReadonlySet<SiteMove> = new Set(["undo_launch", "reopen"]);

export const NOTE_MAX = 500;
export const REASON_MIN = 3;

/** Whether a move's note is enough: a reason of 3 to 500 characters where one is required (AC-15). */
export function hasRequiredReason(move: SiteMove, note: string | undefined): boolean {
  return !REASON_MOVES.has(move) || (note?.trim().length ?? 0) >= REASON_MIN;
}

/** What Launch site needs and the site lacks (AC-11): a published map, a price list in force, a default plan. */
export const LAUNCH_MISSING = ["map", "price_list", "default_plan"] as const;

export type LaunchMissing = (typeof LAUNCH_MISSING)[number];

/** What the status card warns about before a launch; never blocks it (AC-11). */
export const LAUNCH_WARNINGS = [
  "no_rera",
  "rera_expired",
  "rera_expiring",
  "no_na_order",
  "no_layout",
  "address_incomplete",
  "no_owners",
] as const;

export type LaunchWarning = (typeof LAUNCH_WARNINGS)[number];

/** Must match the `SiteApprovalKind` enum in packages/db (rules.test.ts compares them). */
export const APPROVAL_KINDS = ["rera", "na_order", "layout_approval", "other"] as const;

export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

/** An expiry this close or closer reads "Expires in {n} days", and a RERA approval this close warns (AC-8, AC-11). */
export const EXPIRY_WARNING_DAYS = 90;

/** An approval's expiry in words (AC-8), against today in Asia/Kolkata from the Postgres clock. */
export type Expiry =
  | { state: "valid"; expiresOn: CalendarDate }
  | { state: "expiring"; expiresOn: CalendarDate; daysLeft: number }
  | { state: "today"; expiresOn: CalendarDate }
  | { state: "expired"; expiresOn: CalendarDate };

/** Null when the approval has no expiry date. */
export function expiryOf(expiresOn: CalendarDate | null, today: CalendarDate): Expiry | null {
  if (expiresOn === null) return null;
  const daysLeft = daysBetween(today, expiresOn);
  if (daysLeft < 0) return { state: "expired", expiresOn };
  if (daysLeft === 0) return { state: "today", expiresOn };
  if (daysLeft <= EXPIRY_WARNING_DAYS) return { state: "expiring", expiresOn, daysLeft };
  return { state: "valid", expiresOn };
}

/**
 * The 36 states and union territories by their ISO 3166-2:IN codes, in order of their names (AC-4). The site
 * stores the code; screens and receipts show the name from `siteProfile.states.<code>`.
 */
export const INDIAN_STATES = [
  "AN",
  "AP",
  "AR",
  "AS",
  "BR",
  "CH",
  "CG",
  "DH",
  "DL",
  "GA",
  "GJ",
  "HR",
  "HP",
  "JK",
  "JH",
  "KA",
  "KL",
  "LA",
  "LD",
  "MP",
  "MH",
  "MN",
  "ML",
  "MZ",
  "NL",
  "OD",
  "PY",
  "PB",
  "RJ",
  "SK",
  "TN",
  "TS",
  "TR",
  "UP",
  "UK",
  "WB",
] as const;

export type IndianState = (typeof INDIAN_STATES)[number];

export function isIndianState(value: unknown): value is IndianState {
  return typeof value === "string" && (INDIAN_STATES as readonly string[]).includes(value);
}

/** The site's structured address (AC-4); every part is optional. */
export type SiteAddress = {
  line: string | null;
  locality: string | null;
  taluka: string | null;
  district: string | null;
  /** A code from INDIAN_STATES. */
  state: string | null;
  pin: string | null;
};

/**
 * The filled address parts in print order, the state by its name with the PIN after it, for one line on a receipt
 * (AC-4): "Survey 214, Nana Chiloda, Dehgam, Ahmedabad, Gujarat 382330". A code outside the list prints as stored.
 */
export function siteAddressParts(address: SiteAddress, stateName: (state: IndianState) => string): string[] {
  const state = address.state && (isIndianState(address.state) ? stateName(address.state) : address.state);
  const tail = [state, address.pin].filter((part) => part).join(" ");
  return [address.line, address.locality, address.taluka, address.district, tail].flatMap((part) => {
    const text = part?.trim() ?? "";
    return text === "" ? [] : [text];
  });
}

/** Field limits for the record (AC-3 to AC-7), checked by zod on the server and by the edit sheets as typed. */
export const SITE_SLUG_MAX = 140;
/** Lowercase letters and digits in words joined by `-` (AC-3). */
export const SITE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const ADDRESS_LINE_MAX = 200;
export const ADDRESS_PART_MAX = 80;
/** Six digits, not starting with 0 (AC-4); the `site_address_pin_format` check holds the same rule. */
export const PIN_PATTERN = /^[1-9][0-9]{5}$/;
/** Above 0 with up to 2 decimal places, within the `decimal(14,2)` column (AC-6). */
export const AREA_PATTERN = /^\d{1,12}(?:\.\d{1,2})?$/;
export const SURVEY_NUMBERS_MAX = 50;
export const SURVEY_NUMBER_MAX = 40;
export const APPROVAL_NUMBER_MAX = 100;
export const APPROVAL_LABEL_MAX = 80;
/** The admin's own approvals, beside the three fixed slots (AC-7). */
export const OWN_APPROVALS_MAX = 20;
/** Coordinates keep 6 decimal places, the `decimal(9,6)` columns (AC-5). */
export const COORDINATE_PLACES = 6;
/** A latitude or longitude as sent: up to 3 digits and 6 decimal places; the range is checked apart. */
export const COORDINATE_PATTERN = /^-?\d{1,3}(?:\.\d{1,6})?$/;

/** Whether a typed total area is a valid one: the pattern, and above 0 (AC-6). */
export function isSiteArea(text: string): boolean {
  return AREA_PATTERN.test(text) && Number(text) > 0;
}

/**
 * A decimal string with exactly `places` decimals and no leading zeros, the way Postgres prints the column:
 * "1200" and "01200.0" both give "1200.00". Saves compare what the caller read with the stored value this way.
 */
export function fixedDecimal(text: string, places: number): string {
  const [whole = "0", fraction = ""] = text.trim().split(".");
  const digits = whole.replace(/^(-?)0+(?=\d)/, "$1") || "0";
  return places === 0 ? digits : `${digits}.${fraction.padEnd(places, "0").slice(0, places)}`;
}

/** The cards an admin saves one at a time through `sites.updateProfile` (AC-2). */
export const PROFILE_CARDS = ["details", "address", "land"] as const;

export type ProfileCard = (typeof PROFILE_CARDS)[number];

/** The site facts the three cards show, as `sites.profile` sends them. */
export type CardFacts = {
  name: string;
  code: string;
  slug: string;
  address: SiteAddress;
  location: { lat: string; lng: string } | null;
  totalAreaSqft: string | null;
  surveyNumbers: readonly string[];
};

/** One card's values as read: what a save sends as `expected`, and what `stale` answers with (AC-19). */
export type CardRead =
  | { card: "details"; values: { name: string; code: string; slug: string } }
  | { card: "address"; values: SiteAddress & { lat: string | null; lng: string | null } }
  | { card: "land"; values: { totalAreaSqft: string | null; surveyNumbers: string[] } };

export type CardValuesOf<C extends ProfileCard> = Extract<CardRead, { card: C }>["values"];

export function detailsReadOf(site: CardFacts): CardValuesOf<"details"> {
  return { name: site.name, code: site.code, slug: site.slug };
}

export function addressReadOf(site: CardFacts): CardValuesOf<"address"> {
  return { ...site.address, lat: site.location?.lat ?? null, lng: site.location?.lng ?? null };
}

export function landReadOf(site: CardFacts): CardValuesOf<"land"> {
  return { totalAreaSqft: site.totalAreaSqft, surveyNumbers: [...site.surveyNumbers] };
}

export function cardReadOf(card: ProfileCard, site: CardFacts): CardRead {
  switch (card) {
    case "details":
      return { card, values: detailsReadOf(site) };
    case "address":
      return { card, values: addressReadOf(site) };
    case "land":
      return { card, values: landReadOf(site) };
  }
}

/** Decimals compared at their column's places, so "1200" read and "1200.00" stored are the same. */
function sameDecimal(a: string | null, b: string | null, places: number): boolean {
  return a === null || b === null ? a === b : fixedDecimal(a, places) === fixedDecimal(b, places);
}

/**
 * Whether what the caller read is still what is stored (AC-19). Only this card's values count, never a timestamp,
 * so saving one card never makes another stale.
 */
export function sameCardRead(stored: CardRead, read: CardRead): boolean {
  if (stored.card === "details" && read.card === "details") {
    const [a, b] = [stored.values, read.values];
    return a.name === b.name && a.code === b.code && a.slug === b.slug;
  }
  if (stored.card === "address" && read.card === "address") {
    const [a, b] = [stored.values, read.values];
    return (
      (["line", "locality", "taluka", "district", "state", "pin"] as const).every((part) => a[part] === b[part]) &&
      sameDecimal(a.lat, b.lat, COORDINATE_PLACES) &&
      sameDecimal(a.lng, b.lng, COORDINATE_PLACES)
    );
  }
  if (stored.card === "land" && read.card === "land") {
    const [a, b] = [stored.values, read.values];
    return (
      sameDecimal(a.totalAreaSqft, b.totalAreaSqft, 2) &&
      a.surveyNumbers.length === b.surveyNumbers.length &&
      a.surveyNumbers.every((number, index) => number === b.surveyNumbers[index])
    );
  }
  return false;
}

/** What a pasted location reads as (AC-5). */
export type CoordinatesRead =
  | { kind: "empty" }
  | { kind: "found"; lat: string; lng: string }
  /** A `maps.app.goo.gl` or `goo.gl/maps` link, which hides the coordinates behind a redirect. */
  | { kind: "short_link" }
  | { kind: "out_of_range" }
  | { kind: "unreadable" };

const NUMBER = String.raw`(-?\d{1,3}(?:\.\d+)?)`;
const PLAIN_PAIR = new RegExp(String.raw`^${NUMBER}\s*,\s*${NUMBER}$`);
const SHORT_LINK = /^(?:https?:\/\/)?(?:maps\.app\.goo\.gl|goo\.gl\/maps)(?:[/?#]|$)/i;
/** The place's own pin in a full link (`!3d<lat>!4d<lng>`), more exact than the view's centre. */
const PLACE_PIN = new RegExp(String.raw`!3d${NUMBER}!4d${NUMBER}`);
/** The view's centre in a full link (`/@<lat>,<lng>,<zoom>z`). */
const VIEW_CENTRE = new RegExp(String.raw`/@${NUMBER},${NUMBER}`);
const PAIR_PARAMS = ["q", "query", "ll"] as const;

/** A full Google Maps link as a URL, or null for anything else (a pair, words, a broken link). */
function mapsUrlOf(text: string): URL | null {
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    return /(^|\.)google\.[a-z.]+$/i.test(url.hostname) || /^maps\.google\./i.test(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

/** The link with its escapes undone, or as it is when an escape is broken. */
function decodedOf(href: string): string {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

/** The two numbers a link or pair names, in the order the sources are trusted. */
function pairIn(text: string): [string, string] | null {
  const plain = PLAIN_PAIR.exec(text);
  if (plain) return [plain[1]!, plain[2]!];
  const url = mapsUrlOf(text);
  if (!url) return null;
  const pin = PLACE_PIN.exec(decodedOf(url.href));
  if (pin) return [pin[1]!, pin[2]!];
  for (const name of PAIR_PARAMS) {
    const param = PLAIN_PAIR.exec(url.searchParams.get(name)?.trim() ?? "");
    if (param) return [param[1]!, param[2]!];
  }
  const centre = VIEW_CENTRE.exec(url.pathname);
  return centre ? [centre[1]!, centre[2]!] : null;
}

/**
 * The site's coordinates from what the admin pasted (AC-5): "23.0225, 72.5714", or a full Google Maps link (the
 * place's `!3d…!4d…` pin, a `q=`, `query=`, or `ll=` pair, or the `@lat,lng` view centre), rounded to 6 places.
 * The browser reads it as the admin types; the server checks the result again.
 */
export function parseCoordinates(text: string): CoordinatesRead {
  const trimmed = text.trim();
  if (trimmed === "") return { kind: "empty" };
  if (SHORT_LINK.test(trimmed)) return { kind: "short_link" };
  const pair = pairIn(trimmed);
  if (!pair) return { kind: "unreadable" };
  const [lat, lng] = pair.map(Number) as [number, number];
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { kind: "unreadable" };
  if (!isLatitude(lat) || !isLongitude(lng)) return { kind: "out_of_range" };
  return { kind: "found", lat: lat.toFixed(COORDINATE_PLACES), lng: lng.toFixed(COORDINATE_PLACES) };
}

export function isLatitude(value: number): boolean {
  return value >= -90 && value <= 90;
}

export function isLongitude(value: number): boolean {
  return value >= -180 && value <= 180;
}

/** The index of the first survey number that repeats an earlier one ignoring case, or -1 (AC-6). */
export function surveyRepeatAt(numbers: readonly string[]): number {
  const seen = new Set<string>();
  return numbers.findIndex((number) => {
    const key = number.trim().toLowerCase();
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
}

/** One approval as the Approvals sheet sends it (AC-7). */
export type ApprovalDraft = {
  kind: ApprovalKind;
  /** The admin's own approval's name; null for the three fixed kinds. */
  label: string | null;
  number: string;
  issuedOn: CalendarDate | null;
  expiresOn: CalendarDate | null;
};

export const APPROVAL_REFUSALS = [
  "duplicate_kind",
  "duplicate_label",
  "issued_in_future",
  "expiry_before_issue",
] as const;

export type ApprovalRefusal = { outcome: (typeof APPROVAL_REFUSALS)[number]; rowIndex: number };

/**
 * The first row of an approvals list that cannot be saved (AC-7), or null: a second row of a fixed kind, an own
 * approval whose label repeats another ignoring case, an issue date after today, or an expiry before the issue
 * date. `rowIndex` is the row's place in the list, so the sheet marks that row.
 */
export function approvalRefusalOf(rows: readonly ApprovalDraft[], today: CalendarDate): ApprovalRefusal | null {
  const kinds = new Set<ApprovalKind>();
  const labels = new Set<string>();
  for (const [rowIndex, row] of rows.entries()) {
    if (row.kind !== "other") {
      if (kinds.has(row.kind)) return { outcome: "duplicate_kind", rowIndex };
      kinds.add(row.kind);
    } else {
      const label = (row.label ?? "").trim().toLowerCase();
      if (labels.has(label)) return { outcome: "duplicate_label", rowIndex };
      labels.add(label);
    }
    if (row.issuedOn !== null && row.issuedOn > today) return { outcome: "issued_in_future", rowIndex };
    if (row.issuedOn !== null && row.expiresOn !== null && row.expiresOn < row.issuedOn) {
      return { outcome: "expiry_before_issue", rowIndex };
    }
  }
  return null;
}

/** Owners listed on one site at most (spec 0012, API surface). */
export const OWNERS_MAX = 20;
/** A share as typed: up to 3 digits and 2 decimal places, within the `decimal(5,2)` column (AC-9). */
export const SHARE_PATTERN = /^\d{1,3}(?:\.\d{1,2})?$/;
/** 100.00 in hundredths: what live shares total whenever anyone is listed (AC-9, `site_owner_shares_total`). */
export const SHARES_TOTAL = 10_000;

/**
 * A share in whole hundredths of a percent, so totals add exactly: "33.3" gives 3330 and three "33.33" give 9999,
 * never 100. The text matches SHARE_PATTERN.
 */
export function hundredthsOf(sharePct: string): number {
  const [whole = "0", fraction = ""] = sharePct.trim().split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

/** Hundredths as a share with 2 decimal places, the way the column prints: 9999 gives "99.99". */
export function sharePctOf(hundredths: number): string {
  const sign = hundredths < 0 ? "-" : "";
  const size = Math.abs(hundredths);
  return `${sign}${Math.trunc(size / 100)}.${String(size % 100).padStart(2, "0")}`;
}

/** Whether a typed share is a valid one: up to 2 decimal places, above 0, at most 100 (AC-9). */
export function isSharePct(text: string): boolean {
  const share = text.trim();
  if (!SHARE_PATTERN.test(share)) return false;
  const hundredths = hundredthsOf(share);
  return hundredths > 0 && hundredths <= SHARES_TOTAL;
}

/** What the shares add up to, in hundredths; a share that is not a number yet counts as 0, as the sheet types. */
export function sharesTotalOf(rows: readonly { sharePct: string }[]): number {
  return rows.reduce((sum, row) => sum + (SHARE_PATTERN.test(row.sharePct.trim()) ? hundredthsOf(row.sharePct) : 0), 0);
}

/** One owner as the Owners sheet sends it (AC-9); the share is a valid one. */
export type OwnerDraft = { userId: string; sharePct: string };

export type OwnersRefusal =
  /** The same person on an earlier row; `rowIndex` is the later one. */
  | { outcome: "duplicate_owner"; rowIndex: number }
  /** People without a live land owner role on the site. */
  | { outcome: "not_land_owner"; userIds: string[] }
  /** What the shares add up to instead, with 2 decimal places. */
  | { outcome: "shares_not_100"; totalPct: string };

/**
 * The first reason an owners list cannot be saved (AC-9), or null: the same person twice, anyone who is not one of
 * the site's land owners, or shares that do not total exactly 100.00 when anyone is listed. An empty list saves.
 */
export function ownersRefusalOf(rows: readonly OwnerDraft[], landOwners: ReadonlySet<string>): OwnersRefusal | null {
  const seen = new Set<string>();
  for (const [rowIndex, row] of rows.entries()) {
    if (seen.has(row.userId)) return { outcome: "duplicate_owner", rowIndex };
    seen.add(row.userId);
  }
  const userIds = [...seen].filter((userId) => !landOwners.has(userId));
  if (userIds.length > 0) return { outcome: "not_land_owner", userIds };
  const total = sharesTotalOf(rows);
  return rows.length > 0 && total !== SHARES_TOTAL ? { outcome: "shares_not_100", totalPct: sharePctOf(total) } : null;
}

/** What the launch warnings read (AC-11): the live approvals, the address, how many live owners, and today. */
export type LaunchFacts = {
  approvals: readonly { kind: ApprovalKind; expiresOn: CalendarDate | null }[];
  address: Pick<SiteAddress, "district" | "state" | "pin">;
  ownerCount: number;
  today: CalendarDate;
};

/** The warnings the status card shows before a launch, in LAUNCH_WARNINGS order. */
export function launchWarningsOf(facts: LaunchFacts): LaunchWarning[] {
  const has = (kind: ApprovalKind) => facts.approvals.some((approval) => approval.kind === kind);
  const rera = facts.approvals.find((approval) => approval.kind === "rera");
  const reraExpiry = rera ? expiryOf(rera.expiresOn, facts.today) : null;
  const warnings: LaunchWarning[] = [];
  if (!rera) warnings.push("no_rera");
  if (reraExpiry?.state === "expired") warnings.push("rera_expired");
  if (reraExpiry?.state === "expiring" || reraExpiry?.state === "today") warnings.push("rera_expiring");
  if (!has("na_order")) warnings.push("no_na_order");
  if (!has("layout_approval")) warnings.push("no_layout");
  if (!facts.address.district || !facts.address.state || !facts.address.pin) warnings.push("address_incomplete");
  if (facts.ownerCount === 0) warnings.push("no_owners");
  return warnings;
}
