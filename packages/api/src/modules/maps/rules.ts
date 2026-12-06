// No server dependencies: the web app, the checks Web Worker, and the server all import these (spec 0007).
// The plan processor mirrors BACKGROUND_MAX_EDGE, MAX_DPI, MAX_PIXELS, MAX_POINTS, and the detection
// constants below in apps/plan-processor/app/rules.py (spec 0008), and the preview limits (spec 0009).

import { BOARD_PLOT_CAP } from "../bookings/rules";

export const MAX_SHAPES = 2500;
/** The board shows at most this many plots, so a map never holds more. */
export const MAX_PLOTS = BOARD_PLOT_CAP;
export const MAX_LABELS = 300;
export const MAX_POINTS = 200;
export const MAX_DOC_BYTES = 2 * 1024 * 1024;
export const MAX_SUMMARY_ROWS = 50;
export const MAX_EXPECTED_RANGES = 50;

export const BACKGROUND_MAX_EDGE = 6000;
export const MAX_DPI = 300;
export const MAX_PIXELS = 180_000_000;

/** The map viewer's WebP copy of the plan (spec 0009, AC-16): its long side and its size at most. */
export const PREVIEW_MAX_EDGE = 2400;
export const PREVIEW_MAX_BYTES = 524_288;
/** The worker gives up on a preview after this long; the prepare goes on without one. */
export const PREVIEW_TIMEOUT_MS = 30_000;

export const OVERLAP_MIN_SQFT = 1;
export const OVERLAP_MIN_RATIO = 0.005;
export const SIZE_MISMATCH_RATIO = 0.05;
export const SIZE_ROUND_FT = 0.5;
export const SPLIT_MAX = 100;
export const UNDO_LIMIT = 200;
export const SNAP_PX = 10;

export const AUTOSAVE_DEBOUNCE_MS = 2000;
export const AUTOSAVE_MAX_WAIT_MS = 10_000;
export const LOCK_HEARTBEAT_MS = 30_000;
export const LOCK_STALE_MS = 120_000;
export const PREP_STALE_MS = 300_000;
export const ACK_REASON_MIN = 5;
/** Reasons one publish may carry: above the most warnings a map can raise (spec 0008's table warnings add up to three per plot). */
export const MAX_ACKNOWLEDGEMENTS = 10_000;

/** Rows in the plan's area table (spec 0008). */
export const MAX_PLAN_ROWS = 2000;
/** A detected plot is Matched when its areas agree within this ratio (spec 0008, AC-11). */
export const MATCH_RATIO = SIZE_MISMATCH_RATIO;

/** Detection (spec 0008): the processor's own deadline, and the worker client's longer timeout around it. */
export const DETECT_DEADLINE_MS = 180_000;
export const DETECT_TIMEOUT_MS = 200_000;
/** Bumped whenever detection's output changes, so a report says which detector made it. */
export const DETECTOR_VERSION = "1";
/** Report lists (unplaced numbers, notes) keep at most this many entries. */
export const MAX_REPORT_NOTES = 500;
export const SCALE_MIN_VOTES = 5;
export const SCALE_AGREE_RATIO = 0.01;
export const SCALE_MIN_SHARE = 0.6;
export const PLOT_COLOUR_MIN_SHARE = 0.1;
export const PLOT_BLOCK_FACTOR = 3;
export const MAX_SEGMENTS = 500_000;
export const MIN_SEGMENT_PX = 1;
export const RASTER_MAX_EDGE = 12_000;
export const DESKEW_MIN_DEG = 0.2;
export const DESKEW_MAX_DEG = 10;
export const CROP_PAD_RATIO = 0.01;
/** Whole text objects that name an area's use (spec 0008, AC-6), matched after spaced letters are joined. */
export const USE_WORDS = [
  { kind: "road", pattern: /^\d+(\.\d+)?\s*(MT|M)\.?\s*WIDE\s*ROAD$/ },
  { kind: "garden", pattern: /^GARDEN$/ },
  { kind: "amenity", pattern: /^PARKING$/ },
  { kind: "amenity", pattern: /^(CHILDREN|CHIDREN)?\s*PLAY\s*AREA$/ },
] as const;

/** The site's name and code on New site (AC-1). */
export const SITE_NAME_MAX = 120;
export const SITE_CODE_PATTERN = /^[A-Z0-9]{2,6}$/;
/** Suffixes tried for a slug that collides with a live site of any builder, `-2` up to `-21`. */
export const SLUG_SUFFIX_TRIES = 20;

/** Text on shapes that are not plots, and free text labels. */
export const LABEL_MAX = 60;

/** The `plans` queue job that turns an upload into the editor's background, then detects plots (BullMQ name, no `:`). */
export const PLAN_PREPARE_JOB = "prepare";

/** What the processor or the worker may record as a failed preparation (`layout_map.prep_error`). */
export const PREP_ERRORS = ["unreadable", "unsupported", "too_many_pixels", "empty", "processor_unavailable"] as const;
export type PrepError = (typeof PREP_ERRORS)[number];

/** Map editor actions in the audit trail (AC-22); the procedures run under `site.edit` and relabel. */
export const MAP_AUDIT_ACTIONS = {
  createSite: "site.create",
  startDraft: "map.start_draft",
  publish: "map.publish",
  discard: "map.discard",
} as const;
