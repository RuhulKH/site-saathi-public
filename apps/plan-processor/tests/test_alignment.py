"""Spec 0008, Coordinates: detection maps page 1 with exactly the transform `/normalize` renders with."""

from pathlib import Path

import numpy as np
import pypdfium2 as pdfium

from app.detect.classify import plot_number
from app.detect.pdf import page_affine, read_texts, render_size
from app.main import render_pdf


def test_background_size_matches_the_render(zamzam: Path) -> None:
    image, _pages = render_pdf(zamzam)
    pdf = pdfium.PdfDocument(zamzam)
    try:
        assert render_size(pdf[0]) == image.size
    finally:
        pdf.close()


def test_plot_numbers_land_on_their_own_pixels(zamzam: Path) -> None:
    """The numbers print in blue: each mapped text box meets its blue ink within 1 background pixel on every side."""
    image, _pages = render_pdf(zamzam)
    pixels = np.asarray(image).astype(int)
    pdf = pdfium.PdfDocument(zamzam)
    try:
        page = pdf[0]
        texts = read_texts(page, page_affine(page, *image.size))
    finally:
        pdf.close()

    numbers = [text for text in texts if plot_number(text.text) and text.text in {"01", "45", "100", "150", "193"}]
    assert len(numbers) == 5
    for text in numbers:
        x0, y0, x1, y1 = text.box
        left, top = int(x0) - 3, int(y0) - 3
        window = pixels[top : int(y1) + 4, left : int(x1) + 4]
        r, g, b = window[..., 0], window[..., 1], window[..., 2]
        ys, xs = np.nonzero((b > 150) & (r < 100) & (g < 100))
        assert len(xs) > 20, text.text
        # Pixel i covers [i, i + 1), so the ink spans xs.min() to xs.max() + 1.
        ink = (xs.min() + left, ys.min() + top, xs.max() + 1 + left, ys.max() + 1 + top)
        assert np.allclose(ink, text.box, atol=1.0), (text.text, ink, text.box)
