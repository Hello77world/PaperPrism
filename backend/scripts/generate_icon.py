from __future__ import annotations

import struct
from pathlib import Path

import pymupdf as fitz


PROJECT_ROOT = Path(__file__).resolve().parents[2]
ASSETS_DIR = PROJECT_ROOT / "assets"


def _render_icon_pixmap(size: int) -> fitz.Pixmap:
    """Render a crisp vector PaperLens icon (deep indigo rounded square + white paper & neural nodes) with alpha."""
    doc = fitz.open()
    try:
        s = 256.0
        page = doc.new_page(width=s, height=s)

        # Layered deep indigo rounded square (gradient feel via stacked inset rounded rects)
        outer = fitz.Rect(10, 10, s - 10, s - 10)
        page.draw_rect(outer, color=None, fill=(0.18, 0.16, 0.48), radius=0.22)

        inner_top = fitz.Rect(14, 14, s - 14, s - 18)
        page.draw_rect(inner_top, color=None, fill=(0.28, 0.25, 0.78), radius=0.21)

        inner_glow = fitz.Rect(20, 18, s - 20, s - 46)
        page.draw_rect(inner_glow, color=None, fill=(0.35, 0.34, 0.89), radius=0.19)

        # Subtle highlight border
        page.draw_rect(
            fitz.Rect(12, 12, s - 12, s - 12),
            color=(0.56, 0.58, 0.98),
            fill=None,
            width=2.5,
            radius=0.22,
        )

        # Clean white paper sheet silhouette with folded top-right corner
        paper_pts = [
            fitz.Point(68, 48),
            fitz.Point(154, 48),
            fitz.Point(190, 84),
            fitz.Point(190, 206),
            fitz.Point(68, 206),
        ]
        shape = page.new_shape()
        shape.draw_polyline(paper_pts)
        shape.finish(color=(0.94, 0.96, 1.0), fill=(0.98, 0.99, 1.0), closePath=True, width=2.0)
        shape.commit()

        # Folded corner triangle
        fold = page.new_shape()
        fold.draw_polyline([fitz.Point(154, 48), fitz.Point(154, 84), fitz.Point(190, 84)])
        fold.finish(color=(0.74, 0.78, 0.96), fill=(0.82, 0.86, 0.99), closePath=True, width=1.6)
        fold.commit()

        # Subtle header text lines on paper top-left
        page.draw_rect(fitz.Rect(86, 70, 138, 78), color=None, fill=(0.72, 0.76, 0.94), radius=0.45)
        page.draw_rect(fitz.Rect(86, 86, 126, 93), color=None, fill=(0.82, 0.85, 0.96), radius=0.45)

        # Neural architecture mini-graph inside paper (3 nodes + flow edges)
        n1 = fitz.Point(100, 132)
        n2 = fitz.Point(158, 124)
        n3 = fitz.Point(132, 174)

        page.draw_line(n1, n2, color=(0.31, 0.27, 0.90), width=6.5)
        page.draw_line(n1, n3, color=(0.06, 0.65, 0.60), width=6.5)
        page.draw_line(n2, n3, color=(0.48, 0.36, 0.96), width=6.5)

        # Node circles with crisp white ring
        for pt, fill_c in (
            (n1, (0.06, 0.66, 0.62)),   # Teal I/O node
            (n2, (0.31, 0.27, 0.90)),   # Indigo proposed node
            (n3, (0.94, 0.56, 0.08)),   # Amber modified node
        ):
            page.draw_circle(pt, 17.5, color=(1.0, 1.0, 1.0), fill=(1.0, 1.0, 1.0))
            page.draw_circle(pt, 13.5, color=fill_c, fill=fill_c)
            page.draw_circle(pt, 4.5, color=(1.0, 1.0, 1.0), fill=(1.0, 1.0, 1.0))

        scale = size / s
        return page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=True)
    finally:
        doc.close()


def _pixmap_to_ico_bmp_dib(pix: fitz.Pixmap) -> bytes:
    """Convert RGBA pixmap to standard 32-bit BGRA ICO DIB (bottom-up + AND mask) for <=128px compatibility."""
    w, h = pix.width, pix.height
    rgba = pix.samples  # top-down RGBA bytes

    # Build bottom-up BGRA pixel array
    bgra_rows = bytearray()
    stride = w * 4
    for y in range(h - 1, -1, -1):
        row = rgba[y * stride : (y + 1) * stride]
        for x in range(0, stride, 4):
            r, g, b, a = row[x], row[x + 1], row[x + 2], row[x + 3]
            bgra_rows.extend((b, g, r, a))

    # 1-bit AND mask (rows padded to 4-byte boundary)
    mask_row_bytes = ((w + 31) // 32) * 4
    and_mask = bytes(mask_row_bytes * h)

    # BITMAPINFOHEADER (40 bytes): height is 2*h for XOR + AND masks
    bih = struct.pack(
        "<IIIHHIIIIII",
        40,              # biSize
        w,               # biWidth
        h * 2,           # biHeight (XOR + AND)
        1,               # biPlanes
        32,              # biBitCount
        0,               # biCompression (BI_RGB)
        len(bgra_rows) + len(and_mask),
        0,
        0,
        0,
        0,
    )
    return bih + bytes(bgra_rows) + and_mask


def generate_icons(output_dir: Path = ASSETS_DIR) -> tuple[Path, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    png_path = output_dir / "paperlens.png"
    ico_path = output_dir / "paperlens.ico"

    # High-res 512x512 PNG
    pix_512 = _render_icon_pixmap(512)
    pix_512.save(str(png_path))

    # Multi-resolution ICO: 16, 32, 48, 64, 128 (32-bit DIB), 256 (PNG)
    sizes = [16, 32, 48, 64, 128, 256]
    entries: list[tuple[int, bytes]] = []
    for sz in sizes:
        pix = _render_icon_pixmap(sz)
        if sz == 256:
            payload = pix.tobytes("png")
        else:
            payload = _pixmap_to_ico_bmp_dib(pix)
        entries.append((sz, payload))

    # Assemble ICO binary
    count = len(entries)
    header = struct.pack("<HHH", 0, 1, count)
    dir_entries = bytearray()
    data_chunks = bytearray()
    offset = 6 + count * 16

    for sz, payload in entries:
        w_byte = 0 if sz >= 256 else sz
        h_byte = 0 if sz >= 256 else sz
        dir_entries.extend(
            struct.pack(
                "<BBBBHHII",
                w_byte,
                h_byte,
                0,
                0,
                1,
                32,
                len(payload),
                offset,
            )
        )
        data_chunks.extend(payload)
        offset += len(payload)

    ico_path.write_bytes(header + bytes(dir_entries) + bytes(data_chunks))
    return ico_path, png_path


if __name__ == "__main__":
    ico, png = generate_icons()
    print(f"Generated icons: {ico} ({ico.stat().st_size} bytes), {png} ({png.stat().st_size} bytes)")
