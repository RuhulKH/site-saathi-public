import type { DuesFilter } from "@site-saathi/api/modules/payments/rules";

/**
 * Message keys for the Dues page's filters (spec 0011, AC-14), under `dues`. Literal keys in typed maps, never a
 * template string, so a missing word fails `check-types` (spec 0002, AC-5).
 */
export const DUES_FILTER_KEYS = {
  overdue: "filters.overdue",
  next_7_days: "filters.next_7_days",
  dated: "filters.dated",
  awaiting_stage: "filters.awaiting_stage",
} as const satisfies Record<DuesFilter, string>;

/** What an empty filter says, under `dues`. */
export const DUES_EMPTY_KEYS = {
  overdue: { title: "empty.overdueTitle", description: "empty.overdueDescription" },
  next_7_days: { title: "empty.next_7_daysTitle", description: "empty.next_7_daysDescription" },
  dated: { title: "empty.datedTitle", description: "empty.datedDescription" },
  awaiting_stage: { title: "empty.awaiting_stageTitle", description: "empty.awaiting_stageDescription" },
} as const satisfies Record<DuesFilter, { title: string; description: string }>;
