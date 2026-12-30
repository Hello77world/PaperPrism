from __future__ import annotations

import argparse
from collections import deque
import struct
from pathlib import Path

import pymupdf as fitz


PROJECT_ROOT = Path(__file__).resolve().parents[2]
ASSETS_DIR = PROJECT_ROOT / "assets"
FRONTEND_PUBLIC_DIR = PROJECT_ROOT / "frontend" / "public"


def _to_rgba_pixmap(pix: fitz.Pixmap) -> fitz.Pixmap:
    """Convert any PyMuPDF Pixmap into an 8-bit sRGB+Alpha (RGBA) Pixmap."""
    if pix.colorspace is None or pix.colorspace.n != 3:
        pix = fitz.Pixmap(fitz.csRGB, pix)
    if not pix.alpha:
        pix = fitz.Pixmap(pix, 1)
    return pix


def _extract_transparent_logo(source_path: Path) -> fitz.Pixmap:
    """Flood-fill remove ONLY the outer white background outside the rounded square,
    de-contaminate anti-aliased outer edge pixels (zero white halo), and trim to a
    centered square with ~4% breathing margin while keeping interior white art untouched.
    """
    raw = _to_rgba_pixmap(fitz.Pixmap(str(source_path)))
    w, h = raw.width, raw.height
    buf = bytearray(raw.samples)  # RGBA, 4 bytes/pixel

    def _is_outer_white(idx: int) -> bool:
        r, g, b, a = buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]
        if a < 16:
            return True
        lum = (r + g + b) / 3.0
        spread = max(r, g, b) - min(r, g, b)
        return lum >= 220.0 and spread <= 32

    # 1. BFS flood-fill from image border ONLY (cannot cross dark navy icon border)
    outside = bytearray(w * h)
    q: deque[tuple[int, int]] = deque()
    for x in range(w):
        for y in (0, h - 1):
            p = y * w + x
            if not outside[p] and _is_outer_white(p * 4):
                outside[p] = 1
                q.append((x, y))
    for y in range(1, h - 1):
        for x in (0, w - 1):
            p = y * w + x
            if not outside[p] and _is_outer_white(p * 4):
                outside[p] = 1
                q.append((x, y))

    while q:
        cx, cy = q.popleft()
        for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                np = ny * w + nx
                if not outside[np] and _is_outer_white(np * 4):
                    outside[np] = 1
                    q.append((nx, ny))

    # Set all outside pixels to fully transparent
    for p in range(w * h):
        if outside[p]:
            idx = p * 4
            buf[idx] = 0
            buf[idx + 1] = 0
            buf[idx + 2] = 0
            buf[idx + 3] = 0

    # 2. Smooth anti-aliased fringe un-premultiplication on the 2px boundary adjacent to outside
    fringe_dist = bytearray(w * h)  # 0 = interior, 1 = 1px from outside, 2 = 2px from outside
    for y in range(h):
        row_off = y * w
        for x in range(w):
            p = row_off + x
            if outside[p]:
                continue
            for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                if 0 <= nx < w and 0 <= ny < h and outside[ny * w + nx]:
                    fringe_dist[p] = 1
                    break

    for y in range(h):
        row_off = y * w
        for x in range(w):
            p = row_off + x
            if outside[p] or fringe_dist[p] == 1:
                continue
            for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                if 0 <= nx < w and 0 <= ny < h and fringe_dist[ny * w + nx] == 1:
                    fringe_dist[p] = 2
                    break

    for y in range(h):
        row_off = y * w
        for x in range(w):
            p = row_off + x
            if fringe_dist[p] == 0:
                continue
            idx = p * 4
            r, g, b = buf[idx], buf[idx + 1], buf[idx + 2]
            lum = (r + g + b) / 3.0
            if lum <= 95.0:
                continue
            # Sample nearby solid interior dark-navy pixels to estimate true foreground color
            fg_r = fg_g = fg_b = 0.0
            fg_cnt = 0
            for dy in range(-4, 5):
                ny = y + dy
                if not (0 <= ny < h):
                    continue
                for dx in range(-4, 5):
                    nx = x + dx
                    if not (0 <= nx < w):
                        continue
                    np = ny * w + nx
                    if outside[np] or fringe_dist[np] != 0:
                        continue
                    nidx = np * 4
                    nr, ng, nb = buf[nidx], buf[nidx + 1], buf[nidx + 2]
                    if (nr + ng + nb) / 3.0 < 120.0:
                        fg_r += nr
                        fg_g += ng
                        fg_b += nb
                        fg_cnt += 1
            if fg_cnt == 0:
                continue
            fg_r /= fg_cnt
            fg_g /= fg_cnt
            fg_b /= fg_cnt
            fg_lum = (fg_r + fg_g + fg_b) / 3.0
            alpha_f = max(0.0, min(1.0, (255.0 - lum) / max(1.0, 255.0 - fg_lum)))
            if alpha_f < 0.04:
                buf[idx] = buf[idx + 1] = buf[idx + 2] = buf[idx + 3] = 0
            else:
                # De-contaminate white background bleed from RGB
                inv_a = 1.0 - alpha_f
                cr = max(0, min(255, int(round((r - inv_a * 255.0) / alpha_f))))
                cg = max(0, min(255, int(round((g - inv_a * 255.0) / alpha_f))))
                cb = max(0, min(255, int(round((b - inv_a * 255.0) / alpha_f))))
                buf[idx] = cr
                buf[idx + 1] = cg
                buf[idx + 2] = cb
                buf[idx + 3] = max(0, min(255, int(round(alpha_f * 255.0))))

    # 3. Compute tight bounding box of non-transparent icon pixels
    min_x, min_y = w, h
    max_x, max_y = -1, -1
    for y in range(h):
        row_off = y * w
        for x in range(w):
            if buf[(row_off + x) * 4 + 3] > 16:
                if x < min_x:
                    min_x = x
                if x > max_x:
                    max_x = x
                if y < min_y:
                    min_y = y
                if y > max_y:
                    max_y = y

    clean_full = fitz.Pixmap(fitz.csRGB, w, h, bytes(buf), True)
    if max_x < min_x or max_y < min_y:
        return clean_full

    crop_w = max_x - min_x + 1
    crop_h = max_y - min_y + 1
    side = max(crop_w, crop_h)
    # Add ~4% breathing margin on each side -> icon occupies 92% of square canvas
    canvas_side = max(side, int(round(side / 0.92)))
    pad_x = (canvas_side - crop_w) // 2
    pad_y = (canvas_side - crop_h) // 2

    out_buf = bytearray(canvas_side * canvas_side * 4)
    src_stride = w * 4
    dst_stride = canvas_side * 4
    copy_bytes = crop_w * 4
    for row in range(crop_h):
        src_start = (min_y + row) * src_stride + min_x * 4
        dst_start = (pad_y + row) * dst_stride + pad_x * 4
        out_buf[dst_start : dst_start + copy_bytes] = buf[src_start : src_start + copy_bytes]

    return fitz.Pixmap(fitz.csRGB, canvas_side, canvas_side, bytes(out_buf), True)


def _resize_pixmap_hq(src: fitz.Pixmap, size: int) -> fitz.Pixmap:
    """High-quality square downsampling preserving RGBA transparency via MuPDF."""
    src_rgba = _to_rgba_pixmap(src)
    if src_rgba.width == size and src_rgba.height == size:
        return src_rgba
    png_bytes = src_rgba.tobytes("png")
    doc = fitz.open()
    try:
        page = doc.new_page(width=float(size), height=float(size))
        page.insert_image(fitz.Rect(0, 0, float(size), float(size)), stream=png_bytes, keep_proportion=True)
        return page.get_pixmap(matrix=fitz.Matrix(1, 1), alpha=True)
    finally:
        doc.close()


def _pixmap_to_ico_bmp_dib(pix: fitz.Pixmap) -> bytes:
    """Convert RGBA pixmap to standard 32-bit BGRA ICO DIB (bottom-up + AND mask) for <=128px compatibility."""
    pix = _to_rgba_pixmap(pix)
    w, h = pix.width, pix.height
    rgba = pix.samples

    bgra_rows = bytearray()
    stride = w * 4
    for y in range(h - 1, -1, -1):
        row = rgba[y * stride : (y + 1) * stride]
        for x in range(0, stride, 4):
            r, g, b, a = row[x], row[x + 1], row[x + 2], row[x + 3]
            bgra_rows.extend((b, g, r, a))

    mask_row_bytes = ((w + 31) // 32) * 4
    and_mask = bytes(mask_row_bytes * h)

    bih = struct.pack(
        "<IIIHHIIIIII",
        40,
        w,
        h * 2,
        1,
        32,
        0,
        len(bgra_rows) + len(and_mask),
        0,
        0,
        0,
        0,
    )
    return bih + bytes(bgra_rows) + and_mask


def _write_ico(master_pix: fitz.Pixmap, ico_path: Path, sizes: list[int]) -> None:
    entries: list[tuple[int, bytes]] = []
    for sz in sizes:
        pix = _resize_pixmap_hq(master_pix, sz)
        payload = pix.tobytes("png") if sz >= 256 else _pixmap_to_ico_bmp_dib(pix)
        entries.append((sz, payload))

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

    ico_path.parent.mkdir(parents=True, exist_ok=True)
    ico_path.write_bytes(header + bytes(dir_entries) + bytes(data_chunks))


def generate_icons(
    output_dir: Path = ASSETS_DIR,
    frontend_public_dir: Path = FRONTEND_PUBLIC_DIR,
    source_image: Path | None = None,
) -> tuple[Path, Path]:
    """Generate PaperPrism icons from `source_image` (if given) or existing `assets/paperprism.png`."""
    output_dir.mkdir(parents=True, exist_ok=True)
    png_path = output_dir / "paperprism.png"
    ico_path = output_dir / "paperprism.ico"

    if source_image is not None:
        master_pix = _extract_transparent_logo(source_image)
        pix_512 = _resize_pixmap_hq(master_pix, 512)
        pix_512.save(str(png_path))
    else:
        if not png_path.is_file():
            raise FileNotFoundError(
                f"Master logo PNG not found: {png_path}. Pass --source <image> to generate it first."
            )
        master_pix = _to_rgba_pixmap(fitz.Pixmap(str(png_path)))

    # Desktop multi-res ICO
    _write_ico(master_pix, ico_path, [16, 24, 32, 48, 64, 128, 256])

    # Web/frontend public assets
    if frontend_public_dir is not None:
        frontend_public_dir.mkdir(parents=True, exist_ok=True)
        logo_256 = _resize_pixmap_hq(master_pix, 256)
        logo_256.save(str(frontend_public_dir / "logo.png"))
        _write_ico(master_pix, frontend_public_dir / "favicon.ico", [16, 32, 48])

    return ico_path, png_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate PaperPrism multi-res ICO and frontend logo assets.")
    parser.add_argument(
        "--source",
        type=Path,
        default=None,
        help="Optional raw source image (.webp/.png) whose outer white background will be cleanly keyed to transparent.",
    )
    args = parser.parse_args()
    ico, png = generate_icons(source_image=args.source)
    print(f"Generated PaperPrism icons: {png} ({png.stat().st_size} bytes), {ico} ({ico.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
