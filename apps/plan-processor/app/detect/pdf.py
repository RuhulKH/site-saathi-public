"""Reads page 1 of a PDF into background pixel space (spec 0008, Coordinates): text objects and straight segments."""

import ctypes
import math
from dataclasses import dataclass

import numpy as np
import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c
import shapely
from shapely.geometry.base import BaseGeometry

from app.rules import MAX_SEGMENTS, MIN_SEGMENT_PX, background_scale

# FPDF_PageToDevice answers whole device pixels; mapping onto a rectangle this many times larger keeps the
# transform exact to 1/4096 of a background pixel.
_DEVICE_PRECISION = 4096


class DetectRefused(Exception):
    """A plan detection will not read. `code` is the 422 answer's code."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Affine:
    """Page units to background pixels: x' = a·x + c·y + e, y' = b·x + d·y + f (y down)."""

    a: float
    b: float
    c: float
    d: float
    e: float
    f: float

    def apply(self, x: float, y: float) -> tuple[float, float]:
        return (self.a * x + self.c * y + self.e, self.b * x + self.d * y + self.f)

    def apply_array(self, xy: np.ndarray) -> np.ndarray:
        """Maps an (n, 2) array of page points."""
        return np.column_stack(
            (self.a * xy[:, 0] + self.c * xy[:, 1] + self.e, self.b * xy[:, 0] + self.d * xy[:, 1] + self.f)
        )


@dataclass(frozen=True)
class TextObject:
    text: str
    # Axis aligned box in background pixels: (x0, y0, x1, y1).
    box: tuple[float, float, float, float]
    # Reading direction in background pixels, degrees clockwise from the x axis.
    angle: float

    @property
    def centre(self) -> tuple[float, float]:
        return ((self.box[0] + self.box[2]) / 2, (self.box[1] + self.box[3]) / 2)


@dataclass(frozen=True)
class Fill:
    """A filled piece of the drawing in background pixels. Pieces come in page order: a later one paints over."""

    shape: BaseGeometry
    colour: tuple[int, int, int]


def render_size(page: pdfium.PdfPage) -> tuple[int, int]:
    """The background's size in pixels, computed exactly as `/normalize` renders it (pypdfium2's ceil)."""
    width_pt, height_pt = page.get_size()
    scale = background_scale(width_pt, height_pt)
    return math.ceil(width_pt * scale), math.ceil(height_pt * scale)


def page_affine(page: pdfium.PdfPage, width: int, height: int) -> Affine:
    """The transform the renderer uses for a `width` × `height` bitmap, the page's own rotation included."""

    def device(x: float, y: float) -> tuple[float, float]:
        dx, dy = ctypes.c_int(), ctypes.c_int()
        ok = pdfium_c.FPDF_PageToDevice(
            page.raw,
            0,
            0,
            width * _DEVICE_PRECISION,
            height * _DEVICE_PRECISION,
            0,
            ctypes.c_double(x),
            ctypes.c_double(y),
            dx,
            dy,
        )
        if not ok:
            raise DetectRefused("unreadable")
        return dx.value / _DEVICE_PRECISION, dy.value / _DEVICE_PRECISION

    (ox, oy), (xx, xy), (yx, yy) = device(0, 0), device(1000, 0), device(0, 1000)
    return Affine(a=(xx - ox) / 1000, b=(xy - oy) / 1000, c=(yx - ox) / 1000, d=(yy - oy) / 1000, e=ox, f=oy)


_IDENTITY = Affine(1, 0, 0, 1, 0, 0)
# Nested form XObjects deeper than this are not read.
_MAX_FORM_DEPTH = 8


def _then(inner: Affine, outer: Affine) -> Affine:
    """The transform that applies `inner` first, then `outer`."""
    return Affine(
        a=outer.a * inner.a + outer.c * inner.b,
        b=outer.b * inner.a + outer.d * inner.b,
        c=outer.a * inner.c + outer.c * inner.d,
        d=outer.b * inner.c + outer.d * inner.d,
        e=outer.a * inner.e + outer.c * inner.f + outer.e,
        f=outer.b * inner.e + outer.d * inner.f + outer.f,
    )


def _matrix(raw: pdfium_c.FPDF_PAGEOBJECT) -> Affine:
    m = pdfium_c.FS_MATRIX()
    if not pdfium_c.FPDFPageObj_GetMatrix(raw, m):
        return _IDENTITY
    return Affine(m.a, m.b, m.c, m.d, m.e, m.f)


def _walk(page: pdfium.PdfPage):
    """Every leaf object on the page with the transform from its container's space to page space."""

    def children(count: int, get, parent: Affine, depth: int):
        for index in range(count):
            raw = get(index)
            kind = pdfium_c.FPDFPageObj_GetType(raw)
            if kind == pdfium_c.FPDF_PAGEOBJ_FORM:
                if depth < _MAX_FORM_DEPTH:
                    form = _then(_matrix(raw), parent)
                    yield from children(
                        pdfium_c.FPDFFormObj_CountObjects(raw),
                        lambda j, raw=raw: pdfium_c.FPDFFormObj_GetObject(raw, j),
                        form,
                        depth + 1,
                    )
            else:
                yield raw, kind, parent

    yield from children(
        pdfium_c.FPDFPage_CountObjects(page.raw), lambda i: pdfium_c.FPDFPage_GetObject(page.raw, i), _IDENTITY, 0
    )


def _text_of(raw: pdfium_c.FPDF_PAGEOBJECT, textpage: pdfium.PdfTextPage) -> str:
    length = pdfium_c.FPDFTextObj_GetText(raw, textpage.raw, None, 0)
    if length <= 1:
        return ""
    buffer = ctypes.create_string_buffer(length * 2)
    pdfium_c.FPDFTextObj_GetText(raw, textpage.raw, ctypes.cast(buffer, ctypes.POINTER(ctypes.c_ushort)), length)
    return buffer.raw[: length * 2].decode("utf-16-le", errors="replace").rstrip("\x00")


def _pixel_box(raw: pdfium_c.FPDF_PAGEOBJECT, to_pixels: Affine) -> tuple[float, float, float, float] | None:
    left, bottom, right, top = (ctypes.c_float() for _ in range(4))
    if not pdfium_c.FPDFPageObj_GetBounds(raw, left, bottom, right, top):
        return None
    corners = np.array(
        [[left.value, bottom.value], [right.value, bottom.value], [right.value, top.value], [left.value, top.value]]
    )
    mapped = to_pixels.apply_array(corners)
    return (float(mapped[:, 0].min()), float(mapped[:, 1].min()), float(mapped[:, 0].max()), float(mapped[:, 1].max()))


def read_texts(page: pdfium.PdfPage, affine: Affine) -> list[TextObject]:
    """Every text object on the page, in background pixels. Callers keep only the classes they use (AC-25)."""
    textpage = page.get_textpage()
    try:
        texts = []
        for raw, kind, parent in _walk(page):
            if kind != pdfium_c.FPDF_PAGEOBJ_TEXT:
                continue
            text = _text_of(raw, textpage).strip()
            to_pixels = _then(parent, affine)
            box = _pixel_box(raw, to_pixels)
            if not text or box is None:
                continue
            # Reading direction: the text matrix's x axis, as it lands in background pixels.
            m = _then(_matrix(raw), to_pixels)
            texts.append(TextObject(text=text, box=box, angle=math.degrees(math.atan2(m.b, m.a))))
        return texts
    finally:
        textpage.close()


def read_image_boxes(page: pdfium.PdfPage, affine: Affine) -> list[tuple[float, float, float, float]]:
    """The box of every embedded picture on the page, in background pixels (x0, y0, x1, y1)."""
    boxes = []
    for raw, kind, parent in _walk(page):
        if kind == pdfium_c.FPDF_PAGEOBJ_IMAGE:
            box = _pixel_box(raw, _then(parent, affine))
            if box is not None:
                boxes.append(box)
    return boxes


def _rings(raw: pdfium_c.FPDF_PAGEOBJECT, m: Affine) -> list[list[tuple[float, float]]]:
    """A path's subpaths as closed rings in the space `m` maps to. A curve keeps only its end point."""
    rings: list[list[tuple[float, float]]] = []
    ring: list[tuple[float, float]] = []
    x, y = ctypes.c_float(), ctypes.c_float()
    curve_points = 0
    for index in range(pdfium_c.FPDFPath_CountSegments(raw)):
        segment = pdfium_c.FPDFPath_GetPathSegment(raw, index)
        kind = pdfium_c.FPDFPathSegment_GetType(segment)
        if kind == pdfium_c.FPDF_SEGMENT_BEZIERTO:
            # A curve arrives as two control points, then its end.
            curve_points += 1
            if curve_points % 3 != 0:
                continue
        else:
            curve_points = 0
        pdfium_c.FPDFPathSegment_GetPoint(segment, x, y)
        point = m.apply(x.value, y.value)
        if kind == pdfium_c.FPDF_SEGMENT_MOVETO:
            if len(ring) >= 3:
                rings.append(ring)
            ring = [point]
        else:
            ring.append(point)
    if len(ring) >= 3:
        rings.append(ring)
    return rings


def _filled_area(rings: list[list[tuple[float, float]]], even_odd: bool) -> BaseGeometry | None:
    """The area a fill paints: its rings combined by the path's fill rule (even odd, or nonzero as a union)."""
    pieces = []
    for ring in rings:
        valid = shapely.make_valid(shapely.Polygon(ring))
        polygonal = [part for part in shapely.get_parts(valid) if part.geom_type == "Polygon" and part.area > 0]
        if polygonal:
            pieces.append(shapely.union_all(polygonal))
    if not pieces:
        return None
    area = pieces[0]
    for piece in pieces[1:]:
        area = area.symmetric_difference(piece) if even_odd else area.union(piece)
    return None if area.is_empty else area


def read_fills(page: pdfium.PdfPage, affine: Affine) -> list[Fill]:
    """
    Every filled, visible path on the page as the area it paints and its colour, in page order (spec 0008, vector
    method step 3). Fills are looked up by point, never unioned, since plans store them as many small pieces.
    """
    fills: list[Fill] = []
    fill_mode, stroked = ctypes.c_int(), ctypes.c_int()
    r, g, b, a = (ctypes.c_uint() for _ in range(4))
    for raw, kind, parent in _walk(page):
        if kind != pdfium_c.FPDF_PAGEOBJ_PATH:
            continue
        pdfium_c.FPDFPath_GetDrawMode(raw, fill_mode, stroked)
        if fill_mode.value == pdfium_c.FPDF_FILLMODE_NONE:
            continue
        if not pdfium_c.FPDFPageObj_GetFillColor(raw, r, g, b, a) or a.value == 0:
            continue
        area = _filled_area(
            _rings(raw, _then(_then(_matrix(raw), parent), affine)), fill_mode.value == pdfium_c.FPDF_FILLMODE_ALTERNATE
        )
        if area is not None:
            fills.append(Fill(shape=area, colour=(r.value, g.value, b.value)))
    return fills


def read_segments(page: pdfium.PdfPage, affine: Affine) -> np.ndarray:
    """
    The drawing's walls as an (n, 4) array of background pixel segments (x0, y0, x1, y1): the straight edges of
    stroked, unfilled paths. Skipped: filled pieces (plot fills are sliced into strips whose edges would cut
    plots apart; their colour is looked up instead), curve segments (number circles, trees, letters), and
    segments shorter than MIN_SEGMENT_PX. More than MAX_SEGMENTS refuses the plan as too complex.
    """
    chunks: list[np.ndarray] = []
    total = 0
    fill_mode, stroked = ctypes.c_int(), ctypes.c_int()
    x, y = ctypes.c_float(), ctypes.c_float()
    for raw, kind, parent in _walk(page):
        if kind != pdfium_c.FPDF_PAGEOBJ_PATH:
            continue
        pdfium_c.FPDFPath_GetDrawMode(raw, fill_mode, stroked)
        if fill_mode.value != 0 or not stroked.value:
            continue
        m = _then(_matrix(raw), parent)
        pairs: list[tuple[float, float, float, float]] = []
        start = previous = None
        for index in range(pdfium_c.FPDFPath_CountSegments(raw)):
            segment = pdfium_c.FPDFPath_GetPathSegment(raw, index)
            kind = pdfium_c.FPDFPathSegment_GetType(segment)
            pdfium_c.FPDFPathSegment_GetPoint(segment, x, y)
            point = (m.a * x.value + m.c * y.value + m.e, m.b * x.value + m.d * y.value + m.f)
            if kind == pdfium_c.FPDF_SEGMENT_MOVETO:
                start = previous = point
            elif kind == pdfium_c.FPDF_SEGMENT_LINETO and previous is not None:
                pairs.append((*previous, *point))
                previous = point
            else:
                # A curve's control and end points arrive as separate segments; only its end matters here.
                previous = point
            if pdfium_c.FPDFPathSegment_GetClose(segment) and start is not None and previous != start:
                pairs.append((*previous, *start))
                previous = start
        if pairs:
            chunks.append(np.asarray(pairs, dtype=np.float64))
            total += len(pairs)
            if total > MAX_SEGMENTS * 2:
                raise DetectRefused("too_complex")
    if not chunks:
        return np.empty((0, 4))
    page_segments = np.vstack(chunks)
    starts = affine.apply_array(page_segments[:, :2])
    ends = affine.apply_array(page_segments[:, 2:])
    segments = np.hstack((starts, ends))
    lengths = np.hypot(segments[:, 2] - segments[:, 0], segments[:, 3] - segments[:, 1])
    segments = segments[lengths >= MIN_SEGMENT_PX]
    if len(segments) > MAX_SEGMENTS:
        raise DetectRefused("too_complex")
    return segments
