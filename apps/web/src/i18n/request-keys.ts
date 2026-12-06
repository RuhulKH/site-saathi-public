import type { ReservedReason } from "@site-saathi/api/modules/plots/set-aside-rules";
import type { RequestCloseReason, RequestStatus } from "@site-saathi/api/modules/requests/rules";
import type { useTranslations } from "next-intl";

/**
 * Message keys for set aside plots and reserved plot requests (spec 0014): typed maps of literal keys, never
 * template strings, so a missing word fails `check-types`.
 */
type RequestsKey = Parameters<ReturnType<typeof useTranslations<"requests">>>[0];
type PlotsKey = Parameters<ReturnType<typeof useTranslations<"plots">>>[0];

/** A request's status in words (AC-9). */
export const REQUEST_STATUS_MESSAGE_KEYS = {
  open: "status.open",
  approved: "status.approved",
  rejected: "status.rejected",
  withdrawn: "status.withdrawn",
} as const satisfies Record<RequestStatus, RequestsKey>;

/** A request the system closed, in words (AC-12). */
export const CLOSE_REASON_MESSAGE_KEYS = {
  another_approved: "outcome.anotherApproved",
  plot_changed: "outcome.plotChanged",
} as const satisfies Record<RequestCloseReason, RequestsKey>;

/** Why a plot is Reserved (AC-1). */
export const RESERVED_REASON_MESSAGE_KEYS = {
  vip: "setAside.reasons.vip",
  future_price_hike: "setAside.reasons.futurePriceHike",
  legal: "setAside.reasons.legal",
  other: "setAside.reasons.other",
} as const satisfies Record<ReservedReason, PlotsKey>;
