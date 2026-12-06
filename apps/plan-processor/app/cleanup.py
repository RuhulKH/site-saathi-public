"""Image cleanup before an image becomes the background (spec 0008, AC-23): straighten, then trim. PDFs never come here."""

import math

import cv2
import numpy as np
from PIL import Image

from app.rules import CROP_PAD_RATIO, DESKEW_MAX_DEG, DESKEW_MIN_DEG

# The skew is measured on a copy this many pixels on its long edge; an angle reads the same at any size.
_SKEW_EDGE_PX = 2000
# Only lines at least this share of the copy's short side count toward the skew.
_SKEW_MIN_LINE = 0.1
# Angles are binned this finely (degrees); the busiest bin, refined over its neighbours, is the skew.
_SKEW_BIN_DEG = 0.1
_SKEW_NEAR_DEG = 0.3
# Grey levels at or above this are paper. A row or column holds print when at least this share of it is darker,
# so specks of dust never stop a trim.
_NEAR_WHITE = 230
_MIN_PRINT_SHARE = 0.002


def skew_degrees(grey: np.ndarray) -> float | None:
    """
    The dominant angle of the image's long lines (`cv2.HoughLinesP` on edges), folded into [-45, 45) degrees,
    positive when lines lean clockwise (y down). None when the image has no long lines.
    """
    scale = min(1.0, _SKEW_EDGE_PX / max(grey.shape))
    small = cv2.resize(grey, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else grey
    edges = cv2.Canny(small, 50, 150)
    min_line = max(int(_SKEW_MIN_LINE * min(small.shape)), 10)
    lines = cv2.HoughLinesP(edges, 1, math.pi / 1800, threshold=min_line // 2, minLineLength=min_line, maxLineGap=3)
    # OpenCV 5 answers an empty (n, 4) array where 4.x answered None, or (n, 1, 4).
    if lines is None or len(lines) == 0:
        return None
    x0, y0, x1, y1 = lines.reshape(-1, 4).astype(np.float64).T
    angles = (np.degrees(np.arctan2(y1 - y0, x1 - x0)) + 45) % 90 - 45
    lengths = np.hypot(x1 - x0, y1 - y0)
    bins = np.round(angles / _SKEW_BIN_DEG).astype(int)
    counts = np.bincount(bins - bins.min(), weights=lengths)
    peak = (int(np.argmax(counts)) + bins.min()) * _SKEW_BIN_DEG
    near = np.abs(angles - peak) <= _SKEW_NEAR_DEG
    return float(np.average(angles[near], weights=lengths[near]))


def straighten(image: Image.Image) -> Image.Image:
    """The image turned upright on white when its lines lean by more than DESKEW_MIN_DEG and at most DESKEW_MAX_DEG."""
    angle = skew_degrees(np.asarray(image.convert("L")))
    if angle is None or not DESKEW_MIN_DEG < abs(angle) <= DESKEW_MAX_DEG:
        return image
    # Pillow turns counter clockwise, which undoes a clockwise lean; `expand` keeps the corners.
    return image.rotate(angle, resample=Image.Resampling.BICUBIC, expand=True, fillcolor=(255, 255, 255))


def trim(image: Image.Image) -> Image.Image:
    """The image cut to its printed part plus CROP_PAD_RATIO of its long edge on each side, or as it is when no margin is wider."""
    grey = np.asarray(image.convert("L"))
    printed = grey < _NEAR_WHITE
    rows = np.flatnonzero(np.count_nonzero(printed, axis=1) >= max(1, _MIN_PRINT_SHARE * image.width))
    columns = np.flatnonzero(np.count_nonzero(printed, axis=0) >= max(1, _MIN_PRINT_SHARE * image.height))
    if len(rows) == 0 or len(columns) == 0:
        return image
    pad = round(CROP_PAD_RATIO * max(image.size))
    box = (
        max(int(columns[0]) - pad, 0),
        max(int(rows[0]) - pad, 0),
        min(int(columns[-1]) + 1 + pad, image.width),
        min(int(rows[-1]) + 1 + pad, image.height),
    )
    return image if box == (0, 0, image.width, image.height) else image.crop(box)


def clean_image(image: Image.Image) -> Image.Image:
    """AC-23: straightened, then trimmed, so the background and the shapes traced on it share one pixel space."""
    return trim(straighten(image))
