"use client";

import {
  emptyPlotDetails,
  isPlotShape,
  type Canvas,
  type Label,
  type MapDoc,
  type PlanRow,
  type PlotDetails,
  type Pt,
  type ScaleLine,
  type Shape,
  type ShapeKind,
  type SummaryRow,
} from "@site-saathi/api/modules/maps/doc";
import { normalizeNumber } from "@site-saathi/api/modules/maps/numbering";
import type { RowInput } from "@site-saathi/api/modules/maps/plan-table";
import { rowForShape } from "@site-saathi/api/modules/maps/review";
import {
  clampShift,
  measureOutline,
  mergeOutlines,
  scaleFromLine,
  splitByLine,
  splitIntoParts,
  tidyPoint,
  type GeometryRefusal,
} from "@site-saathi/api/modules/maps/geometry";
import {
  MAX_LABELS,
  MAX_PLAN_ROWS,
  MAX_PLOTS,
  MAX_POINTS,
  MAX_SHAPES,
  UNDO_LIMIT,
} from "@site-saathi/api/modules/maps/rules";
import { produce, type Draft } from "immer";
import { createContext, useContext } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

// Spec 0007, Editor architecture: one store per open draft. Document changes go through Immer, so a
// change keeps every untouched shape identical and the canvas updates only what changed. One gesture
// is one undo step; the selection is not part of the history.

/** Canvas tools; Split into N and Merge act on the selection at once, so they are commands, not tools. */
export type Tool =
  "select" | "rectangle" | "polygon" | "splitLine" | "autoNumber" | "scale" | "label" | "north" | "pan";

/** Why a command changed nothing; the editor says it in words (AC-5 and the caps of AC-24). */
export type Notice = GeometryRefusal | "select_one_shape" | "select_shapes" | "no_scale" | "too_many";

export type EditorState = {
  doc: MapDoc;
  canvas: Canvas;
  /** The server revision `doc` builds on; a save sends it as `baseRevision`. */
  revision: number;
  /** The document as last saved: Saved while `doc` is this very object. */
  savedDoc: MapDoc;
  saving: boolean;
  /** When the next try of a failed save runs, or null while saves go through (AC-17). */
  saveRetryAt: number | null;
  /** Set when the lock is lost or someone else holds it: nothing can change. */
  readOnly: boolean;
  /** Selected shape and label ids, in the order they were selected (the first one leads a split or merge). */
  selection: string[];
  tool: Tool;
  /** Plan opacity behind the shapes, 0 to 1 (AC-4, default 40%). */
  opacity: number;
  past: MapDoc[];
  future: MapDoc[];
  /** A scale line drawn on the canvas, waiting for its length. */
  pendingScale: { a: Pt; b: Pt } | null;
  /** A point clicked with the text tool, waiting for the label's words. */
  pendingLabel: { at: Pt; sizePx: number } | null;
  /** Auto number's first and last plots (AC-9); the dialog opens once both are chosen. */
  rowPick: { firstId: string; lastId: string | null } | null;
  /** New numbers the Auto number dialog previews on the canvas, by shape id. */
  numberPreview: Readonly<Record<string, string>> | null;
  splitPartsOpen: boolean;
  notice: { reason: Notice; nonce: number } | null;
  /**
   * Asks the canvas to zoom to these shapes, or to a table row's box when there are none (spec 0008, AC-14);
   * the nonce repeats a request for the same target.
   */
  focus: { shapeIds: string[]; box: PlanRow["box"]; nonce: number } | null;
  /** The plan table row chosen in the Table tab or on the plan picture (spec 0008, AC-14); not undone. */
  selectedRowId: string | null;
  /** Whether the table's row boxes answer the pointer on the plan picture (AC-15). */
  showTableOnPlan: boolean;
  /** Each plot needing review by its group, for the canvas badges (spec 0008, AC-13); worked out with the checks. */
  reviewMarks: Readonly<Record<string, "matched" | "look">>;
};

export type EditorActions = {
  setTool(tool: Tool): void;
  setOpacity(opacity: number): void;
  select(ids: readonly string[], mode?: "replace" | "toggle" | "add"): void;
  focusShapes(ids: readonly string[]): void;
  addShape(points: Pt[]): void;
  setOutlines(updates: readonly { id: string; points: Pt[] }[]): void;
  moveSelection(dx: number, dy: number): void;
  deleteSelection(): void;
  setKind(ids: readonly string[], kind: ShapeKind): void;
  setShapeLabel(ids: readonly string[], label: string | null): void;
  updatePlots(ids: readonly string[], patch: Partial<PlotDetails>): void;
  applyNumbers(entries: readonly (readonly [string, string])[]): void;
  applyMeasured(ids: readonly string[]): void;
  splitSelectionByLine(a: Pt, b: Pt): void;
  splitSelectionInto(parts: number): boolean;
  mergeSelection(): void;
  setSplitPartsOpen(open: boolean): void;
  markReviewed(ids: readonly string[]): void;
  startAutoNumber(): void;
  pickForRow(shapeId: string): void;
  closeRowPick(): void;
  setNumberPreview(preview: Readonly<Record<string, string>> | null): void;
  setPendingLabel(pending: { at: Pt; sizePx: number } | null): void;
  addLabel(text: string): void;
  updateLabel(id: string, patch: Partial<Omit<Label, "id">>): void;
  setNorth(degrees: number | null): void;
  setSummary(rows: SummaryRow[]): void;
  setExpectedRanges(ranges: string[]): void;
  setPendingScale(line: { a: Pt; b: Pt } | null): void;
  setScaleLine(line: ScaleLine | null): void;
  /** Accepts the scale found on the plan as one undo step (spec 0008, AC-5). */
  confirmScale(): void;
  /** Chooses a plan table row: selects and centres its one plot, or centres its box (spec 0008, AC-14). */
  selectRow(rowId: string | null): void;
  setShowTableOnPlan(show: boolean): void;
  setReviewMarks(marks: Readonly<Record<string, "matched" | "look">>): void;
  /** Plan table edits (spec 0008, AC-16), each one undo step. Added and pasted rows have no box. */
  setRow(id: string, patch: Partial<RowInput>): void;
  addRow(row: RowInput): void;
  deleteRows(ids: readonly string[]): void;
  pasteRows(rows: readonly RowInput[]): void;
  notify(reason: Notice): void;
  undo(): void;
  redo(): void;
  markSaving(): void;
  markSaved(revision: number, doc: MapDoc): void;
  markSaveFailed(): void;
  /** When a failed save is tried again (AC-17), or null while saves go through. */
  setSaveRetry(at: number | null): void;
  /** The draft as the server has it now: after a takeover, the lock holder starts from the last save. */
  loadServerDraft(doc: MapDoc, revision: number): void;
  /** A browser backup put back as one undoable change; autosave then saves it (AC-17). */
  restoreDoc(doc: MapDoc): void;
  setReadOnly(readOnly: boolean): void;
};

export type EditorStore = StoreApi<EditorState & EditorActions>;

/** The selected shapes, in selection order. */
export function selectedShapes(state: Pick<EditorState, "doc" | "selection">): Shape[] {
  const byId = new Map(state.doc.shapes.map((shape) => [shape.id, shape]));
  return state.selection.flatMap((id) => byId.get(id) ?? []);
}

/**
 * New shapes cut from or merged into `source` (AC-5): its kind and details other than size, with the
 * number, size, and plot link cleared.
 */
function shapesFrom(source: Shape, outlines: Pt[][]): Shape[] {
  return outlines.map((points) => ({
    id: crypto.randomUUID(),
    kind: source.kind,
    points,
    origin: "drawn",
    needsReview: false,
    label: source.label,
    plot: source.plot
      ? { ...source.plot, plotId: null, number: null, widthFt: null, depthFt: null, areaSqft: null, areaSource: "dims" }
      : null,
  }));
}

const samePoints = (a: readonly Pt[], b: readonly Pt[]) =>
  a.length === b.length && a.every(([x, y], index) => x === b[index]![0] && y === b[index]![1]);

/** Whether the document stays inside the shape, plot, and label caps (AC-24). */
function withinCaps(doc: MapDoc): boolean {
  return (
    doc.shapes.length <= MAX_SHAPES &&
    doc.labels.length <= MAX_LABELS &&
    doc.shapes.filter(isPlotShape).length <= MAX_PLOTS &&
    doc.planTable.length <= MAX_PLAN_ROWS
  );
}

/** The row a selection points at (spec 0008, AC-14): the row of its one plot, else none. */
const rowOfSelection = (doc: MapDoc, selection: readonly string[]) =>
  selection.length === 1 ? (rowForShape(doc, selection[0]!)?.id ?? null) : null;

export function createEditorStore(initial: {
  doc: MapDoc;
  canvas: Canvas;
  revision: number;
  readOnly: boolean;
}): EditorStore {
  return createStore<EditorState & EditorActions>()((set, get) => {
    const notify = (reason: Notice) => set(({ notice }) => ({ notice: { reason, nonce: (notice?.nonce ?? 0) + 1 } }));

    /** One undoable change: the recipe edits a draft of the document; no change, no step. */
    const commit = (recipe: (doc: Draft<MapDoc>) => void): boolean => {
      const { doc, past, readOnly } = get();
      if (readOnly) return false;
      const next = produce(doc, recipe);
      if (next === doc) return false;
      if (!withinCaps(next)) {
        notify("too_many");
        return false;
      }
      set({ doc: next, past: [...past, doc].slice(-UNDO_LIMIT), future: [] });
      return true;
    };
    const keepExisting = (selection: string[], doc: MapDoc) => {
      const ids = new Set([...doc.shapes.map((shape) => shape.id), ...doc.labels.map((label) => label.id)]);
      return selection.filter((id) => ids.has(id));
    };
    const keepRow = (rowId: string | null, doc: MapDoc) =>
      doc.planTable.some((row) => row.id === rowId) ? rowId : null;
    /** Puts `replacements` where the first of `removed` was, and drops the rest of `removed`. */
    const replaceShapes = (removed: readonly string[], replacements: Shape[]) => {
      const gone = new Set(removed);
      const done = commit((doc) => {
        const at = doc.shapes.findIndex((shape) => gone.has(shape.id));
        const kept = doc.shapes.filter((shape) => !gone.has(shape.id));
        doc.shapes = [...kept.slice(0, at), ...replacements, ...kept.slice(at)];
      });
      if (done) set({ selection: replacements.map((shape) => shape.id) });
    };

    return {
      doc: initial.doc,
      canvas: initial.canvas,
      revision: initial.revision,
      savedDoc: initial.doc,
      saving: false,
      saveRetryAt: null,
      readOnly: initial.readOnly,
      selection: [],
      tool: "select",
      opacity: 0.4,
      past: [],
      future: [],
      pendingScale: null,
      pendingLabel: null,
      rowPick: null,
      numberPreview: null,
      splitPartsOpen: false,
      notice: null,
      focus: null,
      selectedRowId: null,
      showTableOnPlan: true,
      reviewMarks: {},

      setTool: (tool) => set({ tool, pendingScale: null, pendingLabel: null, rowPick: null, numberPreview: null }),
      setOpacity: (opacity) => set({ opacity: Math.min(1, Math.max(0, opacity)) }),
      select: (ids, mode = "replace") =>
        set(({ selection, doc }) => {
          const next = mode === "replace" ? [...new Set(ids)] : [...selection];
          if (mode !== "replace") {
            for (const id of ids) {
              const index = next.indexOf(id);
              if (index === -1) next.push(id);
              else if (mode === "toggle") next.splice(index, 1);
            }
          }
          return { selection: next, selectedRowId: rowOfSelection(doc, next) };
        }),
      focusShapes: (ids) =>
        set(({ focus, doc }) => ({
          selection: [...ids],
          selectedRowId: rowOfSelection(doc, ids),
          focus: { shapeIds: [...ids], box: null, nonce: (focus?.nonce ?? 0) + 1 },
        })),
      selectRow: (rowId) => {
        const { doc, focus } = get();
        const row = doc.planTable.find((candidate) => candidate.id === rowId);
        if (!row) return set({ selectedRowId: null });
        const key = normalizeNumber(row.number);
        const plots = doc.shapes.filter(
          (shape) => isPlotShape(shape) && shape.plot.number !== null && normalizeNumber(shape.plot.number) === key,
        );
        const shapeIds = plots.length === 1 ? [plots[0]!.id] : [];
        set({
          selectedRowId: row.id,
          selection: shapeIds,
          focus: { shapeIds, box: shapeIds.length > 0 ? null : row.box, nonce: (focus?.nonce ?? 0) + 1 },
        });
      },
      setShowTableOnPlan: (show) => set({ showTableOnPlan: show }),
      setReviewMarks: (marks) => set({ reviewMarks: marks }),

      addShape: (points) => {
        const shape: Shape = {
          id: crypto.randomUUID(),
          kind: "plot",
          points: points.map(tidyPoint),
          origin: "drawn",
          needsReview: false,
          label: null,
          plot: emptyPlotDetails(),
        };
        if (commit((doc) => void doc.shapes.push(shape))) set({ selection: [shape.id] });
      },
      setOutlines: (updates) => {
        const byId = new Map(
          updates
            .filter((update) => update.points.length >= 3 && update.points.length <= MAX_POINTS)
            .map((update) => [update.id, update.points]),
        );
        commit((doc) => {
          for (const shape of doc.shapes) {
            const points = byId.get(shape.id)?.map(tidyPoint);
            if (points && !samePoints(points, shape.points)) shape.points = points;
          }
        });
      },
      moveSelection: (dx, dy) => {
        const { doc, selection, canvas } = get();
        const ids = new Set(selection);
        const shapes = doc.shapes.filter((shape) => ids.has(shape.id));
        const labels = doc.labels.filter((label) => ids.has(label.id));
        const [x, y] = clampShift(
          [...shapes.map((shape) => shape.points), ...labels.map((label) => [label.at])],
          dx,
          dy,
          canvas,
        );
        if (x === 0 && y === 0) return;
        const shift = ([px, py]: Pt) => tidyPoint([px + x, py + y]);
        commit((draft) => {
          for (const shape of draft.shapes) {
            const points = ids.has(shape.id) ? shape.points.map(shift) : null;
            if (points && !samePoints(points, shape.points)) shape.points = points;
          }
          for (const label of draft.labels) {
            const at = ids.has(label.id) ? shift(label.at) : null;
            if (at && !samePoints([at], [label.at])) label.at = at;
          }
        });
      },
      deleteSelection: () => {
        const selected = new Set(get().selection);
        if (selected.size === 0) return;
        commit((doc) => {
          doc.shapes = doc.shapes.filter((shape) => !selected.has(shape.id));
          doc.labels = doc.labels.filter((label) => !selected.has(label.id));
        });
        set(({ selection, doc }) => ({ selection: keepExisting(selection, doc) }));
      },
      setKind: (ids, kind) => {
        const targets = new Set(ids);
        commit((doc) => {
          for (const shape of doc.shapes) {
            if (!targets.has(shape.id) || shape.kind === kind) continue;
            shape.kind = kind;
            if (kind === "plot") {
              shape.plot = emptyPlotDetails();
              shape.label = null;
            } else {
              shape.plot = null;
            }
          }
        });
      },
      setShapeLabel: (ids, label) => {
        const targets = new Set(ids);
        commit((doc) => {
          for (const shape of doc.shapes)
            if (targets.has(shape.id) && shape.kind !== "plot" && shape.label !== label) shape.label = label;
        });
      },
      updatePlots: (ids, patch) => {
        const targets = new Set(ids);
        commit((doc) => {
          for (const shape of doc.shapes) {
            if (!targets.has(shape.id) || !shape.plot) continue;
            for (const [key, value] of Object.entries(patch) as [keyof PlotDetails, never][]) {
              if (shape.plot[key] !== value) shape.plot[key] = value;
            }
          }
        });
      },
      applyNumbers: (entries) => {
        const numbers = new Map(entries);
        commit((doc) => {
          for (const shape of doc.shapes) {
            const number = numbers.get(shape.id);
            if (number !== undefined && shape.plot && shape.plot.number !== number) shape.plot.number = number;
          }
        });
      },
      applyMeasured: (ids) => {
        const feetPerPixel = scaleFromLine(get().doc.scaleLine);
        if (feetPerPixel === null) return notify("no_scale");
        const targets = new Set(ids);
        commit((doc) => {
          for (const shape of doc.shapes) {
            if (!targets.has(shape.id) || !shape.plot) continue;
            const measured = measureOutline(shape.points, feetPerPixel);
            if (!measured || measured.widthFt <= 0 || measured.depthFt <= 0) continue;
            shape.plot.widthFt = measured.widthFt;
            shape.plot.depthFt = measured.depthFt;
          }
        });
      },

      splitSelectionByLine: (a, b) => {
        const shapes = selectedShapes(get());
        if (shapes.length !== 1) return notify("select_one_shape");
        const result = splitByLine(shapes[0]!.points, a, b);
        if (!result.ok) return notify(result.reason);
        replaceShapes([shapes[0]!.id], shapesFrom(shapes[0]!, result.pieces));
      },
      splitSelectionInto: (parts) => {
        const shapes = selectedShapes(get());
        if (shapes.length !== 1) {
          notify("select_one_shape");
          return false;
        }
        const result = splitIntoParts(shapes[0]!.points, parts);
        if (!result.ok) {
          notify(result.reason);
          return false;
        }
        replaceShapes([shapes[0]!.id], shapesFrom(shapes[0]!, result.pieces));
        return true;
      },
      mergeSelection: () => {
        const shapes = selectedShapes(get());
        if (shapes.length < 2) return notify("select_shapes");
        const result = mergeOutlines(shapes.map((shape) => shape.points));
        if (!result.ok) return notify(result.reason);
        replaceShapes(
          shapes.map((shape) => shape.id),
          shapesFrom(shapes[0]!, [result.points]),
        );
      },
      markReviewed: (ids) => {
        const targets = new Set(ids);
        commit((doc) => {
          for (const shape of doc.shapes) if (targets.has(shape.id) && shape.needsReview) shape.needsReview = false;
        });
      },
      setSplitPartsOpen: (open) => {
        if (!open) return set({ splitPartsOpen: false });
        const shapes = selectedShapes(get());
        if (shapes.length !== 1) return notify("select_one_shape");
        if (splitIntoParts(shapes[0]!.points, 2).ok === false) return notify("not_four_sided");
        set({ splitPartsOpen: true });
      },

      startAutoNumber: () => {
        const plots = selectedShapes(get()).filter(isPlotShape);
        if (plots.length === 2 && get().selection.length === 2) {
          set({ rowPick: { firstId: plots[0]!.id, lastId: plots[1]!.id } });
        } else {
          get().setTool("autoNumber");
        }
      },
      pickForRow: (shapeId) =>
        set(({ rowPick }) => ({
          rowPick: rowPick ? { ...rowPick, lastId: shapeId } : { firstId: shapeId, lastId: null },
        })),
      closeRowPick: () => set({ rowPick: null, numberPreview: null }),
      setNumberPreview: (preview) => set({ numberPreview: preview }),

      setPendingLabel: (pending) => set({ pendingLabel: pending }),
      addLabel: (text) => {
        const pending = get().pendingLabel;
        if (!pending) return;
        const label: Label = {
          id: crypto.randomUUID(),
          text,
          at: tidyPoint(pending.at),
          sizePx: pending.sizePx,
          rotationDeg: 0,
        };
        if (commit((doc) => void doc.labels.push(label))) set({ selection: [label.id], tool: "select" });
        set({ pendingLabel: null });
      },
      updateLabel: (id, patch) => {
        commit((doc) => {
          const label = doc.labels.find((candidate) => candidate.id === id);
          if (!label) return;
          for (const [key, value] of Object.entries(patch) as [keyof Omit<Label, "id">, never][]) {
            if (label[key] !== value) label[key] = value;
          }
        });
      },
      setNorth: (degrees) => {
        commit((doc) => {
          doc.northDeg = degrees;
        });
      },
      setSummary: (rows) => {
        commit((doc) => {
          doc.summary = rows;
        });
      },
      setExpectedRanges: (ranges) => {
        commit((doc) => {
          doc.expectedRanges = ranges;
        });
      },
      setPendingScale: (line) => set({ pendingScale: line }),
      setScaleLine: (line) => {
        commit((doc) => {
          doc.scaleLine = line;
        });
        set({ pendingScale: null });
      },
      confirmScale: () => {
        commit((doc) => {
          if (doc.scaleLine?.needsReview) doc.scaleLine.needsReview = false;
        });
      },
      setRow: (id, patch) => {
        commit((doc) => {
          const row = doc.planTable.find((candidate) => candidate.id === id);
          if (!row) return;
          if (patch.number !== undefined && row.number !== patch.number) row.number = patch.number;
          if (patch.areaSqft !== undefined && row.areaSqft !== patch.areaSqft) row.areaSqft = patch.areaSqft;
        });
      },
      addRow: (input) => {
        const row: PlanRow = { id: crypto.randomUUID(), number: input.number, areaSqft: input.areaSqft, box: null };
        if (commit((doc) => void doc.planTable.push(row))) set({ selectedRowId: row.id });
      },
      deleteRows: (ids) => {
        const gone = new Set(ids);
        const done = commit((doc) => {
          if (doc.planTable.some((row) => gone.has(row.id)))
            doc.planTable = doc.planTable.filter((row) => !gone.has(row.id));
        });
        if (done && get().selectedRowId !== null && gone.has(get().selectedRowId!)) set({ selectedRowId: null });
      },
      pasteRows: (rows) => {
        if (rows.length === 0) return;
        commit((doc) => {
          for (const row of rows)
            doc.planTable.push({ id: crypto.randomUUID(), number: row.number, areaSqft: row.areaSqft, box: null });
        });
      },
      notify,

      undo: () => {
        const { past, future, doc, selection, selectedRowId, readOnly } = get();
        const previous = past.at(-1);
        if (readOnly || !previous) return;
        set({
          doc: previous,
          past: past.slice(0, -1),
          future: [doc, ...future],
          selection: keepExisting(selection, previous),
          selectedRowId: keepRow(selectedRowId, previous),
        });
      },
      redo: () => {
        const { past, future, doc, selection, selectedRowId, readOnly } = get();
        const [next, ...rest] = future;
        if (readOnly || !next) return;
        set({
          doc: next,
          past: [...past, doc],
          future: rest,
          selection: keepExisting(selection, next),
          selectedRowId: keepRow(selectedRowId, next),
        });
      },

      markSaving: () => set({ saving: true }),
      markSaved: (revision, doc) => set({ saving: false, revision, savedDoc: doc, saveRetryAt: null }),
      markSaveFailed: () => set({ saving: false }),
      setSaveRetry: (at) => set({ saveRetryAt: at }),
      loadServerDraft: (doc, revision) =>
        set({
          doc,
          savedDoc: doc,
          revision,
          past: [],
          future: [],
          selection: [],
          selectedRowId: null,
          saveRetryAt: null,
        }),
      restoreDoc: (doc) => {
        const { doc: current, past, readOnly } = get();
        if (readOnly) return;
        set({ doc, past: [...past, current].slice(-UNDO_LIMIT), future: [], selection: [], selectedRowId: null });
      },
      setReadOnly: (readOnly) =>
        set({
          readOnly,
          tool: readOnly ? "select" : get().tool,
          pendingScale: null,
          pendingLabel: null,
          rowPick: null,
          numberPreview: null,
          splitPartsOpen: false,
        }),
    };
  });
}

export const EditorStoreContext = createContext<EditorStore | null>(null);

export function useEditorStore(): EditorStore {
  const store = useContext(EditorStoreContext);
  if (!store) throw new Error("useEditorStore: render inside EditorStoreContext");
  return store;
}

/** A slice of the editor state; the component renders again only when the slice changes. */
export function useEditor<T>(selector: (state: EditorState & EditorActions) => T): T {
  return useStore(useEditorStore(), selector);
}
