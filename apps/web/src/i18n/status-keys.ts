import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";

/**
 * The message key for each plot status word. Every status label goes through this typed map of
 * literal keys, never a template string, so a missing word fails `check-types` (spec 0002, AC-5).
 */
export const STATUS_MESSAGE_KEYS = {
  available: "status.available",
  held: "status.held",
  booked: "status.booked",
  reserved: "status.reserved",
  owner_share: "status.ownerShare",
  not_for_sale: "status.notForSale",
  blocked: "status.blocked",
} as const satisfies Record<PlotStatus, string>;
