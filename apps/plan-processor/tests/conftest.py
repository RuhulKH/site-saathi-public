import json
from pathlib import Path
from typing import Any

import numpy as np
import pypdfium2 as pdfium
import pytest

from app.detect.pdf import page_affine, read_image_boxes, render_size
from app.detect.runner import detect_image, detect_pdf
from app.detect.table import render_table_image
from app.main import normalize_file, render_pdf
from app.rules import TABLE_RENDER_FACTOR

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture(scope="session")
def zamzam() -> Path:
    """The Zam Zam City plan (spec 0008): one A0 page turned 270 degrees, 193 plots, CAD lines and text."""
    return FIXTURES / "zamzam-city-palej.pdf"


@pytest.fixture(scope="session")
def zamzam_canvas(zamzam: Path) -> tuple[int, int]:
    """The fixture's background size, as `/normalize` renders it."""
    pdf = pdfium.PdfDocument(zamzam)
    try:
        return render_size(pdf[0])
    finally:
        pdf.close()


@pytest.fixture(scope="session")
def zamzam_answer(zamzam: Path, zamzam_canvas: tuple[int, int]) -> dict[str, Any]:
    """The fixture's `/detect` answer, worked out once for the whole run (it takes about 20 seconds)."""
    return detect_pdf(zamzam, zamzam_canvas)


@pytest.fixture(scope="session")
def zamzam_image(zamzam: Path, tmp_path_factory: pytest.TempPathFactory) -> tuple[Path, tuple[int, int]]:
    """
    The fixture's page 1 rendered to a PNG and uploaded as an image (AC-22's plan, by the engineer's choice on
    2026-11-20): its background as `/normalize` saves it, straightened and trimmed, and that background's size.
    """
    image, _pages = render_pdf(zamzam)
    folder = tmp_path_factory.mktemp("zamzam-image")
    upload = folder / "upload.png"
    image.save(upload)
    png, width, height, _pages = normalize_file(upload)
    background = folder / "background.png"
    background.write_bytes(png)
    return background, (width, height)


@pytest.fixture(scope="session")
def zamzam_image_answer(zamzam_image: tuple[Path, tuple[int, int]]) -> dict[str, Any]:
    """The image upload's `/detect` answer, worked out once for the whole run."""
    background, canvas = zamzam_image
    return detect_image(background, canvas)


@pytest.fixture(scope="session")
def zamzam_table() -> list[dict[str, Any]]:
    """The plan's area table typed by hand from its picture (AC-7's reference), in reading order."""
    return json.loads((FIXTURES / "zamzam-table.json").read_text())["rows"]


@pytest.fixture(scope="session")
def zamzam_table_image(zamzam: Path) -> np.ndarray:
    """The area table picture (the page's largest), rendered as detection reads it."""
    pdf = pdfium.PdfDocument(zamzam)
    try:
        page = pdf[0]
        boxes = read_image_boxes(page, page_affine(page, *render_size(page)))
        largest = max(boxes, key=lambda box: (box[2] - box[0]) * (box[3] - box[1]))
        image, _origin = render_table_image(page, largest, TABLE_RENDER_FACTOR)
        return image
    finally:
        pdf.close()
