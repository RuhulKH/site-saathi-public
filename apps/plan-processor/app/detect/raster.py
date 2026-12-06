"""The raster method (spec 0008, AC-22): plots traced on pixels, for scans, photos, and PDFs whose own lines do not
close into areas. Works on one channel grey arrays only. Only plot numbers and counts leave this module (AC-25)."""

import logging
import os
from collections import Counter
from collections.abc import Sequence
from collections.abc import Set as AbstractSet
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

import cv2
import numpy as np
import pytesseract
import shapely
from shapely.geometry import Polygon

from app.detect.classify import plot_number
from app.detect.vector import DetectedPlot, Number, outline
from app.rules import OCR_TIMEOUT_S, PLOT_BLOCK_FACTOR, RASTER_NUMBER_CONFIDENCE

log = logging.getLogger("plan-processor.detect")

# Ink pieces shorter than this many glyph heights on their long side are text, number circles, and trees, never
# walls (a plan's walls join into one network far larger). They are lifted before the fill, so a number inside a
# circle fills the plot around it, and the plot's outline has no holes where its text was.
_MARK_FACTOR = 5
# A ring touching its number is wiped out with an opening this many times thinner than the glyph height.
_RING_FACTOR = 8
# A pixel this many grey levels darker than the mean of the square around it (this many pixels across) is ink.
_LOCAL_BLOCK_PX = 25
_LOCAL_DARKER = 30
# The shortest ink piece that can be a glyph, in pixels, and the largest share of the image's short side one spans.
_MIN_GLYPH_PX = 8
_MAX_GLYPH_SHARE = 0.05
# A glyph's ink covers at least this share of its box; thin rings (number circles) cover less.
_MIN_GLYPH_FILL = 0.12
# Pieces this close (in glyph heights) on one line are one word.
_WORD_GAP = 0.45
# A plot number has at most this many glyphs: 3 letters, a hyphen, 4 digits, and a letter.
_MAX_WORD_GLYPHS = 9
# Each word is read at this glyph height, on a white margin of this many pixels.
_READ_GLYPH_PX = 32
_READ_MARGIN_PX = 16
_NUMBER_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-"

_X, _Y, _W, _H, _AREA = cv2.CC_STAT_LEFT, cv2.CC_STAT_TOP, cv2.CC_STAT_WIDTH, cv2.CC_STAT_HEIGHT, cv2.CC_STAT_AREA


@dataclass(frozen=True)
class RasterResult:
    plots: list[DetectedPlot]
    unplaced: list[str]
    shapes_dropped: int
    numbers_read: int


@dataclass(frozen=True)
class _Ink:
    """The image's dark pixels split into connected pieces: a label per pixel and each piece's box and size."""

    labels: np.ndarray
    stats: np.ndarray


def ink_pieces(grey: np.ndarray) -> _Ink:
    """
    Dark pixels as 8 connected pieces: darker than the Otsu threshold, or (processor rule, chosen during the build,
    2026-11-20, to be recorded in spec 0008) clearly darker than their own neighbourhood. Thin coloured walls, such as
    a red line blended into a yellow fill, stay lighter than any one threshold for the whole plan.
    """
    _, ink = cv2.threshold(grey, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)
    local = cv2.adaptiveThreshold(
        grey, 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY_INV, _LOCAL_BLOCK_PX, _LOCAL_DARKER
    )
    ink = cv2.bitwise_or(ink, local)
    del local
    _, labels, stats, _ = cv2.connectedComponentsWithStats(ink, connectivity=8, ltype=cv2.CV_32S)
    return _Ink(labels=labels, stats=stats)


def glyph_height(stats: np.ndarray, shape: tuple[int, int]) -> float | None:
    """The plan's usual text height: the median height of the pieces shaped like upright glyphs, or None."""
    w, h, area = stats[1:, _W], stats[1:, _H], stats[1:, _AREA]
    glyph = (h >= _MIN_GLYPH_PX) & (h <= _MAX_GLYPH_SHARE * min(shape)) & (w <= h) & (area >= _MIN_GLYPH_FILL * w * h)
    return float(np.median(h[glyph])) if np.any(glyph) else None


def split_rings(ink: _Ink, glyph: float) -> _Ink:
    """
    Glyphs freed from the thin ring they touch (a number printed tight inside its circle): every piece no larger than
    _MARK_FACTOR glyph heights that is not itself glyph shaped is opened with a square about an eighth of the glyph
    height (3 pixels at least), which wipes out lines thinner than that, and what stays becomes new pieces. The labels
    are rewritten in place; a wiped pixel keeps its old piece, which only the walls read (and lift, being small).
    """
    w, h, area = ink.stats[:, _W], ink.stats[:, _H], ink.stats[:, _AREA]
    glyph_like = (w <= h) & (area >= _MIN_GLYPH_FILL * w * h) & (h <= 1.6 * glyph)
    candidates = np.flatnonzero(
        ~glyph_like & (np.maximum(w, h) >= 1.2 * glyph) & (np.maximum(w, h) <= _MARK_FACTOR * glyph)
    )
    rows = [ink.stats]
    next_label = len(ink.stats)
    side = max(3, int(glyph / _RING_FACTOR) | 1)
    kernel = np.ones((side, side), np.uint8)
    for piece in candidates[candidates > 0].tolist():
        x, y, pw, ph = (int(ink.stats[piece, key]) for key in (_X, _Y, _W, _H))
        window = ink.labels[y : y + ph, x : x + pw]
        # Blank outside the box, or the erosion keeps the ring wherever it meets the box's edge.
        opened = cv2.morphologyEx(
            np.where(window == piece, np.uint8(255), np.uint8(0)),
            cv2.MORPH_OPEN,
            kernel,
            borderType=cv2.BORDER_CONSTANT,
            borderValue=0,
        )
        count, parts, part_stats, _ = cv2.connectedComponentsWithStats(opened, connectivity=8, ltype=cv2.CV_32S)
        if count <= 1:
            continue
        for part in range(1, count):
            window[parts == part] = next_label + part - 1
        part_stats = part_stats[1:].copy()
        part_stats[:, _X] += x
        part_stats[:, _Y] += y
        rows.append(part_stats)
        next_label += count - 1
    return _Ink(labels=ink.labels, stats=np.vstack(rows) if len(rows) > 1 else ink.stats)


def walls(ink: _Ink, glyph: float | None) -> np.ndarray:
    """The plan's walls (255) as a uint8 mask: every ink piece except the small ones, dilated by 1 pixel."""
    keep = np.ones(len(ink.stats), dtype=bool)
    keep[0] = False
    if glyph is not None:
        keep &= np.maximum(ink.stats[:, _W], ink.stats[:, _H]) > _MARK_FACTOR * glyph
    mask = np.where(keep[ink.labels], np.uint8(255), np.uint8(0))
    return cv2.dilate(mask, np.ones((3, 3), np.uint8))


@dataclass(frozen=True)
class _Word:
    glyphs: list[int]
    marks: list[int]

    @property
    def pieces(self) -> list[int]:
        return self.glyphs + self.marks


def _height_at(stats: np.ndarray, pieces: Sequence[int], piece: int) -> float:
    """Where a piece's middle sits in the band of `pieces`: 0 at the top, 1 at the bottom."""
    top = min(stats[other, _Y] for other in pieces)
    bottom = max(stats[other, _Y] + stats[other, _H] for other in pieces)
    return float((stats[piece, _Y] + stats[piece, _H] / 2 - top) / max(bottom - top, 1))


def _words(stats: np.ndarray, glyph: float) -> list[_Word]:
    """
    Upright glyphs grouped into words. Turned text reads as pieces wider than tall, so it never forms glyphs here.
    A small mark belongs to a word when it lies between two of its glyphs (the hyphen of A-12, the point of 12.0), or
    when it is raised and follows a glyph closely (the feet and inch marks of 40'); marks of nearby text stay out.
    """
    index = np.arange(1, len(stats))
    w, h, area = stats[1:, _W], stats[1:, _H], stats[1:, _AREA]
    is_glyph = (h >= 0.6 * glyph) & (h <= 1.6 * glyph) & (w <= h) & (area >= _MIN_GLYPH_FILL * w * h)
    is_mark = ~is_glyph & (h < 0.6 * glyph) & (w < 1.2 * glyph)
    glyphs, marks = index[is_glyph], index[is_mark]
    if len(glyphs) == 0:
        return []

    gap = _WORD_GAP * glyph
    boxes = lambda ids: shapely.box(
        stats[ids, _X] - gap, stats[ids, _Y], stats[ids, _X] + stats[ids, _W] + gap, stats[ids, _Y] + stats[ids, _H]
    )
    parent = {int(piece): int(piece) for piece in glyphs}

    def find(piece: int) -> int:
        while parent[piece] != piece:
            parent[piece] = parent[parent[piece]]
            piece = parent[piece]
        return piece

    tree = shapely.STRtree(boxes(glyphs))
    other_index, glyph_index = tree.query(boxes(glyphs), predicate="intersects")
    a, b = glyphs[glyph_index], glyphs[other_index]
    top = np.maximum(stats[a, _Y], stats[b, _Y])
    shared = np.minimum(stats[a, _Y] + stats[a, _H], stats[b, _Y] + stats[b, _H]) - top
    heights = np.maximum(stats[a, _H], stats[b, _H]) / np.minimum(stats[a, _H], stats[b, _H])
    same_line = (a != b) & (heights <= 1.6) & (shared >= 0.5 * np.minimum(stats[a, _H], stats[b, _H]))
    for first, second in zip(a[same_line].tolist(), b[same_line].tolist(), strict=True):
        parent[find(second)] = find(first)

    groups: dict[int, _Word] = {}
    for piece in glyphs.tolist():
        groups.setdefault(find(piece), _Word(glyphs=[], marks=[])).glyphs.append(piece)
    if len(marks):
        mark_index, near_index = tree.query(boxes(marks), predicate="intersects")
        joined: set[int] = set()
        for mark, near in zip(marks[mark_index].tolist(), glyphs[near_index].tolist(), strict=True):
            word = groups[find(near)]
            if mark in joined or not 0 <= _height_at(stats, word.glyphs, mark) <= 1:
                continue
            left, right = stats[mark, _X], stats[mark, _X] + stats[mark, _W]
            between = min(stats[g, _X] + stats[g, _W] for g in word.glyphs) <= left and right <= max(
                stats[g, _X] for g in word.glyphs
            )
            follows = (
                0 <= left - (stats[near, _X] + stats[near, _W]) <= _WORD_GAP * glyph
                and _height_at(stats, word.glyphs, mark) < 0.35
            )
            if between or follows:
                word.marks.append(mark)
                joined.add(mark)
    return list(groups.values())


def _stacked(stats: np.ndarray, glyph: float) -> set[int]:
    """
    Pieces of turned text: text sized pieces with another directly above or below them, close enough to be the next
    letter of a word read top to bottom. A turned 4 or 2 is about as wide as tall, so alone it would pass for a glyph.
    """
    w, h = stats[1:, _W], stats[1:, _H]
    sized = np.arange(1, len(stats))[(np.maximum(w, h) >= 0.3 * glyph) & (np.maximum(w, h) <= 1.6 * glyph)]
    if len(sized) == 0:
        return set()
    reach = 0.5 * glyph
    x0, y0 = stats[sized, _X], stats[sized, _Y]
    x1, y1 = x0 + stats[sized, _W], y0 + stats[sized, _H]
    tree = shapely.STRtree(shapely.box(x0, y0, x1, y1))
    query, found = tree.query(shapely.box(x0, y0 - reach, x1, y1 + reach), predicate="intersects")
    overlap = np.minimum(x1[query], x1[found]) - np.maximum(x0[query], x0[found])
    narrow = np.minimum(x1[query] - x0[query], x1[found] - x0[found])
    apart = np.maximum(y0[query], y0[found]) - np.minimum(y1[query], y1[found])
    stacked = (query != found) & (overlap >= 0.5 * narrow) & (apart >= 0)
    return set(sized[query[stacked]].tolist())


def _maybe_number(word: _Word, stats: np.ndarray, stacked: AbstractSet[int] = frozenset()) -> bool:
    """
    Whether a word can be a plot number before it is read: at most _MAX_WORD_GLYPHS glyphs, not one glyph of turned
    text, and no mark but a hyphen. A raised mark (' or ") makes it a printed length, a low one (a point) a decimal;
    neither is ever a plot number.
    """
    if len(word.glyphs) > _MAX_WORD_GLYPHS or (len(word.glyphs) == 1 and word.glyphs[0] in stacked):
        return False
    for mark in word.marks:
        middle = _height_at(stats, word.glyphs, mark)
        if middle < 0.35 or middle > 0.7 or stats[mark, _W] < stats[mark, _H]:
            return False
    return True


def _word_image(
    grey: np.ndarray, labels: np.ndarray, stats: np.ndarray, word: list[int]
) -> tuple[np.ndarray, tuple[float, float]]:
    """The word's own ink on white (circles and lines around it left out), scaled to _READ_GLYPH_PX, and its centre."""
    x0 = min(stats[piece, _X] for piece in word)
    y0 = min(stats[piece, _Y] for piece in word)
    x1 = max(stats[piece, _X] + stats[piece, _W] for piece in word)
    y1 = max(stats[piece, _Y] + stats[piece, _H] for piece in word)
    crop = grey[y0:y1, x0:x1]
    own = np.isin(labels[y0:y1, x0:x1], word)
    image = np.where(own, crop, np.uint8(255))
    height = max(stats[piece, _H] for piece in word)
    factor = _READ_GLYPH_PX / height
    image = cv2.resize(
        image, None, fx=factor, fy=factor, interpolation=cv2.INTER_CUBIC if factor > 1 else cv2.INTER_AREA
    )
    image = cv2.copyMakeBorder(
        image, _READ_MARGIN_PX, _READ_MARGIN_PX, _READ_MARGIN_PX, _READ_MARGIN_PX, cv2.BORDER_CONSTANT, value=255
    )
    return image, ((x0 + x1) / 2, (y0 + y1) / 2)


def _read_word(image: np.ndarray) -> str | None:
    """One word read alone (`--psm 7`, number characters only): its text when Tesseract is sure enough, else None."""
    try:
        data = pytesseract.image_to_data(
            image,
            config=f"--psm 7 -c tessedit_char_whitelist={_NUMBER_CHARS}",
            output_type=pytesseract.Output.DICT,
            timeout=OCR_TIMEOUT_S,
        )
    except RuntimeError:
        return None
    words = [(text.strip(), float(conf)) for text, conf in zip(data["text"], data["conf"], strict=True) if text.strip()]
    if not words or min(conf for _, conf in words) < RASTER_NUMBER_CONFIDENCE:
        return None
    return "".join(text for text, _ in words)


def read_numbers(
    grey: np.ndarray, ink: _Ink, glyph: float | None, skip: Sequence[tuple[float, float, float, float]] = ()
) -> list[Number]:
    """
    Plot numbers read from pixels (AC-22): glyph sized dark pieces grouped into words, each word that can be a plot
    number read with Tesseract, and kept when it reads as one at RASTER_NUMBER_CONFIDENCE or above. Words inside a
    `skip` box (the plan table, x0, y0, x1, y1) are never read.
    """
    if glyph is None:
        return []
    stacked = _stacked(ink.stats, glyph)
    words = [word for word in _words(ink.stats, glyph) if _maybe_number(word, ink.stats, stacked)]
    images = []
    for word in words:
        image, centre = _word_image(grey, ink.labels, ink.stats, word.pieces)
        if not any(x0 <= centre[0] <= x1 and y0 <= centre[1] <= y1 for x0, y0, x1, y1 in skip):
            images.append((image, centre))
    with ThreadPoolExecutor(max_workers=min(8, os.cpu_count() or 1)) as pool:
        texts = list(pool.map(lambda item: _read_word(item[0]), images))
    numbers = []
    for (_, (x, y)), text in zip(images, texts, strict=True):
        number = plot_number(text) if text else None
        if number is not None:
            numbers.append(Number(text=number, x=x, y=y))
    log.info("detect raster words=%d read=%d numbers=%d", len(words), len(images), len(numbers))
    return numbers


def _region_of(regions: np.ndarray, x: float, y: float, reach: int) -> int:
    """The free region under a point, or the commonest one within `reach` pixels when the point sits on a wall."""
    height, width = regions.shape
    col, row = int(x), int(y)
    if not (0 <= col < width and 0 <= row < height):
        return 0
    if regions[row, col] > 0:
        return int(regions[row, col])
    window = regions[max(row - reach, 0) : row + reach + 1, max(col - reach, 0) : col + reach + 1]
    found = window[window > 0]
    return int(Counter(found.tolist()).most_common(1)[0][0]) if found.size else 0


def _traced(regions: np.ndarray, stats: np.ndarray, label: int, factor: float) -> Polygon | None:
    """A region's outer edge in background pixels: grown back over the 1 pixel wall dilation, then approxPolyDP at 1 pixel."""
    x, y, w, h = (int(stats[label, key]) for key in (_X, _Y, _W, _H))
    x0, y0 = max(x - 2, 0), max(y - 2, 0)
    mask = np.where(regions[y0 : y + h + 2, x0 : x + w + 2] == label, np.uint8(255), np.uint8(0))
    mask = cv2.dilate(mask, np.ones((3, 3), np.uint8))
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not contours:
        return None
    contour = cv2.approxPolyDP(max(contours, key=cv2.contourArea), 1.0, True)[:, 0, :].astype(np.float64)
    if len(contour) < 3:
        return None
    # A pixel's centre is half a pixel in from its corner.
    points = (contour + (x0 + 0.5, y0 + 0.5)) / factor
    shape = shapely.make_valid(Polygon(points))
    parts = [part for part in shapely.get_parts(shape) if part.geom_type == "Polygon" and part.area > 0]
    return max(parts, key=lambda part: part.area) if parts else None


def trace(wall: np.ndarray, glyph: float | None, numbers: Sequence[Number], factor: float = 1.0) -> RasterResult:
    """
    Plots from pixels (spec 0008, raster method): each number (in this image's pixels) seeds a fill of the pixels that
    are not walls. A region holding one number is a plot; two or more, a plot whose numbers the report names. Regions
    touching the image's border, larger than PLOT_BLOCK_FACTOR times the median one number region (blocks, roads), or
    smaller than the median over PLOT_BLOCK_FACTOR (slivers, table cells) are dropped and their numbers unplaced.
    Outlines come back in background pixels, `factor` being this image's pixels per background pixel.
    """
    height, width = wall.shape
    _, regions, stats, _ = cv2.connectedComponentsWithStats(cv2.bitwise_not(wall), connectivity=4, ltype=cv2.CV_32S)
    reach = max(int(glyph or _MIN_GLYPH_PX), 1)

    holders: dict[int, list[int]] = {}
    unplaced: list[str] = []
    for index, number in enumerate(numbers):
        label = _region_of(regions, number.x, number.y, reach)
        if label == 0:
            unplaced.append(number.text)
        else:
            holders.setdefault(label, []).append(index)

    def touches_border(label: int) -> bool:
        x, y, w, h = (int(stats[label, key]) for key in (_X, _Y, _W, _H))
        return x == 0 or y == 0 or x + w == width or y + h == height

    singles = [label for label, held in holders.items() if len(held) == 1 and not touches_border(label)]
    median = float(np.median(stats[singles, _AREA])) if singles else 0.0
    plots: list[DetectedPlot] = []
    dropped = 0
    for label, held in sorted(holders.items()):
        texts = [numbers[index].text for index in held]
        area = float(stats[label, _AREA])
        if touches_border(label) or not median / PLOT_BLOCK_FACTOR <= area <= median * PLOT_BLOCK_FACTOR:
            unplaced.extend(texts)
            continue
        shape = _traced(regions, stats, label, factor)
        points = outline(shape) if shape is not None else None
        if points is None:
            dropped += 1
            unplaced.extend(texts)
            continue
        plots.append(DetectedPlot(points=points, numbers=texts))
    log.info(
        "detect raster glyph=%s regions=%d seeded=%d plots=%d unplaced=%d",
        glyph and round(glyph, 1),
        len(stats) - 1,
        len(holders),
        len(plots),
        len(unplaced),
    )
    return RasterResult(plots=plots, unplaced=unplaced, shapes_dropped=dropped, numbers_read=len(numbers))


def detect_raster(
    grey: np.ndarray,
    numbers: Sequence[Number] | None,
    factor: float = 1.0,
    skip: Sequence[tuple[float, float, float, float]] = (),
) -> RasterResult:
    """
    The raster method on one grey image. `numbers` are the text layer's plot numbers in this image's pixels, or None
    to read them from the pixels (images, and PDFs with no plot numbers in their text). `skip` boxes (the plan
    table, in this image's pixels) are never read for numbers.
    """
    ink = ink_pieces(grey)
    glyph = glyph_height(ink.stats, grey.shape)
    if numbers is not None:
        found = list(numbers)
    elif glyph is None:
        found = []
    else:
        ink = split_rings(ink, glyph)
        found = read_numbers(grey, ink, glyph, skip)
    wall = walls(ink, glyph)
    # The piece labels are the largest array here; they go before the fill makes the next one.
    del ink
    return trace(wall, glyph, found, factor)
