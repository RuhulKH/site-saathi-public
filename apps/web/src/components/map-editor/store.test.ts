import { EMPTY_DOC, emptyPlotDetails, type MapDoc, type PlanRow, type Shape } from "@site-saathi/api/modules/maps/doc";
import { MAX_PLAN_ROWS } from "@site-saathi/api/modules/maps/rules";
import { describe, expect, it } from "vitest";

import { createEditorStore } from "./store";

// Spec 0008, AC-12, AC-14, and AC-16: the review and plan table commands of the editor store.

let next = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;

function plot(number: string | null, x: number, needsReview = true): Shape {
  return {
    id: uuid(),
    kind: "plot",
    points: [
      [x, 0],
      [x + 12, 0],
      [x + 12, 40],
      [x, 40],
    ],
    origin: "detected",
    needsReview,
    label: null,
    plot: { ...emptyPlotDetails(), number },
  };
}
const row = (number: string, areaSqft: number | null, box: PlanRow["box"] = null): PlanRow => ({
  id: uuid(),
  number,
  areaSqft,
  box,
});

function storeWith(doc: Partial<MapDoc>) {
  return createEditorStore({
    doc: { ...EMPTY_DOC, ...doc },
    canvas: { width: 1000, height: 800 },
    revision: 1,
    readOnly: false,
  });
}

describe("choosing rows and plots (AC-14)", () => {
  it("chooses a row's one plot and centres it, or centres the row's box when no plot has its number", () => {
    const one = plot("01", 0);
    const listed = row("1", 480, [900, 10, 60, 8]);
    const orphan = row("9", 480, [900, 40, 60, 8]);
    const store = storeWith({ shapes: [one], planTable: [listed, orphan] });

    store.getState().selectRow(listed.id);
    expect(store.getState()).toMatchObject({
      selectedRowId: listed.id,
      selection: [one.id],
      focus: { shapeIds: [one.id], box: null },
    });

    store.getState().selectRow(orphan.id);
    expect(store.getState()).toMatchObject({
      selectedRowId: orphan.id,
      selection: [],
      focus: { shapeIds: [], box: [900, 40, 60, 8] },
    });
  });

  it("marks the row of a plot chosen anywhere, and none for several shapes or an unlisted plot", () => {
    const one = plot("1", 0);
    const two = plot("2", 20);
    const listed = row("1", 480);
    const store = storeWith({ shapes: [one, two], planTable: [listed] });

    store.getState().focusShapes([one.id]);
    expect(store.getState().selectedRowId).toBe(listed.id);
    store.getState().select([two.id], "add");
    expect(store.getState().selectedRowId).toBeNull();
    store.getState().select([two.id]);
    expect(store.getState().selectedRowId).toBeNull();
  });

  it("selects no plot for a row whose number two plots share, and centres the row's box instead", () => {
    const twins = [plot("3", 0), plot("03", 20)];
    const shared = row("3", 480, [900, 10, 60, 8]);
    const store = storeWith({ shapes: twins, planTable: [shared] });

    store.getState().selectRow(shared.id);

    expect(store.getState()).toMatchObject({
      selectedRowId: shared.id,
      selection: [],
      focus: { shapeIds: [], box: [900, 10, 60, 8] },
    });
  });

  it("forgets the chosen row when choosing none, or one that is gone", () => {
    const listed = row("1", 480);
    const store = storeWith({ planTable: [listed] });

    store.getState().selectRow(listed.id);
    store.getState().selectRow(null);
    expect(store.getState().selectedRowId).toBeNull();

    store.getState().selectRow(listed.id);
    store.getState().selectRow("missing");
    expect(store.getState().selectedRowId).toBeNull();
  });

  it("forgets the chosen row when the server's draft is loaded", () => {
    const listed = row("1", 480);
    const store = storeWith({ planTable: [listed] });
    store.getState().selectRow(listed.id);

    store.getState().loadServerDraft({ ...EMPTY_DOC, planTable: [listed] }, 2);

    expect(store.getState().selectedRowId).toBeNull();
  });
});

describe("plan table edits (AC-16)", () => {
  it("edits, adds, pastes, and deletes rows, each one undo step, and added rows have no box", () => {
    const first = row("1", 480, [900, 10, 60, 8]);
    const store = storeWith({ planTable: [first] });
    const { setRow, addRow, pasteRows, deleteRows } = store.getState();

    setRow(first.id, { number: "01", areaSqft: 500 });
    addRow({ number: "2", areaSqft: null });
    pasteRows([
      { number: "3", areaSqft: 504 },
      { number: "4", areaSqft: 504 },
    ]);
    const added = store.getState().doc.planTable[1]!;
    expect(store.getState().selectedRowId).toBe(added.id);
    deleteRows([added.id]);

    expect(store.getState().doc.planTable.map((planRow) => [planRow.number, planRow.areaSqft, planRow.box])).toEqual([
      ["01", 500, [900, 10, 60, 8]],
      ["3", 504, null],
      ["4", 504, null],
    ]);
    expect(store.getState().selectedRowId).toBeNull();
    expect(store.getState().past).toHaveLength(4);

    store.getState().undo();
    expect(store.getState().doc.planTable).toHaveLength(4);
    store.getState().undo();
    expect(store.getState().doc.planTable).toHaveLength(2);
  });

  it("forgets a chosen row that an undo removes", () => {
    const store = storeWith({});
    store.getState().addRow({ number: "7", areaSqft: 480 });
    store.getState().undo();
    expect(store.getState()).toMatchObject({ selectedRowId: null, doc: { planTable: [] } });
  });

  it("adds no undo step for an edit that changes nothing", () => {
    const first = row("1", 480);
    const store = storeWith({ planTable: [first] });

    store.getState().setRow(first.id, { number: "1", areaSqft: 480 });
    store.getState().setRow("missing", { number: "2" });
    store.getState().deleteRows(["missing"]);
    store.getState().pasteRows([]);

    expect(store.getState().past).toEqual([]);
  });

  // covers: AC-16 (a table holds at most 2000 rows)
  it(`refuses a row or a paste that would take the table past ${MAX_PLAN_ROWS} rows, and says so`, () => {
    const full = Array.from({ length: MAX_PLAN_ROWS }, (_, index) => row(String(index + 1), 480));
    const store = storeWith({ planTable: full });

    store.getState().addRow({ number: "9999", areaSqft: 480 });
    expect(store.getState().notice?.reason).toBe("too_many");
    store.getState().pasteRows([{ number: "9998", areaSqft: 480 }]);

    expect(store.getState().notice).toEqual({ reason: "too_many", nonce: 2 });
    expect(store.getState().doc.planTable).toHaveLength(MAX_PLAN_ROWS);
    expect(store.getState()).toMatchObject({ past: [], selectedRowId: null });
  });

  it("changes nothing in a read only editor", () => {
    const first = row("1", 480);
    const store = createEditorStore({
      doc: { ...EMPTY_DOC, planTable: [first] },
      canvas: { width: 1000, height: 800 },
      revision: 1,
      readOnly: true,
    });

    store.getState().setRow(first.id, { areaSqft: 500 });
    store.getState().addRow({ number: "2", areaSqft: null });
    store.getState().deleteRows([first.id]);

    expect(store.getState().doc.planTable).toEqual([first]);
  });
});

describe("review commands (AC-5, AC-12)", () => {
  it("accepts many shapes as one undo step and confirms the scale as another", () => {
    const shapes = [plot("1", 0), plot("2", 20), plot("3", 40)];
    const store = storeWith({ shapes, scaleLine: { a: [0, 0], b: [10, 0], lengthFt: 10, needsReview: true } });

    store.getState().markReviewed([shapes[0]!.id, shapes[1]!.id]);
    store.getState().confirmScale();

    expect(store.getState().doc.shapes.map((shape) => shape.needsReview)).toEqual([false, false, true]);
    expect(store.getState().doc.scaleLine?.needsReview).toBe(false);
    store.getState().undo();
    expect(store.getState().doc.scaleLine?.needsReview).toBe(true);
    store.getState().undo();
    expect(store.getState().doc.shapes.every((shape) => shape.needsReview)).toBe(true);
  });

  // covers: AC-5 (drawing a scale with the scale tool also clears the found scale, as one undo step)
  it("replaces the found scale with a drawn one as one undo step", () => {
    const found = { a: [0, 0] as [number, number], b: [10, 0] as [number, number], lengthFt: 10, needsReview: true };
    const store = storeWith({ scaleLine: found });

    store.getState().setScaleLine({ a: [0, 0], b: [0, 20], lengthFt: 40, needsReview: false });
    expect(store.getState().doc.scaleLine).toEqual({ a: [0, 0], b: [0, 20], lengthFt: 40, needsReview: false });

    store.getState().undo();
    expect(store.getState().doc.scaleLine).toEqual(found);
  });

  it("adds no undo step when there is no found scale to confirm", () => {
    const reviewed = storeWith({ scaleLine: { a: [0, 0], b: [10, 0], lengthFt: 10, needsReview: false } });
    const unscaled = storeWith({});

    reviewed.getState().confirmScale();
    unscaled.getState().confirmScale();

    expect([reviewed.getState().past, unscaled.getState().past]).toEqual([[], []]);
  });
});
