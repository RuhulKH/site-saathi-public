"use client";

import type { Pt, ShapeKind } from "@site-saathi/api/modules/maps/doc";
import { boundsOf } from "@site-saathi/api/modules/maps/geometry";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { Button } from "@site-saathi/ui/components/button";
import { StatusPatternDefs, statusPatternId } from "@site-saathi/ui/components/status-pattern-defs";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { cn } from "@site-saathi/ui/lib/utils";
import type { inferRouterOutputs } from "@trpc/server";
import { HandshakeIcon, MaximizeIcon, MinusIcon, NavigationIcon, PlusIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { memo, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type RefObject } from "react";

import { KIND_LOOK } from "@/lib/shape-kinds";

import {
  areaLabelsOf,
  fitScaleOf,
  flyViewOf,
  labelShows,
  labelSizesOf,
  labelSpotOf,
  LASSO_MIN_POINTS,
  plotsInLoop,
  scaleBarOf,
  shapePath,
  type LabelSpot,
  type Size,
} from "./map-geometry";
import { useMapZoom } from "./use-map-zoom";
import { DIM_OPACITY, FLY_MS, PLAN_OPACITY } from "./viewer-rules";

/** The published map as `maps.published` returns it (spec 0007); the viewer only draws one that exists. */
export type ViewerMap = NonNullable<inferRouterOutputs<AppRouter>["maps"]["published"]>;

/**
 * The map's size before the browser measures it. The server render and the first browser render
 * both draw for it, so they match; a phone sized guess, since buyers mostly look on phones.
 */
const ASSUMED_VIEWPORT: Size = { width: 400, height: 480 };

/** Shapes that are not plots, drawn under the plots in this order (spec 0009, "Map view"). */
const AREA_ORDER: Record<Exclude<ShapeKind, "plot">, number> = { other: 0, amenity: 1, road: 2, garden: 3 };

/** Plot fills while the plan drawing shows, so it shows through (AC-13). */
const FILL_OVER_PLAN = 0.55;

/** An outline's width on screen, whatever the zoom. */
const OUTLINE_PX = 1.5;

/** A map text label's halo, as a share of its font size. */
const HALO_SHARE = 0.16;

/** A zoom button or key zooms by this much (AC-4, AC-19). */
const ZOOM_STEP = 1.5;
/** An arrow key moves the map by this share of the view (AC-19). */
const PAN_STEP = 0.15;

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-PAN_STEP, 0],
  ArrowRight: [PAN_STEP, 0],
  ArrowUp: [0, -PAN_STEP],
  ArrowDown: [0, PAN_STEP],
};

/** Below 768px the plot panel is a bottom sheet, so a selected plot moves up above it (AC-5). */
export const isPhone = () => !(window.matchMedia?.("(min-width: 768px)").matches ?? true);

/**
 * `zoom: false` only moves the plot into view. `reveal` first scrolls a phone's page so the map is at
 * the top, so the plot really sits above the bottom sheet (AC-5); a search leaves it off, so the search
 * box stays on screen while typing.
 */
export type FlyOptions = { zoom?: boolean; reveal?: boolean };

/** What the Plots screen can ask of the map. */
export type MapControls = {
  /**
   * Flies to the plot (AC-6, AC-10, AC-11, AC-12); `zoom: false` only moves it into view. False when
   * the plot has no shape on the map.
   */
  flyTo: (plotId: string, options?: FlyOptions) => boolean;
  /** Focus back on the map, as the plot panel closes (AC-19). */
  focus: () => void;
};

type DrawnShape = { id: string; kind: ShapeKind; plotId: string | null; label: string | null; points: Pt[]; d: string };

type SiteMapProps = {
  map: ViewerMap;
  /** Each plot's number by id, from `plots.list`. */
  numbers: ReadonlyMap<string, string>;
  /** Each plot's live status by id. A shape whose plot has none is drawn neutral and does nothing. */
  statuses: ReadonlyMap<string, PlotStatus>;
  /** The plots the search and filters match, or null when nothing narrows them; the others dim. */
  matches: ReadonlySet<string> | null;
  selectedId: string | null;
  /** A customer's own active hold, outlined and tagged "Your hold" (AC-10); null for everyone else. */
  ownHoldId: string | null;
  /**
   * Spec 0014, AC-3: the plots picked in Select mode, each outlined with a check mark, never by color alone. The List
   * carries the same picks in its tiles' names, for the keyboard.
   */
  pickedIds?: ReadonlySet<string>;
  /**
   * Spec 0015, AC-7: a broker's own live allocated plots, each marked by a badge with an icon in its corner, never by
   * color alone. The List names them "Yours", for the keyboard and screen readers.
   */
  mineIds?: ReadonlySet<string>;
  /**
   * Spec 0015, AC-5: while set, a freehand loop drawn with the pointer or a finger picks every plot whose number label
   * point lies inside it, and taps on the map do nothing. Pick by number and Space in the List are its keyboard path.
   */
  onLasso?: ((plotIds: string[]) => void) | null;
  /**
   * The plan drawing behind the shapes while Show plan is on (AC-13): it downloads only then. Leaving
   * it out removes the image and stops a download in flight.
   */
  planImage: { href: string; onLoad: () => void; onError: () => void } | null;
  onSelect: (plotId: string) => void;
  controls: RefObject<MapControls | null>;
  className?: string;
};

/**
 * The published map as SVG (spec 0009, AC-3): drawn in background pixels inside a `meet` viewBox, so
 * the server's HTML is already the whole site fitted to the screen. Plots are filled and patterned by
 * their live status and labelled with their number; roads, gardens, and other areas are styled by
 * kind. Tapping a plot selects it (AC-5).
 */
export function SiteMap({
  map,
  numbers,
  statuses,
  matches,
  selectedId,
  ownHoldId,
  pickedIds,
  mineIds,
  onLasso = null,
  planImage,
  onSelect,
  controls,
  className,
}: SiteMapProps) {
  const t = useTranslations("plots");
  const helpId = useId();
  const svg = useRef<SVGSVGElement>(null);
  const layer = useRef<SVGGElement>(null);
  const canvas = useMemo(
    () => ({ width: map.canvasWidth, height: map.canvasHeight }),
    [map.canvasWidth, map.canvasHeight],
  );
  const viewport = useElementSize(svg);
  const { view, mover } = useMapZoom(svg, layer, canvas);
  // Screen pixels per background pixel at the settled zoom: labels, patterns, and the scale bar follow it.
  const pxPerUnit = fitScaleOf(viewport ?? ASSUMED_VIEWPORT, canvas) * view.k;
  const scaleBar = scaleBarOf(pxPerUnit, map.scaleFtPerUnit);

  // Path data is built once per published version; a status change only changes one plot's fill.
  const shapes = useMemo<DrawnShape[]>(
    () => map.shapes.map((shape) => ({ ...shape, d: shapePath(shape.points) })),
    [map],
  );
  const areas = useMemo(
    () =>
      shapes
        .filter((shape): shape is DrawnShape & { kind: Exclude<ShapeKind, "plot"> } => shape.kind !== "plot")
        .toSorted((a, b) => AREA_ORDER[a.kind] - AREA_ORDER[b.kind]),
    [shapes],
  );
  const plots = useMemo(() => shapes.filter((shape) => shape.kind === "plot"), [shapes]);
  // Sized together, once per published version, so the server and the browser draw the same numbers.
  const plotLabels = useMemo(() => {
    const labelled = plots.flatMap((shape) => {
      const number = shape.plotId === null ? undefined : numbers.get(shape.plotId);
      return shape.plotId !== null && number !== undefined
        ? [{ plotId: shape.plotId, points: shape.points, text: number }]
        : [];
    });
    const sizes = labelSizesOf(labelled);
    return labelled.flatMap(({ plotId, points, text }) => {
      const size = sizes.get(plotId);
      return size === undefined ? [] : [{ plotId, text, ...labelSpotOf(points, text), size }];
    });
  }, [plots, numbers]);
  // Every plot number is capped at their median, so the largest drawn one is it: no area name grows past it.
  const areaLabels = useMemo(() => {
    const cap = plotLabels.length > 0 ? Math.max(...plotLabels.map((label) => label.size)) : null;
    return areaLabelsOf(
      areas.flatMap((shape) => {
        const text = shape.label?.trim();
        return text ? [{ id: shape.id, kind: shape.kind, points: shape.points, text }] : [];
      }),
      cap,
    );
  }, [areas, plotLabels]);
  const selected = selectedId === null ? null : plots.find((shape) => shape.plotId === selectedId);
  const held = ownHoldId === null ? null : plots.find((shape) => shape.plotId === ownHoldId);
  const heldTop = held ? boundsOf(held.points) : null;
  const dims = (plotId: string) => matches !== null && !matches.has(plotId);
  const picked = pickedIds ? plots.filter((shape) => shape.plotId !== null && pickedIds.has(shape.plotId)) : [];
  const mine = mineIds ? plots.filter((shape) => shape.plotId !== null && mineIds.has(shape.plotId)) : [];

  const flyTo = (plotId: string, { zoom = true, reveal = false }: FlyOptions = {}) => {
    const shape = plots.find((candidate) => candidate.plotId === plotId);
    const element = svg.current;
    if (!shape || !element) return false;
    if (reveal && isPhone()) element.scrollIntoView({ block: "start" });
    const size = {
      width: element.clientWidth || ASSUMED_VIEWPORT.width,
      height: element.clientHeight || ASSUMED_VIEWPORT.height,
    };
    const target = flyViewOf({
      box: boundsOf(shape.points),
      viewport: size,
      canvas,
      current: mover.current(),
      phone: isPhone(),
      zoom,
    });
    mover.moveTo(target, FLY_MS);
    return true;
  };

  useImperativeHandle(controls, () => ({ flyTo, focus: () => svg.current?.focus() }));

  // Spec 0015, AC-5: the loop being drawn, in screen pixels (for the background mapping) and relative to the map (to
  // draw it).
  const lassoPoints = useRef<{ x: number; y: number }[]>([]);
  const [lassoLine, setLassoLine] = useState<string | null>(null);
  const lassoOrigin = useRef({ left: 0, top: 0 });
  const addLassoPoint = (clientX: number, clientY: number) => {
    const last = lassoPoints.current.at(-1);
    if (last && Math.abs(last.x - clientX) + Math.abs(last.y - clientY) < LASSO_STEP_PX) return;
    lassoPoints.current = [...lassoPoints.current, { x: clientX, y: clientY }];
    const { left, top } = lassoOrigin.current;
    setLassoLine(lassoPoints.current.map(({ x, y }) => `${Math.round(x - left)},${Math.round(y - top)}`).join(" "));
  };
  const finishLasso = () => {
    const points = lassoPoints.current;
    lassoPoints.current = [];
    setLassoLine(null);
    // Screen pixels to background pixels through the zoom layer, wherever the map is panned and zoomed.
    const matrix = layer.current?.getScreenCTM()?.inverse();
    if (!matrix || !onLasso || points.length < LASSO_MIN_POINTS) return;
    const loop = points.map(({ x, y }): Pt => {
      const point = new DOMPoint(x, y).matrixTransform(matrix);
      return [point.x, point.y];
    });
    onLasso(plotsInLoop(plotLabels, loop));
  };

  return (
    <div data-slot="site-map" className={cn("relative rounded-lg border bg-background", className)}>
      <StatusPatternDefs scale={roundScale(1 / pxPerUnit)} />
      <svg
        ref={svg}
        viewBox={`0 0 ${map.canvasWidth} ${map.canvasHeight}`}
        preserveAspectRatio="xMidYMid meet"
        role="region"
        aria-label={t("map.label")}
        aria-describedby={helpId}
        // The map is one Tab stop (AC-19): keys move and zoom it once it has focus.
        tabIndex={0}
        // scroll-mt clears the sticky header when a phone tap scrolls the map to the top.
        className="focus-ring block size-full scroll-mt-20 touch-none rounded-lg select-none"
        onClick={(event) => {
          const plotId = (event.target as Element).closest("[data-plot-id]")?.getAttribute("data-plot-id");
          if (!plotId) return;
          // The bottom sheet covers a phone's lower screen: bring the map up, then the plot into its upper part.
          if (isPhone()) flyTo(plotId, { zoom: false, reveal: true });
          onSelect(plotId);
        }}
        onKeyDown={(event) => {
          const arrow = ARROWS[event.key];
          if (arrow) mover.panBy(...arrow);
          else if (event.key === "+" || event.key === "=") mover.zoomBy(ZOOM_STEP);
          else if (event.key === "-" || event.key === "_") mover.zoomBy(1 / ZOOM_STEP);
          else if (event.key === "0") mover.fit();
          else return;
          event.preventDefault();
        }}
      >
        <g ref={layer} data-layer="zoom">
          {planImage ? (
            <image
              data-layer="plan"
              href={planImage.href}
              width={map.canvasWidth}
              height={map.canvasHeight}
              preserveAspectRatio="none"
              opacity={PLAN_OPACITY}
              ref={(element) => listenForLoad(element, planImage)}
              className="pointer-events-none"
            />
          ) : null}
          <g data-layer="areas" strokeWidth={OUTLINE_PX} className="[&>path]:[vector-effect:non-scaling-stroke]">
            {areas.map((shape) => (
              <AreaPath key={shape.id} kind={shape.kind} d={shape.d} />
            ))}
          </g>
          <g
            data-layer="plots"
            strokeWidth={OUTLINE_PX}
            fillOpacity={planImage ? FILL_OVER_PLAN : undefined}
            className="stroke-plot-outline [&>path]:[vector-effect:non-scaling-stroke]"
          >
            {plots.map((shape) => {
              const status = shape.plotId === null ? undefined : statuses.get(shape.plotId);
              return (
                <PlotPath
                  key={shape.id}
                  d={shape.d}
                  plotId={status === undefined ? null : shape.plotId}
                  status={status ?? null}
                  dimmed={shape.plotId !== null && dims(shape.plotId)}
                />
              );
            })}
          </g>
          <g
            data-layer="labels"
            aria-hidden="true"
            textAnchor="middle"
            dominantBaseline="central"
            className="pointer-events-none font-semibold [&>text]:fill-(--plot-label)"
          >
            {plotLabels.map((label) =>
              labelShows(label.size, pxPerUnit) ? (
                <PlotLabel
                  key={label.plotId}
                  spot={label}
                  text={label.text}
                  status={statuses.get(label.plotId) ?? null}
                  dimmed={dims(label.plotId)}
                />
              ) : null,
            )}
          </g>
          <g
            data-layer="area-labels"
            aria-hidden="true"
            textAnchor="middle"
            dominantBaseline="central"
            className="pointer-events-none fill-heading stroke-card font-semibold [paint-order:stroke]"
          >
            {areaLabels.map((label) =>
              labelShows(label.size, pxPerUnit) ? (
                <text
                  key={label.id}
                  x={label.x}
                  y={label.y}
                  fontSize={label.size}
                  strokeWidth={label.size * HALO_SHARE}
                  transform={label.angle ? `rotate(${label.angle} ${label.x} ${label.y})` : undefined}
                >
                  {label.text}
                </text>
              ) : null,
            )}
            {map.labels.map((label) =>
              labelShows(label.sizePx, pxPerUnit) ? (
                <text
                  key={label.id}
                  x={label.at[0]}
                  y={label.at[1]}
                  fontSize={label.sizePx}
                  strokeWidth={label.sizePx * HALO_SHARE}
                  transform={
                    label.rotationDeg ? `rotate(${label.rotationDeg} ${label.at[0]} ${label.at[1]})` : undefined
                  }
                >
                  {label.text}
                </text>
              ) : null,
            )}
          </g>
          {held && heldTop ? (
            // Dashed, so it reads apart from the selection; two tone like it, for 3:1 on any background.
            <g data-layer="own-hold" fill="none" className="pointer-events-none">
              <g className="[&>path]:[vector-effect:non-scaling-stroke]">
                <path d={held.d} strokeWidth={7} className="stroke-card" />
                <path d={held.d} strokeWidth={3} strokeDasharray="6 4" className="stroke-heading" />
              </g>
              {/* The tag keeps its size on screen: drawn in screen pixels above the plot's box. */}
              <g
                transform={`translate(${(heldTop.minX + heldTop.maxX) / 2} ${heldTop.minY}) scale(${roundScale(1 / pxPerUnit)})`}
              >
                <rect
                  x={-tagWidth(t("map.yourHold")) / 2}
                  y={-TAG_HEIGHT - 6}
                  width={tagWidth(t("map.yourHold"))}
                  height={TAG_HEIGHT}
                  rx={6}
                  strokeWidth={1.5}
                  className="fill-card stroke-heading"
                />
                <text
                  y={-TAG_HEIGHT / 2 - 6}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={13}
                  className="fill-heading font-semibold"
                >
                  {t("map.yourHold")}
                </text>
              </g>
            </g>
          ) : null}
          {mine.length > 0 ? (
            <g data-layer="mine" className="pointer-events-none">
              {mine.map((shape) => {
                const box = boundsOf(shape.points);
                return (
                  // Kept at its size on screen, just inside the plot's top left corner, clear of the number.
                  <g
                    key={shape.id}
                    data-mine-plot={shape.plotId ?? undefined}
                    transform={`translate(${box.minX} ${box.minY}) scale(${roundScale(1 / pxPerUnit)})`}
                  >
                    <circle
                      cx={MINE_BADGE_INSET}
                      cy={MINE_BADGE_INSET}
                      r={9}
                      strokeWidth={2}
                      className="fill-heading stroke-card"
                    />
                    <HandshakeIcon
                      x={MINE_BADGE_INSET - 6}
                      y={MINE_BADGE_INSET - 6}
                      width={12}
                      height={12}
                      strokeWidth={2.5}
                      className="text-card"
                      aria-hidden="true"
                    />
                  </g>
                );
              })}
            </g>
          ) : null}
          {picked.length > 0 ? (
            <g data-layer="picked" fill="none" className="pointer-events-none">
              {picked.map((shape) => {
                const box = boundsOf(shape.points);
                return (
                  <g key={shape.id}>
                    <g className="[&>path]:[vector-effect:non-scaling-stroke]">
                      <path d={shape.d} strokeWidth={7} className="stroke-card" />
                      <path d={shape.d} strokeWidth={3} className="stroke-primary" />
                    </g>
                    {/* The check keeps its size on screen, centred on the plot's box. */}
                    <g
                      transform={`translate(${(box.minX + box.maxX) / 2} ${(box.minY + box.maxY) / 2}) scale(${roundScale(1 / pxPerUnit)})`}
                    >
                      <circle r={11} strokeWidth={2} className="fill-primary stroke-card" />
                      <path
                        d="M -5 0 L -1.5 3.5 L 5 -3.5"
                        strokeWidth={2.5}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="stroke-primary-foreground"
                      />
                    </g>
                  </g>
                );
              })}
            </g>
          ) : null}
          {selected ? (
            // Two tone, so it keeps 3:1 on the plain map and on the plan drawing (AC-19).
            <g
              data-layer="selection"
              fill="none"
              className="pointer-events-none [&>path]:[vector-effect:non-scaling-stroke]"
            >
              <path d={selected.d} strokeWidth={7} className="stroke-card" />
              <path d={selected.d} strokeWidth={3} className="stroke-primary" />
            </g>
          ) : null}
        </g>
      </svg>
      <p id={helpId} hidden>
        {t("map.help")}
      </p>

      {onLasso ? (
        // Pointer and touch only, so hidden from screen readers; Pick by number and the List are the keyboard path.
        <div
          data-layer="lasso"
          aria-hidden="true"
          className="absolute inset-0 cursor-crosshair touch-none rounded-lg"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            const box = event.currentTarget.getBoundingClientRect();
            lassoOrigin.current = { left: box.left, top: box.top };
            lassoPoints.current = [];
            addLassoPoint(event.clientX, event.clientY);
          }}
          onPointerMove={(event) => {
            if (lassoPoints.current.length > 0) addLassoPoint(event.clientX, event.clientY);
          }}
          onPointerUp={finishLasso}
          onPointerCancel={() => {
            lassoPoints.current = [];
            setLassoLine(null);
          }}
        >
          {lassoLine ? (
            <svg className="pointer-events-none size-full overflow-visible">
              <polyline points={lassoLine} fill="none" strokeWidth={5} className="stroke-card" />
              <polyline
                points={lassoLine}
                strokeWidth={2.5}
                strokeDasharray="6 4"
                className="fill-primary/10 stroke-primary"
              />
            </svg>
          ) : null}
        </div>
      ) : null}

      {map.northDeg !== null ? (
        <div
          role="img"
          aria-label={t("map.northValue", { degrees: map.northDeg })}
          className="pointer-events-none absolute top-3 right-3 flex flex-col items-center gap-0.5 rounded-lg border bg-card px-2 py-1.5 shadow-card"
        >
          <NavigationIcon
            aria-hidden="true"
            className="size-6 fill-primary text-primary"
            style={{ transform: `rotate(${map.northDeg - 45}deg)` }}
          />
          <span aria-hidden="true" className="text-xs font-bold text-heading">
            {t("map.north")}
          </span>
        </div>
      ) : null}

      <div
        role="img"
        aria-label={t("map.scaleLabel", { feet: scaleBar.feet })}
        className="pointer-events-none absolute bottom-3 left-3 flex flex-col gap-1 rounded-lg border bg-card/95 px-3 py-2 shadow-card"
      >
        <span aria-hidden="true" className="text-sm font-semibold text-heading tabular-nums">
          {t("map.scale", { feet: scaleBar.feet })}
        </span>
        <span
          aria-hidden="true"
          className="h-2 border-x-2 border-b-2 border-heading"
          style={{ width: `${Math.round(scaleBar.px)}px` }}
        />
      </div>

      <div className="absolute right-3 bottom-3 flex flex-col gap-1 rounded-lg border bg-card p-1 shadow-card">
        <Button variant="ghost" size="icon" aria-label={t("map.zoomIn")} onClick={() => mover.zoomBy(ZOOM_STEP)}>
          <PlusIcon aria-hidden="true" />
        </Button>
        <Button variant="ghost" size="icon" aria-label={t("map.zoomOut")} onClick={() => mover.zoomBy(1 / ZOOM_STEP)}>
          <MinusIcon aria-hidden="true" />
        </Button>
        <Button variant="ghost" size="icon" aria-label={t("map.fit")} onClick={() => mover.fit()}>
          <MaximizeIcon aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}

/**
 * The drawing's load and error events, as plain DOM listeners: they fire a task after the element is in
 * the page, so listening from the ref is never too late. Returns the ref's cleanup.
 */
function listenForLoad(element: SVGImageElement | null, image: { onLoad: () => void; onError: () => void }) {
  if (!element) return;
  element.addEventListener("load", image.onLoad);
  element.addEventListener("error", image.onError);
  return () => {
    element.removeEventListener("load", image.onLoad);
    element.removeEventListener("error", image.onError);
  };
}

/** The lasso adds a point once the pointer has moved this far, in screen pixels (spec 0015, AC-5). */
const LASSO_STEP_PX = 4;

/** How far inside a plot's top left corner a broker's Yours badge sits, in screen pixels (spec 0015). */
const MINE_BADGE_INSET = 12;

/** The "Your hold" tag's height in screen pixels; its width follows the text (13px semibold). */
const TAG_HEIGHT = 24;
const tagWidth = (text: string) => Math.round(text.length * 7.4 + 18);

/** Pattern scales with 3 significant digits, so a tiny resize does not redraw every pattern. */
function roundScale(scale: number): number {
  return Number(scale.toPrecision(3));
}

const AreaPath = memo(function AreaPath({ kind, d }: { kind: ShapeKind; d: string }) {
  const { token, dash } = KIND_LOOK[kind];
  return (
    <path
      d={d}
      style={{ fill: `var(${token})`, fillOpacity: 0.12, stroke: `var(${token})`, strokeDasharray: dash?.join(" ") }}
    />
  );
});

/** One plot: filled and patterned by status, or neutral (no `data-plot-id`, so taps pass) without one. */
const PlotPath = memo(function PlotPath({
  d,
  plotId,
  status,
  dimmed,
}: {
  d: string;
  plotId: string | null;
  status: PlotStatus | null;
  dimmed: boolean;
}) {
  return (
    <path
      d={d}
      data-plot-id={plotId ?? undefined}
      data-status={status ?? undefined}
      fill={status ? `url(#${statusPatternId(status)})` : undefined}
      opacity={dimmed ? DIM_OPACITY : undefined}
      className={status ? "cursor-pointer" : "fill-muted"}
    />
  );
});

/** A plot's number only (design.md), in its status label color. */
const PlotLabel = memo(function PlotLabel({
  spot,
  text,
  status,
  dimmed,
}: {
  spot: LabelSpot;
  text: string;
  status: PlotStatus | null;
  dimmed: boolean;
}) {
  return (
    <text
      x={spot.x}
      y={spot.y}
      fontSize={spot.size}
      data-plot-status={status ?? undefined}
      opacity={dimmed ? DIM_OPACITY : undefined}
    >
      {text}
    </text>
  );
});

/** The element's content box, once the browser has laid it out; null on the server and before that. */
function useElementSize(ref: RefObject<Element | null>): Size | null {
  const [size, setSize] = useState<Size | null>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const box = entry?.contentRect;
      if (box && box.width > 0 && box.height > 0) setSize({ width: box.width, height: box.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}
