// The map viewer's tuning (spec 0009, "Configuration required"). Sizes are CSS pixels on screen
// unless named otherwise; the map itself is drawn in background pixels.

/** How far in past Fit the map zooms (AC-4). */
export const MAX_ZOOM_FACTOR = 12;
/** A plot number or map text label shows only while its text is at least this tall on screen (AC-4). */
export const LABEL_MIN_PX = 9;
/** A plot number is this share of the largest that fits inside its plot, a margin to the outline (AC-3). */
export const LABEL_FILL = 0.8;
/** An area's name tries the centres of this many by this many cells over its shape for the roomiest spot (AC-3). */
export const AREA_LABEL_GRID = 10;
/** Plots that don't match the search or filters (AC-6, AC-7). */
export const DIM_OPACITY = 0.3;
/** The plan drawing behind the shapes (AC-13). */
export const PLAN_OPACITY = 0.45;
/** A fly to's length; none under reduced motion (AC-4). */
export const FLY_MS = 600;
/** A fly to zooms until the plot's box fills this share of the map's shorter side. */
export const FLY_FILL = 0.4;
/** A search that names one plot flies there once typing has stopped this long (AC-6). */
export const SEARCH_SETTLE_MS = 300;
/** The scale bar's longest length (AC-3). */
export const SCALE_BAR_MAX_PX = 120;
