# SPDX-FileCopyrightText: 2026 Jonas Kaninda
# SPDX-License-Identifier: Apache-2.0

import re
import struct
import sys
from pathlib import Path

from mark import flatten

EM = 1024
CODEPOINT = 0xE001
FAMILY = "miabi-icons"


def contours(svg):
    view = re.search(r'viewBox="0 0 ([\d.]+) ([\d.]+)"', svg)
    scale = EM / float(view.group(1)) if view else 1.0
    out, cur, pos = [], [], None
    for d in re.findall(r'\sd="([^"]+)"', svg):
        toks = re.findall(r"[MCLZ]|-?\d+(?:\.\d+)?", d)
        i = 0
        while i < len(toks):
            cmd = toks[i]
            i += 1
            n = {"M": 2, "L": 2, "C": 6, "Z": 0}[cmd]
            v = [float(t) * scale for t in toks[i : i + n]]
            i += n
            pts = [(v[k], EM - v[k + 1]) for k in range(0, n, 2)]
            if cmd == "M":
                if cur:
                    out.append(cur)
                cur, pos = [(pts[0], True)], pts[0]
            elif cmd == "L":
                cur.append((pts[0], True))
                pos = pts[0]
            elif cmd == "C":
                cur.extend(cubic_to_quads(pos, *pts))
                pos = pts[2]
            elif cmd == "Z":
                if cur and len(cur) > 1 and cur[-1][0] == cur[0][0]:
                    cur.pop()
                out.append(cur)
                cur = []
    if cur:
        out.append(cur)
    return [[((round(x), round(y)), on) for (x, y), on in c] for c in out]


# TrueType outlines are quadratic, so each cubic is split into four quadratics.
def cubic_to_quads(p0, p1, p2, p3, parts=4):
    def at(t):
        mt = 1 - t
        return tuple(
            mt**3 * a + 3 * mt * mt * t * b + 3 * mt * t * t * c + t**3 * d for a, b, c, d in zip(p0, p1, p2, p3)
        )

    def deriv(t):
        mt = 1 - t
        return tuple(3 * mt * mt * (b - a) + 6 * mt * t * (c - b) + 3 * t * t * (d - c) for a, b, c, d in zip(p0, p1, p2, p3))

    out = []
    for k in range(parts):
        t0, t1 = k / parts, (k + 1) / parts
        a, b = at(t0), at(t1)
        da, db = deriv(t0), deriv(t1)
        h = (t1 - t0) / 3
        c1 = (a[0] + da[0] * h, a[1] + da[1] * h)
        c2 = (b[0] - db[0] * h, b[1] - db[1] * h)
        ctrl = ((3 * (c1[0] + c2[0]) - a[0] - b[0]) / 4, (3 * (c1[1] + c2[1]) - a[1] - b[1]) / 4)
        out += [(ctrl, False), (b, True)]
    return out


def glyph(cs):
    pts = [p for c in cs for p in c]
    xs, ys = [p[0][0] for p in pts], [p[0][1] for p in pts]
    data = struct.pack(">hhhhh", len(cs), min(xs), min(ys), max(xs), max(ys))
    end = -1
    for c in cs:
        end += len(c)
        data += struct.pack(">H", end)
    data += struct.pack(">H", 0)
    data += bytes(1 if on else 0 for _, on in pts)
    last = 0
    for (x, _), _ in pts:
        data += struct.pack(">h", x - last)
        last = x
    last = 0
    for (_, y), _ in pts:
        data += struct.pack(">h", y - last)
        last = y
    if len(data) % 2:
        data += b"\0"
    return data, (min(xs), min(ys), max(xs), max(ys)), len(pts), len(cs)


def name_table():
    records = [(1, FAMILY), (2, "Regular"), (3, FAMILY), (4, FAMILY), (5, "Version 1.0"), (6, FAMILY)]
    strings, recs = b"", b""
    for nid, text in records:
        raw = text.encode("utf-16-be")
        recs += struct.pack(">HHHHHH", 3, 1, 0x409, nid, len(raw), len(strings))
        strings += raw
    return struct.pack(">HHH", 0, len(records), 6 + 12 * len(records)) + recs + strings


def cmap_table(cp):
    segs = [(cp, cp, 1 - cp), (0xFFFF, 0xFFFF, 1)]
    n = len(segs)
    sub = struct.pack(">HHHHHHH", 4, 16 + 8 * n, 0, 2 * n, 4, 1, 0)
    sub += b"".join(struct.pack(">H", e) for _, e, _ in segs) + b"\0\0"
    sub += b"".join(struct.pack(">H", s) for s, _, _ in segs)
    sub += b"".join(struct.pack(">h", ((d + 0x8000) & 0xFFFF) - 0x8000) for _, _, d in segs)
    sub += b"\0\0" * n
    return struct.pack(">HHHHI", 0, 1, 3, 1, 12) + sub


def checksum(data):
    data += b"\0" * (-len(data) % 4)
    return sum(struct.unpack(f">{len(data) // 4}I", data)) & 0xFFFFFFFF


def build(svg):
    gdata, (x0, y0, x1, y1), npts, ncont = glyph(contours(svg))
    glyf = gdata
    loca = struct.pack(">III", 0, 0, len(gdata))
    tables = {
        "OS/2": struct.pack(
            ">HhHHHhhhhhhhhhhh10sIIII4sHHHhhhHHII",
            4, EM, 400, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            b"\0" * 10, 0, 0, 0, 0, b"MIAB", 0x40, CODEPOINT, CODEPOINT,
            EM, 0, 0, EM, 0, 1, 0,
        ) + struct.pack(">hhHHH", 0, 0, 0, 0, 0),
        "cmap": cmap_table(CODEPOINT),
        "glyf": glyf,
        "head": struct.pack(
            ">IIIIHHqqhhhhHHhhh", 0x00010000, 0x00010000, 0, 0x5F0F3CF5, 0x000B, EM, 0, 0,
            x0, y0, x1, y1, 0, 8, 2, 1, 0,
        ),
        "hhea": struct.pack(">IhhhHhhhhhhhhhhhH", 0x00010000, EM, 0, 0, EM, 0, x0, EM - x1, x1, 1, 0, 0, 0, 0, 0, 0, 2),
        "hmtx": struct.pack(">HhHh", EM, 0, EM, x0),
        "loca": loca,
        "maxp": struct.pack(">IHHHHHHHHHHHHHH", 0x00010000, 2, npts, ncont, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0),
        "name": name_table(),
        "post": struct.pack(">IIhhIIIII", 0x00030000, 0, 0, 0, 1, 0, 0, 0, 0),
    }
    tags = sorted(tables)
    n = len(tags)
    pow2 = 1 << (n.bit_length() - 1)
    header = struct.pack(">IHHHH", 0x00010000, n, pow2 * 16, pow2.bit_length() - 1, n * 16 - pow2 * 16)
    offset = 12 + 16 * n
    directory, body = b"", b""
    for tag in tags:
        data = tables[tag]
        directory += struct.pack(">4sIII", tag.encode(), checksum(data), offset + len(body), len(data))
        body += data + b"\0" * (-len(data) % 4)
    font = bytearray(header + directory + body)
    head_at = offset + sum(len(tables[t]) + (-len(tables[t]) % 4) for t in tags[: tags.index("head")])
    struct.pack_into(">I", font, head_at + 8, (0xB1B0AFBA - checksum(bytes(font))) & 0xFFFFFFFF)
    return bytes(font)


if __name__ == "__main__":
    src, dst = Path(sys.argv[1]), Path(sys.argv[2])
    dst.write_bytes(build(flatten(src.read_text())))
    print(f"{dst}: U+{CODEPOINT:04X}")
