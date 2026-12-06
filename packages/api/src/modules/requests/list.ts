import type { PlotStatus } from "@site-saathi/db";

import { modeFor, type Role } from "../../access/policy";
import { userNames } from "../../access/users";
import type { BookingContext } from "../bookings/context";
import type { ReservedReason } from "../plots/set-aside-rules";
import { canDecide, type RequestCloseReason, type RequestStatus } from "./rules";
import type { ListRequestsInput } from "./schema";

/** A person on a request, by display name (null when the account is gone). */
type Person = { id: string; name: string | null };

/** One request as the caller may see it (AC-9). Fields a role may not see are left out, never sent empty. */
export type RequestRow = {
  id: string;
  status: RequestStatus;
  createdAt: Date;
  plot: { id: string; number: string; status: PlotStatus };
  /** The plot's set aside reason: only for `plot.view_set_aside`. */
  reason?: ReservedReason | null;
  buyer: { id: string; name: string; mobile: string };
  /** Who sent it, or "buyer" when the buyer sent it themselves: only for builder admins, staff, and land owners. */
  sentBy?: Person | "buyer";
  /** Who decided it (null on a system close or while open): only for builder admins, staff, and land owners. */
  decidedBy?: Person | null;
  note: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
  closeReason: RequestCloseReason | null;
  /** The caller may approve or reject it now (AC-8, AC-14). */
  canDecide: boolean;
  /**
   * For those who may decide it: the buyer's other open requests on the site (plot numbers) and the plot they hold
   * here, if any, so the decider can choose (AC-9).
   */
  buyerActivity?: { openRequestPlots: string[]; heldPlotNumber: string | null };
};

const DECIDED_STATUSES: readonly RequestStatus[] = ["approved", "rejected", "withdrawn"];

/** Roles that see who sent and who decided a request (AC-9); customers and brokers never receive those names. */
const SEES_PEOPLE: readonly Role[] = ["builder_admin", "site_staff", "land_owner"];

/**
 * `requests.list` (AC-9): a page of the site's requests through the scoped client, so each role gets only the rows
 * `request.view` allows (a broker, those they sent; a customer, those for their own buyer row). Open is oldest first
 * by `created_at`, Decided newest first by `decided_at`, each with `id` to break ties.
 */
export async function listRequests(
  ctx: BookingContext,
  input: ListRequestsInput,
): Promise<{ requests: RequestRow[]; nextCursor: { at: Date; id: string } | null }> {
  const { access } = ctx;
  const open = input.view === "open";
  const { cursor } = input;

  const rows = await ctx.db.request.findMany({
    where: {
      type: "reserved_plot_booking",
      status: open ? "open" : { in: [...DECIDED_STATUSES] },
      ...(input.plotId ? { plotId: input.plotId } : {}),
      ...(input.sentByMe ? { requestedBy: access.userId } : {}),
      AND: [
        ...(cursor && open
          ? [{ OR: [{ createdAt: { gt: cursor.at } }, { createdAt: cursor.at, id: { gt: cursor.id } }] }]
          : []),
        ...(cursor && !open
          ? [{ OR: [{ decidedAt: { lt: cursor.at } }, { decidedAt: cursor.at, id: { lt: cursor.id } }] }]
          : []),
      ],
    },
    select: {
      id: true,
      status: true,
      createdAt: true,
      requestedBy: true,
      decidedBy: true,
      decidedAt: true,
      note: true,
      decisionNote: true,
      closeReason: true,
      siteOwnerId: true,
      plot: { select: { id: true, number: true, status: true, reservedReason: true } },
      customer: { select: { id: true, name: true, mobile: true, userId: true } },
    },
    orderBy: open ? [{ createdAt: "asc" }, { id: "asc" }] : [{ decidedAt: "desc" }, { id: "desc" }],
    take: input.limit + 1,
  });
  const page = rows.slice(0, input.limit);

  const isAdmin = access.isSuperAdmin || access.roles.includes("builder_admin");
  const seesPeople = access.isSuperAdmin || access.roles.some((role) => SEES_PEOPLE.includes(role));
  const seesReason = access.isSuperAdmin || modeFor(access.roles, "plot.view_set_aside").mode === "all";
  const names = seesPeople
    ? await userNames(
        ctx.resolver,
        page.flatMap((row) => [row.requestedBy, ...(row.decidedBy ? [row.decidedBy] : [])]),
      )
    : new Map<string, string>();
  const person = (id: string): Person => ({ id, name: names.get(id) ?? null });

  // A land owner decides with their live owner row on the site, while its switch is on (AC-8).
  const approving = access.roles.includes("land_owner")
    ? await ctx.db.siteOwner.findFirst({
        where: { userId: access.userId, canApproveReserved: true },
        select: { id: true },
      })
    : null;
  const decidable = new Set(
    page
      .filter(
        (row) =>
          row.status === "open" &&
          canDecide({
            userId: access.userId,
            isAdmin,
            approvingOwnerId: approving?.id ?? null,
            request: {
              requestedBy: row.requestedBy,
              buyerUserId: row.customer?.userId ?? null,
              siteOwnerId: row.siteOwnerId,
            },
          }),
      )
      .map((row) => row.id),
  );
  const activity = await buyerActivityOf(
    ctx,
    page.flatMap((row) => (decidable.has(row.id) && row.customer ? [row.customer.id] : [])),
  );

  const requests = page.map((row): RequestRow => {
    const { plot, customer } = row;
    if (!plot || !customer) throw new Error("requests.list: a reserved plot request without its plot or buyer");
    const buyerActivity = decidable.has(row.id) ? activity.get(customer.id) : undefined;
    return {
      id: row.id,
      status: row.status,
      createdAt: row.createdAt,
      plot: { id: plot.id, number: plot.number, status: plot.status },
      ...(seesReason ? { reason: plot.reservedReason } : {}),
      buyer: { id: customer.id, name: customer.name, mobile: customer.mobile },
      ...(seesPeople
        ? {
            sentBy: row.requestedBy === customer.userId ? ("buyer" as const) : person(row.requestedBy),
            decidedBy: row.decidedBy ? person(row.decidedBy) : null,
          }
        : {}),
      note: row.note,
      decidedAt: row.decidedAt,
      decisionNote: row.decisionNote,
      closeReason: row.closeReason,
      canDecide: decidable.has(row.id),
      ...(buyerActivity
        ? {
            buyerActivity: {
              openRequestPlots: buyerActivity.openRequestPlots.filter((number) => number !== plot.number),
              heldPlotNumber: buyerActivity.heldPlotNumber,
            },
          }
        : {}),
    };
  });

  const last = page.at(-1);
  const lastAt = last ? (open ? last.createdAt : last.decidedAt) : null;
  return {
    requests,
    nextCursor: rows.length > input.limit && last && lastAt ? { at: lastAt, id: last.id } : null,
  };
}

type BuyerActivity = { openRequestPlots: string[]; heldPlotNumber: string | null };

/** Each buyer's open requests on the site (plot numbers, oldest first) and the plot they hold, if any (AC-9). */
async function buyerActivityOf(
  ctx: Pick<BookingContext, "db">,
  customerIds: readonly string[],
): Promise<Map<string, BuyerActivity>> {
  const ids = [...new Set(customerIds)];
  if (ids.length === 0) return new Map();
  const [open, holds] = await Promise.all([
    ctx.db.request.findMany({
      where: { customerId: { in: ids }, status: "open", type: "reserved_plot_booking" },
      select: { customerId: true, plot: { select: { number: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    ctx.db.hold.findMany({
      where: { customerId: { in: ids }, status: "active" },
      select: { customerId: true, plot: { select: { number: true } } },
    }),
  ]);
  const activity = new Map<string, BuyerActivity>(
    ids.map((id) => [id, { openRequestPlots: [], heldPlotNumber: null }]),
  );
  for (const request of open) {
    if (request.customerId && request.plot)
      activity.get(request.customerId)?.openRequestPlots.push(request.plot.number);
  }
  for (const hold of holds) {
    const entry = activity.get(hold.customerId);
    if (entry) entry.heldPlotNumber = hold.plot.number;
  }
  return activity;
}

/**
 * `requests.decidableCount` (AC-9): the open requests the caller may decide, for the nav badge. Read through the scoped
 * client under `reserved_booking.decide`, so the `owner_grant` rule narrows it for land owners, less the caller's own
 * requests (AC-14).
 */
export async function decidableCount(ctx: Pick<BookingContext, "db" | "access">): Promise<{ open: number }> {
  const { userId } = ctx.access;
  const open = await ctx.db.request.count({
    where: {
      type: "reserved_plot_booking",
      status: "open",
      NOT: { requestedBy: userId },
      // A walk in buyer has no login, and `NOT (user_id = caller)` is NULL for them in SQL, so name both cases.
      customer: { is: { OR: [{ userId: null }, { userId: { not: userId } }] } },
    },
  });
  return { open };
}
