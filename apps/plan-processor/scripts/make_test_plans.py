"""Writes the small plan files the `/normalize` tests send (spec 0007, Prep scenario).

Run it inside the processor's own image, which has Pillow (uv managed Python is not needed):

    docker run --rm --user root -v "$PWD/apps/plan-processor/scripts:/scripts:ro" \
      -v "$PWD/packages/api/src/modules/plans/fixtures:/out" \
      site-saathi-plan-processor python /scripts/make_test_plans.py /out

The outputs are committed, so the tests never need Python.
"""

import io
import struct
import sys
import zlib
from pathlib import Path

from PIL import Image


def png_chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def main(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)

    # Three pages; page 1 is 1684 x 1191 pt, so the 6000 px cap wins over 300 dpi.
    pages = [
        Image.new("RGB", (1684, 1191), "white"),
        Image.new("RGB", (400, 300), "white"),
        Image.new("RGB", (400, 300), "white"),
    ]
    pages[0].save(out / "three-pages.pdf", save_all=True, append_images=pages[1:], resolution=72)

    # Stored 40 x 20, top half red and bottom half blue, with EXIF orientation 6 (turn 90 degrees
    # clockwise to view). Upright it is 20 x 40 with blue on the left.
    phone = Image.new("RGB", (40, 20), (220, 0, 0))
    phone.paste((0, 0, 220), (0, 10, 40, 20))
    exif = Image.Exif()
    exif[0x0112] = 6
    phone.save(out / "rotated-phone.jpg", quality=95, exif=exif)

    # Transparent top left corner on an otherwise opaque black image.
    alpha = Image.new("RGBA", (30, 20), (0, 0, 0, 255))
    alpha.paste((0, 0, 0, 0), (0, 0, 10, 10))
    alpha.save(out / "transparent.png")

    Image.new("RGB", (64, 48), (0, 128, 0)).save(out / "plain.webp", lossless=True)

    # A 20000 x 10000 header (200 million pixels) with no real image data behind it.
    header = struct.pack(">IIBBBBB", 20000, 10000, 8, 2, 0, 0, 0)
    oversized = (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", header)
        + png_chunk(b"IDAT", zlib.compress(b"\x00"))
        + png_chunk(b"IEND", b"")
    )
    (out / "oversized.png").write_bytes(oversized)

    # A real PNG cut off halfway through its image data.
    whole = io.BytesIO()
    Image.effect_noise((64, 64), 64).convert("RGB").save(whole, format="PNG")
    (out / "truncated.png").write_bytes(whole.getvalue()[: len(whole.getvalue()) // 2])

    # An EPS saved with a .png name.
    (out / "renamed-eps.png").write_bytes(
        b"%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 100 100\nnewpath 0 0 moveto 100 100 lineto stroke\n%%EOF\n"
    )

    # A well formed PDF whose page tree has no pages.
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [] /Count 0 >>"]
    body = b"%PDF-1.4\n"
    offsets = []
    for number, content in enumerate(objects, start=1):
        offsets.append(len(body))
        body += b"%d 0 obj\n" % number + content + b"\nendobj\n"
    xref = len(body)
    body += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    body += b"".join(b"%010d 00000 n \n" % offset for offset in offsets)
    body += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref)
    (out / "no-pages.pdf").write_bytes(body)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
