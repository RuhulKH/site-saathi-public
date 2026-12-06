"""Spec 0009: `/preview` makes the map viewer's WebP copy of a background, within its size limits, or says why not."""

import io
import json
import os
import uuid
from pathlib import Path

import pytest
from fastapi.responses import JSONResponse, Response
from PIL import Image

from app import main
from app.main import PREVIEW_STEPS, PreviewRequest, make_preview, preview
from app.rules import PREVIEW_MAX_BYTES, PREVIEW_MAX_EDGE


@pytest.fixture
def files(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The processor's read only files mount, pointed at a fresh folder."""
    root = tmp_path.resolve()
    monkeypatch.setattr(main, "FILES_DIR", root)
    return root


def put(files: Path, data: bytes) -> str:
    key = f"t1/s1/layout_background/{uuid.uuid4()}.png"
    path = files / key
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return key


def png(image: Image.Image) -> bytes:
    out = io.BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()


def plan_like(width: int, height: int) -> Image.Image:
    """White paper with dark plot lines, like a normalized plan."""
    image = Image.new("L", (width, height), 255)
    for x in range(0, width, 40):
        image.paste(30, (x, 0, x + 2, height))
    for y in range(0, height, 60):
        image.paste(30, (0, y, width, y + 2))
    return image


def noise(width: int, height: int) -> Image.Image:
    """Pixels no encoder can shrink, to push past the size limit."""
    return Image.frombytes("RGB", (width, height), os.urandom(width * height * 3))


def test_shrinks_a_large_plan_to_the_long_side_limit(files: Path) -> None:
    key = put(files, png(plan_like(6000, 3000)))

    answer = preview(PreviewRequest(backgroundKey=key))

    assert isinstance(answer, Response) and answer.media_type == "image/webp"
    assert (answer.headers["x-width"], answer.headers["x-height"]) == (
        str(PREVIEW_MAX_EDGE),
        str(PREVIEW_MAX_EDGE // 2),
    )
    assert len(answer.body) <= PREVIEW_MAX_BYTES
    with Image.open(io.BytesIO(answer.body)) as webp:
        assert (webp.format, webp.size) == ("WEBP", (PREVIEW_MAX_EDGE, PREVIEW_MAX_EDGE // 2))


def test_keeps_a_small_plan_at_its_own_size(files: Path) -> None:
    key = put(files, png(plan_like(800, 500)))

    webp, width, height = make_preview(files / key)

    assert (width, height) == (800, 500)
    assert len(webp) <= PREVIEW_MAX_BYTES


def test_refuses_a_preview_that_never_fits(files: Path) -> None:
    # A small noisy picture still fits; a large one stays over 512 KB at every step, so it is refused.
    small = put(files, png(noise(400, 400)))
    webp, width, _ = make_preview(files / small)
    assert len(webp) <= PREVIEW_MAX_BYTES and width == 400

    large = put(files, png(noise(2000, 2000)))
    answer = preview(PreviewRequest(backgroundKey=large))
    assert isinstance(answer, JSONResponse) and answer.status_code == 422
    assert json.loads(bytes(answer.body)) == {"code": "preview_too_large"}


def test_refuses_an_unreadable_or_missing_background(files: Path) -> None:
    broken = put(files, b"not a png")
    for key in (broken, "t1/s1/layout_background/00000000-0000-4000-8000-000000000000.png"):
        answer = preview(PreviewRequest(backgroundKey=key))
        assert isinstance(answer, JSONResponse) and answer.status_code == 422
        assert json.loads(bytes(answer.body)) == {"code": "background_unreadable"}


def test_tries_the_spec_steps_in_order() -> None:
    assert PREVIEW_STEPS == ((PREVIEW_MAX_EDGE, 70), (PREVIEW_MAX_EDGE, 50), (1800, 50))
