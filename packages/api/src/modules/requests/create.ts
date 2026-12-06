import type { PlotStatus, SiteStatus, Transaction } from "@site-saathi/db";

import { customerOfCaller } from "../../access/customers";
import { findInScopeOrThrow } from "../../access/find";
import { findOrCreateCustomer } from "../../lib/customers";
import type { BookingContext } from "../bookings/context";
import { BookingError } from "../bookings/errors";
import { OPEN_SITE_STATUSES } from "../bookings/rules";
import { lockCustomer, lockSite } from "../bookings/steps";
import { commitOnlySuccess } from "../bookings/transaction";
import { isRequestable } from "../plots/set-aside-rules";
import { brokerCreditOf, enforceRequestRateLimit, logRequest, publishRequestsChanged, sendsForBuyer } from "./context";
import { MAX_OPEN_REQUESTS_PER_BUYER } from "./rules";
import type { CreateRequestInput } from "./schema";

/** `requests.create`: the request is open, or why not, in the order the checks run (AC-6, AC-7). */
export type CreateRequestResult =
  | { outcome: "sent"; request: { id: string; plotNumber: string } }
  | { outcome: "site_not_open" }
  | { outcome: "not_set_aside"; plotNumber: string }
  | { outcome: "already_requested"; requestId: string }
  | { outcome: "request_limit"; plotNumbers: string[] };

type Scope = BookingContext["access"];

/** The buyer's open reserved plot requests on the site, oldest first, each with its plot number. Read under the customer lock. */
function openRequestsOf(tx: Transaction, scope: Scope, customerId: string) {
  return tx.$queryRaw<{ id: string; plotId: string; plotNumber: string }[]>`
    SELECT r.id, r.plot_id AS "plotId", p.number AS "plotNumber"
    FROM request r JOIN plot p ON p.id = r.plot_id
    WHERE r.tenant_id = ${scope.tenantId}::uuid AND r.site_id = ${scope.siteId}::uuid
      AND r.customer_id = ${customerId}::uuid AND r.status = 'open' AND r.type = 'reserved_plot_booking'
    ORDER BY r.created_at, r.id`;
}

/**
 * A unique violation on `request_open_plot_buyer_key`: the backstop behind the customer lock, answered as
 * `already_requested`. It reads the Prisma driver adapter's error shape, like `isClientRefRace`.
 */
function isOpenRequestRace(error: unknown): boolean {
  const cause = (
    error as { meta?: { driverAdapterError?: { cause?: { originalCode?: string; constraint?: { index?: string } } } } }
  )?.meta?.driverAdapterError?.cause;
  return cause?.originalCode === "23505" && cause.constraint?.index === "request_open_plot_buyer_key";
}

/**
 * `requests.create` (AC-6, AC-7): a customer requests a Reserved or Owner share plot for their own buyer row; staff
 * and brokers for a buyer they name by mobile, found or created as at Walk in. The request is routed when sent: an
 * Owner share plot's request goes to that plot's owner (AC-8). The plot is read FOR SHARE, so a set aside change
 * either waits for this request and closes it, or this send waits and is refused (AC-20). Only `sent` commits.
 */
export async function createRequest(ctx: BookingContext, input: CreateRequestInput): Promise<CreateRequestResult> {
  const { access } = ctx;
  const by = access.userId;
  await enforceRequestRateLimit(ctx);
  const forBuyer = sendsForBuyer(access);
  if (forBuyer && !input.buyer) throw new BookingError("buyer_required");
  if (!forBuyer && input.buyer) throw new BookingError("buyer_not_allowed");

  // A removed plot answers not_set_aside, not NOT_FOUND.
  const plot = await findInScopeOrThrow(ctx, "plot", input.plotId, { includeDeleted: true });
  let ownCustomerId: string | null = null;
  if (!input.buyer) {
    const customer = await customerOfCaller(ctx.resolver, access);
    if (!customer) throw new BookingError("no_customer_profile");
    ownCustomerId = customer.id;
  }
  const brokerId = input.buyer ? brokerCreditOf(access) : null;

  const send = () =>
    commitOnlySuccess<CreateRequestResult>(ctx.db, async (tx, rollback) => {
      const site = await lockSite(tx, access, { gate: false });
      if (!(OPEN_SITE_STATUSES as readonly SiteStatus[]).includes(site.status))
        return rollback({ outcome: "site_not_open" });

      let customerId: string;
      if (input.buyer) {
        // Locks the buyer row (lock order: site, customer, plot).
        const { customer } = await findOrCreateCustomer(tx, {
          tenantId: access.tenantId,
          mobile: input.buyer.mobile,
          name: input.buyer.name,
          by,
        });
        customerId = customer.id;
      } else if (ownCustomerId) {
        customerId = ownCustomerId;
        // Soft deleted since the read above.
        if (!(await lockCustomer(tx, access, customerId))) throw new BookingError("no_customer_profile");
      } else {
        throw new Error("requests.create: neither a named buyer nor the caller's own buyer row");
      }

      const [current] = await tx.$queryRaw<{ status: PlotStatus; siteOwnerId: string | null }[]>`
        SELECT status, site_owner_id AS "siteOwnerId" FROM plot
        WHERE id = ${plot.id}::uuid AND site_id = ${access.siteId}::uuid AND tenant_id = ${access.tenantId}::uuid
          AND deleted_at IS NULL
        FOR SHARE`;
      if (!current || !isRequestable(current.status))
        return rollback({ outcome: "not_set_aside", plotNumber: plot.number });

      const open = await openRequestsOf(tx, access, customerId);
      const same = open.find((request) => request.plotId === plot.id);
      if (same) return rollback({ outcome: "already_requested", requestId: same.id });
      if (open.length >= MAX_OPEN_REQUESTS_PER_BUYER)
        return rollback({ outcome: "request_limit", plotNumbers: open.map((request) => request.plotNumber) });

      const route = current.status === "owner_share" ? current.siteOwnerId : null;
      const [request] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO request (tenant_id, site_id, type, plot_id, customer_id, site_owner_id, broker_id, note, requested_by)
        VALUES (${access.tenantId}::uuid, ${access.siteId}::uuid, 'reserved_plot_booking', ${plot.id}::uuid,
          ${customerId}::uuid, ${route}::uuid, ${brokerId}, ${input.note ?? null}, ${by})
        RETURNING id`;
      if (!request) throw new Error("requests.create: the insert returned no row");
      return { result: { outcome: "sent", request: { id: request.id, plotNumber: plot.number } }, changed: [] };
    });

  let result: CreateRequestResult;
  try {
    ({ result } = await send());
  } catch (error) {
    if (!isOpenRequestRace(error)) throw error;
    // The first request committed between the checks and the insert: answer with it.
    ({ result } = await send());
  }

  if (result.outcome === "sent") await publishRequestsChanged(ctx);
  logRequest(ctx, {
    action: "requests.create",
    outcome: result.outcome,
    plotId: plot.id,
    requestId: result.outcome === "sent" ? result.request.id : undefined,
  });
  return result;
}
