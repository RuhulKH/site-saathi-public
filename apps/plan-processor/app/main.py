"""SiteSaathi plan processor (spec 0001).

Internal network only. The worker's `plans` queue is the only caller. It sends a file
key, never a path; this service validates the key with the same pattern as
`packages/api/src/lib/storage/keys.ts` and joins it to its own read only mount.
It never touches Postgres. `/normalize` turns an uploaded plan into the editor's PNG
background (spec 0007), straightening and trimming images first (spec 0008); `/detect` finds plots on it (spec 0008);
`/preview` makes the map viewer's WebP copy of a background (spec 0009).
"""

import io
import os
from pathlib import Path
from typing import Any

import pypdfium2 as pdfium
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse, Response
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, Field

from app.cleanup import clean_image
from app.detect.pdf import DetectRefused
from app.detect.runner import run_detection
from app.rules import BACKGROUND_MAX_EDGE, MAX_PIXELS, PREVIEW_MAX_BYTES, PREVIEW_MAX_EDGE, background_scale

FILE_KEY_PATTERN = (
    r"^(?:_|[A-Za-z0-9-]{1,64})/(?:_|[A-Za-z0-9-]{1,64})/[a-z][a-z0-9_]{0,31}/"
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,8}$"
)

FILES_DIR = Path(os.environ.get("FILES_DIR", "/data/files")).resolve()

# Pillow refuses anything past twice this with DecompressionBombError; normalize() refuses past it.
Image.MAX_IMAGE_PIXELS = MAX_PIXELS

# Only these decoders ever run: never EPS or any other format that shells out to Ghostscript.
IMAGE_FORMATS = ["PNG", "JPEG", "WEBP"]

app = FastAPI(title="SiteSaathi plan processor", docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


def resolve_key(key: str) -> Path:
    path = (FILES_DIR / key).resolve()
    if not path.is_relative_to(FILES_DIR):
        raise HTTPException(status_code=422, detail="unreadable input")
    return path


class DetectRequest(BaseModel):
    fileKey: str = Field(pattern=FILE_KEY_PATTERN)
    backgroundKey: str = Field(pattern=FILE_KEY_PATTERN)
    canvasWidth: int = Field(gt=0, le=BACKGROUND_MAX_EDGE)
    canvasHeight: int = Field(gt=0, le=BACKGROUND_MAX_EDGE)


@app.post("/detect")
def detect(request: DetectRequest) -> Any:
    """Plots, areas, the plan table, and the scale in background pixels (spec 0008), or 422 with a code."""
    source = resolve_key(request.fileKey)
    background = resolve_key(request.backgroundKey)
    try:
        with source.open("rb") as file:
            kind = sniff(file.read(16))
        return run_detection(kind, source, background, (request.canvasWidth, request.canvasHeight))
    except PlanRejected as rejected:
        return JSONResponse(
            status_code=422, content={"code": "unsupported" if rejected.code == "unsupported" else "unreadable"}
        )
    except DetectRefused as refused:
        return JSONResponse(status_code=422, content={"code": refused.code})
    except OSError:
        return JSONResponse(status_code=422, content={"code": "unreadable"})


class NormalizeRequest(BaseModel):
    fileKey: str = Field(pattern=FILE_KEY_PATTERN)


class PlanRejected(Exception):
    """A plan this service will not turn into a background. `code` is the worker's prep_error."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def sniff(header: bytes) -> str:
    """The file's type from its first bytes, never from its name."""
    if header.startswith(b"%PDF-"):
        return "pdf"
    if header.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")):
        return "image"
    if header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        return "image"
    raise PlanRejected("unsupported")


def render_pdf(path: Path) -> tuple[Image.Image, int]:
    """Page 1 at up to 300 dpi, the long edge capped at 6000 px. Returns the page count too."""
    try:
        pdf = pdfium.PdfDocument(path)
    except pdfium.PdfiumError:
        raise PlanRejected("unreadable") from None
    try:
        pages = len(pdf)
        if pages == 0:
            raise PlanRejected("empty")
        page = pdf[0]
        width_pt, height_pt = page.get_size()
        if width_pt <= 0 or height_pt <= 0:
            raise PlanRejected("unreadable")
        # `/detect` maps page 1 with this same scale (app/detect/pdf.py), so shapes land on the background.
        bitmap = page.render(scale=background_scale(width_pt, height_pt), fill_color=(255, 255, 255, 255))
        return bitmap.to_pil().convert("RGB"), pages
    except pdfium.PdfiumError:
        raise PlanRejected("unreadable") from None
    finally:
        pdf.close()


def open_image(path: Path) -> Image.Image:
    """Upright from EXIF, transparency flattened onto white, RGB, the long edge at most 6000 px."""
    try:
        with Image.open(path, formats=IMAGE_FORMATS) as source:
            if source.width * source.height > MAX_PIXELS:
                raise PlanRejected("too_many_pixels")
            if source.format == "JPEG":
                # Decodes a large JPEG at a reduced scale that still covers the cap.
                source.draft("RGB", (BACKGROUND_MAX_EDGE, BACKGROUND_MAX_EDGE))
            image = ImageOps.exif_transpose(source)
            if image.mode in ("RGBA", "LA", "PA") or "transparency" in image.info:
                rgba = image.convert("RGBA")
                image = Image.new("RGB", rgba.size, (255, 255, 255))
                image.paste(rgba, mask=rgba.getchannel("A"))
            image = image.convert("RGB")
            image.thumbnail((BACKGROUND_MAX_EDGE, BACKGROUND_MAX_EDGE), Image.Resampling.LANCZOS)
            return image
    except Image.DecompressionBombError:
        raise PlanRejected("too_many_pixels") from None
    except UnidentifiedImageError, OSError, SyntaxError, ValueError:
        raise PlanRejected("unreadable") from None


def normalize_file(path: Path) -> tuple[bytes, int, int, int | None]:
    try:
        with path.open("rb") as file:
            header = file.read(16)
    except OSError:
        raise PlanRejected("unreadable") from None
    if not header:
        raise PlanRejected("unreadable")

    pages: int | None = None
    if sniff(header) == "pdf":
        image, pages = render_pdf(path)
    else:
        # Straightening can widen the image, so the 6000 px cap applies again after it (spec 0008, AC-23).
        image = clean_image(open_image(path))
        image.thumbnail((BACKGROUND_MAX_EDGE, BACKGROUND_MAX_EDGE), Image.Resampling.LANCZOS)

    out = io.BytesIO()
    image.save(out, format="PNG", compress_level=6)
    return out.getvalue(), image.width, image.height, pages


@app.post("/normalize")
def normalize(request: NormalizeRequest) -> Response:
    """The editor's background (spec 0007): one PNG, its size in headers, or 422 with a code."""
    path = resolve_key(request.fileKey)
    try:
        png, width, height, pages = normalize_file(path)
    except PlanRejected as rejected:
        return JSONResponse(status_code=422, content={"code": rejected.code})

    headers = {"X-Width": str(width), "X-Height": str(height)}
    if pages is not None:
        headers["X-Source-Pages"] = str(pages)
    return Response(content=png, media_type="image/png", headers=headers)


class PreviewRequest(BaseModel):
    backgroundKey: str = Field(pattern=FILE_KEY_PATTERN)


class PreviewRefused(Exception):
    """A background with no preview: `background_unreadable` or `preview_too_large` (spec 0009)."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


# Tried in order until one fits PREVIEW_MAX_BYTES (spec 0009, "Plan preview"): the long side, then the WebP quality.
PREVIEW_STEPS = ((PREVIEW_MAX_EDGE, 70), (PREVIEW_MAX_EDGE, 50), (1800, 50))


def make_preview(path: Path) -> tuple[bytes, int, int]:
    """The map viewer's copy of a background: WebP, at most PREVIEW_MAX_EDGE long and PREVIEW_MAX_BYTES."""
    try:
        # Backgrounds are always the PNG that /normalize made.
        with Image.open(path, formats=["PNG"]) as source:
            if source.width * source.height > MAX_PIXELS:
                raise PreviewRefused("background_unreadable")
            image = source.convert("RGB")
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as error:
        raise PreviewRefused("background_unreadable") from error

    for edge, quality in PREVIEW_STEPS:
        copy = image.copy()
        copy.thumbnail((edge, edge), Image.Resampling.LANCZOS)
        out = io.BytesIO()
        copy.save(out, format="WEBP", quality=quality, method=6)
        if out.tell() <= PREVIEW_MAX_BYTES:
            return out.getvalue(), copy.width, copy.height
    raise PreviewRefused("preview_too_large")


@app.post("/preview")
def preview(request: PreviewRequest) -> Response:
    """The map viewer's plan image (spec 0009, AC-16): one WebP, its size in headers, or 422 with a code."""
    path = resolve_key(request.backgroundKey)
    try:
        webp, width, height = make_preview(path)
    except PreviewRefused as refused:
        return JSONResponse(status_code=422, content={"code": refused.code})
    return Response(content=webp, media_type="image/webp", headers={"X-Width": str(width), "X-Height": str(height)})
