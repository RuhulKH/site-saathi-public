import type { CheckCode } from "@site-saathi/api/modules/maps/checks";
import type { ShapeKind } from "@site-saathi/api/modules/maps/doc";
import type { RangeProblem } from "@site-saathi/api/modules/maps/numbering";
import type { ReviewReason, RowStatus } from "@site-saathi/api/modules/maps/review";
import type { PrepError } from "@site-saathi/api/modules/maps/rules";
import type { DetectionReason, DetectionReport } from "@site-saathi/api/modules/plans/detection";
import type { useTranslations } from "next-intl";

import type { Notice } from "@/components/map-editor/store";

/**
 * Message keys for the map page and the editor (spec 0007): typed maps of literal keys, never
 * template strings, so a missing word fails `check-types`.
 */
type MapKey = Parameters<ReturnType<typeof useTranslations<"map">>>[0];
type EditorKey = Parameters<ReturnType<typeof useTranslations<"mapEditor">>>[0];

/** Why the plan could not be prepared (`layout_map.prep_error`), in words. */
export const PREP_ERROR_MESSAGE_KEYS = {
  unreadable: "prepErrors.unreadable",
  unsupported: "prepErrors.unsupported",
  too_many_pixels: "prepErrors.too_many_pixels",
  empty: "prepErrors.empty",
  processor_unavailable: "prepErrors.processor_unavailable",
} as const satisfies Record<PrepError, MapKey>;

export function prepErrorKey(code: string | null): MapKey {
  return code !== null && Object.hasOwn(PREP_ERROR_MESSAGE_KEYS, code)
    ? PREP_ERROR_MESSAGE_KEYS[code as PrepError]
    : PREP_ERROR_MESSAGE_KEYS.unreadable;
}

/** One line per check in the Checks tab. */
export const CHECK_MESSAGE_KEYS = {
  no_plots: "checks.issues.noPlots",
  duplicate_number: "checks.issues.duplicateNumber",
  no_number: "checks.issues.noNumber",
  no_size: "checks.issues.noSize",
  no_scale: "checks.issues.noScale",
  scale_not_confirmed: "checks.issues.scaleNotConfirmed",
  duplicate_link: "checks.issues.duplicateLink",
  plot_locked_changed: "checks.issues.plotLockedChanged",
  plot_locked_removed: "checks.issues.plotLockedRemoved",
  plot_kept_removed: "checks.issues.plotKeptRemoved",
  table_duplicate_row: "checks.issues.tableDuplicateRow",
  table_area_mismatch: "checks.issues.tableAreaMismatch",
  table_row_unmatched: "checks.issues.tableRowUnmatched",
  table_plot_unlisted: "checks.issues.tablePlotUnlisted",
  bad_outline: "checks.issues.badOutline",
  overlap: "checks.issues.overlap",
  not_reviewed: "checks.issues.notReviewed",
  missing_numbers: "checks.issues.missingNumbers",
  outside_ranges: "checks.issues.outsideRanges",
  summary_missing: "checks.issues.summaryMissing",
  summary_mismatch: "checks.issues.summaryMismatch",
  summary_total: "checks.issues.summaryTotal",
  size_mismatch: "checks.issues.sizeMismatch",
} as const satisfies Record<CheckCode, EditorKey>;

/** The same checks, worded for a shape that has no plot number. */
export const UNNUMBERED_CHECK_MESSAGE_KEYS = {
  no_size: "checks.issues.noSizeUnnumbered",
  bad_outline: "checks.issues.badOutlineUnnumbered",
  not_reviewed: "checks.issues.notReviewedUnnumbered",
  size_mismatch: "checks.issues.sizeMismatchUnnumbered",
} as const satisfies Partial<Record<CheckCode, EditorKey>>;

/** Why a split, merge, or measure changed nothing (AC-5), shown as a toast. */
export const NOTICE_MESSAGE_KEYS = {
  not_across: "notices.notAcross",
  not_four_sided: "notices.notFourSided",
  split_count: "notices.splitCount",
  apart: "notices.apart",
  hole: "notices.hole",
  too_many_points: "notices.tooManyPoints",
  select_one_shape: "notices.selectOneShape",
  select_shapes: "notices.selectShapes",
  no_scale: "notices.noScale",
  too_many: "notices.tooMany",
} as const satisfies Record<Notice, EditorKey>;

/** A shape's kind (AC-6). */
export const SHAPE_KIND_MESSAGE_KEYS = {
  plot: "selection.kinds.plot",
  road: "selection.kinds.road",
  garden: "selection.kinds.garden",
  amenity: "selection.kinds.amenity",
  other: "selection.kinds.other",
} as const satisfies Record<ShapeKind, EditorKey>;

/** Why a typed range does not read (AC-9, AC-10). */
export const RANGE_PROBLEM_MESSAGE_KEYS = {
  format: "plan.rangeProblems.format",
  prefix: "plan.rangeProblems.prefix",
  number: "plan.rangeProblems.number",
  too_many: "plan.rangeProblems.tooMany",
} as const satisfies Record<RangeProblem, EditorKey>;

/** How detection read the plan (spec 0008, AC-10); `none` when it read nothing. */
export const DETECTION_METHOD_MESSAGE_KEYS = {
  vector: "plan.detectionMethods.vector",
  raster: "plan.detectionMethods.raster",
  none: "plan.detectionMethods.none",
} as const satisfies Record<NonNullable<DetectionReport["method"]> | "none", EditorKey>;

/** Why detection failed or found nothing (spec 0008, AC-9). */
export const DETECTION_REASON_MESSAGE_KEYS = {
  timeout: "plan.detectionReasons.timeout",
  processor_unavailable: "plan.detectionReasons.processor_unavailable",
  error: "plan.detectionReasons.error",
  canvas_mismatch: "plan.detectionReasons.canvas_mismatch",
  too_complex: "plan.detectionReasons.too_complex",
  too_many_shapes: "plan.detectionReasons.too_many_shapes",
  doc_too_large: "plan.detectionReasons.doc_too_large",
  no_numbers: "plan.detectionReasons.no_numbers",
  no_areas: "plan.detectionReasons.no_areas",
} as const satisfies Record<DetectionReason, EditorKey>;

/** Why a detected plot needs a look (spec 0008, AC-11), in words. */
export const REVIEW_REASON_MESSAGE_KEYS = {
  no_number: "review.reasons.noNumber",
  several_numbers: "review.reasons.severalNumbers",
  no_row: "review.reasons.noRow",
  several_rows: "review.reasons.severalRows",
  row_no_area: "review.reasons.rowNoArea",
  area_differs: "review.reasons.areaDiffers",
  no_size: "review.reasons.noSize",
  no_scale: "review.reasons.noScale",
  number_used_twice: "review.reasons.numberUsedTwice",
} as const satisfies Record<ReviewReason["code"], EditorKey>;

/** A plan table row's status in the Table tab (spec 0008, AC-14), in words. */
export const ROW_STATUS_MESSAGE_KEYS = {
  duplicate: "table.statuses.duplicate",
  no_plot: "table.statuses.noPlot",
  no_area: "table.statuses.noArea",
  area_differs: "table.statuses.areaDiffers",
  not_checked: "table.statuses.notChecked",
  matched: "table.statuses.matched",
} as const satisfies Record<RowStatus, EditorKey>;
