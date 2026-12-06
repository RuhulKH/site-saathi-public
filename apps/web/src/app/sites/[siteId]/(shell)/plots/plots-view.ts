export const PLOTS_VIEWS = ["map", "list"] as const;

export type PlotsView = (typeof PLOTS_VIEWS)[number];

/** Each device remembers the last view the person picked (spec 0009, AC-2). */
export const VIEW_STORAGE_KEY = "site-saathi:plots:view";

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export function isPlotsView(value: unknown): value is PlotsView {
  return value === "map" || value === "list";
}

/** The view the address asks for: `view`, else the Map for a `plot` link (AC-2, AC-11); null when neither. */
export function urlViewOf(params: { view?: string | string[]; plot?: string | string[] }): PlotsView | null {
  const view = first(params.view);
  if (isPlotsView(view)) return view;
  return first(params.plot) ? "map" : null;
}

/**
 * Which view shows, first rule that applies (spec 0009, "Screen state"): with no published map the
 * List; the person's pick on this page or the address; the device's last pick; the Map.
 */
export function openingViewOf({
  hasMap,
  asked,
  stored,
}: {
  hasMap: boolean;
  asked: PlotsView | null;
  stored: PlotsView | null;
}): PlotsView {
  if (!hasMap) return "list";
  return asked ?? stored ?? "map";
}

/** The device's last pick, or null; a blocked store just means no memory. */
export function readStoredView(): PlotsView | null {
  try {
    const value = window.localStorage.getItem(VIEW_STORAGE_KEY);
    return isPlotsView(value) ? value : null;
  } catch {
    return null;
  }
}

/** Written only when the person picks a view, never by a fallback (AC-2). */
export function storeView(view: PlotsView): void {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    // No memory on this device; the view still changes.
  }
}

/** The current address with `view` set, for `history.replaceState` (no history entry, no server render). */
export function addressWithView(href: string, view: PlotsView): string {
  const url = new URL(href);
  url.searchParams.set("view", view);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** A plot's own address, for Copy link (spec 0009, AC-11): the number URL encoded, so `A-12` or `B 7/1` work. */
export function plotLinkOf(origin: string, siteId: string, plotNumber: string): string {
  return `${origin}/sites/${siteId}/plots?plot=${encodeURIComponent(plotNumber)}`;
}

/** Each device remembers whether the plan drawing shows behind the map (spec 0009, AC-13). */
export const SHOW_PLAN_STORAGE_KEY = "site-saathi:plots:show-plan";

/** True only when this device last turned Show plan on; it starts off. */
export function readStoredShowPlan(): boolean {
  try {
    return window.localStorage.getItem(SHOW_PLAN_STORAGE_KEY) === "on";
  } catch {
    return false;
  }
}

/** Written only when the person flips the switch. */
export function storeShowPlan(on: boolean): void {
  try {
    window.localStorage.setItem(SHOW_PLAN_STORAGE_KEY, on ? "on" : "off");
  } catch {
    // No memory on this device; the switch still works.
  }
}
