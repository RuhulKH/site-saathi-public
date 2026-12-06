"""Spec 0008: detection runs in a child process that is killed at the deadline, and refuses with a code."""

from pathlib import Path

import pytest

from app.detect.pdf import DetectRefused
from app.detect.runner import run_detection


def test_a_run_past_the_deadline_is_killed_and_refused(zamzam: Path, zamzam_canvas: tuple[int, int]) -> None:
    with pytest.raises(DetectRefused) as refused:
        run_detection("pdf", zamzam, zamzam, zamzam_canvas, deadline_ms=200)
    assert refused.value.code == "timeout"


def test_a_canvas_unlike_the_background_is_refused(zamzam: Path, zamzam_canvas: tuple[int, int]) -> None:
    width, height = zamzam_canvas
    with pytest.raises(DetectRefused) as refused:
        run_detection("pdf", zamzam, zamzam, (width - 1, height))
    assert refused.value.code == "canvas_mismatch"


def test_an_unreadable_background_is_refused(tmp_path: Path) -> None:
    broken = tmp_path / "background.png"
    broken.write_bytes(b"\x89PNG\r\n\x1a\nnot a png")
    with pytest.raises(DetectRefused) as refused:
        run_detection("image", broken, broken, (10, 10))
    assert refused.value.code == "unreadable"
