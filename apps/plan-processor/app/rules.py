"""Constants mirrored from packages/api/src/modules/maps/rules.ts (specs 0007, 0008, and 0009). Keep both in step."""

import re

BACKGROUND_MAX_EDGE = 6000
MAX_DPI = 300
MAX_PIXELS = 180_000_000
PREVIEW_MAX_EDGE = 2400
PREVIEW_MAX_BYTES = 524_288
MAX_POINTS = 200
LABEL_MAX = 60

DETECT_DEADLINE_MS = 180_000
DETECTOR_VERSION = "1"
MAX_REPORT_NOTES = 500
MAX_SEGMENTS = 500_000
MIN_SEGMENT_PX = 1
SCALE_MIN_VOTES = 5
SCALE_AGREE_RATIO = 0.01
SCALE_MIN_SHARE = 0.6
PLOT_COLOUR_MIN_SHARE = 0.1
PLOT_BLOCK_FACTOR = 3
RASTER_MAX_EDGE = 12_000
DESKEW_MIN_DEG = 0.2
DESKEW_MAX_DEG = 10
CROP_PAD_RATIO = 0.01

# Whole text objects that name an area's use (spec 0008, AC-6), matched after spaced letters are joined.
USE_WORDS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("road", re.compile(r"^\d+(\.\d+)?\s*(MT|M)\.?\s*WIDE\s*ROAD$")),
    ("garden", re.compile(r"^GARDEN$")),
    ("amenity", re.compile(r"^PARKING$")),
    ("amenity", re.compile(r"^(CHILDREN|CHIDREN)?\s*PLAY\s*AREA$")),
)

# Processor only (spec 0008, build step 2's segment filter, tuned on the Zam Zam City fixture): CAD lines often
# stop a fraction of a point short of the line they meet, which merges neighbouring plots. Every segment is
# extended this far at both ends before noding, so such gaps close and corners land where the lines cross.
GAP_CLOSE_PX = 2.0

# Processor only (spec 0008, AC-4): a printed length names an edge it runs parallel to within this many degrees.
SIDE_PARALLEL_DEG = 10.0

# Processor only (spec 0008, AC-7): the pictured table is rendered at this many times the background scale.
TABLE_RENDER_FACTOR = 4
# An embedded picture smaller than this, in background pixels on either side, is never read as a table.
TABLE_MIN_IMAGE_PX = 100
# Each Tesseract call stops after this long; a cell read under this confidence is read again on its own.
OCR_TIMEOUT_S = 30
OCR_MIN_CONFIDENCE = 60

# Processor only (spec 0008, raster method): a PDF's page 1 is traced at up to this many times the background scale.
RASTER_RENDER_FACTOR = 2
# A plot number read from pixels counts only at this Tesseract confidence or above.
RASTER_NUMBER_CONFIDENCE = 70


def background_scale(width_pt: float, height_pt: float) -> float:
    """Page units to background pixels: up to 300 dpi, the long edge capped at 6000 px (spec 0007)."""
    return min(MAX_DPI / 72, BACKGROUND_MAX_EDGE / max(width_pt, height_pt))
