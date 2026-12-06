"use client";

import { select } from "d3-selection";
import "d3-transition";
import { zoom, zoomIdentity, zoomTransform, type D3ZoomEvent, type ZoomBehavior } from "d3-zoom";
import { useEffect, useRef, useState, type RefObject } from "react";

import { FIT_VIEW, zoomTarget, type Size, type View } from "./map-geometry";
import { MAX_ZOOM_FACTOR } from "./viewer-rules";

/** How far past the site the map can be dragged, as a share of its size on each side (AC-4). */
const PAN_MARGIN = 0.2;
/** A zoom button's or Fit's animation. */
const ZOOM_MS = 250;
/** A move that ends within this of its target scale reached it. */
const PENDING_TOLERANCE = 1e-6;

type Zoomer = ZoomBehavior<SVGSVGElement, unknown>;
type ZoomEvent = D3ZoomEvent<SVGSVGElement, unknown>;

export const prefersReducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export type MapMover = {
  /**
   * Zooms by `factor` around the map's centre, from where a running zoom is heading, so quick presses
   * add up (AC-4); animated unless motion is reduced.
   */
  zoomBy: (factor: number) => void;
  /** Moves by a share of the view at once: `dx` 1 is one view width to the right (arrow keys). */
  panBy: (dx: number, dy: number) => void;
  /** Back to the whole site. */
  fit: () => void;
  /** Moves to `view` over `ms`; at once when motion is reduced. */
  moveTo: (view: View, ms: number) => void;
  /** The view right now, mid gesture included. */
  current: () => View;
};

/**
 * d3-zoom on the map (spec 0009, "Pan and zoom"): drag, pinch, wheel, and double tap, from Fit to
 * `MAX_ZOOM_FACTOR`, never dragged far past the site. The svg's viewBox is d3-zoom's extent, so its
 * identity transform is Fit. Each frame moves the layer's `transform` directly, with no React render;
 * the settled view comes back through `view` for labels, patterns, and the scale bar. A republish of
 * the same size keeps the view (clamped to the limits); a new size starts again at Fit. Any gesture
 * interrupts a running move.
 */
export function useMapZoom(
  svg: RefObject<SVGSVGElement | null>,
  layer: RefObject<SVGGElement | null>,
  canvas: Size,
): { view: View; mover: MapMover } {
  const [view, setView] = useState<View>(FIT_VIEW);
  const zoomer = useRef<Zoomer | null>(null);
  const sized = useRef<Size | null>(null);
  // The scale the running animated move is heading to, so a quick press builds on it (AC-4); null otherwise.
  const pending = useRef<number | null>(null);
  const { width, height } = canvas;

  useEffect(() => {
    const element = svg.current;
    const group = layer.current;
    if (!element || !group) return;
    pending.current = null;
    const behavior: Zoomer = zoom<SVGSVGElement, unknown>()
      // The viewBox, as d3-zoom would read it itself, so the identity transform is Fit.
      .extent([
        [0, 0],
        [width, height],
      ])
      .scaleExtent([1, MAX_ZOOM_FACTOR])
      .translateExtent([
        [-width * PAN_MARGIN, -height * PAN_MARGIN],
        [width * (1 + PAN_MARGIN), height * (1 + PAN_MARGIN)],
      ])
      // A gesture (drag, wheel, pinch, double tap) starts from where the map is.
      .on("start", (event: ZoomEvent) => {
        if (event.sourceEvent) pending.current = null;
      })
      .on("zoom", (event: ZoomEvent) => group.setAttribute("transform", event.transform.toString()))
      .on("end", (event: ZoomEvent) => {
        const { k, x, y } = event.transform;
        // d3-zoom also ends a move a newer one interrupts; only one that reached its target is done.
        if (pending.current !== null && Math.abs(k - pending.current) < PENDING_TOLERANCE) pending.current = null;
        setView((settled) => (settled.k === k && settled.x === x && settled.y === y ? settled : { k, x, y }));
      });
    const selection = select(element);
    selection.call(behavior);
    const sameSize = sized.current?.width === width && sized.current.height === height;
    sized.current = { width, height };
    behavior.transform(selection, sameSize ? zoomTransform(element) : zoomIdentity);
    zoomer.current = behavior;
    return () => {
      selection.interrupt().on(".zoom", null);
      zoomer.current = null;
      pending.current = null;
    };
  }, [svg, layer, width, height]);

  const run = (move: (behavior: Zoomer, element: SVGSVGElement) => void) => {
    const element = svg.current;
    const behavior = zoomer.current;
    if (element && behavior) move(behavior, element);
  };

  const moveTo = (target: View, ms: number) =>
    run((behavior, element) => {
      const transform = zoomIdentity.translate(target.x, target.y).scale(target.k);
      const selection = select(element);
      if (ms === 0 || prefersReducedMotion()) {
        pending.current = null;
        behavior.transform(selection.interrupt(), transform);
      } else {
        pending.current = target.k;
        behavior.transform(selection.transition().duration(ms), transform);
      }
    });

  const mover: MapMover = {
    zoomBy: (factor) =>
      run((behavior, element) => {
        const selection = select(element);
        const target = zoomTarget({ pending: pending.current, current: zoomTransform(element).k, factor });
        // With no point, scaleTo keeps the map's centre where it is, as scaleBy did.
        if (prefersReducedMotion()) {
          pending.current = null;
          behavior.scaleTo(selection.interrupt(), target);
        } else {
          pending.current = target;
          behavior.scaleTo(selection.transition().duration(ZOOM_MS), target);
        }
      }),
    panBy: (dx, dy) =>
      run((behavior, element) => {
        const { k } = zoomTransform(element);
        // The keys move at once, interrupting any running zoom, so there is nothing left to build on.
        pending.current = null;
        behavior.translateBy(select(element).interrupt(), (-dx * width) / k, (-dy * height) / k);
      }),
    fit: () => moveTo(FIT_VIEW, ZOOM_MS),
    moveTo,
    current: () => {
      const element = svg.current;
      if (!element) return FIT_VIEW;
      const { k, x, y } = zoomTransform(element);
      return { k, x, y };
    },
  };

  return { view, mover };
}
