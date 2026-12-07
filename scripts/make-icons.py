#!/usr/bin/env python3
"""Draw the home-screen icon. No external image libraries."""
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "public" / "icons"


def png(path: Path, size: int, pixel) -> None:
    raw = bytearray()
    for y in range(size):
        raw.append(0)
        for x in range(size):
            raw.extend(pixel(x, y))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b""))


def icon(size: int):
    margin = size * 0.16
    radius = size * 0.22
    teal = (14, 95, 92, 255)
    paper = (255, 252, 247, 255)
    glass = (214, 236, 232, 255)

    def inside(x: float, y: float) -> bool:
        left, top, right, bottom = margin, margin, size - margin, size - margin
        if x < left or y < top or x > right or y > bottom:
            return False
        cx = left + radius if x < left + radius else right - radius if x > right - radius else None
        cy = top + radius if y < top + radius else bottom - radius if y > bottom - radius else None
        if cx is None or cy is None:
            return True
        dx, dy = x - cx, y - cy
        return dx * dx + dy * dy <= radius * radius

    door_w, door_h = size * 0.34, size * 0.48
    dx0 = (size - door_w) / 2 - size * 0.04
    dy0 = (size - door_h) / 2
    thickness = max(2.0, size * 0.028)
    knob_x = dx0 + door_w + size * 0.055
    knob_y = dy0 + door_h * 0.55
    knob_r = size * 0.032

    def pixel(x: int, y: int):
        if not inside(x + 0.5, y + 0.5):
            return (0, 0, 0, 0)
        fx, fy = x + 0.5, y + 0.5
        in_door = dx0 <= fx <= dx0 + door_w and dy0 <= fy <= dy0 + door_h
        inner = dx0 + thickness <= fx <= dx0 + door_w - thickness and dy0 + thickness <= fy <= dy0 + door_h - thickness
        in_knob = (fx - knob_x) ** 2 + (fy - knob_y) ** 2 <= knob_r ** 2
        if in_knob or (in_door and not inner):
            return paper
        if inner:
            return glass
        return teal

    return pixel


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    png(OUT / "icon-192.png", 192, icon(192))
    png(OUT / "icon-512.png", 512, icon(512))


if __name__ == "__main__":
    main()
