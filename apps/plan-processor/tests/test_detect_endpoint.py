"""Spec 0008: `/detect` takes file keys, never paths, and answers a plan it will not read with a 422 and a code."""

import io
import json
import uuid
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.responses import JSONResponse
from PIL import Image
from pydantic import ValidationError

from app import main
from app.main import DetectRequest, detect, resolve_key
from app.rules import BACKGROUND_MAX_EDGE, MAX_DPI, background_scale


def new_key(kind: str, ext: str) -> str:
    return f"t1/s1/{kind}/{uuid.uuid4()}.{ext}"


@pytest.fixture
def files(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The processor's read only files mount, pointed at a fresh folder."""
    root = tmp_path.resolve()
    monkeypatch.setattr(main, "FILES_DIR", root)
    return root


def put(files: Path, key: str, data: bytes) -> str:
    path = files / key
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return key


def blank_png(width: int, height: int) -> bytes:
    out = io.BytesIO()
    Image.new("L", (width, height), 255).save(out, format="PNG")
    return out.getvalue()


def request(file_key: str, background_key: str, width: int, height: int) -> DetectRequest:
    return DetectRequest(fileKey=file_key, backgroundKey=background_key, canvasWidth=width, canvasHeight=height)


def refusal(answer: object) -> tuple[int, dict[str, str]]:
    assert isinstance(answer, JSONResponse)
    return answer.status_code, json.loads(bytes(answer.body))


@pytest.mark.parametrize(
    "key",
    [
        "../../etc/passwd",
        "/etc/passwd",
        "t1/s1/layout_plan/../../../secret.png",
        "t1/s1/layout_plan/plan.png",
        "t1/s1/Layout/" + str(uuid.uuid4()) + ".png",
    ],
)
def test_a_key_that_is_not_a_file_key_is_refused_before_any_file_opens(key: str) -> None:
    with pytest.raises(ValidationError):
        request(key, new_key("layout_background", "png"), 10, 10)
    with pytest.raises(ValidationError):
        request(new_key("layout_plan", "png"), key, 10, 10)


@pytest.mark.parametrize("width", [0, BACKGROUND_MAX_EDGE + 1])
def test_a_canvas_outside_the_background_bounds_is_refused(width: int) -> None:
    with pytest.raises(ValidationError):
        request(new_key("layout_plan", "png"), new_key("layout_background", "png"), width, 10)


def test_a_key_never_reaches_outside_the_files_mount(files: Path) -> None:
    key = new_key("layout_plan", "png")
    assert resolve_key(key) == files / key
    with pytest.raises(HTTPException) as refused:
        resolve_key("../outside.png")
    assert refused.value.status_code == 422


def test_a_file_that_is_not_a_plan_is_refused_as_unsupported(files: Path) -> None:
    source = put(files, new_key("layout_plan", "txt"), b"not a plan, just some text")
    background = put(files, new_key("layout_background", "png"), blank_png(40, 30))

    assert refusal(detect(request(source, background, 40, 30))) == (422, {"code": "unsupported"})


def test_a_missing_file_is_refused_as_unreadable(files: Path) -> None:
    missing = new_key("layout_plan", "png")

    assert refusal(detect(request(missing, missing, 40, 30))) == (422, {"code": "unreadable"})


# covers: AC-9 (a 422 from the processor carries its reason)
def test_a_canvas_unlike_the_background_comes_back_as_a_422_with_its_code(files: Path) -> None:
    upload = put(files, new_key("layout_plan", "png"), blank_png(40, 30))
    background = put(files, new_key("layout_background", "png"), blank_png(40, 30))

    assert refusal(detect(request(upload, background, 41, 30))) == (422, {"code": "canvas_mismatch"})


# covers: AC-9 (a run that finds nothing is an answer with outcome none, not a refusal)
def test_a_plain_image_answers_with_nothing_found(files: Path) -> None:
    upload = put(files, new_key("layout_plan", "png"), blank_png(40, 30))
    background = put(files, new_key("layout_background", "png"), blank_png(40, 30))

    answer = detect(request(upload, background, 40, 30))

    assert isinstance(answer, dict)
    assert answer["schema"] == 1
    assert answer["method"] == "raster"
    assert (answer["plots"], answer["areas"], answer["scale"], answer["stats"]["numbersRead"]) == ([], [], None, 0)


@pytest.mark.parametrize(
    ("width_pt", "height_pt", "scale"),
    [
        (595, 842, MAX_DPI / 72),  # A4 renders at 300 dpi
        (842, 595, MAX_DPI / 72),
        (2384, 3370, BACKGROUND_MAX_EDGE / 3370),  # A0's long edge is capped at 6000 px
        (3370, 2384, BACKGROUND_MAX_EDGE / 3370),
    ],
)
def test_a_page_maps_to_the_background_at_300_dpi_with_its_long_edge_capped(
    width_pt: float, height_pt: float, scale: float
) -> None:
    assert background_scale(width_pt, height_pt) == pytest.approx(scale)
    assert max(width_pt, height_pt) * background_scale(width_pt, height_pt) <= BACKGROUND_MAX_EDGE
