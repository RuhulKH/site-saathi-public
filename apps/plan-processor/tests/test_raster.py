"""Spec 0008, AC-22: the raster method on small drawn plans, and on the Zam Zam City plan as an image, as a PDF whose
lines do not close, and as a scan saved as a PDF."""

from collections import Counter
from pathlib import Path
from typing import Any

import numpy as np
import pypdfium2 as pdfium
import pytest
from PIL import Image, ImageDraw, ImageFont
from shapely.geometry import Polygon
from shapes import overlapping_pairs

from app.detect.classify import plot_number
from app.detect.pdf import DetectRefused, page_affine, read_image_boxes, read_texts, render_size
from app.detect.raster import detect_raster
from app.detect.runner import classify_texts, detect_pdf, needs_raster, raster_pdf, run_detection
from app.detect.table import read_table
from app.detect.vector import Number
from app.main import render_pdf

FONT = ImageFont.load_default(size=40)
# Every plan circle is this wide, as a plan prints them, sized for three digits.
RING = 44
CELL_W, CELL_H = 200, 300
# AC-22's bar on the fixture: 80% of its 193 plots arrive numbered.
NUMBERED_BAR = 155


def grid(columns: int, rows: int, origin: tuple[int, int] = (40, 40)) -> list[tuple[int, int, int, int]]:
    """Cells of a plot grid sharing their walls, left to right, top to bottom."""
    x, y = origin
    return [
        (x + c * CELL_W, y + r * CELL_H, x + (c + 1) * CELL_W, y + (r + 1) * CELL_H)
        for r in range(rows)
        for c in range(columns)
    ]


def draw_plan(
    size: tuple[int, int],
    cells: list[tuple[int, int, int, int]],
    labels: list[tuple[str, tuple[int, int]]],
    tight: set[str] = frozenset(),
    turned: list[tuple[str, tuple[int, int]]] = (),
) -> np.ndarray:
    """A drawn plan in grey: 2 px walls, each label bold in a thin circle (`tight` ones touching it), turned text too."""
    image = Image.new("L", size, 255)
    draw = ImageDraw.Draw(image)
    for cell in cells:
        draw.rectangle(cell, outline=0, width=2)
    for text, (x, y) in labels:
        draw.text((x, y), text, fill=0, font=FONT, anchor="mm", stroke_width=1, stroke_fill=0)
        left, _, right, _ = draw.textbbox((x, y), text, font=FONT, anchor="mm", stroke_width=1)
        radius = (right - left) / 2 + 1 if text in tight else RING
        draw.ellipse((x - radius, y - radius, x + radius, y + radius), outline=0, width=2)
    for text, (x, y) in turned:
        piece = Image.new("L", (240, 60), 255)
        ImageDraw.Draw(piece).text((120, 30), text, fill=0, font=FONT, anchor="mm")
        rotated = piece.rotate(90, expand=True, fillcolor=255)
        image.paste(rotated, (x - rotated.width // 2, y - rotated.height // 2))
    return np.asarray(image)


def centre(cell: tuple[int, int, int, int]) -> tuple[int, int]:
    return ((cell[0] + cell[2]) // 2, (cell[1] + cell[3]) // 2)


def numbers_of(plots: list[Any]) -> list[str]:
    return sorted(number for plot in plots for number in plot.numbers)


def test_numbers_read_from_pixels_seed_their_plots() -> None:
    """Each number, read with Tesseract even where it touches its circle, fills the plot around it."""
    cells = grid(3, 2)
    texts = ["1", "14", "105", "A-12", "7", "88"]
    grey = draw_plan(
        (720, 700), cells, [(text, centre(cell)) for text, cell in zip(texts, cells, strict=True)], tight={"105"}
    )

    result = detect_raster(grey, None)

    assert numbers_of(result.plots) == sorted(texts)
    assert result.unplaced == []
    for plot in result.plots:
        cell = cells[texts.index(plot.numbers[0])]
        x0, y0, x1, y1 = Polygon(plot.points).bounds
        # Inside the 2 px walls, within the pixel the fill gives back.
        assert np.allclose((x0, y0, x1, y1), (cell[0] + 2, cell[1] + 2, cell[2] - 1, cell[3] - 1), atol=2), (
            plot.numbers,
            (x0, y0, x1, y1),
            cell,
        )


def test_printed_lengths_decimals_and_turned_text_are_never_plot_numbers() -> None:
    """Only words that can be plot numbers are read: no feet or inch marks, no decimal point, and no turned text."""
    cells = grid(3, 2)
    labels = [("9", centre(cells[0])), ("B7", centre(cells[1]))]
    others = [
        ("40'", (cells[2][0] + 100, cells[2][1] + 60)),
        ("14'-0\"", (cells[3][0] + 100, cells[3][1] + 60)),
        ("12.0", (cells[4][0] + 100, cells[4][1] + 60)),
    ]
    image = Image.fromarray(
        draw_plan((720, 700), cells, labels, turned=[("36'-4\"", (cells[5][0] + 40, cells[5][1] + 150))])
    )
    draw = ImageDraw.Draw(image)
    for text, at in others:
        draw.text(at, text, fill=0, font=FONT, anchor="mm")

    result = detect_raster(np.asarray(image), None)

    assert numbers_of(result.plots) + sorted(result.unplaced) == ["9", "B7"]


def test_text_layer_numbers_seed_without_reading_and_odd_regions_are_dropped() -> None:
    """
    A region holding two numbers names both; a region touching the border, or over PLOT_BLOCK_FACTOR times the
    median, drops its numbers as unplaced.
    """
    cells = grid(3, 1)
    block = (40, 340, 640, 940)
    grey = draw_plan((720, 1000), [*cells, block], [])
    numbers = [
        Number("1", *centre(cells[0])),
        Number("2", *centre(cells[1])),
        Number("3", centre(cells[2])[0], 100),
        Number("4", centre(cells[2])[0], 250),
        Number("5", *centre(block)),
        Number("6", 10, 10),
    ]

    result = detect_raster(grey, numbers)

    assert sorted(plot.numbers for plot in result.plots) == [["1"], ["2"], ["3", "4"]]
    assert sorted(result.unplaced) == ["5", "6"]
    assert result.numbers_read == 6


@pytest.mark.parametrize(
    ("numbers", "segments", "placed", "raster"),
    [(10, 0, 0, True), (10, 500, 4, True), (10, 500, 5, False), (10, 500, 10, False)],
)
def test_the_raster_method_takes_over_when_lines_place_fewer_than_half_the_numbers(
    numbers: int, segments: int, placed: int, raster: bool
) -> None:
    assert needs_raster(numbers, segments, placed) is raster


def test_an_image_traces_its_background_in_the_child_process(tmp_path: Path) -> None:
    cells = grid(2, 1)
    grey = draw_plan((900, 760), cells, [("21", centre(cells[0])), ("22", centre(cells[1]))])
    background = tmp_path / "background.png"
    Image.fromarray(grey).save(background)

    answer = run_detection("image", background, background, (900, 760))

    assert answer["method"] == "raster"
    assert sorted(number for plot in answer["plots"] for number in plot["numbers"]) == ["21", "22"]
    assert all(plot["sides"] == [] for plot in answer["plots"])
    assert answer["scale"] is None
    with pytest.raises(DetectRefused) as refused:
        run_detection("image", background, background, (899, 760))
    assert refused.value.code == "canvas_mismatch"


def numbered(answer: dict[str, Any]) -> list[str]:
    return [plot["numbers"][0].lstrip("0") for plot in answer["plots"] if len(plot["numbers"]) == 1]


def test_the_fixture_as_an_image_arrives_numbered(
    zamzam_image_answer: dict[str, Any], zamzam_table: list[dict[str, Any]]
) -> None:
    """AC-22 on the plan uploaded as an image: at least 80% of its 193 plots numbered, and its table read."""
    answer = zamzam_image_answer
    found = numbered(answer)
    plan = {str(number) for number in range(1, 194)}
    assert answer["method"] == "raster"
    assert sum(1 for number in set(found) if number in plan) >= NUMBERED_BAR
    # A misread (8 for 6) may name a plot twice; Checks catches that before publish.
    assert sum(count - 1 for count in Counter(found).values()) <= 2
    polygons = [Polygon(plot["points"]) for plot in answer["plots"]]
    assert all(polygon.is_valid for polygon in polygons)
    assert overlapping_pairs(polygons) == []
    # Scale, sizes, and use words are not read from images.
    assert answer["scale"] is None and answer["areas"] == []

    rows = answer["table"]["rows"]
    assert len(rows) == len(zamzam_table)
    exact = sum(
        1
        for row, truth in zip(rows, zamzam_table, strict=True)
        if (row["number"], row["areaSqft"]) == (truth["number"], truth["areaSqft"])
    )
    assert exact >= 0.95 * len(zamzam_table)


def test_the_image_answer_keeps_no_other_text(zamzam_image_answer: dict[str, Any]) -> None:
    """AC-25 on the image path: only plot numbers and table values leave."""
    assert all(plot_number(number) for plot in zamzam_image_answer["plots"] for number in plot["numbers"])
    answer = repr(zamzam_image_answer)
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
        "GARDEN",
    ):
        assert fragment not in answer


def test_the_fixture_pdf_traced_on_pixels_with_its_text_numbers(zamzam: Path) -> None:
    """A PDF whose lines fail falls back to pixels at twice the background scale, seeded by its own text numbers."""
    pdf = pdfium.PdfDocument(zamzam)
    try:
        page = pdf[0]
        size = render_size(page)
        affine = page_affine(page, *size)
        texts = read_texts(page, affine)
        table = read_table(page, texts, read_image_boxes(page, affine), size)
        numbers, _lengths, _words = classify_texts(texts, table)
        result, kept = raster_pdf(page, size, numbers, table)
    finally:
        pdf.close()

    assert kept is table
    assert len(result.plots) == 193
    assert sum(1 for plot in result.plots if len(plot.numbers) == 1) >= 190
    assert overlapping_pairs([Polygon(plot.points) for plot in result.plots]) == []


@pytest.fixture(scope="module")
def scanned_pdf(zamzam: Path, tmp_path_factory: pytest.TempPathFactory) -> Path:
    """The fixture rendered and saved again as a one picture PDF, as a scanner makes them: no text, no lines."""
    image, _pages = render_pdf(zamzam)
    folder = tmp_path_factory.mktemp("scan")
    jpeg = folder / "page.jpg"
    image.save(jpeg, quality=90)
    source = pdfium.PdfDocument(zamzam)
    width_pt, height_pt = source[0].get_size()
    source.close()

    pdf = pdfium.PdfDocument.new()
    page = pdf.new_page(width_pt, height_pt)
    picture = pdfium.PdfImage.new(pdf)
    picture.load_jpeg(str(jpeg))
    picture.set_matrix(pdfium.PdfMatrix().scale(width_pt, height_pt))
    page.insert_obj(picture)
    page.gen_content()
    path = folder / "scan.pdf"
    pdf.save(str(path))
    pdf.close()
    return path


def test_a_pdf_with_no_plot_numbers_in_its_text_is_read_from_pixels(scanned_pdf: Path) -> None:
    """AC-22: no text on page 1, so numbers come from Tesseract on a fresh render, and the table is found there too."""
    pdf = pdfium.PdfDocument(scanned_pdf)
    canvas = render_size(pdf[0])
    pdf.close()

    answer = detect_pdf(scanned_pdf, canvas)

    assert answer["method"] == "raster"
    assert len(set(numbered(answer)) & {str(number) for number in range(1, 194)}) >= NUMBERED_BAR
    assert answer["table"] is not None
    assert overlapping_pairs([Polygon(plot["points"]) for plot in answer["plots"]]) == []
