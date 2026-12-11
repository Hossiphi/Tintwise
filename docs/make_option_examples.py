#!/usr/bin/env python3
"""
Creates the comparison images for the "Options explained" section of the README:
the example picture processed with three values per option.

Run from the repository root:  python docs/make_option_examples.py
"""

import os
import sys

import numpy as np
import matplotlib

matplotlib.use("Agg")
from matplotlib.figure import Figure  # noqa: E402
from PIL import Image, ImageDraw, ImageFont  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import paint_by_numbers as pbn  # noqa: E402

OUT = os.path.join(ROOT, "docs", "options")
TILE_W = 300
FONT = os.path.join(matplotlib.get_data_path(), "fonts", "ttf", "DejaVuSans.ttf")
FONT_BOLD = os.path.join(matplotlib.get_data_path(), "fonts", "ttf", "DejaVuSans-Bold.ttf")

# option -> (kind of thumbnail, [(label, settings changes)])
OPTIONS = {
    "colors": ("painted", [("--colors 6", dict(colors=6)), ("--colors 12", dict(colors=12)),
                           ("--colors 24", dict(colors=24))]),
    "min_color_distance": ("painted", [("--min-color-distance 3", dict(colors=50, min_color_distance=3)),
                                       ("--min-color-distance 6", dict(colors=50, min_color_distance=6)),
                                       ("--min-color-distance 12", dict(colors=50, min_color_distance=12))]),
    "focus": ("painted", [("--focus 0", dict(colors=8, focus=0)), ("--focus 1.5", dict(colors=8, focus=1.5)),
                          ("--focus 3", dict(colors=8, focus=3))]),
    "detail_contrast": ("face", [("--detail-contrast 6", dict(detail_contrast=6)),
                                 ("--detail-contrast 12", dict(detail_contrast=12)),
                                 ("--detail-contrast 30", dict(detail_contrast=30))]),
    "min_area": ("background", [("--min-area 2", dict(min_area=2)), ("--min-area 5", dict(min_area=5)),
                          ("--min-area 25", dict(min_area=25))]),
    "min_width": ("background", [("--min-width 0.8", dict(min_width=0.8)), ("--min-width 1.6", dict(min_width=1.6)),
                           ("--min-width 3.2", dict(min_width=3.2))]),
    "crop": ("painted", [("default (crop, auto)", dict()),
                         ("--orientation landscape", dict(orientation="landscape")),
                         ("--orientation landscape --no-crop", dict(orientation="landscape", crop=False))]),
}


def painted(res):
    img = Image.fromarray((res.palette_rgb[res.L] * 255).astype(np.uint8))
    img.thumbnail((TILE_W, TILE_W), Image.LANCZOS)
    return img


CROPS = {"face": (0.18, 0.84, 0.20, 0.60), "background": (0.0, 0.62, 0.0, 0.42)}


def template_crop(res, kind):
    """Template (outlines + numbers) of a part of the picture, drawn like in the PDF."""
    paths, bounds = pbn._outline_paths(res)
    fx0, fx1, fy0, fy1 = CROPS[kind]
    x0, x1, y0, y1 = fx0 * res.W, fx1 * res.W, fy0 * res.H, fy1 * res.H
    w_mm, h_mm = (x1 - x0) / res.ppm, (y1 - y0) / res.ppm
    fig = Figure(figsize=(w_mm / 25.4, h_mm / 25.4))
    fig.patch.set_facecolor("white")
    ax = fig.add_axes([0, 0, 1, 1])
    ax.axis("off")
    pbn._draw_template(ax, res, paths, bounds, (x0, x1, y0, y1))
    path = os.path.join(OUT, "_tmp.png")
    fig.savefig(path, dpi=TILE_W / (w_mm / 25.4), facecolor="white")
    img = Image.open(path).convert("RGB")
    os.remove(path)
    return img


def compose(tiles, labels, stats):
    font, bold = ImageFont.truetype(FONT, 15), ImageFont.truetype(FONT_BOLD, 15)
    h = max(t.height for t in tiles)
    gap, head, foot = 16, 28, 26
    out = Image.new("RGB", (len(tiles) * TILE_W + (len(tiles) + 1) * gap, h + head + foot + 2 * gap), "white")
    draw = ImageDraw.Draw(out)
    for i, (t, lab, st) in enumerate(zip(tiles, labels, stats)):
        x = gap + i * (TILE_W + gap)
        draw.text((x, gap), lab, font=bold, fill="#333333")
        out.paste(t, (x + (TILE_W - t.width) // 2, gap + head + (h - t.height) // 2))
        draw.rectangle([x - 1, gap + head - 1, x + TILE_W, gap + head + h], outline="#cccccc")
        draw.text((x, gap + head + h + 6), st, font=font, fill="#666666")
    return out


def main():
    os.makedirs(OUT, exist_ok=True)
    rgb = pbn.load_image(os.path.join(ROOT, "input", "chibi-example.png"))
    only = sys.argv[1:]  # optionally regenerate only some options
    for name, (kind, variants) in OPTIONS.items():
        if only and name not in only:
            continue
        tiles, labels, stats = [], [], []
        for label, changes in variants:
            res = pbn.process(rgb, pbn.Settings(format="A4", **changes), message=lambda s: None)
            tiles.append(painted(res) if kind == "painted" else template_crop(res, kind))
            labels.append(label)
            stats.append(f"{len(res.palette_rgb)} colors · {res.n_regions} regions")
            print(name, label, stats[-1], flush=True)
        compose(tiles, labels, stats).save(os.path.join(OUT, f"{name}.png"), optimize=True)


if __name__ == "__main__":
    main()
