import { createFixtureClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createBookingWorld, type BookingWorld } from "../../test/booking-world";

// Spec 0014: the database itself refuses a set aside plot, hold, or request in a shape no service writes, so a
// future path that forgets a rule fails loudly (the invariants behind AC-2, AC-10, AC-12, and AC-16).
const fixtures = createFixtureClient({ poolMax: 4 });

afterAll(async () => {
  await fixtures.$disconnect();
});

let w: BookingWorld;
let ownerRow: string;

beforeEach(async () => {
  w = await createBookingWorld(fixtures);
  ownerRow = (
    await fixtures.siteOwner.create({
      data: { tenantId: w.t1, siteId: w.siteA, userId: w.owner, sharePct: 100, canApproveReserved: true },
    })
  ).id;
});

/** The constraint a refused statement names, read from the driver adapter's error (never `String(error)`). */
async function refusedBy(statement: Promise<unknown>): Promise<string | undefined> {
  const error = await statement.then(
    () => null,
    (cause: unknown) => cause,
  );
  const cause = (
    error as {
      meta?: { driverAdapterError?: { cause?: { originalMessage?: string; constraint?: { index?: string } } } };
    } | null
  )?.meta?.driverAdapterError?.cause;
  return cause?.constraint?.index ?? /constraint "([^"]+)"/.exec(cause?.originalMessage ?? "")?.[1];
}

const plotId = () => w.plots[0]!.id;
const setPlot = (sets: string) => fixtures.$executeRawUnsafe(`UPDATE plot SET ${sets} WHERE id = $1::uuid`, plotId());

describe("plot_set_aside_fields", () => {
  it("refuses an Available plot that keeps a note, a reason, or an owner", async () => {
    expect(await refusedBy(setPlot("reserved_note = 'left over'"))).toBe("plot_set_aside_fields");
    expect(await refusedBy(setPlot("reserved_reason = 'vip'"))).toBe("plot_set_aside_fields");
    expect(await refusedBy(setPlot(`site_owner_id = '${ownerRow}'`))).toBe("plot_set_aside_fields");
  });

  it("refuses an Owner share plot with no owner or with a reason, and a Reserved plot with an owner", async () => {
    expect(await refusedBy(setPlot("status = 'owner_share'"))).toBe("plot_set_aside_fields");
    expect(
      await refusedBy(setPlot(`status = 'owner_share', site_owner_id = '${ownerRow}', reserved_reason = 'vip'`)),
    ).toBe("plot_set_aside_fields");
    expect(
      await refusedBy(setPlot(`status = 'reserved', reserved_reason = 'vip', site_owner_id = '${ownerRow}'`)),
    ).toBe("plot_set_aside_fields");
  });

  it("lets a Held or Booked plot keep what it had, so a release can restore it", async () => {
    await setPlot(`status = 'owner_share', site_owner_id = '${ownerRow}', reserved_note = 'family'`);
    await setPlot("status = 'held'");
    expect(await fixtures.plot.findUniqueOrThrow({ where: { id: plotId() } })).toMatchObject({
      status: "held",
      siteOwnerId: ownerRow,
      reservedNote: "family",
    });
  });

  it("caps the note at 500 characters", async () => {
    expect(await refusedBy(setPlot(`status = 'not_for_sale', reserved_note = '${"x".repeat(501)}'`))).toBe(
      "plot_reserved_note_length",
    );
  });
});

describe("hold_restore_status", () => {
  it("restores only to a set aside status", async () => {
    const statement = fixtures.$executeRaw`
      INSERT INTO hold (tenant_id, site_id, plot_id, customer_id, kind, held_by, restore_status, expires_at)
      VALUES (${w.t1}::uuid, ${w.siteA}::uuid, ${plotId()}::uuid, ${w.customer1.customerId}::uuid, 'manual',
        ${w.admin1}, 'available', now() + interval '2 hours')`;
    expect(await refusedBy(statement)).toBe("hold_restore_status");
  });
});

describe("the request checks", () => {
  const insert = (values: string) =>
    fixtures.$executeRawUnsafe(
      `INSERT INTO request (tenant_id, site_id, type, plot_id, customer_id, requested_by, status, decided_at, hold_id,
         decided_by, decision_note, close_reason)
       VALUES ($1::uuid, $2::uuid, 'reserved_plot_booking', $3::uuid, $4::uuid, $5, ${values})`,
      w.t1,
      w.siteA,
      plotId(),
      w.customer1.customerId,
      w.admin1,
    );

  it("refuses a reserved plot request with no buyer", async () => {
    const statement = fixtures.$executeRaw`
      INSERT INTO request (tenant_id, site_id, type, plot_id, requested_by)
      VALUES (${w.t1}::uuid, ${w.siteA}::uuid, 'reserved_plot_booking', ${plotId()}::uuid, ${w.admin1})`;
    expect(await refusedBy(statement)).toBe("request_reserved_plot_shape");
  });

  it("ties decided to every status but open, a hold to approved, and a reason to a person's rejection", async () => {
    expect(await refusedBy(insert("'open', now(), NULL, NULL, NULL, NULL"))).toBe("request_decided_matches_status");
    expect(await refusedBy(insert("'approved', now(), NULL, NULL, NULL, NULL"))).toBe("request_approved_has_hold");
    expect(await refusedBy(insert(`'rejected', now(), NULL, '${w.admin1}', NULL, NULL`))).toBe("request_reject_reason");
    expect(await refusedBy(insert(`'rejected', now(), NULL, '${w.admin1}', 'no', NULL`))).toBe("request_reject_reason");
    expect(await refusedBy(insert(`'rejected', now(), NULL, '${w.admin1}', NULL, 'plot_changed'`))).toBe(
      "request_close_reason_system",
    );
    await insert("'rejected', now(), NULL, NULL, NULL, 'plot_changed'");
  });

  it("keeps one open request per buyer per plot", async () => {
    await insert("'open', NULL, NULL, NULL, NULL, NULL");
    expect(await refusedBy(insert("'open', NULL, NULL, NULL, NULL, NULL"))).toBe("request_open_plot_buyer_key");
  });
});
