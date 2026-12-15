# SPDX-FileCopyrightText: 2026 Jonas Kaninda
# SPDX-License-Identifier: Apache-2.0

import math
import re
import sys
from pathlib import Path

PATH = re.compile(r'(?:<g transform="rotate\(([-\d.]+) ([-\d.]+) ([-\d.]+)\)">\s*)?<path[^>]*?\sd="([^"]+)"')


def parse(d):
    toks = re.findall(r"[MCLZ]|-?\d+(?:\.\d+)?", d)
    if re.search(r"[a-ln-yA-BD-KN-Y]", d):
        sys.exit("only absolute M/C/L/Z paths are supported")
    contours, cur, i = [], None, 0
    while i < len(toks):
        cmd = toks[i]
        i += 1
        n = {"M": 2, "L": 2, "C": 6, "Z": 0}[cmd]
        v = [float(t) for t in toks[i : i + n]]
        i += n
        pts = [(v[k], v[k + 1]) for k in range(0, n, 2)]
        if cmd == "M":
            cur = {"start": pts[0], "segs": []}
        elif cmd == "Z":
            contours.append(cur)
        else:
            cur["segs"].append((cmd, pts))
    return contours


def rotate(p, deg, cx, cy):
    a = math.radians(deg)
    x, y = p[0] - cx, p[1] - cy
    return (cx + x * math.cos(a) - y * math.sin(a), cy + x * math.sin(a) + y * math.cos(a))


def area(c):
    pts = [c["start"]] + [s[1][-1] for s in c["segs"]]
    return sum(pts[k][0] * pts[k + 1][1] - pts[k + 1][0] * pts[k][1] for k in range(len(pts) - 1)) / 2


def reverse(c):
    nodes = [c["start"]] + [s[1][-1] for s in c["segs"]]
    segs = []
    for k in range(len(c["segs"]) - 1, -1, -1):
        cmd, pts = c["segs"][k]
        segs.append(("C", [pts[1], pts[0], nodes[k]]) if cmd == "C" else ("L", [nodes[k]]))
    return {"start": nodes[-1], "segs": segs}


def fmt(p):
    return f"{p[0]:.2f} {p[1]:.2f}".replace(".00", "")


# Fonts fill by winding, not even-odd, so each hole is turned against its outline.
def flatten(svg):
    if re.search(r"<(circle|rect|ellipse|line|polygon|polyline)\b", svg):
        sys.exit("only <path> shapes are supported; use the white or simple mark")
    parts = []
    for deg, cx, cy, d in PATH.findall(svg):
        cs = parse(d)
        if deg:
            r = lambda p: rotate(p, float(deg), float(cx), float(cy))
            cs = [{"start": r(c["start"]), "segs": [(k, [r(p) for p in pts]) for k, pts in c["segs"]]} for c in cs]
        outer = max(cs, key=lambda c: abs(area(c)))
        for c in cs:
            if c is not outer and (area(c) > 0) == (area(outer) > 0):
                c.update(reverse(c))
            parts.append("M " + fmt(c["start"]) + "".join(f" {k} " + " ".join(fmt(p) for p in pts) for k, pts in c["segs"]) + " Z")
    view = re.search(r'viewBox="([^"]+)"', svg)
    box = view.group(1) if view else "0 0 1024 1024"
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{box}"><path d="{" ".join(parts)}" fill="currentColor"/></svg>\n'


if __name__ == "__main__":
    src, dst = Path(sys.argv[1]), Path(sys.argv[2])
    dst.write_text(flatten(src.read_text()))
    print(f"{dst}: one currentColor path")
