import { PlotStatus, ReservedReason } from "@site-saathi/db";
import { describe, expect, it } from "vitest";

import { setAsideInput } from "./schema";
import {
  closesRequests,
  eligibleFrom,
  fieldsOf,
  noteOf,
  planSetAside,
  REQUESTABLE_STATUSES,
  RESERVED_REASONS,
  SET_ASIDE_STATUSES,
  type PlannedPlot,
  type SetAsideFields,
} from "./set-aside-rules";

const plot = (id: string, fields: Partial<PlannedPlot> = {}): PlannedPlot => ({
  id,
  number: id.toUpperCase(),
  status: "available",
  reason: null,
  siteOwnerId: null,
  note: null,
  ...fields,
});

const fields = (status: string, extra: Partial<SetAsideFields> = {}): SetAsideFields => ({
  status,
  reason: null,
  siteOwnerId: null,
  note: null,
  ...extra,
});

describe("the set aside lists", () => {
  it("match the database enums", () => {
    expect([...RESERVED_REASONS].toSorted()).toEqual(Object.values(ReservedReason).toSorted());
    const statuses = Object.values(PlotStatus) as string[];
    for (const status of [...SET_ASIDE_STATUSES, ...REQUESTABLE_STATUSES]) expect(statuses).toContain(status);
  });
});

describe("noteOf and fieldsOf (AC-1, AC-2)", () => {
  it("trims a note and counts an empty one as none", () => {
    expect(noteOf("  gate side  ")).toBe("gate side");
    expect(noteOf("   ")).toBeNull();
    expect(noteOf(undefined)).toBeNull();
  });

  it("writes only the fields each target owns, and Available clears all three", () => {
    expect(fieldsOf({ status: "reserved", reason: "vip", note: " hold for MLA " })).toEqual(
      fields("reserved", { reason: "vip", note: "hold for MLA" }),
    );
    expect(fieldsOf({ status: "owner_share", siteOwnerId: "o1" })).toEqual(
      fields("owner_share", { siteOwnerId: "o1" }),
    );
    expect(fieldsOf({ status: "not_for_sale", note: "drain" })).toEqual(fields("not_for_sale", { note: "drain" }));
    expect(fieldsOf({ status: "available" })).toEqual(fields("available"));
  });
});

describe("eligibleFrom (AC-3)", () => {
  it("sets aside from Available or another set aside status, and makes Available only from a set aside status", () => {
    expect(eligibleFrom("reserved")).toEqual(["available", "reserved", "owner_share", "not_for_sale"]);
    expect(eligibleFrom("available")).toEqual(["reserved", "owner_share", "not_for_sale"]);
  });
});

describe("closesRequests (AC-4)", () => {
  it("closes on a new status or a new owner, never on a reason or note alone", () => {
    expect(closesRequests(fields("reserved", { reason: "vip" }), fields("available"))).toBe(true);
    expect(closesRequests(fields("reserved", { reason: "vip" }), fields("not_for_sale"))).toBe(true);
    expect(closesRequests(fields("reserved", { reason: "vip" }), fields("owner_share", { siteOwnerId: "o1" }))).toBe(
      true,
    );
    expect(
      closesRequests(fields("owner_share", { siteOwnerId: "o1" }), fields("owner_share", { siteOwnerId: "o2" })),
    ).toBe(true);
    expect(
      closesRequests(fields("reserved", { reason: "vip" }), fields("reserved", { reason: "legal", note: "court" })),
    ).toBe(false);
    expect(
      closesRequests(
        fields("owner_share", { siteOwnerId: "o1" }),
        fields("owner_share", { siteOwnerId: "o1", note: "x" }),
      ),
    ).toBe(false);
  });

  it("closes nothing on a plot that cannot carry requests", () => {
    expect(closesRequests(fields("available"), fields("reserved", { reason: "vip" }))).toBe(false);
    expect(closesRequests(fields("not_for_sale"), fields("available"))).toBe(false);
  });
});

describe("planSetAside (AC-2, AC-3)", () => {
  it("changes eligible plots in the order given and skips the rest by number and why", () => {
    const plots = [
      plot("a"),
      plot("b", { status: "held" }),
      plot("c", { status: "booked" }),
      plot("d", { status: "reserved", reason: "vip" }),
      plot("e", { status: "reserved", reason: "vip", note: "  " }),
    ];
    const plan = planSetAside(["d", "a", "b", "gone", "c", "e"], plots, { status: "reserved", reason: "vip" });

    expect(plan.changes).toEqual([{ plotId: "a", number: "A", closes: false }]);
    expect(plan.skipped).toEqual([
      { plotId: "d", number: "D", status: "reserved", why: "unchanged" },
      { plotId: "b", number: "B", status: "held", why: "not_eligible" },
      { plotId: "gone", number: null, status: null, why: "not_found" },
      { plotId: "c", number: "C", status: "booked", why: "not_eligible" },
      { plotId: "e", number: "E", status: "reserved", why: "unchanged" },
    ]);
  });

  it("marks the changes that close requests: Make available on Reserved and Owner share, not on Not for sale", () => {
    const plots = [
      plot("a", { status: "reserved", reason: "legal" }),
      plot("b", { status: "owner_share", siteOwnerId: "o1" }),
      plot("c", { status: "not_for_sale" }),
      plot("d"),
    ];
    const plan = planSetAside(["a", "b", "c", "d"], plots, { status: "available" });

    expect(plan.changes).toEqual([
      { plotId: "a", number: "A", closes: true },
      { plotId: "b", number: "B", closes: true },
      { plotId: "c", number: "C", closes: false },
    ]);
    expect(plan.skipped).toEqual([{ plotId: "d", number: "D", status: "available", why: "not_eligible" }]);
  });

  it("changes a note or reason in one step and counts it as a change", () => {
    const plots = [plot("a", { status: "reserved", reason: "vip", note: "old" })];
    expect(planSetAside(["a"], plots, { status: "reserved", reason: "vip", note: "new" }).changes).toEqual([
      { plotId: "a", number: "A", closes: false },
    ]);
    expect(planSetAside(["a"], plots, { status: "reserved", reason: "vip", note: " old " }).skipped).toEqual([
      { plotId: "a", number: "A", status: "reserved", why: "unchanged" },
    ]);
  });
});

describe("setAsideInput (AC-1, AC-3)", () => {
  const id = "0192f6f4-6f4a-7c55-8a37-0d9c1b0e4b21";

  it("needs a note for reason Other, and caps notes at 500 and plots at 2000, each once", () => {
    expect(setAsideInput.safeParse({ plotIds: [id], target: { status: "reserved", reason: "other" } }).success).toBe(
      false,
    );
    expect(
      setAsideInput.safeParse({ plotIds: [id], target: { status: "reserved", reason: "other", note: " survey " } })
        .success,
    ).toBe(true);
    expect(
      setAsideInput.safeParse({ plotIds: [id], target: { status: "not_for_sale", note: "x".repeat(501) } }).success,
    ).toBe(false);
    expect(setAsideInput.safeParse({ plotIds: [id, id], target: { status: "available" } }).success).toBe(false);
    expect(setAsideInput.safeParse({ plotIds: [], target: { status: "available" } }).success).toBe(false);
  });
});
