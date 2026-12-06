"""
`/detect`'s work (spec 0008). Detection runs in a spawned child process that the endpoint kills at
DETECT_DEADLINE_MS, so a runaway union or OCR call never spills CPU or memory into the next job.
"""

import logging
import multiprocessing
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pypdfium2 as pdfium

from app.detect.classify import plot_number, printed_length_feet, use_word
from app.detect.pdf import (
    DetectRefused,
    TextObject,
    page_affine,
    read_fills,
    read_image_boxes,
    read_segments,
    read_texts,
    render_size,
)
from app.detect.raster import RasterResult, detect_raster
from app.detect.table import PlanTable, TableRow, image_table, read_table
from app.detect.vector import Length, Number, VectorResult, Word, detect_vector
from app.rules import DETECT_DEADLINE_MS, DETECTOR_VERSION, RASTER_MAX_EDGE, RASTER_RENDER_FACTOR, background_scale

log = logging.getLogger("plan-processor.detect")


def _empty_answer(method: str | None, started: float, numbers_read: int = 0, dims_read: int = 0) -> dict[str, Any]:
    return {
        "schema": 1,
        "detector": DETECTOR_VERSION,
        "method": method,
        "plots": [],
        "areas": [],
        "table": None,
        "scale": None,
        "stats": {
            "numbersRead": numbers_read,
            "numbersUnplaced": [],
            "dimsRead": dims_read,
            "dimsUsed": 0,
            "shapesDropped": 0,
            "ms": round((time.monotonic() - started) * 1000),
        },
    }


def _table_answer(table: PlanTable | None) -> dict[str, Any] | None:
    if table is None:
        return None
    return {
        "rows": [{"number": row.number, "areaSqft": row.area_sqft, "box": list(row.box)} for row in table.rows],
        "dropped": table.dropped,
    }


def _vector_answer(answer: dict[str, Any], result: VectorResult) -> None:
    answer["plots"] = [{"points": plot.points, "numbers": plot.numbers, "sides": plot.sides} for plot in result.plots]
    answer["areas"] = [{"kind": area.kind, "points": area.points, "label": area.label} for area in result.areas]
    if result.scale is not None:
        scale = result.scale
        answer["scale"] = {
            "a": scale.a,
            "b": scale.b,
            "lengthFt": scale.length_ft,
            "votes": scale.votes,
            "agreeing": scale.agreeing,
        }
    answer["stats"]["numbersUnplaced"] = result.unplaced
    answer["stats"]["shapesDropped"] = result.shapes_dropped
    answer["stats"]["dimsUsed"] = result.dims_used


def _raster_answer(answer: dict[str, Any], result: RasterResult) -> None:
    answer["plots"] = [{"points": plot.points, "numbers": plot.numbers, "sides": []} for plot in result.plots]
    answer["stats"]["numbersRead"] = result.numbers_read
    answer["stats"]["numbersUnplaced"] = result.unplaced
    answer["stats"]["shapesDropped"] = result.shapes_dropped


def needs_raster(numbers: int, segments: int, placed: int) -> bool:
    """Vector method step 7: the drawing has no straight segments, or its areas hold fewer than half the numbers read."""
    return segments == 0 or placed * 2 < numbers


def classify_texts(texts: list[TextObject], table: PlanTable | None) -> tuple[list[Number], list[Length], list[Word]]:
    """
    The text classes detection keeps (AC-25): plot numbers, printed lengths, and use words outside the plan table.
    Every other text object is dropped here and never returned or logged.
    """
    numbers: list[Number] = []
    lengths: list[Length] = []
    words: list[Word] = []
    for text in texts:
        x, y = text.centre
        if table is not None and table.extent[0] <= x <= table.extent[2] and table.extent[1] <= y <= table.extent[3]:
            continue
        number = plot_number(text.text)
        feet = printed_length_feet(text.text) if number is None else None
        word = use_word(text.text) if number is None and feet is None else None
        if number is not None:
            numbers.append(Number(text=number, x=x, y=y))
        elif feet is not None:
            lengths.append(Length(feet=feet, x=x, y=y, angle=text.angle))
        elif word is not None:
            words.append(Word(kind=word[0], label=word[1], x=x, y=y))
    return numbers, lengths, words


def _scaled_table(table: PlanTable, factor: float) -> PlanTable:
    """The table with its boxes and extent multiplied by `factor`."""
    rows = [
        TableRow(number=row.number, area_sqft=row.area_sqft, box=tuple(round(value * factor, 1) for value in row.box))
        for row in table.rows
    ]
    x0, y0, x1, y1 = table.extent
    return PlanTable(rows=rows, dropped=table.dropped, extent=(x0 * factor, y0 * factor, x1 * factor, y1 * factor))


def raster_pdf(
    page: pdfium.PdfPage, size: tuple[int, int], numbers: list[Number] | None, table: PlanTable | None
) -> tuple[RasterResult, PlanTable | None]:
    """
    The raster method on a fresh render of page 1 at up to RASTER_RENDER_FACTOR times the background scale (at most
    RASTER_MAX_EDGE pixels), with the text layer's `numbers` (background pixels), or None to read them from the
    pixels. The plan table's text is never read for numbers. When numbers are read from pixels and the PDF gave no
    table (a scan saved as a PDF), the table is looked for on the render too. Returns the table in background pixels.
    """
    factor = min(float(RASTER_RENDER_FACTOR), RASTER_MAX_EDGE / max(size))
    width_pt, height_pt = page.get_size()
    bitmap = page.render(
        scale=background_scale(width_pt, height_pt) * factor, grayscale=True, fill_color=(255, 255, 255, 255)
    )
    grey = np.asarray(bitmap.to_pil().convert("L"))
    del bitmap
    if table is None and numbers is None:
        found = image_table(grey)
        table = None if found is None else _scaled_table(found, 1 / factor)
    seeds = (
        None
        if numbers is None
        else [Number(text=number.text, x=number.x * factor, y=number.y * factor) for number in numbers]
    )
    skip = [] if table is None else [tuple(value * factor for value in table.extent)]
    return detect_raster(grey, seeds, factor, skip), table


def detect_pdf(path: Path, canvas: tuple[int, int]) -> dict[str, Any]:
    """
    Page 1 of a PDF in background pixels: the vector method, or the raster method (AC-22) when the text holds no plot
    numbers or the drawing's lines give areas for fewer than half of them. Only kept text classes and counts leave.
    """
    started = time.monotonic()
    try:
        pdf = pdfium.PdfDocument(path)
    except pdfium.PdfiumError:
        raise DetectRefused("unreadable") from None
    try:
        if len(pdf) == 0:
            raise DetectRefused("unreadable")
        page = pdf[0]
        size = render_size(page)
        if size != canvas:
            raise DetectRefused("canvas_mismatch")
        affine = page_affine(page, *size)
        elapsed = lambda: round((time.monotonic() - started) * 1000)

        texts = read_texts(page, affine)
        table = read_table(page, texts, read_image_boxes(page, affine), size)
        timings = {"table": elapsed()}
        numbers, lengths, words = classify_texts(texts, table)
        segments = read_segments(page, affine) if numbers else np.empty((0, 4))
        result = None
        if len(segments) > 0:
            fills = read_fills(page, affine)
            timings["read"] = elapsed()
            result = detect_vector(segments, numbers, lengths, words, fills)
            timings["areas"] = elapsed()
        placed = sum(len(plot.numbers) for plot in result.plots) if result is not None else 0

        if result is None or needs_raster(len(numbers), len(segments), placed):
            traced, table = raster_pdf(page, size, numbers or None, table)
            timings["raster"] = elapsed()
            # Stage timings and counts only, never text from the plan (AC-25).
            log.info(
                "detect raster pdf text_numbers=%d segments=%d vector_placed=%d plots=%d table_rows=%d unplaced=%d timings=%s",
                len(numbers),
                len(segments),
                placed,
                len(traced.plots),
                len(table.rows) if table else 0,
                len(traced.unplaced),
                timings,
            )
            answer = _empty_answer("raster", started, dims_read=len(lengths))
            _raster_answer(answer, traced)
        else:
            log.info(
                "detect vector numbers=%d lengths=%d words=%d segments=%d plots=%d areas=%d table_rows=%d unplaced=%d "
                "scale=%s timings=%s",
                len(numbers),
                len(lengths),
                len(words),
                len(segments),
                len(result.plots),
                len(result.areas),
                len(table.rows) if table else 0,
                len(result.unplaced),
                result.scale is not None,
                timings,
            )
            answer = _empty_answer("vector", started, numbers_read=len(numbers), dims_read=len(lengths))
            _vector_answer(answer, result)
        answer["table"] = _table_answer(table)
        answer["stats"]["ms"] = elapsed()
        return answer
    except pdfium.PdfiumError:
        raise DetectRefused("unreadable") from None
    finally:
        pdf.close()


def detect_image(background: Path, canvas: tuple[int, int]) -> dict[str, Any]:
    """
    The raster method on an image upload's saved background (AC-22), which `/normalize` has already straightened and
    trimmed, so shapes line up with it: the table first, then plot numbers read from the pixels outside it. Scale,
    side lengths, and use words are not read from images.
    """
    started = time.monotonic()
    grey = cv2.imread(str(background), cv2.IMREAD_GRAYSCALE)
    if grey is None:
        raise DetectRefused("unreadable")
    if (grey.shape[1], grey.shape[0]) != canvas:
        raise DetectRefused("canvas_mismatch")
    table = image_table(grey)
    table_ms = round((time.monotonic() - started) * 1000)
    traced = detect_raster(grey, None, 1.0, [] if table is None else [table.extent])
    answer = _empty_answer("raster", started)
    _raster_answer(answer, traced)
    answer["table"] = _table_answer(table)
    # Stage timings and counts only, never text from the plan (AC-25).
    log.info(
        "detect raster image plots=%d numbers=%d table_rows=%d unplaced=%d timings=%s",
        len(traced.plots),
        traced.numbers_read,
        len(table.rows) if table else 0,
        len(traced.unplaced),
        {"table": table_ms, "total": answer["stats"]["ms"]},
    )
    return answer


def detect_file(kind: str, source: Path, background: Path, canvas: tuple[int, int]) -> dict[str, Any]:
    """Detection for one upload: a PDF reads its source, an image its saved background."""
    if kind == "pdf":
        return detect_pdf(source, canvas)
    return detect_image(background, canvas)


def _child(connection, kind: str, source: str, background: str, canvas: tuple[int, int]) -> None:
    # A spawned process starts with no logging set up; stage timings go to stdout like uvicorn's own lines.
    logging.basicConfig(level=logging.INFO, format="%(levelname)s:     %(name)s %(message)s")
    try:
        connection.send(("ok", detect_file(kind, Path(source), Path(background), canvas)))
    except DetectRefused as refused:
        connection.send(("refused", refused.code))
    except Exception as error:  # noqa: BLE001 - any other failure is reported as unreadable, never a 500
        log.warning("detect failed: %s", type(error).__name__)
        connection.send(("refused", "unreadable"))
    finally:
        connection.close()


def run_detection(
    kind: str, source: Path, background: Path, canvas: tuple[int, int], deadline_ms: int = DETECT_DEADLINE_MS
) -> dict[str, Any]:
    """Runs `detect_file` in a child process; past the deadline the child is killed and the plan refused."""
    context = multiprocessing.get_context("spawn")
    receiver, sender = context.Pipe(duplex=False)
    process = context.Process(target=_child, args=(sender, kind, str(source), str(background), canvas), daemon=True)
    process.start()
    sender.close()
    try:
        if not receiver.poll(deadline_ms / 1000):
            raise DetectRefused("timeout")
        status, payload = receiver.recv()
    except EOFError:
        # The child died without answering (killed for memory, or crashed in native code).
        raise DetectRefused("unreadable") from None
    finally:
        receiver.close()
        if process.is_alive():
            process.terminate()
            process.join(5)
            if process.is_alive():
                process.kill()
        process.join(1)
    if status == "refused":
        raise DetectRefused(payload)
    return payload
