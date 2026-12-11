#!/usr/bin/env python3
"""
Tintwise – create a paint-by-numbers template (PDF) from an image.

Pipeline
--------
1. Load the image and choose a working resolution that matches the motif size.
2. Estimate a focus (saliency) map: contrast to the image border, color contrast to
   the image mean, spectral residual, detail density and a mild center bias.
3. Edge-preserving pre-smoothing – slightly stronger in the background than in focus.
4. Many candidate colors via weighted k-means in Lab space. Pixels in focus count
   more (weight 1 + focus * saliency); the background still counts normally (weight 1).
5. Merge the candidates (CIEDE2000 color distance):
   a) Nuances that are barely distinguishable (< --min-color-distance) are always
      merged. What remains is the number X of distinguishable colors – never more than
      X colors are used, even if more are requested.
   b) Then the most similar pair is merged until the requested number is reached.
      Color distance dominates, area and focus only have a damped influence: fine
      nuances merge before clearly different background colors; nuances in focus are
      protected a little better.
6. Smooth edges (blurred color masks + argmax) and dissolve regions that are too
   small/narrow into their neighbors. While doing so:
   - High-contrast tiny details (mouth, nostril, eye line, ...) are protected
     (--detail-contrast) and widened slightly so they can be painted.
   - Same-colored sections that were separate in the original and only grew together
     through smoothing (e.g. nearby petal tips) are separated again.
7. Extract the region outlines as sub-pixel vector paths and put each number at the
   center of the largest inscribed circle of its region. If a number does not fit,
   it is placed next to the region with a thin leader line.
8. Output a single PDF, always on A4 paper. The DIN format defines the size of the
   motif; if it is larger than the printable area (A4 minus printer margin), the
   template is split across several pages with glue strips.
   - Template (outlines + numbers) at actual size, possibly in several parts
   - Color palette as a table with mixing recipes from Liquitex Basics acrylics
     (Titanium White, Ultramarine Blue, Primary Yellow, Phthalocyanine Blue,
     Quinacridone Magenta, Pyrrole Red, Mars Black; spectral Kubelka-Munk model).
     "+" = a trace (< 1 part), "4+"/"4−" = a little more/less than 4 parts if the
     recipe does not hit the color exactly.
   - Example picture (painted, without outlines)

Graphical user interface: paint_by_numbers_gui.py

Example
-------
    python paint_by_numbers.py input/picture.png --format A4 --colors 24
"""

import argparse
import os
import sys
import time
from dataclasses import dataclass
from types import SimpleNamespace

import numpy as np
import cv2
from PIL import Image, ImageOps
from scipy import ndimage as ndi

import matplotlib

matplotlib.use("Agg")
from matplotlib.figure import Figure  # noqa: E402
from matplotlib.backends.backend_pdf import PdfPages  # noqa: E402
from matplotlib.patches import Rectangle, Circle  # noqa: E402

matplotlib.rcParams["pdf.fonttype"] = 42  # embed TrueType (clean text)

MM_PER_INCH = 25.4
PT_PER_MM = 72.0 / 25.4

# DIN 476 / ISO 216, portrait (width, height) in mm
DIN_FORMATS = {
    "A0": (841, 1189), "A1": (594, 841), "A2": (420, 594), "A3": (297, 420),
    "A4": (210, 297), "A5": (148, 210), "A6": (105, 148),
    "B0": (1000, 1414), "B1": (707, 1000), "B2": (500, 707), "B3": (353, 500),
    "B4": (250, 353), "B5": (176, 250), "B6": (125, 176),
}

DETAIL_MIN_MM2 = 0.3        # smaller high-contrast dots are treated as image noise
DETAIL_AREA_FRACTION = 0.1  # protected details may be at most this much smaller than --min-area
DETAIL_MIN_WIDTH_MM = 0.5   # narrower strips are usually edge fringes (anti-aliasing), not details

LINE_COLOR = "#7f7f7f"
NUMBER_COLOR = "#5a5a5a"


# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------
def log(msg):
    try:
        print(msg, flush=True)
    except UnicodeEncodeError:  # e.g. Windows console with cp1252
        enc = sys.stdout.encoding or "ascii"
        print(msg.encode(enc, errors="replace").decode(enc), flush=True)


def rgb2lab(rgb):
    return cv2.cvtColor(np.ascontiguousarray(rgb, dtype=np.float32), cv2.COLOR_RGB2Lab)


def lab2rgb(lab):
    return np.clip(cv2.cvtColor(np.ascontiguousarray(lab, dtype=np.float32), cv2.COLOR_Lab2RGB), 0, 1)


def normalize(m, lo_p=1, hi_p=99):
    lo, hi = np.percentile(m, lo_p), np.percentile(m, hi_p)
    return np.clip((m - lo) / (hi - lo + 1e-9), 0, 1).astype(np.float32)


def load_image(path):
    """Load an image as float RGB array in [0, 1]; transparency is composited onto white."""
    im = Image.open(path)
    im = ImageOps.exif_transpose(im)
    if im.mode in ("RGBA", "LA", "PA") or (im.mode == "P" and "transparency" in im.info):
        im = im.convert("RGBA")
        white = Image.new("RGBA", im.size, (255, 255, 255, 255))
        im = Image.alpha_composite(white, im)
    return np.asarray(im.convert("RGB")).astype(np.float32) / 255.0


# --------------------------------------------------------------------------
# Weighted k-means
# --------------------------------------------------------------------------
def nearest_center(X, centers, chunk=200_000):
    """Index of the nearest center and squared distance for every row of X."""
    c2 = (centers ** 2).sum(1)
    idx = np.empty(len(X), np.int32)
    d2 = np.empty(len(X), np.float32)
    for s in range(0, len(X), chunk):
        x = X[s:s + chunk]
        d = (x ** 2).sum(1)[:, None] - 2.0 * x @ centers.T + c2[None, :]
        i = d.argmin(1)
        idx[s:s + chunk] = i
        d2[s:s + chunk] = np.maximum(d[np.arange(len(x)), i], 0)
    return idx, d2


def weighted_kmeans(X, w, k, iterations=40, attempts=3, seed=0):
    rng = np.random.default_rng(seed)
    X = X.astype(np.float32)
    w = w.astype(np.float64)
    best = None
    for _ in range(attempts):
        # weighted k-means++ initialization
        centers = [X[rng.choice(len(X), p=w / w.sum())]]
        d2 = ((X - centers[0]) ** 2).sum(1).astype(np.float64)
        for _ in range(1, k):
            p = w * d2
            if p.sum() <= 0:
                centers.append(X[rng.integers(len(X))])
                continue
            c = X[rng.choice(len(X), p=p / p.sum())]
            centers.append(c)
            d2 = np.minimum(d2, ((X - c) ** 2).sum(1))
        centers = np.array(centers, np.float32)

        for _ in range(iterations):
            idx, d2 = nearest_center(X, centers)
            sw = np.bincount(idx, weights=w, minlength=k)
            new = np.stack([np.bincount(idx, weights=w * X[:, j], minlength=k) for j in range(3)], 1)
            empty = sw <= 0
            new[~empty] /= sw[~empty, None]
            # move empty clusters to the worst explained points
            if empty.any():
                worst = np.argsort(-(w * d2))[: empty.sum()]
                new[empty] = X[worst]
            shift = np.abs(new - centers).max()
            centers = new.astype(np.float32)
            if shift < 0.05:
                break
        idx, d2 = nearest_center(X, centers)
        error = float((w * d2).sum())
        if best is None or error < best[0]:
            best = (error, centers)
    return best[1]


# --------------------------------------------------------------------------
# Focus map
# --------------------------------------------------------------------------
def focus_map(rgb):
    """Returns a map in [0, 1]: 1 = image focus, 0 = background."""
    h, w = rgb.shape[:2]
    s = 400.0 / max(h, w)
    sw, sh = max(8, round(w * s)), max(8, round(h * s))
    small = cv2.resize(rgb, (sw, sh), interpolation=cv2.INTER_AREA)
    lab = rgb2lab(small)
    size = max(sh, sw)

    # 1) contrast to the image border (the border is usually background)
    b = max(2, int(0.05 * min(sh, sw)))
    border = np.concatenate([lab[:b].reshape(-1, 3), lab[-b:].reshape(-1, 3),
                             lab[:, :b].reshape(-1, 3), lab[:, -b:].reshape(-1, 3)])
    bc = weighted_kmeans(border, np.ones(len(border)), min(6, len(border)), iterations=15, attempts=1)
    _, d2 = nearest_center(lab.reshape(-1, 3), bc)
    c_border = normalize(np.sqrt(d2).reshape(sh, sw))

    # 2) color contrast to the image mean (frequency-tuned saliency)
    soft = cv2.GaussianBlur(lab, (0, 0), 1.5)
    c_mean = normalize(np.linalg.norm(soft - lab.reshape(-1, 3).mean(0), axis=2))

    # 3) spectral residual (structural conspicuousness)
    gw = 96
    gh = max(8, round(gw * sh / sw))
    gray = cv2.resize(lab[..., 0], (gw, gh), interpolation=cv2.INTER_AREA)
    F = np.fft.fft2(gray)
    log_a = np.log(np.abs(F) + 1e-8).astype(np.float32)
    residual = log_a - cv2.blur(log_a, (3, 3))
    sr = np.abs(np.fft.ifft2(np.exp(residual + 1j * np.angle(F)))) ** 2
    sr = cv2.GaussianBlur(sr.astype(np.float32), (0, 0), 2.5)
    c_sr = normalize(cv2.resize(sr, (sw, sh), interpolation=cv2.INTER_LINEAR))

    # 4) detail density / sharpness (the focus is usually sharp and detailed)
    L = lab[..., 0]
    gx = cv2.Sobel(L, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(L, cv2.CV_32F, 0, 1, ksize=3)
    c_detail = normalize(cv2.GaussianBlur(np.hypot(gx, gy), (0, 0), 0.03 * size))

    # 5) mild center bias
    yy, xx = np.mgrid[0:sh, 0:sw].astype(np.float32)
    center = np.exp(-(((xx / (sw - 1) - 0.5) ** 2) + ((yy / (sh - 1) - 0.5) ** 2)) / (2 * 0.32 ** 2))

    sal = (0.35 * c_border + 0.20 * c_mean + 0.20 * c_sr + 0.25 * c_detail) * (0.55 + 0.45 * center)
    sal = cv2.GaussianBlur(sal.astype(np.float32), (0, 0), 0.025 * size)
    sal = normalize(sal, 2, 99.5)
    return cv2.resize(sal, (w, h), interpolation=cv2.INTER_LINEAR)


# --------------------------------------------------------------------------
# Smoothing and region cleanup
# --------------------------------------------------------------------------
def focus_blend(sal, focus):
    """Blend factor t in [0, 1]: 1 = fine treatment (focus), 0 = coarser (background).
    With focus=0 it is 0.5 everywhere, i.e. uniform treatment."""
    strength = min(focus, 2.0) / 2.0
    return np.clip(0.5 + strength * (sal - 0.5), 0, 1).astype(np.float32)


def presmooth(rgb, t, ppm):
    u8 = (np.clip(rgb, 0, 1) * 255).astype(np.uint8)
    u8 = cv2.medianBlur(u8, 3)
    fine = cv2.bilateralFilter(u8, 0, 22, max(1.0, 0.35 * ppm))
    coarse = cv2.bilateralFilter(u8, 0, 32, max(1.5, 0.7 * ppm))
    coarse = cv2.bilateralFilter(coarse, 0, 32, max(1.5, 0.7 * ppm))
    t3 = t[..., None]
    return (t3 * fine + (1 - t3) * coarse).astype(np.float32) / 255.0


def smooth_edges(L, k, sigma_fine, sigma_coarse, t, protect=None):
    """Blur every color mask and reassign each pixel by argmax.
    Smaller sigma in focus, larger in the background (continuously blended).
    Protected detail pixels keep their color and are not overwritten."""
    best = np.full(L.shape, -1.0, np.float32)
    idx = np.zeros(L.shape, np.int32)
    for a in range(k):
        m = (L == a)
        if not m.any():
            continue
        m = m.astype(np.float32)
        f = t * cv2.GaussianBlur(m, (0, 0), sigma_fine) + (1 - t) * cv2.GaussianBlur(m, (0, 0), sigma_coarse)
        upd = f > best
        best[upd] = f[upd]
        idx[upd] = a
    if protect is not None:
        idx[protect] = L[protect]
    return idx


def protect_details(L0, dE, sal, min_area_px, min_radius_px, detail_min_px, detail_radius_px, contrast):
    """Mask of all pixels that belong to small/narrow but high-contrast details (e.g. mouth,
    nostril, eye line). Such details would otherwise be removed by smoothing or the
    minimum region size.

    Contrast of a region = ΔE2000 to the dominant color in a ring of about 3 px around it.
    The ring reaches across narrow anti-aliasing fringes (intermediate tones right next to
    the detail), so the contrast to the actual surroundings is measured.
    Very narrow strips (< DETAIL_MIN_WIDTH_MM) count as edge fringes, not as details.
    In focus a little less contrast is required than in the background."""
    k = dE.shape[0]
    empty = np.zeros(L0.shape, bool)
    reg, n, color = connected_regions(L0, k)
    if n == 0:
        return empty
    ids = np.arange(1, n + 1)
    area = np.bincount(reg.ravel(), minlength=n + 1)[1:].astype(np.float64)
    maxd = np.asarray(ndi.maximum(inner_distance(L0), reg, ids), np.float64)
    sal_m = np.bincount(reg.ravel(), weights=sal.ravel(), minlength=n + 1)[1:] / np.maximum(area, 1)
    endangered = (area < min_area_px) | (maxd + 0.5 < min_radius_px)
    # details may be smaller than the minimum area, but only down to a fraction of it –
    # so the minimum area also limits how tiny protected details can get
    candidate = (endangered & (area >= max(detail_min_px, DETAIL_AREA_FRACTION * min_area_px))
                 & (maxd + 0.5 >= detail_radius_px))
    if not candidate.any():
        return empty

    H, W = L0.shape
    rr = 3
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * rr + 1, 2 * rr + 1))
    objects = ndi.find_objects(reg)
    protected = np.zeros(n + 1, bool)
    for rid in np.nonzero(candidate)[0] + 1:
        sy, sx = objects[rid - 1]
        sl = (slice(max(0, sy.start - rr), min(H, sy.stop + rr)), slice(max(0, sx.start - rr), min(W, sx.stop + rr)))
        c = reg[sl] == rid
        own = color[rid - 1]
        ring = cv2.dilate(c.astype(np.uint8), kernel).astype(bool) & (L0[sl] != own)
        if not ring.any():
            continue
        surrounding = int(np.bincount(L0[sl][ring], minlength=k).argmax())
        threshold = contrast * (1.15 - 0.3 * sal_m[rid - 1])
        protected[rid] = dE[own, surrounding] >= threshold
    return protected[reg]


def restore_separations(L, L0, dE, min_area_px, contrast, max_rounds=3):
    """Finds regions that combine several same-colored sections which were separate in
    the original (e.g. because two corners came close and smoothing closed the gap) and
    re-opens the separation with the original separating color."""
    k = dE.shape[0]
    reg0, n0, _ = connected_regions(L0, k)
    area0 = np.bincount(reg0.ravel(), minlength=n0 + 1)
    H, W = L.shape
    separated = 0
    for _ in range(max_rounds):
        reg, n, color = connected_regions(L, k)
        same = L == L0
        keys, counts = np.unique(reg[same].astype(np.int64) * (n0 + 1) + reg0[same], return_counts=True)
        r_of, c_of = keys // (n0 + 1), keys % (n0 + 1)
        # only significant original sections that mostly ended up in the region
        ok = (area0[c_of] >= min_area_px) & (counts >= 0.5 * area0[c_of])
        r_of, c_of = r_of[ok], c_of[ok]
        rids, multiple = np.unique(r_of, return_counts=True)
        candidates = rids[multiple >= 2]
        if not len(candidates):
            break
        changed = False
        objects = ndi.find_objects(reg)
        for rid in candidates:
            sy, sx = objects[rid - 1]
            sl = (slice(max(0, sy.start - 2), min(H, sy.stop + 2)), slice(max(0, sx.start - 2), min(W, sx.stop + 2)))
            R = reg[sl] == rid
            seed_ids = c_of[r_of == rid]
            seeds = R & np.isin(reg0[sl], seed_ids)
            seed_label = np.where(seeds, reg0[sl], 0)
            _, (iy, ix) = ndi.distance_transform_edt(~seeds, return_indices=True)
            part = np.where(R, seed_label[iy, ix], 0)
            # border between the parts (center line between the original sections)
            border = np.zeros(R.shape, bool)
            dh = (part[:, :-1] != part[:, 1:]) & (part[:, :-1] > 0) & (part[:, 1:] > 0)
            dv = (part[:-1, :] != part[1:, :]) & (part[:-1, :] > 0) & (part[1:, :] > 0)
            border[:, :-1] |= dh
            border[:, 1:] |= dh
            border[:-1, :] |= dv
            border[1:, :] |= dv
            if not border.any():
                continue
            band = (ndi.distance_transform_edt(~border) <= 1.5) & R & ~seeds
            a = color[rid - 1]
            original = L0[sl][band]
            original = original[original != a]
            if len(original) == 0:
                continue
            separator = int(np.bincount(original).argmax())
            if dE[a, separator] < contrast:
                continue  # the separation was only a fine nuance – merging is fine
            before = L[sl].copy()
            L[sl][band] = separator
            # skip the separation if it only creates a tiny, unpaintable separator piece
            piece_lab, _ = ndi.label(L[sl] == separator)
            piece_ids = np.unique(piece_lab[band])
            piece_area = np.isin(piece_lab, piece_ids[piece_ids > 0]).sum()
            if piece_area < DETAIL_AREA_FRACTION * min_area_px:
                L[sl] = before
                continue
            changed = True
            separated += 1
        if not changed:
            break
    return L, separated


def connected_regions(L, k):
    """Region id map (1..n) and color index per region (4-connectivity)."""
    reg = np.zeros(L.shape, np.int32)
    color_of = []
    n = 0
    for a in range(k):
        m = (L == a).astype(np.uint8)
        if not m.any():
            continue
        cnt, cc = cv2.connectedComponents(m, connectivity=4)
        sel = cc > 0
        reg[sel] = cc[sel] + n
        color_of.extend([a] * (cnt - 1))
        n += cnt - 1
    return reg, n, np.array(color_of, np.int32)


def inner_distance(L):
    """Distance of every pixel to the nearest region border (or image border)."""
    edge = np.zeros(L.shape, bool)
    dh = L[:, :-1] != L[:, 1:]
    dv = L[:-1, :] != L[1:, :]
    edge[:, :-1] |= dh
    edge[:, 1:] |= dh
    edge[:-1, :] |= dv
    edge[1:, :] |= dv
    edge[0, :] = edge[-1, :] = edge[:, 0] = edge[:, -1] = True
    return cv2.distanceTransform((~edge).astype(np.uint8), cv2.DIST_L2, 5)


def remove_small_regions(L, k, sal, min_area_px, min_radius_px, focus, protect=None, max_iter=8):
    strength = min(focus / 1.5, 1.0)
    for _ in range(max_iter):
        reg, n, _ = connected_regions(L, k)
        if n <= 1:
            break
        ids = np.arange(1, n + 1)
        area = np.bincount(reg.ravel(), minlength=n + 1)[1:].astype(np.float64)
        maxd = np.asarray(ndi.maximum(inner_distance(L), reg, ids), np.float64)
        sal_m = np.bincount(reg.ravel(), weights=sal.ravel(), minlength=n + 1)[1:] / np.maximum(area, 1)
        # in focus regions may be somewhat smaller (up to 40 %) to preserve details
        limit = min_area_px * (1.0 - 0.4 * strength * sal_m)
        small = (area < limit) | (maxd + 0.5 < min_radius_px)
        if protect is not None:
            share = np.bincount(reg.ravel(), weights=protect.ravel(), minlength=n + 1)[1:] / np.maximum(area, 1)
            small &= share < 0.5  # high-contrast details are kept
        if not small.any():
            break
        bad = small[reg - 1]
        if bad.all():
            break
        _, (iy, ix) = ndi.distance_transform_edt(bad, return_indices=True)
        L = L[iy, ix]
    return L


def delta_e2000(lab1, lab2):
    """CIEDE2000 color difference (perceptual), broadcastable over (..., 3)."""
    L1, a1, b1 = lab1[..., 0], lab1[..., 1], lab1[..., 2]
    L2, a2, b2 = lab2[..., 0], lab2[..., 1], lab2[..., 2]
    C1, C2 = np.hypot(a1, b1), np.hypot(a2, b2)
    Cm7 = ((C1 + C2) / 2) ** 7
    G = 0.5 * (1 - np.sqrt(Cm7 / (Cm7 + 25.0 ** 7)))
    a1p, a2p = (1 + G) * a1, (1 + G) * a2
    C1p, C2p = np.hypot(a1p, b1), np.hypot(a2p, b2)
    h1p = np.degrees(np.arctan2(b1, a1p)) % 360
    h2p = np.degrees(np.arctan2(b2, a2p)) % 360
    gray = (C1p * C2p) == 0
    dhp = h2p - h1p
    dhp = np.where(dhp > 180, dhp - 360, np.where(dhp < -180, dhp + 360, dhp))
    dhp = np.where(gray, 0, dhp)
    dLp, dCp = L2 - L1, C2p - C1p
    dHp = 2 * np.sqrt(C1p * C2p) * np.sin(np.radians(dhp / 2))
    Lpm, Cpm = (L1 + L2) / 2, (C1p + C2p) / 2
    hsum = h1p + h2p
    hpm = np.where(gray, hsum, np.where(np.abs(h1p - h2p) <= 180, hsum / 2,
                                        np.where(hsum < 360, (hsum + 360) / 2, (hsum - 360) / 2)))
    T = (1 - 0.17 * np.cos(np.radians(hpm - 30)) + 0.24 * np.cos(np.radians(2 * hpm))
         + 0.32 * np.cos(np.radians(3 * hpm + 6)) - 0.20 * np.cos(np.radians(4 * hpm - 63)))
    dtheta = 30 * np.exp(-(((hpm - 275) / 25) ** 2))
    Cpm7 = Cpm ** 7
    Rc = 2 * np.sqrt(Cpm7 / (Cpm7 + 25.0 ** 7))
    Sl = 1 + 0.015 * (Lpm - 50) ** 2 / np.sqrt(20 + (Lpm - 50) ** 2)
    Sc = 1 + 0.045 * Cpm
    Sh = 1 + 0.015 * Cpm * T
    Rt = -np.sin(np.radians(2 * dtheta)) * Rc
    return np.sqrt(np.maximum((dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2
                              + Rt * (dCp / Sc) * (dHp / Sh), 0))


def merge_palette(centers, weight, area, focus_value, k_max, min_distance, focus):
    """Merges candidate colors.

    Phase A: colors that are barely distinguishable (ΔE2000 < min_distance) are always
             merged – in focus as well as in the background. This yields the number X of
             actually distinguishable colors of the image.
    Phase B: if there are still more than k_max, the pair with the lowest cost is merged,
             one at a time. The cost is dominated by the color distance (fine nuances
             first); area and focus only have a damped influence, so similar tones merge
             first instead of simply simplifying the background.

    Returns (mapping old index -> new index, new centers, stop reason)
    """
    centers = centers.astype(np.float64).copy()
    weight = weight.astype(np.float64).copy()
    area = area.astype(np.float64).copy()
    focus_value = focus_value.astype(np.float64).copy()
    group = np.arange(len(centers))
    active = [i for i in range(len(centers)) if area[i] > 0]
    while len(active) > 1:
        Z = centers[active]
        dE = delta_e2000(Z[:, None, :], Z[None, :, :])
        np.fill_diagonal(dE, np.inf)
        i, j = np.unravel_index(np.argmin(dE), dE.shape)
        if dE[i, j] >= min_distance:
            if len(active) <= k_max:
                break
            a = area[active]
            s = focus_value[active]
            pair_area = a[:, None] + a[None, :]
            pair_focus = (a[:, None] * s[:, None] + a[None, :] * s[None, :]) / pair_area
            cost = dE * np.minimum(a[:, None], a[None, :]) ** 0.2 * (1 + 0.5 * focus * pair_focus)
            np.fill_diagonal(cost, np.inf)
            i, j = np.unravel_index(np.argmin(cost), cost.shape)
        a, b = active[i], active[j]
        if area[b] > area[a]:
            a, b = b, a  # b is merged into a
        centers[a] = (centers[a] * weight[a] + centers[b] * weight[b]) / (weight[a] + weight[b])
        focus_value[a] = (focus_value[a] * area[a] + focus_value[b] * area[b]) / (area[a] + area[b])
        weight[a] += weight[b]
        area[a] += area[b]
        area[b] = 0
        group[group == b] = a
        active.remove(b)
    # "distance": fewer than k_max colors because all remaining nuances were barely distinguishable
    reason = "distance" if len(active) < k_max else "count"
    new = np.full(len(centers), -1, np.int64)
    new[active] = np.arange(len(active))
    return new[group], centers[active].astype(np.float32), reason


def color_stats(L, n, sal, focus):
    Lr = L.ravel()
    count = np.bincount(Lr, minlength=n).astype(np.float64)
    weight = np.bincount(Lr, weights=1.0 + focus * sal.ravel(), minlength=n)
    focus_value = np.bincount(Lr, weights=sal.ravel(), minlength=n) / np.maximum(count, 1)
    return weight, count / Lr.size, focus_value


# --------------------------------------------------------------------------
# Layout
# --------------------------------------------------------------------------
PAPER_MM = (210, 297)  # output is always A4
HEADER_MM = 8.0        # header line on every template page (part number, overview)
OVERLAP_MM = 10.0      # glue strip between two parts of a multi-page template


UNITS_MM = {"mm": 1.0, "cm": 10.0, "in": 25.4, "inch": 25.4, "inches": 25.4, '"': 25.4}


def parse_size(text):
    """Parses a custom final size such as "40x50cm", "16 x 20 in" or "300x400mm".
    Returns (width_mm, height_mm, label)."""
    import re
    m = re.fullmatch(r"\s*([0-9]+(?:[.,][0-9]+)?)\s*[x×*]\s*([0-9]+(?:[.,][0-9]+)?)\s*"
                     r"(mm|cm|in|inch|inches|\")?\s*", str(text).lower())
    if not m:
        raise ValueError(f"invalid size '{text}' – expected e.g. 40x50cm or 16x20in")
    w, h = float(m.group(1).replace(",", ".")), float(m.group(2).replace(",", "."))
    unit = m.group(3) or "cm"
    w_mm, h_mm = w * UNITS_MM[unit], h * UNITS_MM[unit]
    if not (20 <= w_mm <= 5000 and 20 <= h_mm <= 5000):
        raise ValueError("width and height must be between 2 cm and 5 m")
    short = "in" if unit in ("inch", "inches", '"') else unit
    label = f"{m.group(1).replace(',', '.')} × {m.group(2).replace(',', '.')} {short}"
    return w_mm, h_mm, label


def resolved_orientation(orientation, img_w, img_h):
    """'auto' becomes the orientation of the image."""
    if orientation == "auto":
        return "landscape" if img_w > img_h else "portrait"
    return orientation


def final_format(st, img_w, img_h):
    """Final format of the painting for this image: (width_mm, height_mm, label).
    DIN formats follow the orientation setting ('auto' = like the image). A custom size
    (st.size) is taken literally with 'auto'; 'portrait'/'landscape' rotate it if needed."""
    if st.size:
        fw, fh, label = parse_size(st.size)
        if (st.orientation == "portrait" and fw > fh) or (st.orientation == "landscape" and fw < fh):
            fw, fh = fh, fw
    else:
        fw, fh = DIN_FORMATS[st.format]
        label = st.format
        if resolved_orientation(st.orientation, img_w, img_h) == "landscape":
            fw, fh = fh, fw
    return fw, fh, label


class MotifSize:
    """Size of the motif in mm: the image is fitted (keeping its aspect ratio) into the
    final format (fw × fh mm). The format therefore defines the size of the motif, not the
    paper size – printing is always on A4."""
    def __init__(self, label, fw, fh, img_w, img_h):
        s = min(fw / img_w, fh / img_h)
        self.format, self.fw, self.fh = label, fw, fh
        self.dw, self.dh = img_w * s, img_h * s
        self.landscape = self.dw > self.dh


def motif_size_for(img_w, img_h, st):
    """Motif size for an image of img_w × img_h px with the given settings
    (with crop=True the motif is exactly the final format)."""
    fw, fh, label = final_format(st, img_w, img_h)
    if st.crop:
        return MotifSize(label, fw, fh, fw, fh)
    return MotifSize(label, fw, fh, img_w, img_h)


def file_label(label):
    """Format label for file names, e.g. "40 × 50 cm" -> "40x50cm"."""
    return label.replace(" × ", "x").replace(" ", "")


def focus_crop(rgb, aspect):
    """Crop box (x0, y0, x1, y1) with the given aspect ratio (width / height), centered on
    the image focus as far as possible – so the motif fills the format like a canvas."""
    h, w = rgb.shape[:2]
    if w / h > aspect:
        cw, ch = max(1, round(h * aspect)), h
    else:
        cw, ch = w, max(1, round(w / aspect))
    if cw == w and ch == h:
        return 0, 0, w, h
    weight = focus_map(rgb) ** 2 + 1e-6
    yy, xx = np.mgrid[0:h, 0:w]
    cx, cy = (weight * xx).sum() / weight.sum(), (weight * yy).sum() / weight.sum()
    x0 = int(np.clip(round(cx - cw / 2), 0, w - cw))
    y0 = int(np.clip(round(cy - ch / 2), 0, h - ch))
    return x0, y0, x0 + cw, y0 + ch


class Paper:
    """An A4 sheet. printer_margin = border the printer cannot print on."""
    def __init__(self, printer_margin, landscape=False):
        self.pw, self.ph = (PAPER_MM[1], PAPER_MM[0]) if landscape else PAPER_MM
        self.printer_margin = printer_margin
        self.margin = printer_margin + 5.0  # margin for text pages
        self.footer_h = 6.0

    def figure(self):
        return Figure(figsize=(self.pw / MM_PER_INCH, self.ph / MM_PER_INCH))

    def axes_mm(self, fig, x, y, w, h):
        """Axes at position (x, y) = top left corner in mm, size w × h mm."""
        ax = fig.add_axes([x / self.pw, 1 - (y + h) / self.ph, w / self.pw, h / self.ph])
        ax.axis("off")
        return ax

    def footer(self, fig, text):
        fig.text(self.margin / self.pw, (self.printer_margin + 1.5) / self.ph, text, fontsize=6,
                 color="#888888", ha="left", va="bottom")


def tile_plan(dw, dh, printer_margin, overlap=OVERLAP_MM):
    """Splits a motif of dw × dh mm across as few A4 pages as possible (portrait or
    landscape). Neighboring parts overlap by 'overlap' mm (glue strip)."""
    best = None
    for landscape in (False, True):
        p = Paper(printer_margin, landscape)
        aw, ah = p.pw - 2 * printer_margin, p.ph - 2 * printer_margin - HEADER_MM
        nx = 1 if dw <= aw + 1e-6 else int(np.ceil((dw - overlap) / (aw - overlap)))
        ny = 1 if dh <= ah + 1e-6 else int(np.ceil((dh - overlap) / (ah - overlap)))
        if best is None or nx * ny < best[0]:
            best = (nx * ny, landscape, nx, ny, aw, ah)
    _, landscape, nx, ny, aw, ah = best
    # parts of equal size instead of one narrow leftover strip
    tw = (dw + (nx - 1) * overlap) / nx
    th = (dh + (ny - 1) * overlap) / ny
    tiles = []
    for r in range(ny):
        for c in range(nx):
            x0 = c * (tw - overlap)
            y0 = r * (th - overlap)
            tiles.append(SimpleNamespace(nr=len(tiles) + 1, r=r, c=c, x0=x0, x1=min(x0 + tw, dw),
                                         y0=y0, y1=min(y0 + th, dh)))
    return SimpleNamespace(landscape=landscape, nx=nx, ny=ny, aw=aw, ah=ah, overlap=overlap,
                           tiles=tiles, printer_margin=printer_margin)


# --------------------------------------------------------------------------
# Mixing recipes (Liquitex Basics acrylics)
# --------------------------------------------------------------------------
# Spectral Kubelka-Munk model (31 samples, 400–700 nm). The reflectance curves of the
# pigments are estimated from typical pigment data (PW6, PB29, PY74, PB15:3, PR122, PR254,
# PBk11); the results are therefore guide values – test-mix a small amount first.
_WL = np.arange(400, 701, 10, dtype=np.float64)


def _sig(c, w):
    return 1.0 / (1.0 + np.exp(-(_WL - c) / w))


def _bell(c, w):
    return np.exp(-0.5 * ((_WL - c) / w) ** 2)


# name, short name, reflectance curve (masstone), relative tinting strength
BASE_PAINTS = [  # order of the palette table columns; white must stay first
    ("Titanium White", "W", 0.90 + 0.03 * _sig(430, 15), 1.0),
    ("Primary Yellow", "Y", 0.04 + 0.86 * _sig(516, 10), 0.7),
    ("Pyrrole Red", "R", 0.04 + 0.86 * _sig(597, 9), 1.4),
    ("Quinacridone Magenta", "M", 0.04 + 0.30 * _bell(415, 30) + 0.70 * _sig(612, 16), 1.4),
    ("Phthalocyanine Blue", "P", 0.03 + 0.50 * _bell(475, 32) + 0.04 * _sig(690, 10), 3.0),
    ("Ultramarine Blue", "U", 0.03 + 0.55 * _bell(445, 28) + 0.20 * _sig(680, 15), 1.0),
    ("Mars Black", "K", np.full(_WL.shape, 0.035), 2.0),
]


def _cie_cmf():
    """CIE 1931 color matching functions, analytic approximation (Wyman et al. 2013)."""
    def g(mu, s1, s2):
        s = np.where(_WL < mu, s1, s2)
        return np.exp(-0.5 * ((_WL - mu) / s) ** 2)
    x = 1.056 * g(599.8, 37.9, 31.0) + 0.362 * g(442.0, 16.0, 26.7) - 0.065 * g(501.1, 20.4, 26.2)
    y = 0.821 * g(568.8, 46.9, 40.5) + 0.286 * g(530.9, 16.3, 31.1)
    z = 1.217 * g(437.0, 11.8, 36.0) + 0.681 * g(459.0, 26.0, 13.8)
    return np.stack([x, y, z], 1)


def _spectrum_to_lab(R):
    """Reflectance spectra (m, 31) -> Lab (relative to the ideal white)."""
    cmf = _cie_cmf()
    xyz = R @ cmf / cmf.sum(0)[None, :]  # white point = (1, 1, 1)
    f = np.where(xyz > (6 / 29) ** 3, np.cbrt(xyz), xyz / (3 * (6 / 29) ** 2) + 4 / 29)
    return np.stack([116 * f[:, 1] - 16, 500 * (f[:, 0] - f[:, 1]), 200 * (f[:, 1] - f[:, 2])], 1)


def _km_mix(parts):
    """parts: (m, n_paints) amounts -> Lab (m, 3) of the mixture."""
    R = np.clip(np.stack([p[2] for p in BASE_PAINTS]), 1e-4, 1.0)  # (n, 31)
    ks = (1 - R) ** 2 / (2 * R)
    strength = np.array([p[3] for p in BASE_PAINTS])
    w = parts * strength[None, :]
    ks_mix = (w @ ks) / w.sum(1, keepdims=True)
    R_mix = 1 + ks_mix - np.sqrt(ks_mix ** 2 + 2 * ks_mix)
    return _spectrum_to_lab(R_mix)


_RECIPES = None


def _recipes():
    """All recipes made of optional white + 1–3 further paints with easily measurable
    integer parts (white also in large amounts, for pastel tones)."""
    global _RECIPES
    if _RECIPES is not None:
        return _RECIPES
    from itertools import combinations, product
    n_paints = len(BASE_PAINTS)
    white_values = [0, 1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 50, 75, 100, 150, 200, 300, 400, 600, 800,
                    1200, 2000, 3000]
    color_values = {1: [1], 2: [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20], 3: [1, 2, 3, 4, 6, 8, 12]}
    rows = [np.eye(n_paints, dtype=np.int32)[0]]  # pure white
    for count, values in color_values.items():
        for combo in combinations(range(1, n_paints), count):
            for t in product(values, repeat=count):
                for wt in white_values:
                    if np.gcd.reduce(list(t) + [wt]) != 1:
                        continue
                    z = np.zeros(n_paints, np.int32)
                    z[list(combo)] = t
                    z[0] = wt
                    rows.append(z)
    parts = np.unique(np.array(rows), axis=0)
    lab = _km_mix(parts.astype(np.float64))
    rgb = lab2rgb(lab[None].astype(np.float32))[0].astype(np.float64)
    _RECIPES = (parts, rgb, lab)
    return _RECIPES


def _correction_direction(parts, target_lab):
    """Continuous fine-tuning of a recipe. Returns per paint +1 (take a little more),
    -1 (a little less) or 0. Reference is the main paint of the recipe (largest number of
    parts), which itself stays unchanged."""
    from scipy.optimize import minimize
    direction = np.zeros(len(BASE_PAINTS), np.int32)
    idx = np.nonzero(parts)[0]
    if len(idx) < 2:
        return direction
    base = parts[idx].astype(np.float64)
    main = int(np.argmax(base))

    def deviation(x):
        t = np.zeros(len(BASE_PAINTS))
        t[idx] = base * np.exp(x)
        return float(delta_e2000(_km_mix(t[None])[0], target_lab))

    start = deviation(np.zeros(len(idx)))
    n = len(idx)
    simplex = np.vstack([np.zeros(n), 0.4 * np.eye(n)])  # initial steps of about ±50 % amount
    res = minimize(deviation, np.zeros(n), method="Nelder-Mead",
                   options={"xatol": 0.01, "fatol": 0.02, "maxiter": 400, "initial_simplex": simplex})
    if start - res.fun < 1.0:  # fine-tuning hardly helps
        return direction
    x = res.x - res.x[main]
    for j, i in enumerate(idx):
        if x[j] > np.log(1.15):
            direction[i] = 1
        elif x[j] < -np.log(1.15):
            direction[i] = -1
    return direction


def mixing_recipes(palette_lab):
    """For every palette color the best simple recipe as dict:
    parts (per paint), rgb (simulated mixture), dE (ΔE2000 to the target color),
    direction (per paint +1/-1/0: take a little more/less if the recipe is not exact).
    Fewer paints and smaller numbers are preferred as long as the color is hardly
    matched worse."""
    parts, rgb, lab = _recipes()
    n_used = (parts > 0).sum(1)
    total = parts.sum(1)
    result = []
    for target in np.asarray(palette_lab, np.float64):
        dE = delta_e2000(lab, target[None, :])
        score = dE + 0.6 * (n_used - 1) + 0.002 * total
        i = int(np.argmin(score))
        direction = _correction_direction(parts[i], target) if dE[i] >= 2.0 else np.zeros(len(BASE_PAINTS), np.int32)
        result.append({"parts": parts[i], "rgb": rgb[i], "dE": float(dE[i]), "direction": direction})
    return result


# --------------------------------------------------------------------------
# Sort palette
# --------------------------------------------------------------------------
def sort_palette(lab_centers):
    """Grays first (light → dark), then grouped by hue, light → dark within each group."""
    L, a, b = lab_centers[:, 0], lab_centers[:, 1], lab_centers[:, 2]
    chroma = np.hypot(a, b)
    hue = (np.degrees(np.arctan2(b, a)) + 360 - 20) % 360  # red starts at ~20°
    group = np.where(chroma < 10, -1, (hue // 30).astype(int))
    return np.lexsort((-L, group))


# --------------------------------------------------------------------------
# Number placement
# --------------------------------------------------------------------------
def font_size_pt(radius_mm, digits, min_pt, max_pt):
    width = 0.64 * digits
    height = 0.73
    em_mm = 2 * 0.85 * radius_mm / np.hypot(width, height)
    return float(np.clip(em_mm * PT_PER_MM, min_pt, max_pt))


def _label_radius_px(fs_pt, digits, ppm):
    em_mm = fs_pt / PT_PER_MM
    return 0.5 * np.hypot(0.64 * digits * em_mm, 0.73 * em_mm) * ppm


def place_numbers(L, ppm, min_pt, max_pt, leader_pt=4.5, spacing_mm=45.0, max_per_region=6):
    """List of (x, y, color index, font size pt, anchor) in pixel coordinates.
    anchor is None if the number sits inside its region, otherwise the point (x, y) in the
    (too small) region that a leader line from the number points to."""
    k = int(L.max()) + 1
    H, W = L.shape
    reg, n, color_of = connected_regions(L, k)
    dist = inner_distance(L)
    spacing_px = spacing_mm * ppm
    occupied = np.zeros(L.shape, np.uint8)
    pos, too_small = [], []

    def occupy(x, y, r):
        cv2.circle(occupied, (int(round(x)), int(round(y))), int(np.ceil(r)), 1, -1)

    for rid, sl in enumerate(ndi.find_objects(reg), start=1):
        if sl is None:
            continue
        mask = reg[sl] == rid
        d = np.where(mask, dist[sl], -1.0).astype(np.float32)
        color = int(color_of[rid - 1])
        digits = len(str(color + 1))
        area_mm2 = mask.sum() / ppm ** 2
        count = 1 if area_mm2 < spacing_mm ** 2 else max_per_region
        yy, xx = np.mgrid[sl[0], sl[1]]
        for i in range(count):
            j = int(d.argmax())
            r = float(d.flat[j])
            y, x = np.unravel_index(j, d.shape)
            gx, gy = x + sl[1].start + 0.5, y + sl[0].start + 0.5
            fs_raw = font_size_pt((r + 0.5) / ppm, digits, 0, 99)
            if r < 0 or (i > 0 and fs_raw < max(min_pt, 5)):
                break
            if fs_raw < min_pt:  # number does not fit -> later with a leader line
                too_small.append((gx, gy, color))
                break
            fs = min(fs_raw, max_pt)
            pos.append((gx, gy, color, fs, None))
            occupy(gx, gy, _label_radius_px(fs, digits, ppm))
            # block the surroundings so further numbers keep their distance
            d[(xx - xx[y, x]) ** 2 + (yy - yy[y, x]) ** 2 < spacing_px ** 2] = -1

    # numbers for very small regions go next to them: preferably into free region
    # interiors, close to the detail, without covering other numbers
    angles = np.radians(np.arange(0, 360, 22.5))
    for ax_, ay_, color in too_small:
        digits = len(str(color + 1))
        rl = _label_radius_px(leader_pt, digits, ppm)
        best = None
        for d_mm in (2.5, 3.5, 5.0, 7.0, 9.0):
            for w in angles:
                cx, cy = ax_ + np.cos(w) * d_mm * ppm, ay_ + np.sin(w) * d_mm * ppm
                if not (rl < cx < W - rl and rl < cy < H - rl):
                    continue
                y0, y1 = int(cy - rl), int(cy + rl) + 1
                x0, x1 = int(cx - rl), int(cx + rl) + 1
                if occupied[y0:y1, x0:x1].any():
                    continue
                free = min(float(dist[int(cy), int(cx)]) / rl, 1.5)
                score = free - 0.12 * d_mm
                if best is None or score > best[0]:
                    best = (score, cx, cy)
        if best is None:  # as a last resort, tiny inside the region
            pos.append((ax_, ay_, color, min_pt * 0.75, None))
            continue
        _, cx, cy = best
        pos.append((cx, cy, color, leader_pt, (ax_, ay_)))
        occupy(cx, cy, rl)
    return pos, n


# --------------------------------------------------------------------------
# Outlines (vector)
# --------------------------------------------------------------------------
def contour_fields(L, k, sigma):
    """Yields per color (crop coordinates, field g). The zero line of g is the smoothed
    border of the color. Because g_a = f_a - max_{b≠a} f_b, the border lines of two
    neighboring regions coincide exactly (no double lines)."""
    top1 = np.zeros(L.shape, np.float32)
    top2 = np.zeros(L.shape, np.float32)
    idx1 = np.full(L.shape, -1, np.int32)
    margin = int(np.ceil(4 * sigma)) + 2
    H, W = L.shape
    boxes = {}
    for a in range(k):
        m = L == a
        if not m.any():
            continue
        ys, xs = np.nonzero(m.any(1))[0], np.nonzero(m.any(0))[0]
        y0, y1 = max(0, ys[0] - margin), min(H, ys[-1] + 1 + margin)
        x0, x1 = max(0, xs[0] - margin), min(W, xs[-1] + 1 + margin)
        boxes[a] = (y0, y1, x0, x1)
        f = cv2.GaussianBlur(m[y0:y1, x0:x1].astype(np.float32), (0, 0), sigma)
        t1, t2, i1 = top1[y0:y1, x0:x1], top2[y0:y1, x0:x1], idx1[y0:y1, x0:x1]
        higher = f > t1
        t2[...] = np.where(higher, t1, np.maximum(t2, f))
        i1[...] = np.where(higher, a, i1)
        t1[...] = np.where(higher, f, t1)
    for a, (y0, y1, x0, x1) in boxes.items():
        f = cv2.GaussianBlur((L[y0:y1, x0:x1] == a).astype(np.float32), (0, 0), sigma)
        others = np.where(idx1[y0:y1, x0:x1] == a, top2[y0:y1, x0:x1], top1[y0:y1, x0:x1])
        X = np.arange(x0, x1) + 0.5
        Y = np.arange(y0, y1) + 0.5
        yield a, X, Y, f - others


# --------------------------------------------------------------------------
# Pages
# --------------------------------------------------------------------------
HEADER_NAMES = {"W": "Titanium\nWhite", "U": "Ultramarine\nBlue", "Y": "Primary\nYellow",
                "P": "Phthalo-\ncyanine Blue", "M": "Quinacridone\nMagenta", "R": "Pyrrole\nRed",
                "K": "Mars\nBlack"}
TRACE_LIMIT = 0.75  # scaled amounts below this are shown as "+" (trace)
MAX_PARTS = 60      # recipes are scaled to at most this many parts of the main paint


def _mm_axes(fig, paper):
    """Axes covering the whole page in mm, origin at the top left."""
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, paper.pw)
    ax.set_ylim(paper.ph, 0)
    ax.axis("off")
    return ax


def _contrast_color(rgb):
    return "black" if 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2] > 0.5 else "white"


def recipe_display(parts):
    """Recipe for the table: scaled to handy numbers (main paint <= MAX_PARTS).
    Returns per paint "" (not needed), "+" (trace, less than 1 part) or the number of
    parts. The scaling is chosen so that rounding distorts the ratios as little as
    possible."""
    t = np.asarray(parts, np.float64)
    if t.max() <= MAX_PARTS:
        return ["" if v == 0 else str(int(v)) for v in t]
    best = None
    for c in range(10, MAX_PARTS + 1):
        sk = t * c / t.max()
        full = sk >= TRACE_LIMIT
        rounded = np.maximum(np.round(sk[full]), 1)
        error = float(np.max(np.abs(rounded - sk[full]) / sk[full]))
        # little rounding error, as few traces as possible, numbers as small as possible
        score = error + 0.25 * int((t > 0).sum() - full.sum()) + 0.002 * c
        if best is None or score < best[0] - 1e-9:
            best = (score, sk)
    sk = best[1]
    return ["" if v == 0 else ("+" if v < TRACE_LIMIT else str(int(max(1, round(v))))) for v in sk]


def palette_pages(paper, palette_rgb, recipes, title):
    """Color palette as a table: rows = template colors, columns = base paints
    (Liquitex Basics), cells = parts by volume. "+" alone = trace, "4+"/"4−" = a little
    more/less."""
    pw, ph, r = paper.pw, paper.ph, paper.margin
    k = len(palette_rgb)
    title_h, head_h = 29.0, 11.0
    avail = ph - r - title_h - head_h - r - paper.footer_h
    row_min, row_max = 5.6, 9.0
    per_page = max(1, int(avail // row_min))
    n_pages = int(np.ceil(k / per_page))
    per_page = int(np.ceil(k / n_pages))
    rh = min(row_max, avail / per_page)
    tw = pw - 2 * r
    w_nr, w_mix = 0.13 * tw, 0.07 * tw
    w_col = (tw - w_nr - w_mix) / len(BASE_PAINTS)
    fs = float(np.clip(rh * 0.40 * PT_PER_MM, 5, 10))
    fs_head = float(np.clip(w_col * 0.155 * PT_PER_MM, 4.5, 7.5))
    pure_rgb = lab2rgb(_km_mix(np.eye(len(BASE_PAINTS)))[None].astype(np.float32))[0]
    x_col0 = r + w_nr + w_mix
    names = [p[0] for p in BASE_PAINTS]
    paint_list = ", ".join(names[:4]) + ",\n" + ", ".join(names[4:])

    figs = []
    for s in range(n_pages):
        fig = paper.figure()
        ax = _mm_axes(fig, paper)
        suffix = f"  ({s + 1}/{n_pages})" if n_pages > 1 else ""
        ax.text(r, r, "Color palette & mixing recipes" + suffix, fontsize=14, weight="bold", va="top")
        ax.text(r, r + 7, title, fontsize=7, color="#666666", va="top")
        ax.text(r, r + 11, f"Liquitex Basics acrylics: {paint_list} – "
                "these seven paints are enough to mix practically any color.",
                fontsize=6.8, color="#444444", va="top", linespacing=1.3)
        ax.text(r, r + 18, "Numbers = parts by volume · 4+ / 4− = a little more / less than 4 parts · "
                "+ alone = just a trace (less than 1 part)", fontsize=6.8, color="#444444", va="top")
        ax.text(r, r + 21.5, "Very light tones: start with the white, then add the trace colors with the tip "
                "of the brush until the tone matches.", fontsize=6.8, color="#444444", va="top")
        y0 = r + title_h
        # table header
        ax.text(r + w_nr / 2, y0 + head_h * 0.6, "No.", fontsize=fs_head, ha="center", va="center", weight="bold")
        ax.text(r + w_nr + w_mix / 2, y0 + head_h * 0.6, "Mix", fontsize=fs_head * 0.85, ha="center",
                va="center", color="#555555")
        for j, paint in enumerate(BASE_PAINTS):
            cx = x_col0 + (j + 0.5) * w_col
            ax.add_patch(Circle((cx, y0 + 2.0), 1.5, facecolor=pure_rgb[j], edgecolor="#555555", linewidth=0.3))
            ax.text(cx, y0 + 4.2, HEADER_NAMES[paint[1]], fontsize=fs_head, ha="center", va="top",
                    linespacing=0.95)
        y_tab = y0 + head_h
        rows = list(range(s * per_page, min(k, (s + 1) * per_page)))
        y_end = y_tab + len(rows) * rh
        for ri, i in enumerate(rows):
            yt = y_tab + ri * rh
            ym = yt + rh / 2
            if ri % 2 == 1:
                ax.add_patch(Rectangle((r, yt), tw, rh, facecolor="#f0f0f0", edgecolor="none", zorder=0))
            sh = rh * 0.76
            color = palette_rgb[i]
            ax.add_patch(Rectangle((r + 0.6, ym - sh / 2), w_nr - 1.2, sh, facecolor=color,
                                   edgecolor="#555555", linewidth=0.4))
            ax.text(r + w_nr / 2, ym, str(i + 1), fontsize=fs, weight="bold", ha="center", va="center",
                    color=_contrast_color(color))
            rec = recipes[i]
            ax.add_patch(Rectangle((r + w_nr + 0.6, ym - sh / 2), w_mix - 1.2, sh,
                                   facecolor=np.clip(rec["rgb"], 0, 1), edgecolor="#555555", linewidth=0.4))
            for j, entry in enumerate(recipe_display(rec["parts"])):
                if not entry:
                    continue
                sign = "" if entry == "+" else {1: "+", -1: "−"}.get(int(rec["direction"][j]), "")
                ax.text(x_col0 + (j + 0.5) * w_col, ym, entry + sign, fontsize=fs, ha="center", va="center",
                        color="#1a1a1a")
        ax.plot([r, pw - r], [y_tab, y_tab], color="#444444", linewidth=0.6)
        ax.plot([r, pw - r], [y_end, y_end], color="#444444", linewidth=0.6)
        for j in range(len(BASE_PAINTS) + 1):
            x = x_col0 + j * w_col
            ax.plot([x, x], [y0, y_end], color="#cccccc", linewidth=0.3)
        paper.footer(fig, "No. = template color · Mix = simulated result of the recipe · "
                          "guide values – test-mix a small amount first")
        figs.append(fig)
    return figs


def _outline_paths(res, ax_example=None):
    """All border lines as polylines (pixel coordinates). Optionally also fills the
    regions of the example picture (smooth vector areas)."""
    import contourpy
    paths = []
    for a, X, Y, g in contour_fields(res.L, len(res.palette_rgb), max(1.0, 0.25 * res.ppm)):
        if g.max() <= 0:
            continue
        if ax_example is not None:
            ax_example.contourf(X, Y, g, levels=[0.0, float(g.max()) + 1.0], colors=[res.palette_rgb[a]],
                                antialiased=False)
        for seg in contourpy.contour_generator(X, Y, g).lines(0.0):
            if len(seg) >= 2:
                paths.append(seg)
    bounds = np.array([[s[:, 0].min(), s[:, 0].max(), s[:, 1].min(), s[:, 1].max()] for s in paths]) \
        if paths else np.zeros((0, 4))
    return paths, bounds


def _draw_template(ax, res, paths, bounds, window, scale=1.0):
    """Draws the window (x0, x1, y0, y1) in template pixels into ax.
    scale < 1 shrinks text and lines (for the reduced overview)."""
    from matplotlib.collections import LineCollection
    x0, x1, y0, y1 = window
    ax.set_xlim(x0, x1)
    ax.set_ylim(y1, y0)
    lw = 0.35 * max(scale, 0.4)
    sel = (bounds[:, 1] >= x0) & (bounds[:, 0] <= x1) & (bounds[:, 3] >= y0) & (bounds[:, 2] <= y1)
    ax.add_collection(LineCollection([paths[i] for i in np.nonzero(sel)[0]], colors=LINE_COLOR,
                                     linewidths=lw, capstyle="round", joinstyle="round"))
    ax.add_patch(Rectangle((0, 0), res.W, res.H, fill=False, edgecolor=LINE_COLOR, linewidth=lw))
    margin = 6 * res.ppm  # include numbers just outside (they are clipped at the axes)
    for x, y, color, fs, anchor in res.numbers:
        if not (x0 - margin <= x <= x1 + margin and y0 - margin <= y <= y1 + margin):
            continue
        if anchor is not None:
            ax_, ay_ = anchor
            rl = _label_radius_px(fs, len(str(color + 1)), res.ppm)
            length = max(np.hypot(x - ax_, y - ay_), 1e-6)
            ex, ey = x + (ax_ - x) / length * rl, y + (ay_ - y) / length * rl
            ax.plot([ex, ax_], [ey, ay_], color=NUMBER_COLOR, linewidth=0.25 * max(scale, 0.4),
                    solid_capstyle="round")
            ax.plot([ax_], [ay_], marker="o", markersize=0.9 * max(scale, 0.4), markeredgewidth=0,
                    color=NUMBER_COLOR)
        ax.text(x, y, str(color + 1), fontsize=fs * scale, color=NUMBER_COLOR, ha="center", va="center",
                clip_on=True)


def _full_page(res, paper):
    """Position (x, y, w, h in mm) and scale to show the whole motif on one A4 page."""
    ms = res.motif
    aw, ah = paper.pw - 2 * paper.printer_margin, paper.ph - 2 * paper.printer_margin - HEADER_MM
    s = min(1.0, aw / ms.dw, ah / ms.dh)
    w, h = ms.dw * s, ms.dh * s
    return paper.printer_margin + (aw - w) / 2, paper.printer_margin + HEADER_MM + (ah - h) / 2, w, h, s


def _page_header(fig, paper, text, plan=None, tile=None):
    fig.text(paper.printer_margin / paper.pw, 1 - (paper.printer_margin + 0.5) / paper.ph, text,
             fontsize=6.5, color="#444444", va="top", linespacing=1.25)
    if plan is None or tile is None or len(plan.tiles) == 1:
        return
    # mini overview of the parts on the right of the header, current part highlighted
    cell = min(4.0, 6.0 / plan.ny)
    ax = paper.axes_mm(fig, paper.pw - paper.printer_margin - plan.nx * cell, paper.printer_margin + 0.5,
                       plan.nx * cell, plan.ny * cell)
    ax.set_xlim(0, plan.nx)
    ax.set_ylim(plan.ny, 0)
    for t in plan.tiles:
        current = t is tile
        ax.add_patch(Rectangle((t.c, t.r), 1, 1, facecolor="#555555" if current else "white",
                               edgecolor="#555555", linewidth=0.4))
        ax.text(t.c + 0.5, t.r + 0.5, str(t.nr), fontsize=4, ha="center", va="center",
                color="white" if current else "#555555")


def build_pages(res, preview=False):
    """All pages (always A4) as a list of (name, figure):
    - template at actual size, split into several parts for large formats (with glue
      strips; the printer margin is left blank). With preview=True a reduced overview
      on a single page instead.
    - color palette (1..n pages)
    - example picture (painted, without outlines, fitted onto one page)"""
    ms, plan, ppm = res.motif, res.plan, res.ppm
    portrait = Paper(res.settings.printer_margin)
    k = len(res.palette_rgb)
    title = f"{res.name} · {k} colors · motif {ms.format} ({ms.dw:.0f}×{ms.dh:.0f} mm) · {res.n_regions} regions"
    n_parts = len(plan.tiles)

    # example picture (also collects the outline paths)
    fig_ex = portrait.figure()
    x, y, w, h, s_ex = _full_page(res, portrait)
    ax_ex = portrait.axes_mm(fig_ex, x, y, w, h)
    ax_ex.set_xlim(0, res.W)
    ax_ex.set_ylim(res.H, 0)
    ax_ex.imshow(res.palette_rgb[res.L], extent=(0, res.W, res.H, 0), interpolation="nearest")
    paths, bounds = _outline_paths(res, ax_ex)
    if n_parts > 1:  # show how the template is split
        for t in plan.tiles:
            ax_ex.add_patch(Rectangle((t.x0 * ppm, t.y0 * ppm), (t.x1 - t.x0) * ppm, (t.y1 - t.y0) * ppm,
                                      fill=False, edgecolor="#333333", linewidth=0.4, linestyle=(0, (3, 2))))
            ax_ex.text((t.x0 + 4) * ppm, (t.y0 + 4) * ppm, str(t.nr), fontsize=7, color="#333333",
                       ha="left", va="top", bbox=dict(boxstyle="round,pad=0.2", facecolor="white",
                                                      edgecolor="none", alpha=0.8))
    scale_info = "" if s_ex >= 0.999 else f" · scaled to {s_ex * 100:.0f} %"
    _page_header(fig_ex, portrait, f"Example picture{scale_info}" +
                 (f" · dashed: how the template is split across {n_parts} pages" if n_parts > 1 else "") +
                 f"\n{title}")

    templates = []
    if preview or n_parts == 1:
        paper = Paper(res.settings.printer_margin, landscape=plan.landscape if n_parts == 1 else False)
        fig = paper.figure()
        x, y, w, h, s = _full_page(res, paper)
        ax = paper.axes_mm(fig, x, y, w, h)
        _draw_template(ax, res, paths, bounds, (0, res.W, 0, res.H), scale=s)
        info = "Paint by numbers – template at actual size" if s >= 0.999 else \
            f"Template (overview, {s * 100:.0f} %) – printed on {n_parts} A4 pages"
        _page_header(fig, paper, f"{info}\n{title}")
        templates.append(("Template", fig))
    else:
        paper = Paper(res.settings.printer_margin, landscape=plan.landscape)
        ov = plan.overlap
        for t in plan.tiles:
            fig = paper.figure()
            w, h = t.x1 - t.x0, t.y1 - t.y0
            # centered on the sheet, so a printer with larger margins cuts evenly on all sides
            area_h = paper.ph - 2 * paper.printer_margin - HEADER_MM
            ax = paper.axes_mm(fig, (paper.pw - w) / 2, paper.printer_margin + HEADER_MM + (area_h - h) / 2, w, h)
            _draw_template(ax, res, paths, bounds, (t.x0 * ppm, t.x1 * ppm, t.y0 * ppm, t.y1 * ppm))
            # overlap strips: the same area is printed on both neighboring parts (gray);
            # the dashed line marks where the neighbor's edge ends
            X0, X1, Y0, Y1 = t.x0 * ppm, t.x1 * ppm, t.y0 * ppm, t.y1 * ppm
            o = ov * ppm
            strips, lines, neighbors = [], [], []
            if t.c > 0:
                strips.append((X0, Y0, o, Y1 - Y0))
                lines.append(([X0 + o, X0 + o], [Y0, Y1]))
                neighbors.append(f"left: part {t.nr - 1}")
            if t.c < plan.nx - 1:
                strips.append((X1 - o, Y0, o, Y1 - Y0))
                lines.append(([X1 - o, X1 - o], [Y0, Y1]))
                neighbors.append(f"right: part {t.nr + 1}")
            if t.r > 0:
                strips.append((X0, Y0, X1 - X0, o))
                lines.append(([X0, X1], [Y0 + o, Y0 + o]))
                neighbors.append(f"above: part {t.nr - plan.nx}")
            if t.r < plan.ny - 1:
                strips.append((X0, Y1 - o, X1 - X0, o))
                lines.append(([X0, X1], [Y1 - o, Y1 - o]))
                neighbors.append(f"below: part {t.nr + plan.nx}")
            for x_, y_, w_, h_ in strips:
                ax.add_patch(Rectangle((x_, y_), w_, h_, facecolor="#000000", alpha=0.07, edgecolor="none"))
            for xs, ys in lines:
                ax.plot(xs, ys, color="#555555", linewidth=0.5, linestyle=(0, (4, 3)))
            # frame around every part
            ax.add_patch(Rectangle((X0, Y0), X1 - X0, Y1 - Y0, fill=False, edgecolor="#333333",
                                   linewidth=0.8, clip_on=False))
            text = (f"Template – part {t.nr} of {n_parts} (row {t.r + 1}, column {t.c + 1}) · "
                    f"{' · '.join(neighbors)}\nLay the gray strips of neighboring parts on top of each other "
                    f"so the lines match, then glue.")
            _page_header(fig, paper, text, plan, t)
            templates.append((f"Template {t.nr}/{n_parts}", fig))

    palettes = palette_pages(portrait, res.palette_rgb, res.recipes, title)
    names = ["Palette"] if len(palettes) == 1 else [f"Palette {i + 1}/{len(palettes)}" for i in range(len(palettes))]
    return templates + list(zip(names, palettes)) + [("Example", fig_ex)]


def write_pdf(res, target):
    os.makedirs(os.path.dirname(os.path.abspath(target)), exist_ok=True)
    with PdfPages(target) as pdf:
        for _, fig in build_pages(res):
            pdf.savefig(fig)
        pdf.infodict()["Title"] = f"Paint by numbers – {res.name}"


# --------------------------------------------------------------------------
# Processing
# --------------------------------------------------------------------------
@dataclass
class Settings:
    format: str = "A4"                # DIN format of the painting ...
    size: str = ""                    # ... or a custom final size, e.g. "40x50cm" / "16x20in"
    colors: int = 20
    orientation: str = "auto"         # "auto", "portrait" or "landscape"
    focus: float = 1.5
    min_color_distance: float = 5.0
    detail_contrast: float = 12.0
    min_area: float = 5.0             # mm²
    min_width: float = 1.6            # mm
    printer_margin: float = 5.0       # mm
    crop: bool = True                 # crop the image so the motif fills the format exactly


class Cancelled(Exception):
    pass


def process(rgb_original, st, name="image", message=log, cancel=None, progress=None):
    """Computes the complete template. rgb_original: float array (H, W, 3) in [0, 1].
    cancel: optional function; if it returns True, processing stops with Cancelled
    (used by the GUI when the settings change during a computation).
    progress: optional function(fraction 0..1, text) for a progress display."""
    def check(fraction=None, text=""):
        if cancel is not None and cancel():
            raise Cancelled()
        if progress is not None and fraction is not None:
            progress(fraction, text)

    t_start = time.time()
    h0, w0 = rgb_original.shape[:2]
    crop_box = (0, 0, w0, h0)
    fw, fh, label = final_format(st, w0, h0)
    if st.crop:
        small_scale = min(1.0, 600.0 / max(h0, w0))
        small = cv2.resize(rgb_original, (max(1, round(w0 * small_scale)), max(1, round(h0 * small_scale))),
                           interpolation=cv2.INTER_AREA)
        sx0, sy0, sx1, sy1 = focus_crop(small, fw / fh)
        crop_box = (round(sx0 / small_scale), round(sy0 / small_scale),
                    min(w0, round(sx1 / small_scale)), min(h0, round(sy1 / small_scale)))
        x0, y0, x1, y1 = crop_box
        rgb_original = rgb_original[y0:y1, x0:x1]
    h0, w0 = rgb_original.shape[:2]
    ms = MotifSize(label, fw, fh, w0, h0)
    plan = tile_plan(ms.dw, ms.dh, st.printer_margin)
    k = int(st.colors)
    check(0.02, "Preparing image")

    # working resolution: about 4 px/mm, limited for speed/quality
    long_mm = max(ms.dw, ms.dh)
    long_px = int(np.clip(long_mm * 4.0, 900, 3000))
    ppm = long_px / long_mm
    W, H = max(2, round(ms.dw * ppm)), max(2, round(ms.dh * ppm))
    interp = cv2.INTER_AREA if W < w0 else cv2.INTER_CUBIC
    rgb = np.clip(cv2.resize(rgb_original, (W, H), interpolation=interp), 0, 1)
    message(f"Image {w0}x{h0} px -> working resolution {W}x{H} px ({ppm:.2f} px/mm), "
            f"motif {label} {'landscape' if ms.landscape else 'portrait'} = {ms.dw:.0f}x{ms.dh:.0f} mm, "
            f"template on {len(plan.tiles)} A4 page(s)")

    # focus
    sal = focus_map(rgb)
    t = focus_blend(sal, st.focus)
    check(0.10, "Edge-preserving smoothing")

    # pre-smoothing + color reduction
    smooth = presmooth(rgb, t, ppm)
    lab = rgb2lab(smooth).reshape(-1, 3)
    rng = np.random.default_rng(42)
    sample = rng.choice(len(lab), min(len(lab), 80_000), replace=False)
    weights = 1.0 + st.focus * sal.reshape(-1)[sample]
    min_area_px = st.min_area * ppm ** 2
    min_radius_px = 0.5 * st.min_width * ppm
    detail_min_px = DETAIL_MIN_MM2 * ppm ** 2
    stats = {}

    def clean_up(L0, centers):
        n = len(centers)
        dE = delta_e2000(centers[:, None, :].astype(np.float64), centers[None, :, :].astype(np.float64))
        # protect high-contrast tiny details (mouth, nostril, ...) from smoothing/minimum size
        protect = protect_details(L0, dE, sal, min_area_px, min_radius_px, detail_min_px,
                                  0.5 * DETAIL_MIN_WIDTH_MM * ppm, st.detail_contrast)
        if protect.any():
            # widen details by 1 px: otherwise too fine to paint and for the outline
            rim = cv2.dilate(protect.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool) & ~protect
            _, (iy, ix) = ndi.distance_transform_edt(~protect, return_indices=True)
            L0 = L0.copy()
            L0[rim] = L0[iy[rim], ix[rim]]
            protect = protect | rim
        check()
        # smooth edges + dissolve small regions (two passes, coarse → fine)
        L = smooth_edges(L0, n, 0.45 * ppm, 0.8 * ppm, t, protect)
        L = remove_small_regions(L, n, sal, min_area_px, min_radius_px, st.focus, protect)
        check()
        L = smooth_edges(L, n, 0.25 * ppm, 0.45 * ppm, t, protect)
        L = remove_small_regions(L, n, sal, min_area_px, min_radius_px, st.focus, protect)
        # very light final smoothing (also smooths the staircase edges of protected details
        # without removing lines from about 3 px width)
        L = smooth_edges(L, n, 0.12 * ppm, 0.12 * ppm, t)
        check()
        # separate same-colored sections again that were separate in the original
        L, separated = restore_separations(L, L0, dE, min_area_px, st.detail_contrast)
        stats["details"] = int(protect.sum() / ppm ** 2)
        stats["separated"] = separated
        return L

    # 1) determine many candidate colors (focus-weighted)
    k_cand = 100  # fixed, so that X does not depend on the requested number
    check(0.22, "Finding colors")
    candidates = weighted_kmeans(lab[sample], weights, k_cand, attempts=2)
    L_cand, _ = nearest_center(lab, candidates)
    L_cand = L_cand.reshape(H, W)
    cand_stats = color_stats(L_cand, k_cand, sal, st.focus)
    check(0.35, "Merging colors and smoothing regions")

    # 2) merge nuances (barely distinguishable ones first, then the most similar) and clean up.
    #    If colors disappear during clean-up (only present in too small regions), merge again
    #    with a slightly higher target – unless the image does not offer more colors.
    target = k
    for attempt in range(4):
        if attempt:
            check(min(0.75, 0.35 + 0.15 * attempt), "Refining regions")
        mapping, centers, reason = merge_palette(candidates, *cand_stats, target, st.min_color_distance, st.focus)
        L = clean_up(mapping[L_cand], centers)
        used = len(np.unique(L))
        if used >= k or reason == "distance":
            break
        target += k - used
    if used > k:
        mapping, centers, _ = merge_palette(centers, *color_stats(L, len(centers), sal, st.focus),
                                            k, st.min_color_distance, st.focus)
        L = mapping[L]
    message(f"Color reduction + smoothing done ({time.time() - t_start:.1f} s): "
            f"{stats['details']} mm² of details protected, {stats['separated']} separation(s) restored")

    # sort and renumber the palette
    used = np.unique(L)
    order = used[sort_palette(centers[used])]
    renumber = np.zeros(len(centers), np.int32)
    renumber[order] = np.arange(len(order))
    L = renumber[L]
    palette_lab = centers[order]
    palette_rgb = lab2rgb(palette_lab[None])[0]
    k_final = len(palette_rgb)
    note = ""
    if k_final < k:
        note = (f"At this size the image only has {k_final} distinguishable colors "
                f"(color distance >= {st.min_color_distance:g} ΔE2000, paintable region size).")
        message("Note: " + note)
    check(0.80, "Placing numbers")

    numbers, n_regions = place_numbers(L, ppm, min_pt=3.5, max_pt=9.0)
    n_leaders = sum(1 for z in numbers if z[4] is not None)
    message(f"{n_regions} regions, {len(numbers)} numbers, {n_leaders} of them with a leader line "
            f"({time.time() - t_start:.1f} s)")
    check(0.88, "Computing mixing recipes")
    recipes = mixing_recipes(palette_lab)

    return SimpleNamespace(name=name, settings=st, motif=ms, plan=plan, crop_box=crop_box,
                           W=W, H=H, ppm=ppm, L=L, saliency=sal,
                           palette_lab=palette_lab, palette_rgb=palette_rgb, numbers=numbers,
                           n_regions=n_regions, n_leaders=n_leaders, recipes=recipes,
                           note=note, duration=time.time() - t_start)


# --------------------------------------------------------------------------
# Command line
# --------------------------------------------------------------------------
def color_count(value):
    k = int(value)
    if not 2 <= k <= 50:
        raise argparse.ArgumentTypeError("The number of colors must be between 2 and 50.")
    return k


def main(argv=None):
    d = Settings()
    p = argparse.ArgumentParser(description="Creates a paint-by-numbers template (PDF) from an image. "
                                            "Graphical user interface: paint_by_numbers_gui.py")
    p.add_argument("image", help="input image (PNG, JPG, ...)")
    p.add_argument("-o", "--output", help="target PDF (default: output/<name>_<size>_<n>colors.pdf)")
    p.add_argument("-f", "--format", default=d.format, type=str.upper, choices=list(DIN_FORMATS),
                   help="size of the motif as DIN format; printing is always on A4, large formats are "
                        "split across several pages (default: A4)")
    p.add_argument("-s", "--size",
                   help="custom final size instead of a DIN format, e.g. 40x50cm, 16x20in or 300x400mm "
                        "(typical canvas sizes are often not DIN)")
    p.add_argument("-n", "--colors", default=d.colors, type=color_count,
                   help="number of colors, 2–50 (default: 20)")
    p.add_argument("--orientation", default=d.orientation, choices=["auto", "portrait", "landscape"],
                   help="orientation of the motif format (default: matches the image)")
    p.add_argument("--focus", default=d.focus, type=float,
                   help="how strongly the image focus is preferred when choosing colors. 0 = not at all, "
                        "1.5 = default, 3 = strong")
    p.add_argument("--min-color-distance", default=d.min_color_distance, type=float,
                   help="colors that differ by less than this (ΔE2000) are always merged. Determines the "
                        "maximum number of colors the image offers (default: 5)")
    p.add_argument("--detail-contrast", default=d.detail_contrast, type=float,
                   help="small/narrow details (e.g. mouth, nostril) are kept if their contrast to the "
                        "surroundings is at least this high (ΔE2000). Lower = more details. Also applies "
                        "to separations between same-colored regions (default: 12)")
    p.add_argument("--min-area", default=d.min_area, type=float,
                   help="minimum area of a paint region in mm² (default: 5)")
    p.add_argument("--min-width", default=d.min_width, type=float,
                   help="minimum width of a paint region in mm (default: 1.6)")
    p.add_argument("--printer-margin", default=d.printer_margin, type=float,
                   help="border in mm that the printer cannot print on; left blank (default: 5)")
    p.add_argument("--no-crop", action="store_true",
                   help="keep the whole image: the motif is fitted into the format instead of filling it "
                        "(by default the image is cropped to the format, centered on the image focus)")
    p.add_argument("--debug", action="store_true", help="additionally save the focus map and a preview as PNG")
    args = p.parse_args(argv)

    if args.focus < 0:
        p.error("--focus must not be negative")
    if args.size:
        try:
            parse_size(args.size)
        except ValueError as ex:
            p.error(str(ex))
    if not os.path.isfile(args.image):
        p.error(f"image file not found: {args.image}")

    st = Settings(format=args.format, size=args.size or "", colors=args.colors, orientation=args.orientation, focus=args.focus,
                  min_color_distance=args.min_color_distance, detail_contrast=args.detail_contrast,
                  min_area=args.min_area, min_width=args.min_width, printer_margin=args.printer_margin,
                  crop=not args.no_crop)
    t_start = time.time()
    res = process(load_image(args.image), st, name=os.path.basename(args.image))

    if args.output:
        target = args.output
    else:
        stem = os.path.splitext(os.path.basename(args.image))[0]
        target = os.path.join("output", f"{stem}_{file_label(res.motif.format)}_{len(res.palette_rgb)}colors.pdf")
    write_pdf(res, target)

    if args.debug:
        base = os.path.splitext(target)[0]
        Image.fromarray((matplotlib.cm.inferno(res.saliency)[..., :3] * 255).astype(np.uint8)).save(base + "_focus.png")
        Image.fromarray((res.palette_rgb[res.L] * 255).astype(np.uint8)).save(base + "_preview.png")

    log(f"Done: {target} ({time.time() - t_start:.1f} s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
