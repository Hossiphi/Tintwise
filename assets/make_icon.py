#!/usr/bin/env python3
"""
Draws the Tintwise icon: a calligraphy brush painting an umbrella that is drawn as a
small paint-by-numbers template (gray outlines + numbers) on a rounded square tile.
One panel is already painted, the next one is being painted with the same color.

Creates icon.svg, icon.png (512 px) and icon.ico (16–256 px) next to this script.
Run:  python assets/make_icon.py
"""

import os

import numpy as np
import matplotlib

matplotlib.use("Agg")
from matplotlib.figure import Figure  # noqa: E402
from matplotlib.patches import Polygon, FancyBboxPatch  # noqa: E402
from PIL import Image  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))

OUTLINE = "#4a4a4a"   # template lines and numbers
PAINT = "#d8473b"     # paint (red)
PAINT_WET = "#a9312a" # wet paint on the brush (a bit darker, so the tip stands out)
BROWN = "#9a6a43"     # umbrella shaft and handle
TIP_GRAY = "#a3a3a3"  # umbrella tip
HANDLE = "#2d4f8a"
BRISTLES = "#ecd2a6"
BRISTLES_DARK = "#c9a873"
TILE = "#f4efe6"
LW = 7.0              # template line width in points (figure is 10.24 in wide)


# ------------------------------------------------------------------------------- helpers
def bezier(t, *pts):
    """Bézier curve of any degree, evaluated at parameters t."""
    from math import comb
    t = np.asarray(t)[:, None]
    pts = [np.asarray(p, float) for p in pts]
    n = len(pts) - 1
    return sum(comb(n, i) * (1 - t) ** (n - i) * t ** i * p for i, p in enumerate(pts))


def arc(c, r, a0, a1, n=60):
    a = np.radians(np.linspace(a0, a1, n))
    return np.column_stack([c[0] + r * np.cos(a), c[1] + r * np.sin(a)])


def local_to_xy(tip, end, pts):
    """Brush coordinates (u along the brush from the tip, v across) -> drawing coordinates."""
    tip, end = np.asarray(tip, float), np.asarray(end, float)
    d = (end - tip) / np.linalg.norm(end - tip)
    nrm = np.array([-d[1], d[0]])
    pts = np.asarray(pts, float)
    return tip + pts[:, :1] * d + pts[:, 1:] * nrm


def outline(ax, pts, lw=LW, closed=False):
    pts = np.asarray(pts)
    if closed:
        pts = np.vstack([pts, pts[:1]])
    ax.plot(pts[:, 0], pts[:, 1], color=OUTLINE, linewidth=lw, solid_capstyle="round",
            solid_joinstyle="round")


def number(ax, xy, text, size=58, alpha=1.0):
    ax.text(xy[0], xy[1], text, fontsize=size, fontweight="bold", color=OUTLINE, alpha=alpha,
            ha="center", va="center", family="DejaVu Sans", zorder=0.6 if alpha < 1 else 3)


def region_clip(ax, pts):
    patch = Polygon(pts, closed=True, transform=ax.transData, visible=False)
    ax.add_patch(patch)
    return patch


def paint_stroke(ax, center, width, clip_patch):
    """One broad stroke of a single color with a rounded start, clipped to a region."""
    d = np.gradient(center, axis=0)
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    nrm = np.column_stack([-d[:, 1], d[:, 0]])
    left = center + nrm * width / 2
    right = center - nrm * width / 2
    a0 = np.degrees(np.arctan2(nrm[0, 1], nrm[0, 0]))
    cap = arc(center[0], width / 2, a0 + 180, a0 + 360, 30)[::-1]
    stroke = Polygon(np.vstack([left, right[::-1], cap]), closed=True, facecolor=PAINT, edgecolor="none")
    ax.add_patch(stroke)
    stroke.set_clip_path(clip_patch)


def calligraphy_brush(ax, tip, end, W=5.4):
    """Calligraphy brush: teardrop-shaped head with a fine pointed tip (soaked in paint),
    a short dark collar and a slim straight bamboo-like handle with node rings.
    Drawn on top of everything (the template lies underneath)."""
    Z = 10
    L = np.linalg.norm(np.subtract(end, tip))
    u_b = 0.42 * L                       # head length
    u_c = u_b + 2.6                      # collar end
    # head: fine point, belly near the collar
    s_ = np.linspace(0, 1, 70)
    half = W * np.sin(np.clip(s_ / 0.72, 0, 1) * np.pi / 2) ** 1.35
    half = np.where(s_ > 0.72, W * (1 - 0.2 * ((s_ - 0.72) / 0.28) ** 2), half)
    head = np.vstack([np.column_stack([s_ * u_b, half]), np.column_stack([s_[::-1] * u_b, -half[::-1]])])
    head_xy = local_to_xy(tip, end, head)
    ax.add_patch(Polygon(head_xy, closed=True, facecolor=BRISTLES, edgecolor="none", zorder=Z))
    vv = np.linspace(-1.4 * W, 1.4 * W, 40)
    border = np.column_stack([0.5 * u_b + 0.9 * np.sin(vv * 0.9 + 0.4), vv])
    soaked = np.vstack([[[-4, 1.4 * W]], border[::-1], [[-4, -1.4 * W]]])
    paint = Polygon(head_xy, closed=True, facecolor=PAINT_WET, edgecolor="none", zorder=Z)
    ax.add_patch(paint)
    paint.set_clip_path(region_clip(ax, local_to_xy(tip, end, soaked)))
    for f in (-0.35, 0.3):
        hair = np.column_stack([np.linspace(0.55, 0.95, 20) * u_b,
                                f * W * np.sin(np.clip(np.linspace(0.55, 0.95, 20) / 0.78, 0, 1) * np.pi / 2)])
        xy = local_to_xy(tip, end, hair)
        ax.plot(xy[:, 0], xy[:, 1], color=BRISTLES_DARK, linewidth=LW * 0.22, solid_capstyle="round", zorder=Z)
    ax.add_patch(Polygon(head_xy, closed=True, facecolor="none", edgecolor=OUTLINE,
                         linewidth=LW * 0.75, joinstyle="round", zorder=Z))
    # collar
    cw = 0.88 * W
    collar = [[u_b - 0.4, cw], [u_c, cw * 0.92], [u_c, -cw * 0.92], [u_b - 0.4, -cw]]
    ax.add_patch(Polygon(local_to_xy(tip, end, collar), closed=True, facecolor="#2b2b2b",
                         edgecolor=OUTLINE, linewidth=LW * 0.75, joinstyle="round", zorder=Z))
    # slim straight handle with rounded end
    hw = 3.2
    uh0, uh1 = u_c, L - hw
    cap_t = np.linspace(-np.pi / 2, np.pi / 2, 20)
    handle = np.vstack([[[uh0, -hw], [uh1, -hw]],
                        np.column_stack([uh1 + hw * np.cos(cap_t), hw * np.sin(cap_t)]),
                        [[uh1, hw], [uh0, hw]]])
    ax.add_patch(Polygon(local_to_xy(tip, end, handle), closed=True, facecolor=HANDLE,
                         edgecolor=OUTLINE, linewidth=LW * 0.75, joinstyle="round", zorder=Z))
    for uc in (uh0 + 0.38 * (uh1 - uh0), uh0 + 0.72 * (uh1 - uh0)):   # bamboo node rings
        seg = local_to_xy(tip, end, [[uc, hw], [uc, -hw]])
        ax.plot(seg[:, 0], seg[:, 1], color="#6f8fc4", linewidth=LW * 0.4, solid_capstyle="butt", zorder=Z)


# ------------------------------------------------------------------------------- motifs
def motif_umbrella(ax):
    """Umbrella: four canopy panels with scalloped hem; one panel is being painted."""
    C, R = np.array([44.0, 44.0]), 36.0
    top = C + [0, R]
    joints = [C + [-R, 0], C + [-R / 2, 0], C.copy(), C + [R / 2, 0], C + [R, 0]]
    hem = []
    for j0, j1 in zip(joints[:-1], joints[1:]):  # shallow arcs bulging upwards between rib tips
        half = np.linalg.norm(j1 - j0) / 2
        rr = half / np.sin(np.radians(35))
        mc = (j0 + j1) / 2 - [0, rr * np.cos(np.radians(35))]
        hem.append(arc(mc, rr, 125, 55, 30))  # from j0 to j1
    ribs = [bezier(np.linspace(0, 1, 50), top, (j[0] + 0.25 * (j[0] - C[0]), top[1] - 14), j) for j in joints[1:4]]
    dome = arc(C, R, 180, 0, 120)             # from left joint over the top to right joint
    # shaft and hook handle as one template region (drawn first, the canopy covers its top)
    hook_c, hook_r, sw = np.array([C[0] - 6.5, 14.0]), 6.5, 1.9
    a_ = np.radians(np.linspace(0, -180, 40))
    hook = np.column_stack([hook_c[0] + hook_r * np.cos(a_), hook_c[1] + hook_r * np.sin(a_)])
    center = np.vstack([np.column_stack([np.full(30, C[0]), np.linspace(C[1] + 4, hook_c[1], 30)]), hook[1:]])
    dirs = np.gradient(center, axis=0)
    dirs /= np.linalg.norm(dirs, axis=1, keepdims=True)
    nrm = np.column_stack([-dirs[:, 1], dirs[:, 0]])
    endcap = arc(center[-1], sw, np.degrees(np.arctan2(nrm[-1, 1], nrm[-1, 0])),
                 np.degrees(np.arctan2(nrm[-1, 1], nrm[-1, 0])) - 180, 16)
    shaft = np.vstack([center + nrm * sw, endcap, (center - nrm * sw)[::-1]])
    ax.add_patch(Polygon(shaft, closed=True, facecolor=BROWN, edgecolor=OUTLINE, linewidth=LW,
                         joinstyle="round"))
    canopy = np.vstack([dome] + [h[::-1] for h in hem[::-1]])
    ax.add_patch(Polygon(canopy, closed=True, facecolor="white", edgecolor="none"))
    # panel 2 is already painted
    ax.add_patch(Polygon(np.vstack([ribs[0], hem[1], ribs[1][::-1]]), closed=True, facecolor=PAINT,
                         edgecolor="none"))
    # painted panel: the rightmost one (rib -> hem -> dome back to the top)
    panel = np.vstack([ribs[2], hem[3], arc(C, R, 0, 90, 40)])
    paint_stroke(ax, bezier(np.linspace(0, 1, 120), (66, 41), (72, 45), (71, 51), (68, 57)), 8,
                 region_clip(ax, panel))
    outline(ax, canopy, closed=True)
    for rib in ribs:
        outline(ax, rib)
    # small tip on top of the canopy, also a closed shape
    ax.add_patch(Polygon([top + [-1.4, -1], top + [-1.4, 3.6], top + [0, 5.2], top + [1.4, 3.6], top + [1.4, -1]],
                         closed=True, facecolor=TIP_GRAY, edgecolor=OUTLINE, linewidth=LW * 0.8, joinstyle="round"))
    for xy, txt in (((21, 55), "3"), ((53, 55), "3")):
        number(ax, xy, txt)
    return (68, 57)


MOTIFS = {"umbrella": motif_umbrella}


def render(motif="umbrella"):
    fig = Figure(figsize=(10.24, 10.24), dpi=100)
    fig.patch.set_alpha(0)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_aspect("equal")
    ax.axis("off")
    scale = 0.86
    ax.set_xlim(50 - 50 / scale, 50 + 50 / scale)
    ax.set_ylim(50 - 50 / scale, 50 + 50 / scale)
    side = 100 / scale * 0.94
    tile = FancyBboxPatch((50 - side / 2, 50 - side / 2), side, side, boxstyle="round,pad=0,rounding_size=22",
                          facecolor=TILE, edgecolor="none", zorder=0)
    ax.add_patch(tile)
    tip = MOTIFS[motif](ax)
    calligraphy_brush(ax, tip=tip, end=np.asarray(tip) + np.array([0.52, 0.854]) * 48)
    return fig


def main():
    fig = render()
    fig.savefig(os.path.join(HERE, "icon.svg"), transparent=True)
    big = os.path.join(HERE, "_icon_1024.png")
    fig.savefig(big, transparent=True, dpi=100)
    img = Image.open(big).convert("RGBA")
    os.remove(big)
    img.resize((512, 512), Image.LANCZOS).save(os.path.join(HERE, "icon.png"), optimize=True)
    img.save(os.path.join(HERE, "icon.ico"), sizes=[(s, s) for s in (16, 24, 32, 48, 64, 128, 256)])
    print("icon.svg, icon.png, icon.ico written to", HERE)


if __name__ == "__main__":
    main()
