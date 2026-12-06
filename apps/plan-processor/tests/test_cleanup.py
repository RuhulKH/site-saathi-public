"""Spec 0008, AC-23: an image is straightened and trimmed before it becomes the background; one needing neither is not touched."""

import io
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

from app.cleanup import clean_image, skew_degrees, straighten, trim
from app.main import normalize_file, render_pdf
from app.rules import CROP_PAD_RATIO


def ruled(size: tuple[int, int] = (1600, 1200), margin: int = 40) -> Image.Image:
    """A plan-like drawing: a frame and a grid of long straight lines, printed up to `margin` px from each edge."""
    image = Image.new("RGB", size, (255, 255, 255))
    draw = ImageDraw.Draw(image)
    width, height = size
    draw.rectangle((margin, margin, width - margin, height - margin), outline=(0, 0, 0), width=3)
    for x in range(margin + 150, width - margin, 150):
        draw.line((x, margin, x, height - margin), fill=(0, 0, 0), width=2)
    for y in range(margin + 150, height - margin, 150):
        draw.line((margin, y, width - margin, y), fill=(0, 0, 0), width=2)
    return image


def leaning(image: Image.Image, degrees: float) -> Image.Image:
    """The image turned `degrees` clockwise on white, as a crooked scan."""
    return image.rotate(-degrees, resample=Image.Resampling.BICUBIC, expand=True, fillcolor=(255, 255, 255))


def grey(image: Image.Image) -> np.ndarray:
    return np.asarray(image.convert("L"))


@pytest.mark.parametrize("degrees", [-7.5, -3.0, 0.6, 3.0, 9.5])
def test_the_lean_is_the_angle_of_the_long_lines(degrees: float) -> None:
    assert skew_degrees(grey(leaning(ruled(), degrees))) == pytest.approx(degrees, abs=0.1)


def test_a_blank_image_has_no_lean() -> None:
    assert skew_degrees(grey(Image.new("RGB", (400, 300), (255, 255, 255)))) is None


@pytest.mark.parametrize("degrees", [0.1, 12.0])
def test_a_lean_outside_the_window_is_left_alone(degrees: float) -> None:
    """Under DESKEW_MIN_DEG is noise; past DESKEW_MAX_DEG is a drawing at an angle, not a crooked scan."""
    image = leaning(ruled(), degrees)
    assert straighten(image) is image


def test_an_image_needing_neither_passes_through_unchanged() -> None:
    image = ruled(margin=10)
    assert clean_image(image) is image


def test_wide_margins_are_trimmed_to_one_percent_of_the_long_edge() -> None:
    image = ruled(margin=200)
    trimmed = trim(image)
    pad = round(CROP_PAD_RATIO * 1600)
    assert trimmed.size == (1600 - 2 * (200 - pad) + 1, 1200 - 2 * (200 - pad) + 1)


def test_a_crooked_scan_of_the_fixture_comes_out_straight_and_trimmed(zamzam: Path, tmp_path: Path) -> None:
    """The plan turned 3 degrees on a wide white margin, saved as JPEG, then through `/normalize`'s own steps."""
    page, _pages = render_pdf(zamzam)
    scan = leaning(page.resize((4000, round(4000 * page.height / page.width)), Image.Resampling.LANCZOS), 3.0)
    framed = Image.new("RGB", (scan.width + 800, scan.height + 600), (255, 255, 255))
    framed.paste(scan, (500, 250))
    upload = tmp_path / "scan.jpg"
    framed.save(upload, quality=88)

    png, width, height, pages = normalize_file(upload)

    background = Image.open(io.BytesIO(png))
    assert pages is None and background.size == (width, height)
    assert abs(skew_degrees(grey(background))) < 0.1
    printed = np.argwhere(grey(background) < 230)
    top, left = printed.min(axis=0)
    bottom, right = printed.max(axis=0)
    # The pad is 1% of the straightened image's long edge, which turning made up to 10% longer than the upload's.
    low, high = round(CROP_PAD_RATIO * max(framed.size)), round(CROP_PAD_RATIO * max(framed.size) * 1.1)
    margins = (left, top, width - 1 - right, height - 1 - bottom)
    assert all(low - 2 <= margin <= high + 2 for margin in margins), margins


def test_pdfs_are_never_changed(zamzam: Path) -> None:
    png, width, height, _pages = normalize_file(zamzam)
    image, _ = render_pdf(zamzam)
    assert (width, height) == image.size
    assert np.array_equal(np.asarray(Image.open(io.BytesIO(png)).convert("RGB")), np.asarray(image))
