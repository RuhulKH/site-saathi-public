import { forbidden, withIds } from "../../access/errors";
import { userNames } from "../../access/users";
import type { BookingContext } from "../bookings/context";
import { liveWhere } from "./steps";

type ListContext = Pick<BookingContext, "db" | "access" | "resolver">;

/** One live allocation. `brokerName` is filled for builder admins and staff only; a broker gets their own rows. */
export type AllocationRow = {
  plotId: string;
  brokerId: string;
  brokerName: string | null;
  exclusive: boolean;
  expiresAt: Date | null;
};

/**
 * `allocations.list` (AC-7, AC-13): every live allocation on the site for builder admins and staff, with the broker's
 * name; a broker's own live rows only (the `broker_id` rule), never another broker's row or name. Land owners,
 * accountants, and customers are refused (`allocation.view`). Bounded by the site's plots and brokers, like the board's
 * own plot list, so not paginated. The rule carries no liveness, so the live condition is added here in both modes.
 */
export async function listAllocations(ctx: ListContext): Promise<{ allocations: AllocationRow[] }> {
  const rows = await ctx.db.brokerAllocation.findMany({
    where: liveWhere(new Date()),
    select: { plotId: true, brokerId: true, exclusive: true, expiresAt: true },
    orderBy: [{ plotId: "asc" }, { id: "asc" }],
  });
  const all = ctx.access.mode === "all";
  const names = all
    ? await userNames(
        ctx.resolver,
        rows.map((row) => row.brokerId),
      )
    : new Map<string, string>();
  return {
    allocations: rows.map((row) => ({ ...row, brokerName: all ? (names.get(row.brokerId) ?? null) : null })),
  };
}

/** A live broker member of the site, with their live plot count (booked plots included). */
export type AllocationBroker = { id: string; name: string | null; livePlots: number };

/**
 * `allocations.brokers` (AC-1, AC-13): the site's live broker members in name order, each with their live plot count,
 * for the Allocate dialog and the Broker filter. Builder admins and staff only: a broker's `own` grant is refused, so
 * no broker learns who the others are.
 */
export async function listBrokers(ctx: ListContext): Promise<{ brokers: AllocationBroker[] }> {
  const { access } = ctx;
  if (access.mode !== "all") {
    throw withIds(forbidden("no_permission"), {
      userId: access.userId,
      tenantId: access.tenantId,
      siteId: access.siteId,
      action: access.action,
    });
  }
  const [members, counts] = await Promise.all([
    ctx.db.siteMember.findMany({ where: { role: "broker" }, select: { userId: true } }),
    ctx.db.brokerAllocation.groupBy({ by: ["brokerId"], where: liveWhere(new Date()), _count: { _all: true } }),
  ]);
  const names = await userNames(
    ctx.resolver,
    members.map((member) => member.userId),
  );
  const live = new Map(counts.map((count) => [count.brokerId, count._count._all]));
  const brokers = [...new Set(members.map((member) => member.userId))].map((id) => ({
    id,
    name: names.get(id) ?? null,
    livePlots: live.get(id) ?? 0,
  }));
  return {
    brokers: brokers.toSorted((a, b) => (a.name ?? "").localeCompare(b.name ?? "") || a.id.localeCompare(b.id)),
  };
}
