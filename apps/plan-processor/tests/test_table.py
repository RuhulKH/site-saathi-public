"""Spec 0008, AC-7: the plan's area table, drawn as text or embedded as a picture."""

from typing import Any

import numpy as np
import pytest

from app.detect.pdf import TextObject
from app.detect.table import header_kind, parse_area, read_table_image, text_table, unturn_box


@pytest.mark.parametrize(("text", "area"), [("752.00", 752.0), ("504", 504.0), ("1,250.5", 1250.5), ("876.00.", 876.0)])
def test_reads_area_cells(text: str, area: float) -> None:
    assert parse_area(text) == area


@pytest.mark.parametrize("text", ["", "0.00", "5O4.00", "12.3.4", "100000001", "Sq.Ft."])
def test_refuses_area_cells_that_do_not_read(text: str) -> None:
    assert parse_area(text) is None


@pytest.mark.parametrize(
    ("text", "kind"),
    [
        ("PLOT NO.", "number"),
        ("Plot No", "number"),
        ("NET PLOT AREA Sq.Ft.", "area"),
        ("AREA", "area"),
        ("PLOT", None),
        ("SUB PLOTTED TABLE", None),
    ],
)
def test_names_header_cells(text: str, kind: str | None) -> None:
    assert header_kind(text) == kind


@pytest.mark.parametrize("turn", [0, 1, 2, 3])
def test_a_box_found_on_a_turned_picture_maps_back(turn: int) -> None:
    image = np.zeros((40, 60), dtype=np.uint8)
    image[5:9, 10:20] = 1
    ys, xs = np.nonzero(np.rot90(image, turn))
    found = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
    assert unturn_box(found, turn, image.shape) == (10, 5, 20, 9)


def word(text: str, x: float, y: float, width: float = 30) -> TextObject:
    return TextObject(text=text, box=(x - width / 2, y - 5, x + width / 2, y + 5), angle=0.0)


def test_a_table_drawn_as_text_is_read_column_pair_by_column_pair() -> None:
    texts = [
        # Header: PLOT over NO. in one cell, then the area cell; a second pair to the right.
        word("PLOT", 25, 5),
        word("NO.", 25, 17),
        word("AREA", 80, 5),
        word("PLOT NO.", 145, 5, 50),
        word("NET PLOT AREA", 220, 5, 60),
        word("1", 25, 35),
        word("752.00", 80, 35),
        word("2", 25, 50),
        word("504.00", 80, 50),
        word("3", 25, 65),
        word("504.00", 80, 65),
        word("4", 25, 80),
        # An area whose number did not print: the row is dropped and counted.
        word("600.00", 80, 95),
        # A plot number far below the table is not a row.
        word("99", 25, 500),
        word("98", 145, 35),
        word("504.00", 220, 35),
        word("ROAD", 400, 35),
    ]

    table = text_table(texts)

    assert table is not None
    assert [(row.number, row.area_sqft) for row in table.rows] == [
        ("1", 752.0),
        ("2", 504.0),
        ("3", 504.0),
        ("4", None),
        ("98", 504.0),
    ]
    assert table.dropped == 1
    x, y, width, height = table.rows[0].box
    assert (x, y, x + width, y + height) == (10.0, 30.0, 95.0, 40.0)
    assert table.extent[3] < 500


def test_no_header_means_no_text_table() -> None:
    assert text_table([word("1", 25, 35), word("752.00", 80, 35), word("PLOT", 25, 5)]) is None


def test_the_fixture_table_arrives_exactly(zamzam_answer: dict[str, Any], zamzam_table: list[dict[str, Any]]) -> None:
    """AC-7: 193 rows, every number and area equal to the printed table, each with its box on the picture."""
    table = zamzam_answer["table"]
    assert table is not None
    assert table["dropped"] == 0
    assert [(row["number"], row["areaSqft"]) for row in table["rows"]] == [
        (row["number"], float(row["areaSqft"])) for row in zamzam_table
    ]
    # The picture spans x 466 to 914 and y 82 to 3811 on the background; rows read the left pair first.
    for row in table["rows"]:
        x, y, width, height = row["box"]
        assert 465 <= x and x + width <= 915 and 81 <= y and y + height <= 3812
        assert 25 < height < 45
    assert table["rows"][0]["box"][0] < table["rows"][97]["box"][0]
    assert table["rows"][0]["box"][1] == table["rows"][97]["box"][1]


def test_a_table_picture_turned_a_quarter_is_still_read(
    zamzam_table_image: np.ndarray, zamzam_table: list[dict[str, Any]]
) -> None:
    upright = read_table_image(zamzam_table_image)
    turned = read_table_image(np.rot90(zamzam_table_image, 1))

    assert upright is not None and turned is not None
    expected = [(row["number"], float(row["areaSqft"])) for row in zamzam_table]
    assert [(number, area) for number, area, _ in turned[0]] == expected
    for (_, _, box), (_, _, other) in zip(upright[0], turned[0], strict=True):
        back = unturn_box(other, 1, zamzam_table_image.shape)
        assert np.allclose(box, back, atol=2)


def test_a_blank_area_cell_gives_a_row_with_no_area(zamzam_table_image: np.ndarray) -> None:
    upright = read_table_image(zamzam_table_image)
    assert upright is not None
    x0, y0, x1, y1 = (int(value) for value in upright[0][44][2])
    blanked = zamzam_table_image.copy()
    blanked[y0 + 6 : y1 - 6, (x0 + x1) // 2 + 6 : x1 - 6] = 255

    read = read_table_image(blanked)

    assert read is not None
    assert read[0][44][:2] == ("45", None)
    assert [row[:2] for row in read[0][:44]] == [row[:2] for row in upright[0][:44]]
    assert read[1] == 0
