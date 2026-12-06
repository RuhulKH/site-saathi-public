"use client";

import "ol/ol.css";
import "./map-editor.css";

import {
  isPlotShape,
  type Label,
  type MapDoc,
  type PlanRow,
  type Pt,
  type Shape,
} from "@site-saathi/api/modules/maps/doc";
import { bearing, polygonArea, rectangle } from "@site-saathi/api/modules/maps/geometry";
import { MAX_POINTS, SNAP_PX } from "@site-saathi/api/modules/maps/rules";
import { cn } from "@site-saathi/ui/lib/utils";
import Collection from "ol/Collection.js";
import type { Condition } from "ol/events/condition.js";
import { primaryAction } from "ol/events/condition.js";
import { boundingExtent, buffer, getCenter, type Extent } from "ol/extent.js";
import Feature, { type FeatureLike } from "ol/Feature.js";
import type { Geometry } from "ol/geom.js";
import LineString from "ol/geom/LineString.js";
import Point from "ol/geom/Point.js";
import Polygon, { fromExtent } from "ol/geom/Polygon.js";
import { defaults as defaultInteractions } from "ol/interaction/defaults.js";
import DragBox from "ol/interaction/DragBox.js";
import Draw from "ol/interaction/Draw.js";
import Interaction from "ol/interaction/Interaction.js";
import Modify from "ol/interaction/Modify.js";
import PointerInteraction from "ol/interaction/Pointer.js";
import Snap from "ol/interaction/Snap.js";
import Translate from "ol/interaction/Translate.js";
import ImageLayer from "ol/layer/Image.js";
import VectorLayer from "ol/layer/Vector.js";
import type MapBrowserEvent from "ol/MapBrowserEvent.js";
import OlMap from "ol/Map.js";
import Projection from "ol/proj/Projection.js";
import ImageStatic from "ol/source/ImageStatic.js";
import VectorSource from "ol/source/Vector.js";
import { Circle as CircleStyle, Fill, Stroke, Style, Text } from "ol/style.js";
import View from "ol/View.js";
import { useEffect, useImperativeHandle, useRef, type RefObject } from "react";

import { KIND_LOOK } from "@/lib/shape-kinds";

import { useEditorStore, type EditorState, type Tool } from "./store";

// Spec 0007, Editor architecture: map units are background pixels. The document's y points down and
// OpenLayers' up, so the adapter flips (olY = canvasHeight - y). The map is imperative; it follows the
// store through a subscription, never through React renders, and each finished gesture is one store
// command (one undo step).

export type CanvasControls = { fit(): void; zoomIn(): void; zoomOut(): void };

type Props = {
  backgroundUrl: string;
  width: number;
  height: number;
  label: string;
  controls: RefObject<CanvasControls | null>;
};

/** A token's color as rgba, so canvas styles follow globals.css and never hardcode a value. */
function tokenColor(element: Element, token: string, alpha = 1): string {
  const value = getComputedStyle(element).getPropertyValue(token).trim() || "currentColor";
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return value;
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Keys typed into a field or a dialog never drive the canvas. */
const isTyping = (event: Event) =>
  event.target instanceof HTMLElement &&
  event.target.closest("input, textarea, select, [contenteditable='true'], [role='dialog']") !== null;

/** Corners closer than this (in plan pixels) are one shared corner that moves in every shape (AC-4). */
const SHARED_CORNER_PX = 0.01;

function sameCorner(a: number[], b: number[]): boolean {
  return Math.abs(a[0]! - b[0]!) <= SHARED_CORNER_PX && Math.abs(a[1]! - b[1]!) <= SHARED_CORNER_PX;
}

/** A shape still needing review (spec 0008, AC-13): a short dash every kind shares, heavier than any kind's own. */
const REVIEW_DASH = [5, 4];

/** Where a review badge sits from the plot's label point, in screen pixels (up and right), so the number stays clear. */
const BADGE_OFFSET = 16;

/** A plot's label point: OpenLayers draws polygon text there, and the review badge beside it. */
const interiorPoint = (feature: FeatureLike) => (feature.getGeometry() as Polygon).getInteriorPoint();

/**
 * The rectangle tool (AC-4): two clicks at opposite corners, or a drag. OpenLayers' Draw does one or the
 * other, so this small interaction does both, drawing its preview into `preview`.
 */
function rectangleTool(
  preview: VectorSource,
  canStart: (event: MapBrowserEvent) => boolean,
  finish: (a: number[], b: number[]) => void,
) {
  let first: number[] | null = null;
  let down: { pixel: number[]; coordinate: number[] } | null = null;
  let dragging = false;
  const show = (a: number[], b: number[]) => {
    preview.clear(true);
    preview.addFeature(new Feature(fromExtent(boundingExtent([a, b]))));
  };
  const reset = () => {
    first = null;
    down = null;
    dragging = false;
    preview.clear(true);
  };
  const interaction = new PointerInteraction({
    handleDownEvent: (event) => {
      if (!canStart(event)) return false;
      down = { pixel: event.pixel, coordinate: event.coordinate.slice() };
      dragging = false;
      return true;
    },
    handleDragEvent: (event) => {
      if (!down) return;
      if (!dragging && Math.hypot(event.pixel[0]! - down.pixel[0]!, event.pixel[1]! - down.pixel[1]!) > 4)
        dragging = true;
      if (dragging) show(down.coordinate, event.coordinate);
    },
    handleMoveEvent: (event) => {
      if (first) show(first, event.coordinate);
    },
    handleUpEvent: (event) => {
      if (!down) return false;
      if (dragging) {
        const start = down.coordinate;
        reset();
        finish(start, event.coordinate);
      } else if (!first) {
        first = down.coordinate;
        down = null;
      } else {
        const start = first;
        reset();
        finish(start, event.coordinate);
      }
      return false;
    },
  });
  return { interaction, abort: reset };
}

export function OlCanvas({ backgroundUrl, width, height, label, controls }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const store = useEditorStore();
  // The map lives in the effect below; the toolbar reaches it through `controls`, which forwards to
  // whichever map is mounted (none between a background change and the next mount).
  const handle = useRef<CanvasControls | null>(null);
  useImperativeHandle(
    controls,
    () => ({
      fit: () => handle.current?.fit(),
      zoomIn: () => handle.current?.zoomIn(),
      zoomOut: () => handle.current?.zoomOut(),
    }),
    [],
  );

  useEffect(() => {
    const target = container.current;
    if (!target) return;

    const toOl = ([x, y]: Pt): number[] => [x, height - y];
    const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));
    const fromOl = ([x, y]: number[]): Pt => [clamp(x!, width), clamp(height - y!, height)];

    const extent: Extent = [0, 0, width, height];
    const projection = new Projection({ code: "plan-px", units: "pixels", extent });

    const colors = {
      label: tokenColor(target, "--heading"),
      halo: tokenColor(target, "--card", 0.9),
      scale: tokenColor(target, "--warning-text"),
      preview: tokenColor(target, "--info-text"),
      primary: tokenColor(target, "--primary"),
      card: tokenColor(target, "--card"),
      warning: tokenColor(target, "--warning"),
      warningForeground: tokenColor(target, "--warning-foreground"),
    };
    const font = getComputedStyle(target).fontFamily || "sans-serif";

    let selected = new Set(store.getState().selection);
    let picked = new Set<string>();
    let preview: Readonly<Record<string, string>> | null = null;
    let marks = store.getState().reviewMarks;

    // Spec 0008, AC-13: a Matched plot shows a check mark, a Needs a look plot a question mark. The mark's
    // shape tells them apart, never its colour alone; the Review tab gives each a text equivalent.
    const badge = (glyph: string, fill: string, ink: string) =>
      new Style({
        geometry: interiorPoint,
        image: new CircleStyle({
          radius: 10,
          displacement: [BADGE_OFFSET, BADGE_OFFSET],
          fill: new Fill({ color: fill }),
          stroke: new Stroke({ color: colors.card, width: 2 }),
        }),
        text: new Text({
          text: glyph,
          font: `700 13px ${font}`,
          offsetX: BADGE_OFFSET,
          offsetY: -BADGE_OFFSET,
          fill: new Fill({ color: ink }),
        }),
      });
    const badges = {
      matched: badge("✓", colors.primary, colors.card),
      look: badge("?", colors.warning, colors.warningForeground),
    };

    // Shape styles are cached per kind and state; only the text changes per feature, which OpenLayers
    // reads at once, so 2000 shapes render without a new style each (AC-24).
    const shapeStyles = new Map<string, Style>();
    const shapeStyle = (feature: Feature) => {
      const shape = feature.get("shape") as Shape;
      const isSelected = selected.has(shape.id) || picked.has(shape.id);
      const previewNumber = preview?.[shape.id];
      const key = `${shape.kind}:${isSelected}:${previewNumber !== undefined}:${shape.needsReview}`;
      let style = shapeStyles.get(key);
      if (!style) {
        const look = KIND_LOOK[shape.kind];
        const width = isSelected ? 3 : shape.needsReview ? 2 : 1.5;
        style = new Style({
          fill: new Fill({ color: tokenColor(target, look.token, isSelected ? 0.32 : 0.12) }),
          stroke: new Stroke({
            color: tokenColor(target, look.token),
            width,
            lineDash: shape.needsReview ? REVIEW_DASH : look.dash,
          }),
          text: new Text({
            font: `600 14px ${font}`,
            fill: new Fill({ color: previewNumber !== undefined ? colors.preview : colors.label }),
            stroke: new Stroke({ color: colors.halo, width: 3 }),
            overflow: false,
          }),
        });
        shapeStyles.set(key, style);
      }
      style
        .getText()!
        .setText(previewNumber ?? (shape.kind === "plot" ? (shape.plot?.number ?? "") : (shape.label ?? "")));
      const mark = shape.needsReview ? marks[shape.id] : undefined;
      return mark ? [style, badges[mark]] : style;
    };

    const labelStyle = (feature: Feature, resolution: number) => {
      const entry = feature.get("label") as Label;
      return new Style({
        text: new Text({
          text: entry.text,
          font: `600 ${Math.min(400, Math.max(1, entry.sizePx / resolution))}px ${font}`,
          rotation: (entry.rotationDeg * Math.PI) / 180,
          fill: new Fill({ color: colors.label }),
          stroke: new Stroke({ color: colors.halo, width: 3 }),
          backgroundStroke: selected.has(entry.id) ? new Stroke({ color: colors.primary, width: 2 }) : undefined,
          padding: [2, 4, 2, 4],
          overflow: true,
        }),
      });
    };

    const shapes = new VectorSource<Feature<Polygon>>();
    const shapesLayer = new VectorLayer({ source: shapes, style: (feature) => shapeStyle(feature as Feature) });
    const labels = new VectorSource<Feature<Point>>();
    const labelsLayer = new VectorLayer({
      source: labels,
      style: (feature, resolution) => labelStyle(feature as Feature, resolution),
    });
    const scaleSource = new VectorSource<Feature<LineString>>();
    const scaleLayer = new VectorLayer({
      source: scaleSource,
      style: new Style({ stroke: new Stroke({ color: colors.scale, width: 3, lineDash: [8, 6] }) }),
    });
    const sketch = new VectorSource<Feature<Polygon>>();
    const sketchLayer = new VectorLayer({
      source: sketch,
      style: new Style({ stroke: new Stroke({ color: colors.primary, width: 2, lineDash: [6, 4] }) }),
    });
    const background = new ImageLayer({
      source: new ImageStatic({ url: backgroundUrl, projection, imageExtent: extent }),
      opacity: store.getState().opacity,
    });

    // Spec 0008, AC-14 and AC-15: the plan table's rows as boxes on the plan picture. With the Select tool and
    // Show table on plan on, pointing at a box outlines it and clicking it chooses its row; shapes stay on top and
    // take the click where they overlap. The chosen row's box is outlined whatever the tool.
    const boxPolygon = ([x, y, w, h]: NonNullable<PlanRow["box"]>) =>
      fromExtent([x, height - y - h, x + w, height - y]);
    let hoveredRow: string | null = null;
    const hotspotStyles = {
      // Nearly clear, so the box is found under the pointer but the picture shows through.
      idle: new Style({ fill: new Fill({ color: tokenColor(target, "--primary", 0.01) }) }),
      hover: new Style({
        fill: new Fill({ color: tokenColor(target, "--primary", 0.08) }),
        stroke: new Stroke({ color: colors.primary, width: 2 }),
      }),
    };
    const rowBoxes = new VectorSource<Feature<Polygon>>();
    const hotspotLayer = new VectorLayer({
      source: rowBoxes,
      style: (feature) => (feature.getId() === hoveredRow ? hotspotStyles.hover : hotspotStyles.idle),
      visible: false,
    });
    const chosenBox = new VectorSource<Feature<Polygon>>();
    const chosenLayer = new VectorLayer({
      source: chosenBox,
      style: new Style({
        fill: new Fill({ color: tokenColor(target, "--primary", 0.12) }),
        stroke: new Stroke({ color: colors.primary, width: 3 }),
      }),
    });

    const view = new View({
      projection,
      center: getCenter(extent),
      extent: buffer(extent, Math.max(width, height) / 2),
      showFullExtent: true,
      minResolution: 1 / 16,
      maxResolution: Math.max(width, height) / 200,
    });
    const map = new OlMap({
      target,
      layers: [background, hotspotLayer, shapesLayer, labelsLayer, chosenLayer, scaleLayer, sketchLayer],
      view,
      controls: [],
      interactions: defaultInteractions({
        doubleClickZoom: false,
        keyboard: false,
        altShiftDragRotate: false,
        pinchRotate: false,
        shiftDragZoom: false,
      }),
    });
    const fitAll = () => view.fit(extent, { padding: [24, 24, 24, 24], duration: prefersReducedMotion() ? 0 : 200 });
    view.fit(extent, { padding: [24, 24, 24, 24] });

    handle.current = {
      fit: fitAll,
      zoomIn: () => view.animate({ zoom: (view.getZoom() ?? 0) + 1, duration: prefersReducedMotion() ? 0 : 150 }),
      zoomOut: () => view.animate({ zoom: (view.getZoom() ?? 0) - 1, duration: prefersReducedMotion() ? 0 : 150 }),
    };

    // The document mirrored as features, updated by reference (Immer keeps unchanged entries identical).
    const shapeFeatures = new Map<string, { shape: Shape; feature: Feature<Polygon> }>();
    const labelFeatures = new Map<string, { label: Label; feature: Feature<Point> }>();
    const polygonOf = (points: readonly Pt[]) => new Polygon([[...points.map(toOl), toOl(points[0]!)]]);
    const syncShapes = (doc: MapDoc) => {
      const seen = new Set<string>();
      for (const shape of doc.shapes) {
        seen.add(shape.id);
        const entry = shapeFeatures.get(shape.id);
        if (!entry) {
          const feature = new Feature({ geometry: polygonOf(shape.points) });
          feature.setId(shape.id);
          feature.set("shape", shape, true);
          shapes.addFeature(feature);
          shapeFeatures.set(shape.id, { shape, feature });
        } else if (entry.shape !== shape) {
          if (entry.shape.points !== shape.points) entry.feature.setGeometry(polygonOf(shape.points));
          entry.feature.set("shape", shape, true);
          entry.feature.changed();
          entry.shape = shape;
        }
      }
      for (const [id, entry] of shapeFeatures) {
        if (seen.has(id)) continue;
        shapes.removeFeature(entry.feature);
        shapeFeatures.delete(id);
      }
    };
    const syncLabels = (doc: MapDoc) => {
      const seen = new Set<string>();
      for (const entry of doc.labels) {
        seen.add(entry.id);
        const known = labelFeatures.get(entry.id);
        if (!known) {
          const feature = new Feature({ geometry: new Point(toOl(entry.at)) });
          feature.setId(entry.id);
          feature.set("label", entry, true);
          labels.addFeature(feature);
          labelFeatures.set(entry.id, { label: entry, feature });
        } else if (known.label !== entry) {
          if (known.label.at !== entry.at) known.feature.setGeometry(new Point(toOl(entry.at)));
          known.feature.set("label", entry, true);
          known.feature.changed();
          known.label = entry;
        }
      }
      for (const [id, known] of labelFeatures) {
        if (seen.has(id)) continue;
        labels.removeFeature(known.feature);
        labelFeatures.delete(id);
      }
    };
    const syncScale = (doc: MapDoc) => {
      scaleSource.clear(true);
      if (doc.scaleLine)
        scaleSource.addFeature(
          new Feature({ geometry: new LineString([toOl(doc.scaleLine.a), toOl(doc.scaleLine.b)]) }),
        );
    };
    /** After a gesture, puts features back where the document says, whether or not the command changed it. */
    const restore = (ids: Iterable<string>) => {
      for (const id of ids) {
        const shapeEntry = shapeFeatures.get(id);
        if (shapeEntry) shapeEntry.feature.setGeometry(polygonOf(shapeEntry.shape.points));
        const labelEntry = labelFeatures.get(id);
        if (labelEntry) labelEntry.feature.setGeometry(new Point(toOl(labelEntry.label.at)));
      }
    };
    const syncRows = (doc: MapDoc) => {
      rowBoxes.clear(true);
      rowBoxes.addFeatures(
        doc.planTable.flatMap((row) => {
          if (!row.box) return [];
          const feature = new Feature(boxPolygon(row.box));
          feature.setId(row.id);
          return [feature];
        }),
      );
    };
    const syncChosenRow = (doc: MapDoc, rowId: string | null) => {
      chosenBox.clear(true);
      const box = doc.planTable.find((row) => row.id === rowId)?.box;
      if (box) chosenBox.addFeature(new Feature(boxPolygon(box)));
    };
    const hotspotsActive = () => store.getState().tool === "select" && store.getState().showTableOnPlan;
    const setHoveredRow = (rowId: string | null) => {
      if (rowId === hoveredRow) return;
      hoveredRow = rowId;
      if (rowId) target.dataset.hotspot = "true";
      else delete target.dataset.hotspot;
      hotspotLayer.changed();
    };
    const syncHotspots = () => {
      hotspotLayer.setVisible(hotspotsActive());
      if (!hotspotsActive()) setHoveredRow(null);
    };

    syncShapes(store.getState().doc);
    syncLabels(store.getState().doc);
    syncScale(store.getState().doc);
    syncRows(store.getState().doc);
    syncChosenRow(store.getState().doc, store.getState().selectedRowId);
    syncHotspots();

    // Space plus drag pans with any tool (AC-4).
    let spaceDown = false;
    const original = (event: MapBrowserEvent) => event.originalEvent as PointerEvent;
    /** A plain primary press: Shift is allowed (it locks angles or adds to the selection), other modifiers are not. */
    const plainPress: Condition = (event) => {
      const pointer = original(event);
      return primaryAction(event) && !spaceDown && !pointer.ctrlKey && !pointer.metaKey && !pointer.altKey;
    };

    const selectedFeatures = new Collection<Feature<Geometry>>();
    const syncSelectedFeatures = () => {
      selectedFeatures.clear();
      for (const id of selected) {
        const feature = shapeFeatures.get(id)?.feature ?? labelFeatures.get(id)?.feature;
        if (feature) selectedFeatures.push(feature);
      }
    };

    /** A press on a corner: like `plainPress`, but Alt is allowed, so Modify records the corner Alt plus click removes. */
    const cornerPress: Condition = (event) => {
      const pointer = original(event);
      return primaryAction(event) && !spaceDown && !pointer.ctrlKey && !pointer.metaKey;
    };

    const snap = new Snap({ source: shapes, pixelTolerance: SNAP_PX });
    // Corners: a corner shared by touching shapes moves in all of them; Alt plus click removes one.
    const modify = new Modify({
      source: shapes,
      condition: cornerPress,
      insertVertexCondition: () => false,
      pixelTolerance: SNAP_PX,
      sharedVerticesEqual: sameCorner,
      style: new Style({
        image: new CircleStyle({
          radius: 6,
          fill: new Fill({ color: colors.primary }),
          stroke: new Stroke({ color: colors.card, width: 2 }),
        }),
      }),
    });
    // Snap comes on only once a corner moves, so it missed the press and indexes each step of the drag at
    // once: the shapes being changed leave its index until the end, or a corner would snap to its own last
    // position and trail the pointer.
    modify.on("modifystart", (event) => {
      for (const feature of event.features.getArray()) snap.removeFeature(feature);
      snap.setActive(true);
    });
    modify.on("modifyend", (event) => {
      snap.setActive(false);
      for (const feature of event.features.getArray()) snap.addFeature(feature);
      const ids: string[] = [];
      const updates = event.features.getArray().flatMap((feature) => {
        const id = String(feature.getId());
        ids.push(id);
        const ring = (feature.getGeometry() as Polygon).getCoordinates()[0] ?? [];
        return [{ id, points: ring.slice(0, -1).map(fromOl) }];
      });
      store.getState().setOutlines(updates);
      restore(ids);
    });
    // Whole shapes and labels: drag the selection.
    const translate = new Translate({ features: selectedFeatures, condition: plainPress, hitTolerance: 3 });
    translate.on("translateend", (event) => {
      const dx = event.coordinate[0]! - event.startCoordinate[0]!;
      const dy = event.coordinate[1]! - event.startCoordinate[1]!;
      store.getState().moveSelection(dx, -dy);
      restore([...selected]);
    });
    // Ctrl plus drag selects with a box; Shift as well adds to the selection.
    const dragBox = new DragBox({
      condition: (event) => primaryAction(event) && (original(event).ctrlKey || original(event).metaKey),
    });
    dragBox.on("boxend", (event) => {
      const box = dragBox.getGeometry().getExtent();
      const ids: string[] = [];
      shapes.forEachFeatureIntersectingExtent(box, (feature) => void ids.push(String(feature.getId())));
      labels.forEachFeatureIntersectingExtent(box, (feature) => void ids.push(String(feature.getId())));
      const additive = (event.mapBrowserEvent?.originalEvent as PointerEvent | undefined)?.shiftKey;
      store.getState().select(ids, additive ? "add" : "replace");
    });
    const rectangleDraw = rectangleTool(sketch, plainPress, (a, b) => {
      const first = fromOl(a);
      const second = fromOl(b);
      if (Math.abs(first[0] - second[0]) < 2 || Math.abs(first[1] - second[1]) < 2) return;
      store.getState().addShape(rectangle(first, second));
    });

    // Shift locks the segment being drawn to 0, 45, or 90 degrees from the last placed point (AC-4).
    let sketchFeature: Feature | null = null;
    const anchor = (): number[] | null => {
      const geometry = sketchFeature?.getGeometry();
      if (geometry instanceof Polygon) {
        const ring = geometry.getCoordinates()[0] ?? [];
        return ring.length >= 3 ? ring[ring.length - 3]! : null;
      }
      if (geometry instanceof LineString) {
        const line = geometry.getCoordinates();
        return line.length >= 2 ? line[line.length - 2]! : null;
      }
      return null;
    };
    const angleLock = new Interaction({
      handleEvent: (event) => {
        const pointer = event.type.startsWith("pointer") || event.type.endsWith("click");
        const from = pointer && original(event).shiftKey ? anchor() : null;
        if (from && event.coordinate) {
          const dx = event.coordinate[0]! - from[0]!;
          const dy = event.coordinate[1]! - from[1]!;
          const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
          const length = dx * Math.cos(angle) + dy * Math.sin(angle);
          event.coordinate = [from[0]! + length * Math.cos(angle), from[1]! + length * Math.sin(angle)];
          event.pixel = map.getPixelFromCoordinate(event.coordinate);
        }
        return true;
      },
    });

    let draw: Draw | null = null;
    const newDraw = (type: "Polygon" | "LineString", onEnd: (coordinates: number[][]) => void) => {
      const created = new Draw({
        type,
        condition: plainPress,
        freehandCondition: () => false,
        maxPoints: type === "Polygon" ? MAX_POINTS : 2,
        stopClick: true,
      });
      created.on("drawstart", (event) => {
        sketchFeature = event.feature;
      });
      created.on("drawabort", () => {
        sketchFeature = null;
      });
      created.on("drawend", (event) => {
        sketchFeature = null;
        const geometry = event.feature.getGeometry();
        if (geometry instanceof Polygon) onEnd((geometry.getCoordinates()[0] ?? []).slice(0, -1));
        else if (geometry instanceof LineString) onEnd(geometry.getCoordinates());
      });
      return created;
    };
    const lineEnds = (coordinates: number[][]): { a: Pt; b: Pt } | null => {
      const [a, b] = coordinates;
      if (!a || !b) return null;
      const line = { a: fromOl(a), b: fromOl(b) };
      return line.a[0] !== line.b[0] || line.a[1] !== line.b[1] ? line : null;
    };

    let active: Interaction[] = [];
    const setTool = (tool: Tool, readOnly: boolean) => {
      for (const interaction of active) map.removeInteraction(interaction);
      active = [];
      draw = null;
      sketchFeature = null;
      rectangleDraw.abort();
      target.dataset.tool = readOnly && tool !== "pan" ? "select" : tool;
      // Interactions run last added first: Snap then the angle lock adjust a point before the tool sees it.
      const activate = (...interactions: Interaction[]) => {
        for (const interaction of interactions) {
          map.addInteraction(interaction);
          active.push(interaction);
        }
      };
      if (tool === "select") {
        activate(dragBox);
        if (!readOnly) {
          activate(translate, modify, snap);
          snap.setActive(false);
        }
        return;
      }
      if (readOnly) return;
      snap.setActive(true);
      if (tool === "rectangle") {
        activate(rectangleDraw.interaction, snap);
      } else if (tool === "polygon") {
        draw = newDraw("Polygon", (coordinates) => {
          const points = coordinates.map(fromOl).filter((point, index, all) => {
            const next = all[(index + 1) % all.length]!;
            return point[0] !== next[0] || point[1] !== next[1];
          });
          if (points.length >= 3 && polygonArea(points) >= 1) store.getState().addShape(points);
        });
        activate(draw, angleLock, snap);
      } else if (tool === "splitLine" || tool === "scale" || tool === "north") {
        draw = newDraw("LineString", (coordinates) => {
          const line = lineEnds(coordinates);
          if (!line) return;
          const state = store.getState();
          if (tool === "splitLine") state.splitSelectionByLine(line.a, line.b);
          else if (tool === "scale") state.setPendingScale(line);
          else state.setNorth(bearing(line.a, line.b));
        });
        activate(draw, angleLock, snap);
      }
    };
    setTool(store.getState().tool, store.getState().readOnly);

    const hitAt = (pixel: number[], kind: "any" | "plot") =>
      map.forEachFeatureAtPixel(
        pixel,
        (feature) => {
          if (kind === "plot") {
            const shape = feature.get("shape") as Shape | undefined;
            return shape && isPlotShape(shape) ? feature : undefined;
          }
          return feature;
        },
        { layerFilter: (layer) => layer === labelsLayer || layer === shapesLayer, hitTolerance: 3 },
      );

    /** The table row box under the pointer, when the boxes are active and no shape is there (shapes win). */
    const rowAt = (pixel: number[]) =>
      hotspotsActive() && !hitAt(pixel, "any")
        ? map.forEachFeatureAtPixel(pixel, (feature) => feature, { layerFilter: (layer) => layer === hotspotLayer })
        : undefined;

    map.on("pointermove", (event) => {
      if (event.dragging || !hotspotsActive()) return setHoveredRow(null);
      const row = rowAt(event.pixel);
      setHoveredRow(row ? String(row.getId()) : null);
    });

    map.on("click", (event) => {
      const state = store.getState();
      const pointer = event.originalEvent as MouseEvent;
      if (state.tool === "select") {
        const hit = hitAt(event.pixel, "any");
        const additive = pointer.shiftKey || pointer.ctrlKey || pointer.metaKey;
        const row = hit ? undefined : rowAt(event.pixel);
        if (hit) state.select([String(hit.getId())], additive ? "toggle" : "replace");
        else if (row) state.selectRow(String(row.getId()));
        else if (!additive) state.select([]);
      } else if (state.tool === "autoNumber") {
        const hit = hitAt(event.pixel, "plot");
        if (hit) state.pickForRow(String(hit.getId()));
      } else if (state.tool === "label" && !state.readOnly) {
        const resolution = view.getResolution() ?? 1;
        state.setPendingLabel({
          at: fromOl(event.coordinate),
          sizePx: Math.min(2000, Math.max(1, Math.round(16 * resolution * 100) / 100)),
        });
      }
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (isTyping(event)) return;
      if (event.code === "Space" && !event.repeat) {
        spaceDown = true;
        target.dataset.space = "true";
        if (event.target === document.body || target.contains(event.target as Node)) event.preventDefault();
      } else if (event.key === "Escape") {
        draw?.abortDrawing();
        rectangleDraw.abort();
        if (store.getState().tool === "autoNumber") store.getState().closeRowPick();
      } else if (event.key === "Enter" && draw && sketchFeature?.getGeometry() instanceof Polygon) {
        const ring = (sketchFeature.getGeometry() as Polygon).getCoordinates()[0] ?? [];
        if (ring.length - 2 >= 3) {
          event.preventDefault();
          draw.finishDrawing();
        }
      }
    };
    const releaseSpace = () => {
      spaceDown = false;
      delete target.dataset.space;
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") releaseSpace();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", releaseSpace);

    const unsubscribe = store.subscribe((state: EditorState, previous: EditorState) => {
      if (state.doc !== previous.doc) {
        syncShapes(state.doc);
        if (state.doc.labels !== previous.doc.labels) syncLabels(state.doc);
        if (state.doc.scaleLine !== previous.doc.scaleLine) syncScale(state.doc);
        if (state.doc.planTable !== previous.doc.planTable) syncRows(state.doc);
      }
      if (state.selectedRowId !== previous.selectedRowId || state.doc.planTable !== previous.doc.planTable) {
        syncChosenRow(state.doc, state.selectedRowId);
      }
      if (state.tool !== previous.tool || state.showTableOnPlan !== previous.showTableOnPlan) syncHotspots();
      if (state.reviewMarks !== previous.reviewMarks) {
        marks = state.reviewMarks;
        shapesLayer.changed();
      }
      if (state.selection !== previous.selection || state.doc !== previous.doc) {
        selected = new Set(state.selection);
        syncSelectedFeatures();
        shapesLayer.changed();
        labelsLayer.changed();
      }
      if (state.rowPick !== previous.rowPick || state.numberPreview !== previous.numberPreview) {
        picked = new Set([state.rowPick?.firstId, state.rowPick?.lastId].filter((id): id is string => !!id));
        preview = state.numberPreview;
        shapesLayer.changed();
      }
      if (state.tool !== previous.tool || state.readOnly !== previous.readOnly) setTool(state.tool, state.readOnly);
      if (state.opacity !== previous.opacity) background.setOpacity(state.opacity);
      if (state.focus !== previous.focus && state.focus) {
        const points = state.focus.shapeIds.flatMap((id) => shapeFeatures.get(id)?.shape.points.map(toOl) ?? []);
        // A table row with no plot centres its box instead (spec 0008, AC-14).
        const area =
          points.length > 0 ? boundingExtent(points) : state.focus.box ? boxPolygon(state.focus.box).getExtent() : null;
        if (area) {
          view.fit(buffer(area, 40), {
            padding: [48, 48, 48, 48],
            maxZoom: (view.getZoom() ?? 0) + 3,
            duration: prefersReducedMotion() ? 0 : 250,
          });
        }
      }
    });

    const resize = new ResizeObserver(() => map.updateSize());
    resize.observe(target);

    return () => {
      unsubscribe();
      resize.disconnect();
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", releaseSpace);
      handle.current = null;
      map.setTarget(undefined);
      map.dispose();
    };
  }, [backgroundUrl, width, height, store]);

  return (
    <div
      ref={container}
      role="region"
      aria-label={label}
      tabIndex={0}
      data-tool="select"
      className={cn(
        "map-editor-canvas focus-ring absolute inset-0 bg-muted",
        "data-[tool=label]:cursor-text data-[tool=pan]:cursor-grab",
        "data-[tool=autoNumber]:cursor-pointer data-[tool=north]:cursor-crosshair data-[tool=polygon]:cursor-crosshair",
        "data-[tool=rectangle]:cursor-crosshair data-[tool=scale]:cursor-crosshair data-[tool=splitLine]:cursor-crosshair",
        "data-hotspot:cursor-pointer data-space:cursor-grab",
      )}
    />
  );
}
