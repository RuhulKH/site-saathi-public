"""The plan's own area table (spec 0008, AC-7): drawn as text, or embedded as a picture and read with Tesseract.

Only plot numbers and areas leave this module (AC-25); header words find the table and are never returned.
"""

import itertools
import logging
import math
import re
from collections.abc import Sequence
from dataclasses import dataclass

import cv2
import numpy as np
import pypdfium2 as pdfium
import pytesseract

from app.detect.classify import plot_number
from app.detect.pdf import TextObject
from app.rules import (
    MAX_PIXELS,
    OCR_MIN_CONFIDENCE,
    OCR_TIMEOUT_S,
    TABLE_MIN_IMAGE_PX,
    TABLE_RENDER_FACTOR,
    background_scale,
)

log = logging.getLogger("plan-processor.detect")

# x0, y0, x1, y1
Box = tuple[float, float, float, float]

MAX_AREA_SQFT = 100_000_000
_AREA_TEXT = re.compile(r"^\d{1,9}(\.\d{1,3})?$")
# Darker than this is ink (lines and text); the shaded cells of a table stay paper.
_INK_LEVEL = 140
# Tesseract reads best with rows about this tall, so a column is shrunk to it before the one call that reads it.
_ROW_TARGET_PX = 64
# Gaps between ruling lines thinner than this are a doubled line, never a row or column.
_MIN_CELL_PX = 8
# Below this share of inked pixels, a cell is blank rather than unreadable.
_BLANK_INK_SHARE = 0.002
_AREA_CHARS = "0123456789."
_NUMBER_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-"
# On an image (AC-22): ink lines at least this long are rules, a grid has at least this many rules each way, and
# at most this many grids are tried as the table.
_GRID_LINE_PX = 40
_GRID_MIN_RULES = 3
_MAX_GRIDS = 3
# An embedded picture over this share of page 1 is a scan of the whole plan, never read as the table picture.
_MAX_PICTURE_SHARE = 0.5


@dataclass(frozen=True)
class TableRow:
    number: str
    area_sqft: float | None
    # The row's number and area cells in background pixels: x, y, width, height.
    box: tuple[float, float, float, float]


@dataclass(frozen=True)
class PlanTable:
    rows: list[TableRow]
    dropped: int
    # Text inside this never counts as a plot number, a printed length, or a use word.
    extent: Box


def parse_area(text: str) -> float | None:
    """An area cell as square feet (752.00, 1,250.5), or None when it does not read as one."""
    cleaned = text.strip().replace(",", "").rstrip(".")
    if not _AREA_TEXT.match(cleaned):
        return None
    value = float(cleaned)
    return value if 0 < value <= MAX_AREA_SQFT else None


def _words(text: str) -> set[str]:
    return set(re.findall(r"[A-Z]+", text.upper()))


def header_kind(text: str) -> str | None:
    """A header cell's column: `area` when it holds AREA, `number` when it holds PLOT and NO."""
    words = _words(text)
    if "AREA" in words:
        return "area"
    if "PLOT" in words and "NO" in words:
        return "number"
    return None


def _union(boxes: Sequence[Box]) -> Box:
    return (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))


def _as_xywh(box: Box) -> tuple[float, float, float, float]:
    return (round(box[0], 1), round(box[1], 1), round(box[2] - box[0], 1), round(box[3] - box[1], 1))


@dataclass(frozen=True)
class _Cell:
    kind: str
    box: Box


def _pairs(cells: Sequence[_Cell]) -> list[tuple[_Cell, _Cell]]:
    """Number columns paired, left to right, with the nearest area column to their right on the same header band."""
    ordered = sorted(cells, key=lambda cell: cell.box[0])
    pairs: list[tuple[_Cell, _Cell]] = []
    used: set[int] = set()
    for index, cell in enumerate(ordered):
        if cell.kind != "number":
            continue
        for other_index in range(index + 1, len(ordered)):
            other = ordered[other_index]
            if other.kind == "number":
                break
            same_band = other.box[1] < cell.box[3] and other.box[3] > cell.box[1]
            if other_index not in used and same_band:
                used.add(other_index)
                pairs.append((cell, other))
                break
    return pairs


def _header_cells(tokens: Sequence[TextObject]) -> list[_Cell]:
    """Header words stacked in one cell (PLOT over NO.) joined into cells, each named by header_kind."""
    parent = list(range(len(tokens)))

    def find(index: int) -> int:
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    for i, first in enumerate(tokens):
        for j in range(i + 1, len(tokens)):
            a, b = first.box, tokens[j].box
            overlap = min(a[2], b[2]) - max(a[0], b[0])
            narrow = min(a[2] - a[0], b[2] - b[0])
            gap = max(a[1], b[1]) - min(a[3], b[3])
            if overlap > 0.3 * narrow and gap < 1.5 * max(a[3] - a[1], b[3] - b[1]):
                parent[find(j)] = find(i)
    groups: dict[int, list[TextObject]] = {}
    for index, token in enumerate(tokens):
        groups.setdefault(find(index), []).append(token)
    cells = []
    for group in groups.values():
        text = " ".join(token.text for token in sorted(group, key=lambda token: token.box[1]))
        kind = header_kind(text)
        if kind is not None:
            cells.append(_Cell(kind=kind, box=_union([token.box for token in group])))
    return cells


def text_table(texts: Sequence[TextObject]) -> PlanTable | None:
    """
    AC-7 for a table drawn as text: header words PLOT, NO, and AREA near each other, the words under each header
    cell taken as its column, and rows matched by baseline. A column ends at the first gap over 3 row heights.
    """
    tokens = [text for text in texts if _words(text.text) & {"PLOT", "NO", "AREA"}]
    pairs = _pairs(_header_cells(tokens))
    if not pairs:
        return None
    header_ids = {id(token) for token in tokens}
    columns = [cell for pair in pairs for cell in pair]
    centre = lambda box: ((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)

    members: dict[int, list[TextObject]] = {id(cell): [] for cell in columns}
    for text in texts:
        if id(text) in header_ids:
            continue
        x, y = text.centre
        below = [cell for cell in columns if y > cell.box[3]]
        if not below:
            continue
        nearest = min(below, key=lambda cell: abs(centre(cell.box)[0] - x))
        reach = max(nearest.box[2] - nearest.box[0], text.box[2] - text.box[0])
        if abs(centre(nearest.box)[0] - x) <= reach:
            members[id(nearest)].append(text)

    rows: list[TableRow] = []
    dropped = 0
    extent = [cell.box for cell in columns]
    for number_cell, area_cell in pairs:
        numbers = sorted(members[id(number_cell)], key=lambda text: text.centre[1])
        areas = sorted(members[id(area_cell)], key=lambda text: text.centre[1])
        heights = [text.box[3] - text.box[1] for text in numbers + areas] or [1.0]
        pitch_limit = 3 * max(float(np.median(heights)) * 1.5, 1.0)
        kept: list[TextObject] = []
        for text in numbers:
            previous = kept[-1].centre[1] if kept else number_cell.box[3]
            if text.centre[1] - previous > pitch_limit:
                break
            kept.append(text)
        if not kept:
            continue
        last = kept[-1].box[3] + pitch_limit / 3
        matched: set[int] = set()
        for text in kept:
            half = (text.box[3] - text.box[1]) / 2
            beside = [
                area for area in areas if abs(area.centre[1] - text.centre[1]) <= half and id(area) not in matched
            ]
            area = min(beside, key=lambda other: abs(other.centre[1] - text.centre[1]), default=None)
            if area is not None:
                matched.add(id(area))
            number = plot_number(text.text)
            if number is None:
                dropped += 1
                continue
            box = _union([text.box] + ([area.box] if area is not None else []))
            extent.append(box)
            rows.append(
                TableRow(
                    number=number, area_sqft=parse_area(area.text) if area is not None else None, box=_as_xywh(box)
                )
            )
        # An area with no number beside it is a row whose number did not read.
        dropped += sum(1 for area in areas if id(area) not in matched and number_cell.box[3] < area.centre[1] <= last)
    if not rows:
        return None
    return PlanTable(rows=rows, dropped=dropped, extent=_union(extent))


def unturn_box(box: Box, turn: int, shape: tuple[int, int]) -> Box:
    """A box in `np.rot90(image, turn)` back in the image's own pixels; `shape` is the image's (height, width)."""
    height, width = shape
    x0, y0, x1, y1 = box
    if turn == 1:
        return (width - y1, x0, width - y0, x1)
    if turn == 2:
        return (width - x1, height - y1, width - x0, height - y0)
    if turn == 3:
        return (y0, height - x1, y1, height - x0)
    return box


def _ocr(image: np.ndarray, config: str) -> list[tuple[str, float, Box]]:
    """Words with their confidence and box. A call past OCR_TIMEOUT_S reads as no words."""
    try:
        data = pytesseract.image_to_data(
            image, config=config, output_type=pytesseract.Output.DICT, timeout=OCR_TIMEOUT_S
        )
    except RuntimeError:
        return []
    words = []
    for text, conf, left, top, width, height in zip(
        data["text"], data["conf"], data["left"], data["top"], data["width"], data["height"], strict=True
    ):
        if text.strip():
            words.append((text.strip(), float(conf), (left, top, left + width, top + height)))
    return words


def _runs(profile: np.ndarray, threshold: float) -> list[tuple[int, int]]:
    """Start and end (exclusive) of each run where the profile reaches the threshold."""
    on = np.concatenate(([False], profile >= threshold, [False]))
    edges = np.flatnonzero(np.diff(on.astype(np.int8)))
    return list(zip(edges[::2].tolist(), edges[1::2].tolist(), strict=True))


def _between(lines: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """The gaps between consecutive ruling lines that are wide enough to be cells."""
    return [(a[1], b[0]) for a, b in itertools.pairwise(lines) if b[0] - a[1] >= _MIN_CELL_PX]


@dataclass(frozen=True)
class _Grid:
    columns: list[tuple[int, int]]
    rows: list[tuple[int, int]]
    # Where the column rules start: text above them (a title row) is never a column header.
    top: int
    lines: np.ndarray


def _grid(image: np.ndarray) -> _Grid | None:
    """The table's ruling lines, found with long horizontal and vertical morphology kernels."""
    height, width = image.shape
    ink = np.where(image < _INK_LEVEL, 255, 0).astype(np.uint8)
    horizontal = cv2.morphologyEx(
        ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (max(20, width // 6), 1))
    )
    vertical = cv2.morphologyEx(
        ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(20, height // 12)))
    )
    column_lines = _runs(np.count_nonzero(vertical, axis=0), 0.3 * height)
    row_lines = _runs(np.count_nonzero(horizontal, axis=1), 0.3 * width)
    if len(column_lines) < 3 or len(row_lines) < 3:
        return None
    tops = [int(np.flatnonzero(vertical[:, start:end].any(axis=1))[0]) for start, end in column_lines]
    lines = cv2.dilate(cv2.bitwise_or(horizontal, vertical), np.ones((3, 3), np.uint8))
    return _Grid(columns=_between(column_lines), rows=_between(row_lines), top=int(np.median(tops)), lines=lines)


def _header(image: np.ndarray) -> list[tuple[str, Box]] | None:
    """The header words (PLOT, NO, AREA) in the image's top, read at half size; None when they are not all there."""
    height, width = image.shape
    band = image[: min(height, max(400, min(height // 4, width)))]
    small = cv2.resize(band, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
    words = []
    for text, _conf, (x0, y0, x1, y1) in _ocr(small, "--psm 11"):
        word = re.sub(r"[^A-Z]", "", text.upper())
        if word in ("PLOT", "NO", "AREA"):
            words.append((word, (x0 * 2.0, y0 * 2.0, x1 * 2.0, y1 * 2.0)))
    found = {word for word, _ in words}
    return words if {"PLOT", "NO", "AREA"} <= found else None


def _read_cells(
    clean: np.ndarray, column: tuple[int, int], rows: list[tuple[int, int]], chars: str
) -> list[tuple[str, float]]:
    """One Tesseract call for the whole column (`--psm 6`), its words assigned to rows by their centres."""
    x0, x1 = column[0] + 2, column[1] - 2
    top, bottom = rows[0][0], rows[-1][1]
    pitch = float(np.median([end - start for start, end in rows]))
    shrink = min(1.0, _ROW_TARGET_PX / pitch)
    crop = cv2.resize(clean[top:bottom, x0:x1], None, fx=shrink, fy=shrink, interpolation=cv2.INTER_AREA)
    cells: list[list[tuple[float, str, float]]] = [[] for _ in rows]
    for text, conf, box in _ocr(crop, f"--psm 6 -c tessedit_char_whitelist={chars}"):
        y = top + (box[1] + box[3]) / 2 / shrink
        for index, (start, end) in enumerate(rows):
            if start <= y < end:
                cells[index].append((box[0], text, conf))
                break
    return [
        ("".join(text for _, text, _ in sorted(words)), min((conf for _, _, conf in words), default=-1.0))
        for words in cells
    ]


def _read_one(clean: np.ndarray, column: tuple[int, int], row: tuple[int, int], chars: str) -> str:
    """One cell read alone (`--psm 7`), on a white margin."""
    cell = clean[row[0] + 2 : row[1] - 2, column[0] + 2 : column[1] - 2]
    padded = cv2.copyMakeBorder(cell, 16, 16, 16, 16, cv2.BORDER_CONSTANT, value=255)
    return "".join(text for text, _, _ in _ocr(padded, f"--psm 7 -c tessedit_char_whitelist={chars}"))


def _is_blank(clean: np.ndarray, column: tuple[int, int], row: tuple[int, int]) -> bool:
    cell = clean[row[0] + 2 : row[1] - 2, column[0] + 2 : column[1] - 2]
    return cell.size == 0 or np.count_nonzero(cell < _INK_LEVEL) < _BLANK_INK_SHARE * cell.size


def _read_grid(image: np.ndarray) -> tuple[list[tuple[str, float | None, Box]], int] | None:
    """Rows (number, area, box in this image's pixels) of an upright table picture, and how many were dropped."""
    header = _header(image)
    grid = _grid(image) if header else None
    if header is None or grid is None:
        return None
    kinds = []
    for start, end in grid.columns:
        text = " ".join(
            word for word, box in header if start <= (box[0] + box[2]) / 2 < end and (box[1] + box[3]) / 2 >= grid.top
        )
        kinds.append(header_kind(text))
    header_bottom = max(box[3] for _, box in header)
    data_rows = [row for row in grid.rows if row[0] >= header_bottom]
    if not data_rows:
        return None
    clean = image.copy()
    clean[grid.lines > 0] = 255

    found: list[tuple[str, float | None, Box]] = []
    dropped = 0
    for index, kind in enumerate(kinds):
        if kind != "number":
            continue
        area_index = next((other for other in range(index + 1, len(kinds)) if kinds[other] in ("area", "number")), None)
        if area_index is None or kinds[area_index] != "area":
            continue
        number_column, area_column = grid.columns[index], grid.columns[area_index]
        numbers = _read_cells(clean, number_column, data_rows, _NUMBER_CHARS)
        areas = _read_cells(clean, area_column, data_rows, _AREA_CHARS)
        for row, (number_text, number_conf), (area_text, area_conf) in zip(data_rows, numbers, areas, strict=True):
            number_blank, area_blank = _is_blank(clean, number_column, row), _is_blank(clean, area_column, row)
            if number_blank and area_blank:
                continue
            number = plot_number(number_text) if number_conf >= OCR_MIN_CONFIDENCE else None
            if number is None and not number_blank:
                number = plot_number(_read_one(clean, number_column, row, _NUMBER_CHARS))
            if number is None:
                dropped += 1
                continue
            area = parse_area(area_text) if area_conf >= OCR_MIN_CONFIDENCE else None
            if area is None and not area_blank:
                area = parse_area(_read_one(clean, area_column, row, _AREA_CHARS))
            box = (float(number_column[0]), float(row[0]), float(area_column[1]), float(row[1]))
            found.append((number, area, box))
    return found, dropped


def read_table_image(image: np.ndarray) -> tuple[list[tuple[str, float | None, Box]], int] | None:
    """
    A grey table picture's rows (number, area, box in the picture's own pixels) and dropped count: its header looked
    for upright, then turned 90, 180, and 270 degrees. None when no turn shows the header and grid.
    """
    for turn in range(4):
        read = _read_grid(np.ascontiguousarray(np.rot90(image, turn)))
        if read is not None:
            found, dropped = read
            log.info("detect table picture turn=%d rows=%d dropped=%d", turn, len(found), dropped)
            return [(number, area, unturn_box(box, turn, image.shape)) for number, area, box in found], dropped
    return None


def render_table_image(page: pdfium.PdfPage, box: Box, factor: int) -> tuple[np.ndarray, tuple[float, float]]:
    """The page region `box` (background pixels) alone, grey, at `factor` times the background scale, and the
    bitmap's top left corner in background pixels (pypdfium2 rounds the crop up to whole pixels)."""
    width_pt, height_pt = page.get_size()
    base = background_scale(width_pt, height_pt)
    scale = base * factor
    crop = (box[0] / base, height_pt - box[3] / base, width_pt - box[2] / base, box[1] / base)
    image = np.asarray(
        page.render(scale=scale, crop=crop, grayscale=True, fill_color=(255, 255, 255, 255)).to_pil().convert("L")
    )
    return image, (math.ceil(crop[0] * scale) / factor, math.ceil(crop[3] * scale) / factor)


def picture_table(page: pdfium.PdfPage, box: Box, canvas: tuple[int, int]) -> PlanTable | None:
    """
    AC-7 for a table embedded as a picture: the picture's region of page 1 rendered alone at TABLE_RENDER_FACTOR
    times the background scale (fewer when that passes MAX_PIXELS), then read by `read_table_image`.
    """
    x0, y0 = max(box[0], 0.0), max(box[1], 0.0)
    x1, y1 = min(box[2], float(canvas[0])), min(box[3], float(canvas[1]))
    if x1 - x0 < TABLE_MIN_IMAGE_PX or y1 - y0 < TABLE_MIN_IMAGE_PX:
        return None
    factor = TABLE_RENDER_FACTOR
    while factor > 1 and (x1 - x0) * (y1 - y0) * factor * factor > MAX_PIXELS:
        factor -= 1
    image, origin = render_table_image(page, (x0, y0, x1, y1), factor)
    read = read_table_image(image)
    if read is None or not read[0]:
        return None
    found, dropped = read
    rows = [
        TableRow(
            number=number,
            area_sqft=area,
            box=_as_xywh(
                (origin[0] + bx0 / factor, origin[1] + by0 / factor, origin[0] + bx1 / factor, origin[1] + by1 / factor)
            ),
        )
        for number, area, (bx0, by0, bx1, by1) in found
    ]
    return PlanTable(rows=rows, dropped=dropped, extent=(x0, y0, x1, y1))


def grid_boxes(grey: np.ndarray) -> list[Box]:
    """
    Where an image holds ruled grids (x0, y0, x1, y1), largest first: pieces of long horizontal and vertical ink lines
    at least TABLE_MIN_IMAGE_PX on each side, crossed inside by at least _GRID_MIN_RULES rules each way.
    """
    ink = np.where(grey < _INK_LEVEL, np.uint8(255), np.uint8(0))
    horizontal = cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (_GRID_LINE_PX, 1)))
    vertical = cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, _GRID_LINE_PX)))
    del ink
    count, _, stats, _ = cv2.connectedComponentsWithStats(cv2.bitwise_or(horizontal, vertical), connectivity=8)
    boxes = []
    for piece in range(1, count):
        x, y, w, h = (
            int(stats[piece, key]) for key in (cv2.CC_STAT_LEFT, cv2.CC_STAT_TOP, cv2.CC_STAT_WIDTH, cv2.CC_STAT_HEIGHT)
        )
        if w < TABLE_MIN_IMAGE_PX or h < TABLE_MIN_IMAGE_PX:
            continue
        rows = _runs(np.count_nonzero(horizontal[y : y + h, x : x + w], axis=1), 0.5 * w)
        columns = _runs(np.count_nonzero(vertical[y : y + h, x : x + w], axis=0), 0.5 * h)
        if len(rows) >= _GRID_MIN_RULES and len(columns) >= _GRID_MIN_RULES:
            boxes.append((float(x), float(y), float(x + w), float(y + h)))
    return sorted(boxes, key=lambda b: (b[2] - b[0]) * (b[3] - b[1]), reverse=True)


def image_table(grey: np.ndarray) -> PlanTable | None:
    """
    AC-7 on an image (AC-22): each ruled grid, largest first, cropped and enlarged TABLE_RENDER_FACTOR times (fewer
    when that passes MAX_PIXELS) so its text reads as a rendered table's would, then read by `read_table_image`. Boxes
    and the extent are in this image's pixels.
    """
    try:
        for x0, y0, x1, y1 in grid_boxes(grey)[:_MAX_GRIDS]:
            factor = TABLE_RENDER_FACTOR
            while factor > 1 and (x1 - x0) * (y1 - y0) * factor * factor > MAX_PIXELS:
                factor -= 1
            crop = grey[int(y0) : int(y1), int(x0) : int(x1)]
            read = read_table_image(cv2.resize(crop, None, fx=factor, fy=factor, interpolation=cv2.INTER_CUBIC))
            if read is None or not read[0]:
                continue
            found, dropped = read
            rows = [
                TableRow(
                    number=number,
                    area_sqft=area,
                    box=_as_xywh((x0 + bx0 / factor, y0 + by0 / factor, x0 + bx1 / factor, y0 + by1 / factor)),
                )
                for number, area, (bx0, by0, bx1, by1) in found
            ]
            return PlanTable(rows=rows, dropped=dropped, extent=(x0, y0, x1, y1))
    except pytesseract.TesseractNotFoundError:
        log.warning("detect table skipped: tesseract is not installed")
    return None


def read_table(
    page: pdfium.PdfPage, texts: Sequence[TextObject], image_boxes: Sequence[Box], canvas: tuple[int, int]
) -> PlanTable | None:
    """The plan's area table on page 1 (AC-7): a text table when there is one, else the first picture that reads as one."""
    found = text_table(texts)
    if found is not None:
        return found
    # A picture covering most of the page is the plan itself, scanned; the raster method looks for its table instead.
    page_area = canvas[0] * canvas[1]
    pictures = [box for box in image_boxes if (box[2] - box[0]) * (box[3] - box[1]) <= _MAX_PICTURE_SHARE * page_area]
    try:
        for box in sorted(pictures, key=lambda b: (b[2] - b[0]) * (b[3] - b[1]), reverse=True):
            found = picture_table(page, box, canvas)
            if found is not None:
                return found
    except pytesseract.TesseractNotFoundError:
        log.warning("detect table skipped: tesseract is not installed")
    return None
