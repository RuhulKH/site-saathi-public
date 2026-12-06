import type { AppRouter } from "@site-saathi/api/routers/index";
import type { inferRouterOutputs } from "@trpc/server";

type Outputs = inferRouterOutputs<AppRouter>;
type HoldRow = Outputs["holds"]["listActive"]["holds"][number];
type BookingRow = Outputs["bookings"]["list"]["bookings"][number];

/** One line of the dashboard's list: an active hold or a booking, with the time it sorts by. */
export type ActivityRow =
  | { kind: "hold"; id: string; at: Date; hold: HoldRow }
  | { kind: "booking"; id: string; at: Date; booking: BookingRow };

export const holdActivity = (hold: HoldRow): ActivityRow => ({
  kind: "hold",
  id: `hold:${hold.id}`,
  at: hold.createdAt,
  hold,
});

export const bookingActivity = (booking: BookingRow): ActivityRow => ({
  kind: "booking",
  id: `booking:${booking.id}`,
  at: booking.bookedAt,
  booking,
});

/** The loaded rows of one list, newest first, and whether it has more pages. */
export type LoadedList = { rows: readonly ActivityRow[]; hasMore: boolean };

/**
 * The lists merged newest first (spec 0005, "Dashboard"). Only lists that still have more pages
 * set a cutoff: the newest of their oldest loaded rows. A merged row older than it waits, because
 * an unloaded row of that list could belong before it; so the order is never wrong, and nothing is
 * hidden once every list is fully loaded.
 */
export function mergeActivity(lists: readonly LoadedList[]): ActivityRow[] {
  const cutoffs = lists.flatMap((list) => {
    const oldest = list.rows.at(-1);
    return list.hasMore && oldest ? [oldest.at.getTime()] : [];
  });
  const cutoff = cutoffs.length > 0 ? Math.max(...cutoffs) : Number.NEGATIVE_INFINITY;
  return lists
    .flatMap((list) => list.rows)
    .filter((row) => row.at.getTime() >= cutoff)
    .toSorted((a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}
