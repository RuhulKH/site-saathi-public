"""Spec 0008, AC-2 to AC-6: the vector method on small drawings and on the Zam Zam City plan."""

from collections import Counter
from typing import Any

import numpy as np
import shapely
from shapely.geometry import Polygon, box
from shapes import overlapping_pairs

from app.detect.pdf import Fill
from app.detect.vector import (
    Length,
    Number,
    Word,
    areas_from_segments,
    clean_outlines,
    detect_vector,
    drop_straight_corners,
    outline,
)

PLOT = (212, 228, 128)
GREY = (155, 176, 168)


def rectangle(x0: float, y0: float, x1: float, y1: float) -> list[list[float]]:
    return [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]]


def segments(*rectangles: list[list[float]]) -> np.ndarray:
    return np.array([edge for edges in rectangles for edge in edges], dtype=float)


def test_lines_stopping_just_short_still_close_an_area() -> None:
    # A 100 px square split in two by a line that stops 1 px short of the far side.
    lines = np.array(
        [[0, 0, 100, 0], [100, 0, 100, 100], [100, 100, 0, 100], [0, 100, 0, 0], [50, 0, 50, 99]], dtype=float
    )
    result = detect_vector(lines, [Number("1", 25, 50), Number("2", 75, 50)])
    assert sorted(plot.numbers[0] for plot in result.plots) == ["1", "2"]
    assert all(len(plot.points) == 4 for plot in result.plots)


def test_numbers_outside_every_area_are_unplaced_and_a_shared_area_names_them_all() -> None:
    """AC-3: an area holding two or more numbers becomes an unnumbered plot whose numbers the report names."""
    square = segments(rectangle(0, 0, 100, 100))
    result = detect_vector(square, [Number("1", 25, 50), Number("2", 75, 50), Number("3", 500, 500)])
    assert [plot.numbers for plot in result.plots] == [["1", "2"]]
    assert result.unplaced == ["3"]


def test_plot_coloured_areas_without_a_number_become_plots_and_slivers_and_blocks_do_not() -> None:
    """
    AC-3: a numberless area in a plot colour, no larger than 3 times the median numbered area, is an unnumbered
    plot. Processor rule (2026-11-20): it must also be at least a third of the median, so a sliver never is. A
    larger area is a block, never a plot, and its number is unplaced.
    """
    squares = [rectangle(x, 0, x + 100, 100) for x in (0, 100, 200, 300)]
    sliver = rectangle(0, 100, 100, 102)
    block = rectangle(0, 200, 400, 300)
    fills = [Fill(shape=box(x, 0, x + 100, 100), colour=PLOT) for x in (0, 100, 200, 300)] + [
        Fill(shape=box(0, 100, 100, 102), colour=PLOT)
    ]
    numbers = [Number("1", 50, 50), Number("2", 150, 50), Number("3", 250, 50), Number("9", 200, 250)]

    result = detect_vector(segments(*squares, sliver, block), numbers, fills=fills)

    assert sorted(tuple(plot.numbers) for plot in result.plots) == [(), ("1",), ("2",), ("3",)]
    unnumbered = next(plot for plot in result.plots if not plot.numbers)
    assert Polygon(unnumbered.points).equals(box(300, 0, 400, 100))
    assert result.unplaced == ["9"]


def test_an_area_in_another_colour_without_a_number_is_not_a_plot() -> None:
    squares = [rectangle(x, 0, x + 100, 100) for x in (0, 100, 200)]
    fills = [Fill(shape=box(0, 0, 200, 100), colour=PLOT), Fill(shape=box(200, 0, 300, 100), colour=GREY)]
    result = detect_vector(segments(*squares), [Number("1", 50, 50), Number("2", 150, 50)], fills=fills)
    assert sorted(tuple(plot.numbers) for plot in result.plots) == [("1",), ("2",)]


def test_the_topmost_fill_names_an_areas_colour() -> None:
    """Vector method step 3: the last filled piece in page order covering the area's inner point wins."""
    squares = [rectangle(x, 0, x + 100, 100) for x in (0, 100, 200)]
    fills = [Fill(shape=box(0, 0, 300, 100), colour=PLOT), Fill(shape=box(200, 0, 300, 100), colour=GREY)]
    result = detect_vector(segments(*squares), [Number("1", 50, 50), Number("2", 150, 50)], fills=fills)
    assert len(result.plots) == 2


def plots_with_printed_sides(count: int) -> tuple[np.ndarray, list[Number], list[Length]]:
    """`count` plots of 140 x 360 px side by side, each printed 14'-0" wide and 36'-0" deep (0.1 ft per px)."""
    rectangles, numbers, lengths = [], [], []
    for index in range(count):
        x = index * 140
        rectangles.append(rectangle(x, 0, x + 140, 360))
        numbers.append(Number(str(index + 1), x + 70, 180))
        lengths.append(Length(feet=14.0, x=x + 70, y=12, angle=0.0))
        lengths.append(Length(feet=36.0, x=x + 12, y=180, angle=-90.0))
    return segments(*rectangles), numbers, lengths


def test_printed_lengths_name_the_sides_they_run_along() -> None:
    """AC-4: a length inside a plot, parallel to its nearest edge within 10 degrees, is that side's length."""
    lines, numbers, lengths = plots_with_printed_sides(1)
    askew = Length(feet=20.0, x=128, y=180, angle=45.0)
    result = detect_vector(lines, numbers, [*lengths, askew])

    plot = result.plots[0]
    named = {}
    for side in plot.sides:
        a, b = plot.points[side["edge"]], plot.points[(side["edge"] + 1) % 4]
        named[side["lengthFt"]] = (a, b)
    assert set(named) == {14.0, 36.0}
    (ax, ay), (bx, by) = named[14.0]
    assert ay == by == 0 and abs(ax - bx) == 140
    (ax, ay), (bx, by) = named[36.0]
    assert ax == bx == 0 and abs(ay - by) == 360
    assert result.dims_used == 2


def test_agreeing_votes_set_the_scale_on_the_side_nearest_their_median() -> None:
    """AC-5: at least 5 votes within 1% of the median, and at least 60% of all votes."""
    lines, numbers, lengths = plots_with_printed_sides(3)
    result = detect_vector(lines, numbers, lengths)

    assert result.scale is not None
    assert (result.scale.votes, result.scale.agreeing) == (6, 6)
    a, b = result.scale.a, result.scale.b
    assert result.scale.length_ft / np.hypot(b[0] - a[0], b[1] - a[1]) == 0.1


def test_too_few_or_disagreeing_votes_set_no_scale() -> None:
    lines, numbers, lengths = plots_with_printed_sides(2)
    assert detect_vector(lines, numbers, lengths).scale is None

    lines, numbers, lengths = plots_with_printed_sides(4)
    wrong = [Length(feet=length.feet * 1.5, x=length.x, y=length.y, angle=length.angle) for length in lengths[:4]]
    assert detect_vector(lines, numbers, wrong + lengths[4:]).scale is None


def test_a_use_word_area_joins_its_fill_and_is_cut_open_around_the_plots_it_surrounds() -> None:
    """
    AC-6: touching areas of one fill colour join before the word is looked up. Processor rule (2026-11-20): a hole
    holding a plot is cut open, so the road never covers the plot, while a hole holding no plot is filled.
    """
    # A square road around a plot, drawn as two faces split by short lines on either side.
    lines = np.vstack(
        [segments(rectangle(0, 0, 300, 300), rectangle(100, 100, 200, 200)), [[200, 150, 300, 150], [0, 150, 100, 150]]]
    )
    road = box(0, 0, 300, 300).difference(box(100, 100, 200, 200))
    fills = [Fill(shape=road, colour=GREY), Fill(shape=box(100, 100, 200, 200), colour=PLOT)]
    words = [Word(kind="road", label="7.5 M WIDE ROAD", x=120, y=50)]

    result = detect_vector(lines, [Number("1", 150, 150)], words=words, fills=fills)

    assert [plot.numbers for plot in result.plots] == [["1"]]
    assert {(area.kind, area.label) for area in result.areas} == {("road", "7.5 M WIDE ROAD")}
    pieces = [Polygon(area.points) for area in result.areas]
    assert len(pieces) >= 2
    assert abs(shapely.union_all(pieces).area - road.area) < 1
    plot = Polygon(result.plots[0].points)
    assert all(piece.intersection(plot).area < 1 for piece in pieces)


def test_a_hole_holding_no_plot_is_filled_in() -> None:
    garden, tree = rectangle(0, 0, 300, 300), rectangle(140, 140, 160, 160)
    plot = rectangle(300, 0, 400, 100)
    fills = [Fill(shape=box(0, 0, 300, 300), colour=GREY), Fill(shape=box(300, 0, 400, 100), colour=PLOT)]
    words = [Word(kind="garden", label="GARDEN", x=60, y=60)]

    result = detect_vector(segments(garden, tree, plot), [Number("1", 350, 50)], words=words, fills=fills)

    assert [(area.kind, len(area.points)) for area in result.areas] == [("garden", 4)]
    assert Polygon(result.areas[0].points).equals(box(0, 0, 300, 300))


def test_the_label_is_the_most_common_text_and_ties_go_to_the_first_in_reading_order() -> None:
    """Processor rule (2026-11-20): one road area holding several road texts."""
    road, plot = rectangle(0, 0, 300, 100), rectangle(300, 0, 400, 100)
    fills = [Fill(shape=box(0, 0, 300, 100), colour=GREY), Fill(shape=box(300, 0, 400, 100), colour=PLOT)]

    def label(words: list[Word]) -> str:
        return detect_vector(segments(road, plot), [Number("1", 350, 50)], words=words, fills=fills).areas[0].label

    six, nine = "6 M WIDE ROAD", "9 M WIDE ROAD"
    assert label([Word("road", six, 20, 20), Word("road", nine, 120, 50), Word("road", nine, 220, 80)]) == nine
    assert label([Word("road", nine, 220, 80), Word("road", six, 20, 20)]) == six


def test_an_area_running_within_a_hair_of_itself_splits_there_instead_of_crossing_itself() -> None:
    """Outlines are stored to 0.1 px: a neck 0.03 px wide would cross itself once rounded, so it splits."""
    dumbbell = Polygon(
        [
            (0, 0),
            (100, 0),
            (100, 49.99),
            (110, 49.99),
            (110, 0),
            (210, 0),
            (210, 100),
            (110, 100),
            (110, 50.02),
            (100, 50.02),
            (100, 100),
            (0, 100),
        ]
    )
    assert outline(dumbbell) is None

    parts = clean_outlines(dumbbell)

    assert sorted(len(points) for _, points in parts if points) == [4, 4]
    assert all(shapely.LinearRing(points).is_simple for _, points in parts if points)


def test_straight_corners_are_dropped_and_true_corners_kept() -> None:
    ring = np.array([[0, 0], [50, 0.01], [100, 0], [100, 100], [0, 100], [0, 50]], dtype=float)
    assert drop_straight_corners(ring).tolist() == [[0, 0], [100, 0], [100, 100], [0, 100]]


def test_areas_come_from_noded_lines() -> None:
    cross = np.array(
        [[0, 50, 100, 50], [50, 0, 50, 100], [0, 0, 100, 0], [100, 0, 100, 100], [100, 100, 0, 100], [0, 100, 0, 0]],
        dtype=float,
    )
    assert len(areas_from_segments(cross)) == 4


def test_the_fixture_arrives_numbered_without_overlaps(zamzam_answer: dict[str, Any]) -> None:
    """AC-2 and AC-3: all 193 plots, at least 190 numbered, and no two shapes of the answer overlap."""
    plots = zamzam_answer["plots"]
    numbered = [plot["numbers"][0] for plot in plots if len(plot["numbers"]) == 1]
    assert zamzam_answer["method"] == "vector"
    assert len(plots) == 193
    assert len(numbered) >= 190
    assert zamzam_answer["stats"]["numbersUnplaced"] == []
    # The plan prints 153 twice (156 is missing from its text); the second shares its area with a stray "6".
    assert [plot["numbers"] for plot in plots if len(plot["numbers"]) > 1] == [["153", "6"]]
    assert [number for number, count in Counter(numbered).items() if count > 1] == []

    polygons = [Polygon(plot["points"]) for plot in plots]
    assert all(polygon.is_valid for polygon in polygons)
    assert overlapping_pairs(polygons) == []


def test_the_fixture_plots_carry_their_printed_sides_and_the_scale_agrees(zamzam_answer: dict[str, Any]) -> None:
    """AC-4 and AC-5 on the plan: nearly every four sided plot has a printed length on both pairs of sides."""
    plots = zamzam_answer["plots"]
    sized = [
        plot for plot in plots if len(plot["points"]) == 4 and {side["edge"] % 2 for side in plot["sides"]} == {0, 1}
    ]
    assert len(sized) >= 185
    assert zamzam_answer["stats"]["dimsUsed"] >= 500

    scale = zamzam_answer["scale"]
    assert scale is not None
    assert scale["agreeing"] >= 0.9 * scale["votes"]
    (ax, ay), (bx, by) = scale["a"], scale["b"]
    # The plan's own scale: about 0.135 ft per background pixel.
    assert abs(scale["lengthFt"] / np.hypot(bx - ax, by - ay) - 0.1349) < 0.001


def test_the_fixture_roads_gardens_and_parking_arrive_without_covering_a_plot(zamzam_answer: dict[str, Any]) -> None:
    """AC-6 on the plan: the road network, the three gardens, both parking strips, and the play area."""
    areas = zamzam_answer["areas"]
    kinds = Counter((area["kind"], area["label"]) for area in areas)
    assert kinds[("garden", "GARDEN")] == 3
    assert kinds[("amenity", "PARKING")] == 2
    assert kinds[("amenity", "PLAY AREA")] == 1
    roads = [area for area in areas if area["kind"] == "road"]
    assert sum(Polygon(area["points"]).area for area in roads) > 80 * 27_000
    assert all(len(area["points"]) <= 200 for area in areas)

    plots = [Polygon(plot["points"]) for plot in zamzam_answer["plots"]]
    assert overlapping_pairs([Polygon(area["points"]) for area in areas], plots) == []


def test_the_answer_keeps_no_other_text(zamzam_answer: dict[str, Any]) -> None:
    """AC-25: the architect's name, phones, and email, and every other text, never leave detection."""
    answer = repr(zamzam_answer)
    for fragment in (
        "yash",
        "YASH",
        "gmail",
        "9898410440",
        "6355538505",
        "ARCHITECT",
        "LAY OUT",
        "KRISHNA",
        "ENTRY",
        "ZAMZAM",
        "SUB PLOTTED",
    ):
        assert fragment not in answer
