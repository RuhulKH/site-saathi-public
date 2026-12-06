import type { Role } from "../../access/policy";
import type { BookingContext } from "../bookings/context";
import { BookingError } from "../bookings/errors";
import { HOLD_ACTIONS_PER_MINUTE } from "../bookings/rules";
import { requestsChangedEvent } from "../plots/set-aside";

/** The call's fields on the request's wide event: ids and outcome codes only, never names, mobiles, or notes. */
export type RequestLogFields = {
  action: string;
  outcome?: string;
  requestId?: string;
  plotId?: string;
  holdId?: string;
  decision?: "approve" | "reject";
  /** Approve: the other open requests on the plot it closed as `another_approved`. */
  closedOthers?: number;
};

export function logRequest(ctx: Pick<BookingContext, "log">, fields: RequestLogFields) {
  ctx.log?.set({ request: fields });
}

/**
 * Sending a request shares the hold actions' per minute limit and counter (spec 0014, AC-7): every send counts,
 * a refused one included, so a bot cannot alternate between claims and requests.
 */
export async function enforceRequestRateLimit(ctx: Pick<BookingContext, "access" | "live">) {
  const allowed = await ctx.live.countHoldAction(ctx.access.userId, HOLD_ACTIONS_PER_MINUTE);
  if (!allowed) throw new BookingError("rate_limited");
}

/** After commit: Requests, the nav count, and the plot panel refetch (AC-21). */
export async function publishRequestsChanged(ctx: Pick<BookingContext, "access" | "live">) {
  await ctx.live.publishAfterCommit(ctx.access.siteId, [requestsChangedEvent(ctx.access.siteId)]);
}

const STAFF_ROLES: readonly Role[] = ["builder_admin", "site_staff"];

/** Staff, brokers, and admins send a request for a buyer they name; a customer only for their own buyer row (AC-6). */
export function sendsForBuyer(access: Pick<BookingContext["access"], "roles" | "isSuperAdmin">): boolean {
  return access.isSuperAdmin || access.roles.some((role) => STAFF_ROLES.includes(role) || role === "broker");
}

/**
 * A request a broker sends credits them on the hold and the booking (AC-17): when they name a buyer and their roles
 * on the site include broker but neither builder admin nor site staff.
 */
export function brokerCreditOf(access: Pick<BookingContext["access"], "roles" | "userId">): string | null {
  const { roles } = access;
  return roles.includes("broker") && !roles.some((role) => STAFF_ROLES.includes(role)) ? access.userId : null;
}
