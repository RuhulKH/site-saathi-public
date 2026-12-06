import { randomUUID } from "node:crypto";

import type { Session } from "@site-saathi/auth";
import { softDelete } from "@site-saathi/db";
import { createFixtureClient, createTestClient } from "@site-saathi/db/test/database";
import { allocateTestPayment, giveTestPlan, publishTestPriceList, testBookingPrice } from "@site-saathi/db/test/prices";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createAccessResolver } from "../access/resolver";
import { postgresAccessSource } from "../access/source";
import type { Context } from "../context";
import { router, siteProcedure } from "../index";
import { callerFor as callerWith, createAccessWorld, denied, sessionFor, type AccessWorld } from "../test/access-world";
import { memoryLive } from "../test/memory-live";
import { memoryJobs } from "../test/memory-jobs";
import type { HistoryEntityType } from "./entity-types";
import { recordAuditEvent } from "./events";
import { TEST_KYC_KEYS } from "../test/kyc-keys";
import { memoryFileStore } from "../test/memory-file-store";

// The app's client behind the resolver; the test's own setup goes through `fixtures`.
const app = createTestClient({ poolMax: 4 });
const fixtures = createFixtureClient({ poolMax: 4 });
const resolver = createAccessResolver({ db: app, source: postgresAccessSource(app) });
const callerFor = (userId: string | null) => callerWith(resolver, userId);

afterAll(async () => {
  await Promise.all([app.$disconnect(), fixtures.$disconnect()]);
});

/** Procedures standing in for #7's: each writes through ctx.db.$transaction, as every procedure must. */
const plotRouter = router({
  hold: siteProcedure("plot.hold")
    .input(z.object({ plotId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      ctx.db.$transaction((tx) => tx.plot.update({ where: { id: input.plotId }, data: { status: "held" } })),
    ),
  holdThenFail: siteProcedure("plot.hold")
    .input(z.object({ plotId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      ctx.db.$transaction(async (tx) => {
        await tx.plot.update({ where: { id: input.plotId }, data: { status: "held" } });
        throw new Error("the rest of the booking failed");
      }),
    ),
});

function plotCaller(userId: string, requestId = `request-${randomUUID()}`) {
  const ctx: Context = {
    session: sessionFor(userId) as unknown as Session,
    resolver,
    log: null,
    requestId,
    live: memoryLive().live,
    jobs: memoryJobs().jobs,
    kyc: TEST_KYC_KEYS,
    fileStore: memoryFileStore().store,
    forwardedFor: null,
    selfRegistration: false,
  };
  return plotRouter.createCaller(ctx);
}

let w: AccessWorld;
let plotId: string;
let priceListId: string;

beforeEach(async () => {
  w = await createAccessWorld(fixtures);
  priceListId = (await publishTestPriceList(fixtures, { tenantId: w.t1, siteId: w.siteA })).id;
  plotId = (
    await fixtures.plot.create({
      data: { tenantId: w.t1, siteId: w.siteA, number: "45", sortOrder: 45, areaSqft: 480 },
    })
  ).id;
});

const historyOf = (
  userId: string,
  entityId = plotId,
  extra: { cursor?: string; limit?: number; entityType?: HistoryEntityType } = {},
) => callerFor(userId).caller.audit.history({ siteId: w.siteA, entityType: "plot", entityId, ...extra });

/** A booking on a plot of site A, as #7 writes it, with its plan (spec 0011). */
async function bookingOn(customerId: string, onPlotId: string, number: string) {
  return fixtures.$transaction(async (tx) => {
    const booking = await tx.booking.create({
      data: {
        tenantId: w.t1,
        siteId: w.siteA,
        plotId: onPlotId,
        customerId,
        number,
        totalPaise: 100_000n,
        ...testBookingPrice(priceListId, 100_000n),
        bookedBy: w.staffA,
      },
    });
    await giveTestPlan(tx, { tenantId: w.t1, siteId: w.siteA, bookingId: booking.id, totalPaise: 100_000n });
    return booking;
  });
}

/** An incoming payment applied to its booking's rows in the same transaction (spec 0011). */
async function paid(data: ReturnType<typeof paymentData>) {
  return fixtures.$transaction(async (tx) => {
    const payment = await tx.payment.create({ data });
    await allocateTestPayment(tx, payment.id);
    return payment;
  });
}

/** An incoming booking amount on a booking; a receipt number of null with a reversal's fields makes a reversal. */
function paymentData(customerId: string, bookingId: string, receiptNumber: string | null) {
  return {
    tenantId: w.t1,
    siteId: w.siteA,
    customerId,
    bookingId,
    direction: "incoming" as const,
    purpose: "booking_amount" as const,
    amountPaise: 50_000n,
    receivedBy: "staff",
    receiptNumber,
    clientRef: randomUUID(),
  };
}

describe("a plot change, end to end (AC-2, AC-5, AC-9)", () => {
  it("records staff's update in the same transaction, with their name, action, request id, and both values", async () => {
    await plotCaller(w.staffA, "request-staff-hold").hold({ siteId: w.siteA, plotId });

    const history = await historyOf(w.admin1);
    expect(history.record).toEqual({ entityType: "plot", id: plotId, label: "45", deleted: false });
    const [latest, created] = history.entries;
    expect(latest).toMatchObject({
      kind: "row_change",
      entityType: "plot",
      entityId: plotId,
      op: "update",
      action: "plot.hold",
      outcome: "success",
      actor: { type: "user", id: w.staffA, name: "staffA", superAdmin: false },
      changes: [{ field: "status", before: "available", after: "held" }],
    });
    expect(created).toMatchObject({ op: "insert", actor: { type: "system", id: "test:fixtures", name: null } });
    expect(created?.changes).toContainEqual({ field: "number", before: null, after: "45" });

    const [stored] = await app.$queryRaw<{ request_id: string; updated_by: string }[]>`
      SELECT e.request_id, p.updated_by FROM audit_event e JOIN plot p ON p.id::text = e.entity_id
      WHERE e.entity_id = ${plotId} AND e.op = 'update'`;
    expect(stored).toEqual({ request_id: "request-staff-hold", updated_by: w.staffA });
  });

  it("writes no entry when the procedure's transaction rolls back", async () => {
    await expect(plotCaller(w.staffA).holdThenFail({ siteId: w.siteA, plotId })).rejects.toThrow(
      "the rest of the booking failed",
    );
    expect((await historyOf(w.admin1)).entries.map((entry) => entry.op)).toEqual(["insert"]);
    expect((await fixtures.plot.findUniqueOrThrow({ where: { id: plotId } })).status).toBe("available");
  });

  it("shows bookings on the plot in the plot's history, newest first", async () => {
    const customer = await fixtures.customer.create({ data: { tenantId: w.t1, name: "Asha", mobile: "9876543210" } });
    const booking = await bookingOn(customer.id, plotId, "B-1");

    const { entries } = await historyOf(w.admin1);
    expect(entries.map((entry) => [entry.entityType, entry.op])).toEqual([
      ["booking", "insert"],
      ["plot", "insert"],
    ]);
    expect(entries[0]?.entityId).toBe(booking.id);
    expect(entries[0]?.changes).toContainEqual({ field: "total_paise", before: null, after: 100_000 });
  });
});

describe("who may read a history (AC-9)", () => {
  it("lets builder admins and the super admin read, and refuses every other role with no_permission", async () => {
    await expect(historyOf(w.admin1)).resolves.toMatchObject({ record: { label: "45" } });
    await expect(historyOf(w.superAdmin)).resolves.toMatchObject({ record: { label: "45" } });
    for (const userId of [w.staffA, w.multi, w.owner, w.accountant]) {
      await denied(historyOf(userId), "FORBIDDEN", "no_permission");
    }
  });

  it("refuses another tenant's admin, and answers NOT_FOUND for an unknown record", async () => {
    await denied(historyOf(w.admin2), "FORBIDDEN", "no_role_on_site");
    await denied(historyOf(w.admin1, randomUUID()), "NOT_FOUND");
  });

  it("refuses a record of another site, even to its own builder admin", async () => {
    const elsewhere = await fixtures.plot.create({
      data: { tenantId: w.t1, siteId: w.siteB, number: "9", sortOrder: 9, areaSqft: 480 },
    });
    await denied(historyOf(w.admin1, elsewhere.id), "FORBIDDEN", "no_role_on_site");
  });

  it("refuses a customer of the site with no_permission", async () => {
    const buyer = (
      await fixtures.user.create({
        data: { id: randomUUID(), name: "buyer", email: `buyer-${randomUUID()}@example.test` },
      })
    ).id;
    await fixtures.siteMember.create({ data: { tenantId: w.t1, siteId: w.siteA, userId: buyer, role: "customer" } });

    await denied(historyOf(buyer), "FORBIDDEN", "no_permission");
  });
});

describe("a booking's and a payment's history (AC-9)", () => {
  let customerId: string;

  beforeEach(async () => {
    customerId = (await fixtures.customer.create({ data: { tenantId: w.t1, name: "Asha", mobile: "9876543210" } })).id;
  });

  it("shows a booking with its payments, and nothing of another booking", async () => {
    const booking = await bookingOn(customerId, plotId, "B-1");
    const otherPlot = await fixtures.plot.create({
      data: { tenantId: w.t1, siteId: w.siteA, number: "46", sortOrder: 46, areaSqft: 480 },
    });
    const other = await bookingOn(customerId, otherPlot.id, "B-2");
    const payment = await paid(paymentData(customerId, booking.id, "R-1"));
    await paid(paymentData(customerId, other.id, "R-2"));

    const history = await historyOf(w.admin1, booking.id, { entityType: "booking" });

    expect(history.record).toEqual({ entityType: "booking", id: booking.id, label: "B-1", deleted: false });
    expect(history.entries.map((entry) => [entry.entityType, entry.entityId, entry.op])).toEqual([
      ["payment", payment.id, "insert"],
      ["booking", booking.id, "insert"],
    ]);
  });

  it("shows a payment with its reversal and its reprint events, newest first, and not the booking's other payments", async () => {
    const booking = await bookingOn(customerId, plotId, "B-1");
    const payment = await paid(paymentData(customerId, booking.id, "R-1"));
    await paid(paymentData(customerId, booking.id, "R-2"));
    const reversal = await fixtures.payment.create({
      data: {
        ...paymentData(customerId, booking.id, null),
        direction: "outgoing",
        reversesPaymentId: payment.id,
        reversalReason: "typed the wrong amount",
      },
    });
    // What #7's payments.logReprint records for a duplicate receipt.
    await recordAuditEvent(app, {
      tenantId: w.t1,
      siteId: w.siteA,
      entityType: "payment",
      entityId: payment.id,
      action: "receipt.reprinted",
      outcome: "success",
      actor: { type: "user", id: w.staffA },
    });

    const history = await historyOf(w.admin1, payment.id, { entityType: "payment" });

    expect(history.record).toEqual({ entityType: "payment", id: payment.id, label: "R-1", deleted: false });
    expect(history.entries.map((entry) => [entry.kind, entry.entityId, entry.op ?? entry.action])).toEqual([
      ["event", payment.id, "receipt.reprinted"],
      ["row_change", reversal.id, "insert"],
      ["row_change", payment.id, "insert"],
    ]);
    expect(history.entries[0]).toMatchObject({ actor: { type: "user", id: w.staffA, name: "staffA" }, changes: [] });
  });

  it("answers NOT_FOUND for a booking id asked for as a payment", async () => {
    const booking = await bookingOn(customerId, plotId, "B-1");

    await denied(historyOf(w.admin1, booking.id, { entityType: "payment" }), "NOT_FOUND");
  });
});

describe("what audit.history accepts (AC-9)", () => {
  it.each<[string, Record<string, unknown>]>([
    ["a record type with no history", { entityType: "hold" }],
    ["an id that is not a uuid", { entityId: "45" }],
    ["a cursor that is not a seq", { cursor: "12a" }],
    ["a cursor longer than any seq", { cursor: "1".repeat(20) }],
    ["a cursor one past the largest seq Postgres can hold", { cursor: "9223372036854775808" }],
    ["a page of more than 100", { limit: 101 }],
    ["an empty page", { limit: 0 }],
  ])("refuses %s with BAD_REQUEST", async (_name, input) => {
    const call = callerFor(w.admin1).caller.audit.history({
      siteId: w.siteA,
      entityType: "plot",
      entityId: plotId,
      ...input,
    } as never);

    await denied(call, "BAD_REQUEST");
  });

  it("answers a 19 digit cursor past the largest seq Postgres can hold without a server error", async () => {
    const outcome = await historyOf(w.admin1, plotId, { cursor: "9".repeat(19) }).then(
      () => "answered",
      (error: { code?: string }) => error.code,
    );

    expect(outcome).not.toBe("INTERNAL_SERVER_ERROR");
  });

  it("answers the largest seq Postgres can hold as a cursor, from the newest entry down", async () => {
    const page = await historyOf(w.admin1, plotId, { cursor: "9223372036854775807" });

    expect(page.entries.length).toBeGreaterThan(0);
  });
});

describe("a removed plot (AC-10)", () => {
  it("still shows its history, marked deleted, with the removal as the latest entry", async () => {
    await softDelete(fixtures, "plot", plotId, { tenantId: w.t1, by: w.admin1 });
    const history = await historyOf(w.admin1);
    expect(history.record.deleted).toBe(true);
    expect(history.entries[0]?.changes.map((change) => change.field)).toEqual(["deleted_at", "deleted_by"]);
  });
});

describe("pages (AC-9)", () => {
  it("pages newest first by seq, with the last seq as the cursor", async () => {
    for (const status of ["held", "available", "held"] as const) {
      await fixtures.plot.update({ where: { id: plotId }, data: { status } });
    }
    const first = await historyOf(w.admin1, plotId, { limit: 3 });
    expect(first.entries).toHaveLength(3);
    expect(first.nextCursor).toBe(first.entries[2]?.seq);
    const second = await historyOf(w.admin1, plotId, { limit: 3, cursor: first.nextCursor! });
    expect(second.entries.map((entry) => entry.op)).toEqual(["insert"]);
    expect(second.nextCursor).toBeNull();
    const seqs = [...first.entries, ...second.entries].map((entry) => BigInt(entry.seq));
    expect(seqs).toEqual(seqs.toSorted((a, b) => (a > b ? -1 : 1)));
  });
});

describe("a site's history (spec 0013)", () => {
  const siteHistoryOf = (userId: string, entityId = w.siteA) =>
    callerFor(userId).caller.audit.history({ siteId: w.siteA, entityType: "site", entityId });

  /** Undo launch with its reason, then an approval and an owner, each through its own procedure (spec 0012). */
  async function siteChanges() {
    const admin = callerFor(w.admin1).caller;
    await fixtures.site.update({ where: { id: w.siteA }, data: { status: "launched" } });
    const moved = await admin.sites.changeStatus({
      siteId: w.siteA,
      move: "undo_launch",
      expectedStatus: "launched",
      note: "Wrong price list",
    });
    expect(moved).toMatchObject({ outcome: "changed" });
    const approvals = await admin.sites.setApprovals({
      siteId: w.siteA,
      expected: [],
      approvals: [
        { kind: "rera", label: null, number: "PR/GJ/1", issuedOn: null, expiresOn: null },
        { kind: "other", label: "Fire NOC", number: "F-1", issuedOn: null, expiresOn: null },
      ],
    });
    expect(approvals).toMatchObject({ outcome: "saved" });
    const owners = await admin.sites.setOwners({
      siteId: w.siteA,
      expected: [],
      owners: [{ userId: w.owner, sharePct: "100.00", canApproveReserved: true }],
    });
    expect(owners).toMatchObject({ outcome: "saved" });
  }

  it("shows the status move with its reason, and names each approval and owner (AC-1, AC-2)", async () => {
    await siteChanges();

    const history = await siteHistoryOf(w.admin1);
    expect(history.record).toEqual({ entityType: "site", id: w.siteA, label: "Site A", deleted: false });
    const byType = (type: string) => history.entries.filter((entry) => entry.entityType === type);
    expect(byType("site_owner")).toEqual([
      expect.objectContaining({
        op: "insert",
        action: "site.set_owners",
        subject: { type: "owner", name: "owner" },
        changes: expect.arrayContaining([{ field: "share_pct", before: null, after: 100 }]),
      }),
    ]);
    expect(byType("site_approval").map((entry) => entry.subject)).toEqual(
      expect.arrayContaining([
        { type: "approval", kind: "rera", label: null },
        { type: "approval", kind: "other", label: "Fire NOC" },
      ]),
    );
    expect(byType("site")).toContainEqual(
      expect.objectContaining({
        op: "update",
        action: "site.change_status",
        reason: "Wrong price list",
        actor: expect.objectContaining({ id: w.admin1, name: "admin1" }),
        subject: null,
        changes: expect.arrayContaining([{ field: "status", before: "launched", after: "pre_launch" }]),
      }),
    );
  });

  it("names a removed approval, and its removal is the latest entry (AC-2)", async () => {
    await siteChanges();
    const admin = callerFor(w.admin1).caller;
    const { approvals } = await admin.sites.profile({ siteId: w.siteA });
    const expected = approvals.map(({ id, kind, label, number, issuedOn, expiresOn }) => ({
      id,
      kind,
      label,
      number,
      issuedOn,
      expiresOn,
    }));
    const kept = expected.filter((row) => row.kind === "rera");
    await admin.sites.setApprovals({ siteId: w.siteA, expected, approvals: kept });

    const [latest] = (await siteHistoryOf(w.admin1)).entries;
    expect(latest).toMatchObject({
      entityType: "site_approval",
      op: "update",
      subject: { type: "approval", kind: "other", label: "Fire NOC" },
    });
    expect(latest?.changes.map((change) => change.field)).toContain("deleted_at");
  });

  it("leaves out refused calls and super admin access filed under the site, but keeps its views (AC-3)", async () => {
    await denied(siteHistoryOf(w.staffA), "FORBIDDEN", "no_permission");
    await siteHistoryOf(w.superAdmin);
    const filed = await fixtures.auditEvent.findMany({
      where: { entityType: "site", entityId: w.siteA, kind: "event" },
      select: { action: true, outcome: true, actorSuperAdmin: true },
    });
    // Both kinds are in the trail: a refusal, and the super admin's access beside their view.
    expect(filed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ outcome: "denied" }),
        expect.objectContaining({ action: "audit.view", actorSuperAdmin: true }),
      ]),
    );

    const events = (await siteHistoryOf(w.admin1)).entries.filter((entry) => entry.kind === "event");
    expect(events).toEqual([
      expect.objectContaining({ action: "audit.viewed", actor: expect.objectContaining({ id: w.superAdmin }) }),
    ]);
  });

  it("refuses other roles, another site, and an unknown id (AC-4)", async () => {
    for (const userId of [w.staffA, w.multi, w.owner, w.accountant]) {
      await denied(siteHistoryOf(userId), "FORBIDDEN", "no_permission");
    }
    await denied(siteHistoryOf(w.admin1, w.siteB), "FORBIDDEN", "no_role_on_site");
    await denied(siteHistoryOf(w.admin1, randomUUID()), "NOT_FOUND");
  });
});
