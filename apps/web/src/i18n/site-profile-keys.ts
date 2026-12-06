import type {
  ApprovalKind,
  ApprovalRefusal,
  CoordinatesRead,
  IndianState,
  LaunchMissing,
  LaunchWarning,
  SiteMove,
  SiteStatus,
} from "@site-saathi/api/modules/sites/rules";

/**
 * Message keys for the Site profile (spec 0012), under `siteProfile`. Words for stored values and codes go through
 * these typed maps of literal keys, never a template string, so a missing word fails `check-types` (spec 0002, AC-5).
 */

/** What each status means, under the status card's path. */
export const STATUS_MEANING_KEYS = {
  draft: "status.meaning.draft",
  pre_launch: "status.meaning.pre_launch",
  launched: "status.meaning.launched",
  sold_out: "status.meaning.sold_out",
  closed: "status.meaning.closed",
} as const satisfies Record<SiteStatus, string>;

/** Each step of the status path in words (AC-21). */
export const STEP_STATE_KEYS = {
  done: "status.stepState.done",
  current: "status.stepState.current",
  next: "status.stepState.next",
} as const;

export type StepState = keyof typeof STEP_STATE_KEYS;

/** What Launch site still needs, and the page that fixes it (AC-11). */
export const LAUNCH_NEED_KEYS = {
  map: "status.need.map",
  price_list: "status.need.price_list",
  default_plan: "status.need.default_plan",
} as const satisfies Record<LaunchMissing, string>;

export const LAUNCH_FIX_KEYS = {
  map: "status.fix.map",
  price_list: "status.fix.price_list",
  default_plan: "status.fix.default_plan",
} as const satisfies Record<LaunchMissing, string>;

/** The pages under `/sites/[siteId]` that fix each launch check. */
export const LAUNCH_FIX_SEGMENTS = {
  map: "map",
  price_list: "prices",
  default_plan: "payment-plans",
} as const satisfies Record<LaunchMissing, string>;

export const LAUNCH_WARNING_KEYS = {
  no_rera: "status.warning.no_rera",
  rera_expired: "status.warning.rera_expired",
  rera_expiring: "status.warning.rera_expiring",
  no_na_order: "status.warning.no_na_order",
  no_layout: "status.warning.no_layout",
  address_incomplete: "status.warning.address_incomplete",
  no_owners: "status.warning.no_owners",
} as const satisfies Record<LaunchWarning, string>;

/** Each move's button, confirm dialog title, and what it changes (AC-10). */
export const MOVE_KEYS = {
  launch: { button: "moves.launch.button", title: "moves.launch.title", description: "moves.launch.description" },
  undo_launch: {
    button: "moves.undo_launch.button",
    title: "moves.undo_launch.title",
    description: "moves.undo_launch.description",
  },
  mark_sold_out: {
    button: "moves.mark_sold_out.button",
    title: "moves.mark_sold_out.title",
    description: "moves.mark_sold_out.description",
  },
  close: { button: "moves.close.button", title: "moves.close.title", description: "moves.close.description" },
  reopen: { button: "moves.reopen.button", title: "moves.reopen.title", description: "moves.reopen.description" },
} as const satisfies Record<SiteMove, { button: string; title: string; description: string }>;

/** The three fixed approval slots; the admin's own show their label. */
export const APPROVAL_KIND_KEYS = {
  rera: "approvals.kind.rera",
  na_order: "approvals.kind.na_order",
  layout_approval: "approvals.kind.layout_approval",
} as const satisfies Record<Exclude<ApprovalKind, "other">, string>;

/** What a pasted location that gave no coordinates needs instead (AC-5). */
export const LOCATION_READ_KEYS = {
  short_link: "address.locationShortLink",
  unreadable: "address.locationUnreadable",
  out_of_range: "address.locationOutOfRange",
} as const satisfies Record<Exclude<CoordinatesRead["kind"], "found" | "empty">, string>;

/** An approvals row the server or the sheet refused, on the field it is about (AC-7). */
export const APPROVAL_REFUSAL_KEYS = {
  duplicate_kind: { field: "number", key: "approvals.duplicateKind" },
  duplicate_label: { field: "label", key: "approvals.labelTaken" },
  issued_in_future: { field: "issuedOn", key: "approvals.issuedInFuture" },
  expiry_before_issue: { field: "expiresOn", key: "approvals.expiryBeforeIssue" },
} as const satisfies Record<ApprovalRefusal["outcome"], { field: string; key: string }>;

/** A state's name from its code (AC-4). */
export const STATE_MESSAGE_KEYS = {
  AN: "states.AN",
  AP: "states.AP",
  AR: "states.AR",
  AS: "states.AS",
  BR: "states.BR",
  CH: "states.CH",
  CG: "states.CG",
  DH: "states.DH",
  DL: "states.DL",
  GA: "states.GA",
  GJ: "states.GJ",
  HR: "states.HR",
  HP: "states.HP",
  JK: "states.JK",
  JH: "states.JH",
  KA: "states.KA",
  KL: "states.KL",
  LA: "states.LA",
  LD: "states.LD",
  MP: "states.MP",
  MH: "states.MH",
  MN: "states.MN",
  ML: "states.ML",
  MZ: "states.MZ",
  NL: "states.NL",
  OD: "states.OD",
  PY: "states.PY",
  PB: "states.PB",
  RJ: "states.RJ",
  SK: "states.SK",
  TN: "states.TN",
  TS: "states.TS",
  TR: "states.TR",
  UP: "states.UP",
  UK: "states.UK",
  WB: "states.WB",
} as const satisfies Record<IndianState, string>;
