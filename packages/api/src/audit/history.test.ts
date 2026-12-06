import { describe, expect, it } from "vitest";

import { changesOf } from "./history";

const row = (entry: Partial<Parameters<typeof changesOf>[0]>): Parameters<typeof changesOf>[0] => ({
  kind: "row_change",
  op: "update",
  changedFields: [],
  before: null,
  after: null,
  ...entry,
});

describe("changesOf (AC-9)", () => {
  it("lists every field an insert set, by name, with nothing before", () => {
    const changes = changesOf(
      row({ op: "insert", after: { status: "available", number: "45", tags: [], blocked_reason: null } }),
    );

    expect(changes).toEqual([
      { field: "blocked_reason", before: null, after: null },
      { field: "number", before: null, after: "45" },
      { field: "status", before: null, after: "available" },
      { field: "tags", before: null, after: [] },
    ]);
  });

  it("lists only an update's changed fields, in the trigger's order, with both sides", () => {
    const changes = changesOf(
      row({
        op: "update",
        changedFields: ["status", "price_paise"],
        before: { status: "available", price_paise: 100_000, number: "45" },
        after: { status: "held", price_paise: 120_000, number: "45" },
      }),
    );

    expect(changes).toEqual([
      { field: "status", before: "available", after: "held" },
      { field: "price_paise", before: 100_000, after: 120_000 },
    ]);
  });

  it("reads a changed field missing from one side as not set", () => {
    const changes = changesOf(
      row({ op: "update", changedFields: ["reason"], before: {}, after: { reason: "plan fix" } }),
    );

    expect(changes).toEqual([{ field: "reason", before: null, after: "plan fix" }]);
  });

  it("lists every field a delete removed, by name, with nothing after", () => {
    const changes = changesOf(row({ op: "delete", before: { number: "45", id: "plot-1" } }));

    expect(changes).toEqual([
      { field: "id", before: "plot-1", after: null },
      { field: "number", before: "45", after: null },
    ]);
  });

  it("gives an event no field changes", () => {
    expect(changesOf(row({ kind: "event", op: null, after: { status: "held" } }))).toEqual([]);
  });

  it.each([
    ["no snapshot", null],
    ["a list", ["status"]],
    ["a plain value", "status"],
  ])("treats %s in place of a row as an empty row", (_name, snapshot) => {
    expect(changesOf(row({ op: "insert", after: snapshot }))).toEqual([]);
    expect(changesOf(row({ op: "delete", before: snapshot }))).toEqual([]);
  });
});
