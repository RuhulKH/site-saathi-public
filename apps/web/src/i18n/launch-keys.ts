import type {
  ClosedReason,
  KycBasic,
  LaunchStatus,
  PageState,
  PublishField,
  TimesRule,
} from "@site-saathi/api/modules/launches/rules";
import type { useTranslations } from "next-intl";

/**
 * Message keys for launches and registrations (spec 0018): typed maps of literal keys, never template strings, so a
 * missing word fails `check-types`.
 */
type LaunchKey = Parameters<ReturnType<typeof useTranslations<"launch">>>[0];

/** A launch's status in words (AC-1). */
export const LAUNCH_STATUS_KEYS = {
  draft: "status.draft",
  published: "status.published",
  closed: "status.closed",
  cancelled: "status.cancelled",
} as const satisfies Record<LaunchStatus, LaunchKey>;

/** Which time rule a save or publish broke (AC-2, AC-3). */
export const TIMES_RULE_KEYS = {
  start_in_past: "setup.rules.start_in_past",
  online_after_start: "setup.rules.online_after_start",
  deadline_too_early: "setup.rules.deadline_too_early",
  deadline_other_day: "setup.rules.deadline_other_day",
} as const satisfies Record<TimesRule, LaunchKey>;

/** A field publish needs, named in an `incomplete` answer (AC-2). */
export const PUBLISH_FIELD_KEYS = {
  startsAt: "setup.fields.startsAt",
  onlineClosesAt: "setup.fields.onlineClosesAt",
  cashDeadlineAt: "setup.fields.cashDeadlineAt",
  feePerSelectionPaise: "setup.fields.feePerSelectionPaise",
  officeMobile: "setup.fields.officeMobile",
} as const satisfies Record<PublishField, LaunchKey>;

/** Why a registration or fee call is closed (AC-8, AC-10, AC-12). */
export const CLOSED_REASON_KEYS = {
  not_published: "closed.not_published",
  online_closed: "closed.online_closed",
  started: "closed.started",
  selection_open: "closed.selection_open",
  cancelled: "closed.cancelled",
  ended: "closed.ended",
} as const satisfies Record<ClosedReason, LaunchKey>;

/** A KYC basic a buyer still lacks, in words (AC-12, AC-15). */
export const KYC_BASIC_KEYS = {
  address: "kycBasics.address",
  aadhaar: "kycBasics.aadhaar",
  consent: "kycBasics.consent",
} as const satisfies Record<KycBasic, LaunchKey>;

/** Where a buyer registered (AC-15). */
export const CHANNEL_KEYS = {
  online: "channel.online",
  counter: "channel.counter",
} as const satisfies Record<"online" | "counter", LaunchKey>;

/** The public page's state notice (AC-5, the page state table). */
export const PAGE_STATE_KEYS = {
  site_closed: "public.state.site_closed",
  sold_out: "public.state.sold_out",
  open: "public.state.open",
  office_only: "public.state.office_only",
  online_closed: "public.state.online_closed",
  under_way: "public.state.under_way",
  not_open: "public.state.not_open",
  cancelled: "public.state.cancelled",
  ended: "public.state.ended",
} as const satisfies Record<PageState, LaunchKey>;

/** What to do next in each state of the public page. */
export const PAGE_STATE_DETAIL_KEYS = {
  site_closed: "public.stateDetail.site_closed",
  sold_out: "public.stateDetail.sold_out",
  open: "public.stateDetail.open",
  office_only: "public.stateDetail.office_only",
  online_closed: "public.stateDetail.online_closed",
  under_way: "public.stateDetail.under_way",
  not_open: "public.stateDetail.not_open",
  cancelled: "public.stateDetail.cancelled",
  ended: "public.stateDetail.ended",
} as const satisfies Record<PageState, LaunchKey>;

/** Why an online registration was refused (AC-8), apart from a closed window. */
export const REGISTER_OUTCOME_KEYS = {
  self_registration_off: "registerForm.outcome.self_registration_off",
  site_not_open: "registerForm.outcome.site_not_open",
  mobile_in_use: "registerForm.outcome.mobile_in_use",
  team_member: "registerForm.outcome.team_member",
  rate_limited: "registerForm.outcome.rate_limited",
} as const satisfies Record<
  "self_registration_off" | "site_not_open" | "mobile_in_use" | "team_member" | "rate_limited",
  LaunchKey
>;
