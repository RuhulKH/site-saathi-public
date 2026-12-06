import {
  Prisma,
  type BookingCoApplicant,
  type BookingNominee,
  type Customer,
  type PaymentPlan,
  type Plot,
  type Site,
  type SiteApproval,
  type SiteMember,
  type SiteMilestone,
  type SiteOwner,
  type TenantMember,
} from "../prisma/generated/client";
import type { Database, Transaction } from "./index";

type SoftDeleteRows = {
  site: Site;
  plot: Plot;
  customer: Customer;
  tenantMember: TenantMember;
  siteMember: SiteMember;
  paymentPlan: PaymentPlan;
  siteMilestone: SiteMilestone;
  siteApproval: SiteApproval;
  siteOwner: SiteOwner;
  bookingCoApplicant: BookingCoApplicant;
  bookingNominee: BookingNominee;
};

export type SoftDeleteModel = keyof SoftDeleteRows;

const TABLES: Record<SoftDeleteModel, string> = {
  site: "site",
  plot: "plot",
  customer: "customer",
  tenantMember: "tenant_member",
  siteMember: "site_member",
  paymentPlan: "payment_plan",
  siteMilestone: "site_milestone",
  siteApproval: "site_approval",
  siteOwner: "site_owner",
  bookingCoApplicant: "booking_co_applicant",
  bookingNominee: "booking_nominee",
};

/** Columns a soft delete also sets: an archived plan is never the default, and archiving is a new version (spec 0011, AC-1). */
const ALSO_SET: Partial<Record<SoftDeleteModel, string>> = {
  paymentPlan: "is_default = false, version = version + 1, ",
};

/** Booking states that hold a plot (the live booking index uses the same list). */
const LIVE_BOOKING_STATUSES = ["pending_approval", "active", "completed"] as const;

export class NotFoundError extends Error {
  constructor(
    readonly model: SoftDeleteModel,
    readonly id: string,
  ) {
    super(`No ${model} ${id} in this tenant, or it is already deleted.`);
    this.name = "NotFoundError";
  }
}

/** Soft delete refused while something still depends on the row. `blockers` names each one. */
export class LiveChildrenError extends Error {
  constructor(
    readonly model: SoftDeleteModel,
    readonly id: string,
    readonly blockers: readonly string[],
  ) {
    super(`Cannot delete ${model} ${id}: ${blockers.join("; ")}.`);
    this.name = "LiveChildrenError";
  }
}

async function findBlockers(
  tx: Transaction,
  model: SoftDeleteModel,
  tenantId: string,
  id: string,
  locked: { status: string | null },
): Promise<string[]> {
  const blockers: string[] = [];
  switch (model) {
    case "site": {
      if (await tx.plot.findFirst({ where: { tenantId, siteId: id }, select: { id: true } })) {
        blockers.push("it still has plots");
      }
      const booking = await tx.booking.findFirst({
        where: { tenantId, siteId: id, status: { notIn: ["cancelled", "transferred"] } },
        select: { id: true },
      });
      if (booking) blockers.push("it has bookings that are not cancelled or transferred");
      break;
    }
    case "plot": {
      if (locked.status !== "available") blockers.push(`its status is ${locked.status}`);
      const booking = await tx.booking.findFirst({
        where: { tenantId, plotId: id, status: { in: [...LIVE_BOOKING_STATUSES] } },
        select: { id: true },
      });
      if (booking) blockers.push("it has a live booking");
      break;
    }
    case "customer": {
      const booking = await tx.booking.findFirst({
        where: { tenantId, customerId: id, status: { in: [...LIVE_BOOKING_STATUSES] } },
        select: { id: true },
      });
      if (booking) blockers.push("they have a live booking");
      // Spec 0005: a held plot waits on its buyer at the counter.
      const hold = await tx.hold.findFirst({
        where: { tenantId, customerId: id, status: "active" },
        select: { id: true },
      });
      if (hold) blockers.push("they have an active hold");
      // Spec 0014: an open request waits on its buyer.
      const request = await tx.request.findFirst({
        where: { tenantId, customerId: id, status: "open" },
        select: { id: true },
      });
      if (request) blockers.push("they have an open request");
      // Spec 0016: a Refund due token (its hold ended, and it was neither applied nor refunded) waits on its buyer. An
      // active hold, past its deadline or not, already blocks above.
      const due = await tx.payment.findFirst({
        where: {
          tenantId,
          customerId: id,
          purpose: "token",
          holdId: { not: null },
          refunds: { none: {} },
          allocations: { none: {} },
          hold: { is: { status: { not: "active" } } },
        },
        select: { id: true },
      });
      if (due) blockers.push("they have a token to refund");
      // Spec 0018, AC-17: a live registration fee (nothing reverses it) that was neither applied nor refunded waits on
      // #24's settlement.
      const fee = await tx.payment.findFirst({
        where: {
          tenantId,
          customerId: id,
          purpose: "registration_fee",
          reversedBy: { none: {} },
          refunds: { none: {} },
          allocations: { none: {} },
        },
        select: { id: true },
      });
      if (fee) blockers.push("they have a registration fee to settle");
      break;
    }
    case "siteMilestone": {
      // Spec 0011, AC-2: a stage stays while a live plan's rows name it or a live installment waits for it.
      const [plan] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM payment_plan
        WHERE tenant_id = ${tenantId}::uuid AND deleted_at IS NULL
          AND rules -> 'rows' @> ${JSON.stringify([{ due: { milestoneId: id } }])}::jsonb
        LIMIT 1`;
      if (plan) blockers.push("a live payment plan uses it");
      const installment = await tx.installment.findFirst({
        where: { tenantId, milestoneId: id, status: { not: "superseded" } },
        select: { id: true },
      });
      if (installment) blockers.push("a live installment waits for it");
      break;
    }
    // Bookings keep a frozen copy of their plan (spec 0011), so nothing blocks archiving one. Approvals and
    // owners are removed as part of their list save; the owner shares total is checked at commit (spec 0012).
    // Spec 0017: a removed co applicant keeps their KYC record for #42; nominees go as part of their list save, and
    // booking_nominee_totals checks the result at commit.
    case "paymentPlan":
    case "siteApproval":
    case "siteOwner":
    case "bookingCoApplicant":
    case "bookingNominee":
    case "tenantMember":
    case "siteMember":
      // Membership removal is allowed here; the tenant_member_keep_last_builder_admin trigger
      // (spec 0004) refuses removing a tenant's last active builder admin.
      break;
  }
  return blockers;
}

/**
 * Soft deletes one master data row (spec 0003), in one transaction: locks the row, checks the
 * live children rules, then stamps deleted_at with Postgres now(). The caller checks the role (#4).
 */
export async function softDelete<M extends SoftDeleteModel>(
  db: Database | Transaction,
  model: M,
  id: string,
  { tenantId, by }: { tenantId: string; by: string },
): Promise<SoftDeleteRows[M]> {
  const table = Prisma.raw(`"${TABLES[model]}"`);
  const statusColumn = Prisma.raw(model === "plot" ? "status::text" : "NULL::text");

  const run = async (tx: Transaction) => {
    const [locked] = await tx.$queryRaw<{ status: string | null }[]>`
      SELECT ${statusColumn} AS status FROM ${table}
      WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND deleted_at IS NULL
      FOR UPDATE`;
    if (!locked) throw new NotFoundError(model, id);

    const blockers = await findBlockers(tx, model, tenantId, id, locked);
    if (blockers.length > 0) throw new LiveChildrenError(model, id, blockers);

    await tx.$executeRaw`
      UPDATE ${table}
      SET ${Prisma.raw(ALSO_SET[model] ?? "")}deleted_at = now(), deleted_by = ${by}, updated_at = now(), updated_by = ${by}
      WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid`;

    // Naming deletedAt in the filter lets the read see the row the extension would otherwise hide.
    const delegate = tx[model] as unknown as {
      findFirstOrThrow(args: { where: Record<string, unknown> }): Promise<SoftDeleteRows[M]>;
    };
    return delegate.findFirstOrThrow({ where: { tenantId, id, deletedAt: { not: null } } });
  };

  return "$transaction" in db ? db.$transaction(run) : run(db);
}
