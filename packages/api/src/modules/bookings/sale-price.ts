import { priceSnapshotSchema, type PriceLine } from "../prices/schema";

/** A booking's price as `bookings.list` returns it (spec 0010, AC-11). */
export type SalePrice = {
  /** Null for a booking from before #11, which kept only its total. */
  listPricePaise: bigint | null;
  discountPaise: bigint;
  totalPaise: bigint;
  /** The frozen breakup; empty for a booking from before #11. */
  lines: PriceLine[];
  /** Only for callers whose `booking.view` mode is `all`; null otherwise, and when there is no discount. */
  discountReason: string | null;
};

/**
 * What a caller sees of a booking's price, read only from its own columns and snapshot, never from a
 * current list (AC-11, AC-15). The discount reason is free text that may name a person, so it goes
 * only to callers who see every booking.
 */
export function salePriceOf(
  row: {
    listPricePaise: bigint | null;
    discountPaise: bigint;
    totalPaise: bigint;
    priceSnapshot: unknown;
    discountReason: string | null;
  },
  { showReason }: { showReason: boolean },
): SalePrice {
  return {
    listPricePaise: row.listPricePaise,
    discountPaise: row.discountPaise,
    totalPaise: row.totalPaise,
    lines: row.priceSnapshot === null ? [] : priceSnapshotSchema.parse(row.priceSnapshot).lines,
    discountReason: showReason ? row.discountReason : null,
  };
}
