"""The vector method (spec 0008): closed areas formed by the drawing's straight lines, matched to plot numbers,
printed side lengths, fill colours, and use words."""

import math
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field

import numpy as np
import shapely
from shapely.geometry import LineString, Polygon
from shapely.ops import split

from app.detect.pdf import Fill
from app.rules import (
    GAP_CLOSE_PX,
    MAX_POINTS,
    PLOT_BLOCK_FACTOR,
    PLOT_COLOUR_MIN_SHARE,
    SCALE_AGREE_RATIO,
    SCALE_MIN_SHARE,
    SCALE_MIN_VOTES,
    SIDE_PARALLEL_DEG,
)

# Simplification tolerances in background pixels, tried in order until an outline fits MAX_POINTS (AC-6).
_SIMPLIFY_STEPS = (1.0, 2.0, 4.0)
# Drops only corners that are straight to within this, so true corners stay exact.
_STRAIGHT_CORNER_PX = 0.05
# Cut pieces smaller than this many square pixels are slivers of the cut itself, never shapes.
_MIN_PIECE_PX = 1.0
# A use word area is cut into at most this many pieces; one needing more is dropped.
_MAX_PIECES = 200

Colour = tuple[int, int, int]


@dataclass(frozen=True)
class Number:
    text: str
    x: float
    y: float


@dataclass(frozen=True)
class Length:
    """A printed side length (AC-4): feet, its centre, and its reading direction in degrees clockwise from x."""

    feet: float
    x: float
    y: float
    angle: float


@dataclass(frozen=True)
class Word:
    """A use word (AC-6): the area kind it names, its label, and its centre."""

    kind: str
    label: str
    x: float
    y: float


@dataclass(frozen=True)
class DetectedPlot:
    points: list[tuple[float, float]]
    numbers: list[str]
    sides: list[dict[str, float]] = field(default_factory=list)


@dataclass(frozen=True)
class DetectedArea:
    kind: str
    points: list[tuple[float, float]]
    label: str


@dataclass(frozen=True)
class Scale:
    a: tuple[float, float]
    b: tuple[float, float]
    length_ft: float
    votes: int
    agreeing: int


@dataclass(frozen=True)
class VectorResult:
    plots: list[DetectedPlot]
    unplaced: list[str]
    shapes_dropped: int
    areas: list[DetectedArea] = field(default_factory=list)
    scale: Scale | None = None
    dims_used: int = 0


def areas_from_segments(segments: np.ndarray) -> list[Polygon]:
    """The faces of the drawing: every segment extended by GAP_CLOSE_PX at both ends, noded, and polygonized."""
    if len(segments) == 0:
        return []
    starts, ends = segments[:, :2], segments[:, 2:]
    direction = ends - starts
    unit = direction / np.hypot(direction[:, 0], direction[:, 1])[:, None]
    extended = np.hstack((starts - unit * GAP_CLOSE_PX, ends + unit * GAP_CLOSE_PX))
    lines = shapely.linestrings(extended.reshape(-1, 2, 2))
    noded = shapely.get_parts(shapely.unary_union(lines))
    return list(shapely.get_parts(shapely.polygonize(noded)))


def drop_straight_corners(points: np.ndarray, tolerance: float = _STRAIGHT_CORNER_PX) -> np.ndarray:
    """An open ring without the corners that lie within `tolerance` of the line through their neighbours."""
    ring = points
    while len(ring) > 3:
        before, after = np.roll(ring, 1, axis=0), np.roll(ring, -1, axis=0)
        chord = after - before
        cross = np.abs(chord[:, 0] * (ring[:, 1] - before[:, 1]) - chord[:, 1] * (ring[:, 0] - before[:, 0]))
        off = cross / np.maximum(np.hypot(chord[:, 0], chord[:, 1]), 1e-12)
        straight = np.flatnonzero(off < tolerance)
        if len(straight) == 0:
            break
        # One corner per pass, so two neighbours never vanish together.
        ring = np.delete(ring, straight[np.argmin(off[straight])], axis=0)
    return ring


def outline(area: Polygon, tolerances: Sequence[float] = (0.0, *_SIMPLIFY_STEPS)) -> list[tuple[float, float]] | None:
    """
    The area's outer ring with straight corners dropped, simplified to at most MAX_POINTS, or None (AC-6). Points
    are rounded to 0.1 as the draft stores them, and a ring that crosses itself once rounded tries the next step.
    """
    for tolerance in tolerances:
        ring = area.exterior if tolerance == 0 else area.simplify(tolerance, preserve_topology=True).exterior
        points = np.round(drop_straight_corners(np.asarray(ring.coords)[:-1]), 1)
        points = points[np.any(points != np.roll(points, 1, axis=0), axis=1)]
        if 3 <= len(points) <= MAX_POINTS and shapely.LinearRing(points).is_simple:
            return [(float(x), float(y)) for x, y in points]
    return None


def face_colours(faces: Sequence[Polygon], fills: Sequence[Fill]) -> list[Colour | None]:
    """Each face's fill colour: the topmost filled piece covering its point on surface, or None when none does."""
    if not faces or not fills:
        return [None] * len(faces)
    tree = shapely.STRtree([fill.shape for fill in fills])
    inner = shapely.point_on_surface(np.asarray(faces, dtype=object))
    point_index, fill_index = tree.query(inner, predicate="covered_by")
    top = np.full(len(faces), -1)
    np.maximum.at(top, point_index, fill_index)
    return [fills[index].colour if index >= 0 else None for index in top.tolist()]


def _holders(tree: shapely.STRtree, centres: Sequence[tuple[float, float]]) -> dict[int, list[int]]:
    """Face index to the indices of the centres lying within it, in input order."""
    if not centres:
        return {}
    item_index, face_index = tree.query(shapely.points(centres), predicate="within")
    holders: dict[int, list[int]] = {}
    for item, face in sorted(zip(item_index.tolist(), face_index.tolist(), strict=True)):
        holders.setdefault(face, []).append(item)
    return holders


def assign_sides(
    outlines: Sequence[Sequence[tuple[float, float]]], lengths: Sequence[Length]
) -> list[list[dict[str, float]]]:
    """
    AC-4: a printed length lying inside a plot, parallel to one of its edges within SIDE_PARALLEL_DEG and nearer to
    that edge than to any other, is that side's length. `edge` counts from points[edge] to points[edge + 1].
    """
    sides: list[list[dict[str, float]]] = [[] for _ in outlines]
    if not outlines or not lengths:
        return sides
    tree = shapely.STRtree([Polygon(points) for points in outlines])
    length_index, plot_index = tree.query(
        shapely.points([(length.x, length.y) for length in lengths]), predicate="within"
    )
    seen: set[int] = set()
    for item, plot in sorted(zip(length_index.tolist(), plot_index.tolist(), strict=True)):
        if item in seen:
            continue
        seen.add(item)
        length = lengths[item]
        starts = np.asarray(outlines[plot])
        ends = np.roll(starts, -1, axis=0)
        distances = shapely.distance(
            shapely.linestrings(np.stack([starts, ends], axis=1)), shapely.Point(length.x, length.y)
        )
        edge = int(np.argmin(distances))
        dx, dy = ends[edge] - starts[edge]
        off = abs((length.angle - math.degrees(math.atan2(dy, dx)) + 90) % 180 - 90)
        if off <= SIDE_PARALLEL_DEG:
            sides[plot].append({"edge": edge, "lengthFt": length.feet})
    return sides


def scale_from_sides(plots: Sequence[DetectedPlot]) -> Scale | None:
    """
    AC-5: one vote per side with a printed length (feet per background pixel). When at least SCALE_MIN_VOTES lie
    within SCALE_AGREE_RATIO of the median and they are at least SCALE_MIN_SHARE of all votes, the scale line is
    the side whose vote is nearest the median.
    """
    votes: list[tuple[float, tuple[float, float], tuple[float, float], float]] = []
    for plot in plots:
        for side in plot.sides:
            edge = int(side["edge"])
            a, b = plot.points[edge], plot.points[(edge + 1) % len(plot.points)]
            pixels = math.hypot(b[0] - a[0], b[1] - a[1])
            if pixels > 0:
                votes.append((side["lengthFt"] / pixels, a, b, side["lengthFt"]))
    if not votes:
        return None
    values = np.asarray([vote[0] for vote in votes])
    median = float(np.median(values))
    gaps = np.abs(values - median)
    agreeing = int(np.count_nonzero(gaps <= SCALE_AGREE_RATIO * median))
    if agreeing < SCALE_MIN_VOTES or agreeing < SCALE_MIN_SHARE * len(votes):
        return None
    _, a, b, feet = votes[int(np.argmin(gaps))]
    return Scale(a=a, b=b, length_ft=feet, votes=len(votes), agreeing=agreeing)


def _label(indices: Sequence[int], words: Sequence[Word]) -> tuple[str, str] | None:
    """
    Processor rule (chosen during the build, 2026-11-20, to be recorded in spec 0008): the label appearing most
    often among these words, ties going to the first in reading order (top to bottom, then left to right).
    """
    ordered = sorted(indices, key=lambda index: (words[index].y, words[index].x))
    if not ordered:
        return None
    counts = Counter(words[index].label for index in ordered)
    first = {}
    for position, index in enumerate(ordered):
        first.setdefault(words[index].label, (position, words[index].kind))
    label = max(counts, key=lambda text: (counts[text], -first[text][0]))
    return first[label][1], label


def _join_same_fill(
    seed: int, faces: Sequence[Polygon], tree: shapely.STRtree, colours: Sequence[Colour | None], taken: set[int]
) -> list[int]:
    """The seed face and every face reached through touching faces of its fill colour (AC-6). No fill joins nothing."""
    colour = colours[seed]
    if colour is None:
        return [seed]
    region, todo = {seed}, [seed]
    while todo:
        face = todo.pop()
        for neighbour in tree.query(faces[face], predicate="touches").tolist():
            if neighbour not in region and neighbour not in taken and colours[neighbour] == colour:
                region.add(neighbour)
                todo.append(neighbour)
    return sorted(region)


def hole_free(region: Polygon, plot_points: shapely.STRtree) -> list[Polygon] | None:
    """
    Processor rule (chosen during the build, 2026-11-20, to be recorded in spec 0008): shapes have no holes. A hole
    holding no plot (trees in a garden) is filled in; one holding a plot is cut open with a vertical line through
    it, so the area becomes several hole free pieces that never cover a plot. None when it cannot be cut.
    """
    keep = [ring for ring in region.interiors if len(plot_points.query(Polygon(ring), predicate="contains")) > 0]
    todo, done = [Polygon(region.exterior, keep)], []
    while todo:
        piece = todo.pop()
        if not piece.interiors:
            done.append(piece)
            continue
        x = Polygon(piece.interiors[0]).representative_point().x
        _, low, _, high = piece.bounds
        parts = [
            part for part in split(piece, LineString([(x, low - 1), (x, high + 1)])).geoms if part.area >= _MIN_PIECE_PX
        ]
        if len(parts) < 2 or len(done) + len(todo) + len(parts) > _MAX_PIECES:
            return None
        todo.extend(parts)
    return done


def clean_outlines(piece: Polygon) -> list[tuple[Polygon, list[tuple[float, float]] | None]]:
    """
    The piece with its outline. When the outline crosses itself once rounded to 0.1 (it runs within a hair of
    itself), the piece is snapped to that grid instead, which splits it there into clean parts. Snapping nudges
    straight corners off their line, so a snapped part starts at the first simplification step.
    """
    points = outline(piece)
    if points is not None:
        return [(piece, points)]
    parts = [part for part in shapely.get_parts(shapely.set_precision(piece, 0.1)) if part.geom_type == "Polygon"]
    return [(part, outline(part, _SIMPLIFY_STEPS)) for part in parts] if parts else [(piece, None)]


def use_areas(
    faces: Sequence[Polygon],
    tree: shapely.STRtree,
    colours: Sequence[Colour | None],
    words: Sequence[Word],
    plot_colours: set[Colour],
    taken: set[int],
    plots: Sequence[DetectedPlot],
    min_area: float,
) -> tuple[list[DetectedArea], int]:
    """
    AC-6: faces not filled with a plot colour that hold a use word, joined with touching faces of the same fill
    colour, become area shapes. Returns them and how many were dropped (too many points, or no clean cut). A piece
    holding no use word and smaller than `min_area` is a sliver of the join or a cut, never a shape.
    """
    seeds: dict[int, list[int]] = {}
    for face, held in _holders(tree, [(word.x, word.y) for word in words]).items():
        if face not in taken and colours[face] not in plot_colours:
            seeds[face] = held
    if not seeds:
        return [], 0

    plot_points = shapely.STRtree([Polygon(plot.points).representative_point() for plot in plots])
    joined: set[int] = set()
    areas: list[DetectedArea] = []
    dropped = 0
    for seed in sorted(seeds):
        if seed in joined:
            continue
        region_faces = _join_same_fill(seed, faces, tree, colours, taken)
        joined.update(region_faces)
        region_words = [index for face in region_faces for index in seeds.get(face, [])]
        region_label = _label(region_words, words)
        for part in shapely.get_parts(shapely.union_all([faces[face] for face in region_faces])):
            if part.geom_type != "Polygon":
                continue
            pieces = hole_free(part, plot_points)
            if pieces is None:
                dropped += 1
                continue
            for piece in pieces:
                for shape, points in clean_outlines(piece):
                    inside = [
                        index for index in region_words if shape.contains(shapely.Point(words[index].x, words[index].y))
                    ]
                    if not inside and shape.area < min_area:
                        continue
                    if points is None:
                        dropped += 1
                        continue
                    kind, label = _label(inside, words) or region_label or ("other", "")
                    areas.append(DetectedArea(kind=kind, points=points, label=label))
    return areas, dropped


def detect_vector(
    segments: np.ndarray,
    numbers: list[Number],
    lengths: Sequence[Length] = (),
    words: Sequence[Word] = (),
    fills: Sequence[Fill] = (),
) -> VectorResult:
    """
    Plots, areas, side lengths, and the scale from the drawing's faces (spec 0008, vector method steps 3 to 6).
    A face holding one number is a plot; two or more, a plot whose numbers the report names. A face holding none
    is a plot when it is filled with a plot colour and its area is within PLOT_BLOCK_FACTOR of the median numbered
    face, either way. Faces larger than that are blocks, never plots, and their numbers are unplaced.
    """
    faces = areas_from_segments(segments)
    if not faces or not numbers:
        return VectorResult(plots=[], unplaced=[number.text for number in numbers], shapes_dropped=0)

    tree = shapely.STRtree(faces)
    holders = _holders(tree, [(number.x, number.y) for number in numbers])
    placed = {index for held in holders.values() for index in held}
    unplaced = [number.text for index, number in enumerate(numbers) if index not in placed]
    face_area = shapely.area(np.asarray(faces, dtype=object))
    singles = [face for face, held in holders.items() if len(held) == 1]
    median = float(np.median(face_area[singles])) if singles else None
    colours = face_colours(faces, fills)

    def is_block(face: int) -> bool:
        return median is not None and face_area[face] > PLOT_BLOCK_FACTOR * median

    numbered = [face for face in singles if not is_block(face)]
    shares = Counter(colours[face] for face in numbered if colours[face] is not None)
    plot_colours = {colour for colour, count in shares.items() if count >= PLOT_COLOUR_MIN_SHARE * len(numbered)}

    candidates: list[tuple[int, list[str]]] = []
    for face, held in holders.items():
        texts = [numbers[index].text for index in held]
        if is_block(face):
            unplaced.extend(texts)
        else:
            candidates.append((face, texts))
    if median is not None and plot_colours:
        # Processor rule (chosen during the build, 2026-11-20, to be recorded in spec 0008): an unnumbered plot is
        # also at least 1 / PLOT_BLOCK_FACTOR of the median, so slivers between plots never become plots.
        low, high = median / PLOT_BLOCK_FACTOR, median * PLOT_BLOCK_FACTOR
        for face in np.flatnonzero((face_area >= low) & (face_area <= high)).tolist():
            if face not in holders and colours[face] in plot_colours:
                candidates.append((face, []))

    outlines: list[tuple[list[tuple[float, float]], list[str]]] = []
    dropped = 0
    for face, texts in sorted(candidates):
        points = outline(faces[face])
        if points is None:
            dropped += 1
            unplaced.extend(texts)
            continue
        outlines.append((points, texts))

    sides = assign_sides([points for points, _ in outlines], lengths)
    plots = [
        DetectedPlot(points=points, numbers=texts, sides=found)
        for (points, texts), found in zip(outlines, sides, strict=True)
    ]
    taken = {face for face, _ in candidates} | set(holders)
    areas, areas_dropped = use_areas(
        faces, tree, colours, words, plot_colours, taken, plots, 0.0 if median is None else median / PLOT_BLOCK_FACTOR
    )
    return VectorResult(
        plots=plots,
        unplaced=unplaced,
        shapes_dropped=dropped + areas_dropped,
        areas=areas,
        scale=scale_from_sides(plots),
        dims_used=sum(len(found) for found in sides),
    )
