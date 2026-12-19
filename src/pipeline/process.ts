// The complete pipeline: picture in, template (label map, palette, numbers, outlines, recipes) out.

import type { RGBImage, Result, Settings } from "./types";
import { deltaEMatrix, imageToLab, labToRgb, rgbToLab } from "./color";
import { cleanInk, closeGaps, followLineColor, lineArtRegions, mergeRegions, smoothRegions } from "./coloring";
import { colorOutlines, maskContours } from "./contours";
import { detectOutlines, dilate, innerStrokes, substituteOutlines, type OutlineDetection } from "./outlines";
import { edt } from "./edt";
import { focusMap } from "./focus";
import { bilateral, median3, resize } from "./image";
import { nearestCenter, rng, weightedKmeans } from "./kmeans";
import { boxAround, cropSize, finalFormat, motifSize, tilePlan } from "./layout";
import { mixingRecipes } from "./mixing";
import { placeNumbers } from "./numbers";
import { absorbNarrowObjects, detectObjects, mergeFragments, type Objects } from "./objects";
import { colorStats, mergePalette, sortPalette } from "./palette";
import { addColors, countPieces, keyAreas, missingKeyColors, type KeyArea } from "./shapes";
import {
  connectedRegions, DETAIL_AREA_FRACTION, DETAIL_MIN_MM2, innerDistance, DETAIL_MIN_WIDTH_MM, protectDetails, removeSmallRegions, removeThinParts, restoreSeparations,
  smoothEdges,
} from "./regions";

export type Progress = (fraction: number, text: string) => void;

/** Smallest regular region in mm² per (minimum width in mm)². */
const AREA_PER_WIDTH2 = { numbers: 1, coloring: 0.8 };
/** Objects in focus are told apart from this color difference (Lab) on. */
const OBJECT_FOCUS_THRESHOLD = 8;
/** Shape matching: areas from this focus value on are checked; a template area matches the original
 *  one if it covers this share of it (recall) and lies mostly inside it (precision). */
const KEY_FOCUS = 0.45, SHAPE_RECALL = 0.85, SHAPE_PRECISION = 0.5;

/** Light spots enclosed by ink, smaller than `maxArea` and at least 2 × `minRadius` wide (no
 *  hairline gaps): mask with color index + 1 per pixel (0 = no hole) and the colors that occur.
 *  The color of a spot is its most frequent color. */
function inkHoles(ink: Uint8Array, L: Int32Array, w: number, h: number, maxArea: number,
  minRadius: number): { mask: Int32Array; colors: number[] } {
  const R = connectedRegions(Int32Array.from(ink), w, h);
  const radius = new Float32Array(R.n + 1);
  const dist = innerDistance(R.reg, w, h);
  for (let p = 0; p < R.reg.length; p++) if (dist[p] > radius[R.reg[p]]) radius[R.reg[p]] = dist[p];
  const atBorder = new Uint8Array(R.n + 1);
  for (let x = 0; x < w; x++) { atBorder[R.reg[x]] = 1; atBorder[R.reg[(h - 1) * w + x]] = 1; }
  for (let y = 0; y < h; y++) { atBorder[R.reg[y * w]] = 1; atBorder[R.reg[y * w + w - 1]] = 1; }
  const isHole = (r: number) => R.colorOf[r] === 0 && !atBorder[r] && R.area[r] <= maxArea && radius[r] >= minRadius;
  const votes = new Map<number, Map<number, number>>();
  for (let p = 0; p < L.length; p++) {
    const r = R.reg[p];
    if (!isHole(r)) continue;
    let m = votes.get(r);
    if (!m) { m = new Map(); votes.set(r, m); }
    m.set(L[p], (m.get(L[p]) ?? 0) + 1);
  }
  const colorOf = new Map<number, number>();
  for (const [r, m] of votes) colorOf.set(r, [...m.entries()].sort((a, b) => b[1] - a[1])[0][0]);
  const mask = Int32Array.from(R.reg, (r) => (colorOf.has(r) ? colorOf.get(r)! + 1 : 0));
  return { mask, colors: [...new Set(colorOf.values())] };
}

/** Crop box (x0, y0, x1, y1) with the given aspect ratio, centered on the image focus as far
 *  as possible – so the motif fills the format like a canvas. */
function focusCrop(rgb: Float32Array, w: number, h: number, aspect: number): [number, number, number, number] {
  const [cw, ch] = cropSize(w, h, aspect);
  if (cw === w && ch === h) return [0, 0, w, h];
  const sal = focusMap(rgb, w, h);
  let sx = 0, sy = 0, s = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = sal[y * w + x] ** 2 + 1e-6;
    sx += v * x; sy += v * y; s += v;
  }
  return boxAround(w, h, cw, ch, sx / s, sy / s);
}

function cropImage(img: RGBImage, box: [number, number, number, number]): RGBImage {
  const [x0, y0, x1, y1] = box, w = x1 - x0, h = y1 - y0;
  const data = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) data.set(img.data.subarray(3 * ((y + y0) * img.w + x0), 3 * ((y + y0) * img.w + x1)), 3 * y * w);
  return { w, h, data };
}

export function processImage(input: RGBImage, st: Settings, name: string, progress: Progress = () => {}): Result {
  const t0 = performance.now();
  const W0 = input.w, H0 = input.h;
  const { fw, fh, label } = finalFormat(st, W0, H0);
  progress(0.02, "Preparing image");

  // crop around the focus so the motif fills the format exactly
  let cropBox: [number, number, number, number] = [0, 0, W0, H0];
  if (st.crop && st.cropCenter) {
    // crop chosen by the user (dragged frame)
    const [cw, ch] = cropSize(W0, H0, fw / fh);
    cropBox = boxAround(W0, H0, cw, ch, st.cropCenter[0] * W0, st.cropCenter[1] * H0);
  } else if (st.crop) {
    const sc = Math.min(1, 600 / Math.max(W0, H0));
    const sw = Math.max(1, Math.round(W0 * sc)), sh = Math.max(1, Math.round(H0 * sc));
    const small = resize(input.data, W0, H0, 3, sw, sh);
    const [a, b, c, d] = focusCrop(small, sw, sh, fw / fh);
    cropBox = [Math.round(a / sc), Math.round(b / sc), Math.min(W0, Math.round(c / sc)), Math.min(H0, Math.round(d / sc))];
  }
  const img = cropImage(input, cropBox);
  const ms = motifSize(label, fw, fh, img.w, img.h);
  const plan = tilePlan(ms.dw, ms.dh, st.printerMargin);
  const k = Math.round(st.colors);
  const coloring = !st.numbers; // coloring page for children

  // working resolution: about 4 px/mm, limited for speed
  const longMm = Math.max(ms.dw, ms.dh);
  const ppm = Math.min(3000, Math.max(900, longMm * 4)) / longMm;
  const W = Math.max(2, Math.round(ms.dw * ppm)), H = Math.max(2, Math.round(ms.dh * ppm));
  const N = W * H;
  const rgb = resize(img.data, img.w, img.h, 3, W, H);

  // focus map and blend factor (1 = fine treatment in focus, 0 = coarser in the background)
  const sal = focusMap(rgb, W, H);
  const strength = Math.min(st.focus, 2) / 2;
  const t = sal.map((v) => Math.min(1, Math.max(0, 0.5 + strength * (v - 0.5))));
  // outlines already drawn in the picture are reused as template lines: the regions are computed
  // as usual, then the line regions are substituted by their neighbors (see cleanUp)
  let outlines: OutlineDetection | null = null;
  let thinStrokes: Uint8Array | null = null;
  if (st.detectOutlines) {
    progress(0.06, "Looking for outlines");
    // whether a picture has drawn lines does not depend on the print size: detect them at the
    // scale of an A4 motif (297 mm on the long side), whatever the chosen format
    const d = detectOutlines(rgb, W, H, Math.max(W, H) / 297);
    if (d.used) outlines = d;
    else if (coloring) thinStrokes = d.mask; // no line art, but single drawn strokes (a closed eye, a mouth)
  }
  const lineLab = outlines ? rgbToLab(...outlines.color) : null;
  progress(0.1, "Edge-preserving smoothing");

  // edge-preserving pre-smoothing, a little stronger in the background
  const med = median3(rgb, W, H);
  const fine = bilateral(med, W, H, 22, Math.max(1, 0.35 * ppm));
  const coarse = bilateral(bilateral(med, W, H, 32, Math.max(1.5, 0.7 * ppm)), W, H, 32, Math.max(1.5, 0.7 * ppm));
  const smooth = new Float32Array(3 * N);
  for (let p = 0; p < N; p++) for (let c = 0; c < 3; c++) smooth[3 * p + c] = t[p] * fine[3 * p + c] + (1 - t[p]) * coarse[3 * p + c];
  const lab = imageToLab(smooth);
  progress(0.22, "Finding colors");

  // 1) many candidate colors (focus-weighted k-means)
  const random = rng(42);
  const nSample = Math.min(N, 50000);
  const sample = new Float32Array(3 * nSample), weights = new Float64Array(nSample);
  for (let i = 0; i < nSample; i++) {
    const p = nSample === N ? i : Math.floor(random() * N);
    sample.set(lab.subarray(3 * p, 3 * p + 3), 3 * i);
    weights[i] = 1 + st.focus * sal[p];
  }
  const kCand = 100; // fixed, so that the maximum number of colors does not depend on the request
  const candidates = weightedKmeans(sample, weights, kCand, 30, 2);
  const nCand = candidates.length / 3;
  const Lcand = nearestCenter(lab, candidates, nCand).idx;
  const candStats = colorStats(Lcand, nCand, sal, st.focus);
  // objects (experimental, paint by numbers): the focus decides how finely objects are told apart
  progress(0.35, "Merging colors and smoothing regions");

  // there is no separate area setting: the minimum width decides how small a region may be (a
  // region must offer a little more room than one brush dab of that width)
  const minAreaPx = (coloring ? AREA_PER_WIDTH2.coloring : AREA_PER_WIDTH2.numbers) * st.minWidth ** 2 * ppm * ppm;
  // coloring page from line art: the shapes come from the lines, the colors only have to be
  // found – so the colors are computed finely (small details such as a heart keep their color)
  const lineArt = coloring && !!outlines;
  // coloring page without drawn lines: facial details must survive the strong simplification, so
  // details are protected from a lower contrast on (the slider value is tuned for color edges)
  const detailContrast = coloring && !outlines ? Math.min(st.detailContrast, 15) : st.detailContrast;
  const minRadiusPx = 0.5 * (lineArt ? Math.min(st.minWidth, 1) : st.minWidth) * ppm;
  const detailMinPx = DETAIL_MIN_MM2 * ppm * ppm;
  let separatedTotal = 0;

  // objects (experimental, paint by numbers): the focus decides how finely objects are told apart;
  // objects too narrow for the brush are absorbed by the object around them
  let objectId: Int32Array | null = null, objectMoved: Uint8Array | null = null, nObjects = 0;
  let objectDetail: Uint8Array = new Uint8Array(0), objectFocus: Float32Array = new Float32Array(0);
  let original: Objects | null = null, keys: KeyArea[] = [];
  let objectLabels: Int32Array | null = null; // final (object, color) label per pixel
  let objectLab = new Float32Array(0), objectArea = new Float64Array(0), backgroundObject = -1;
  const objectAdj: Map<number, number>[] = [];
  if (!coloring) {
    progress(0.3, "Detecting objects");
    const o = detectObjects(Lcand, lab, sal, W, H, { focusThreshold: OBJECT_FOCUS_THRESHOLD, backgroundThreshold: 22, focusFrom: 0.2, minAreaPx: 0.5 * ppm * ppm });
    // narrower than the brush: too small to stand alone (objects inside another one: see there)
    const a = absorbNarrowObjects(o, W, H, minRadiusPx, detailContrast);
    objectId = a.id; objectMoved = a.moved; nObjects = new Set(a.id).size;
    objectDetail = a.details; objectFocus = o.focus;
    // shape matching: the areas of the original the template has to reproduce
    original = o;
    keys = keyAreas(o, W, H, minAreaPx, minRadiusPx, KEY_FOCUS, detailContrast);
    // neighbors of every object with the length of the shared border, and its mean color
    objectLab = new Float32Array(3 * o.n);
    const cnt = new Float64Array(o.n);
    for (let p = 0; p < N; p++) {
      const j = objectId[p];
      cnt[j]++;
      for (let c = 0; c < 3; c++) objectLab[3 * j + c] += lab[3 * p + c];
      for (const q of [p % W + 1 < W ? p + 1 : -1, p + W < N ? p + W : -1]) {
        if (q < 0 || objectId[q] === j) continue;
        const b = objectId[q];
        objectAdj[j] ??= new Map(); objectAdj[b] ??= new Map();
        objectAdj[j].set(b, (objectAdj[j].get(b) ?? 0) + 1); objectAdj[b].set(j, (objectAdj[b].get(j) ?? 0) + 1);
      }
    }
    for (let j = 0; j < o.n; j++) if (cnt[j]) for (let c = 0; c < 3; c++) objectLab[3 * j + c] /= cnt[j];
    objectArea = cnt;
    // the background: the largest object at the image border
    for (let x = 0; x < W; x++) for (const p of [x, (H - 1) * W + x]) if (backgroundObject < 0 || cnt[objectId[p]] > cnt[backgroundObject]) backgroundObject = objectId[p];
    for (let y = 0; y < H; y++) for (const p of [y * W, y * W + W - 1]) if (cnt[objectId[p]] > cnt[backgroundObject]) backgroundObject = objectId[p];
  }

  const cleanUp = (L0mapped: Int32Array, centers: Float32Array): Int32Array => {
    const n = centers.length / 3;
    let L0in = L0mapped;
    if (objectId && objectMoved) {
      // absorbed objects take the main color of the object that absorbed them
      const votes = new Map<number, Map<number, number>>();
      for (let p = 0; p < N; p++) {
        if (objectMoved[p]) continue;
        let m = votes.get(objectId[p]);
        if (!m) { m = new Map(); votes.set(objectId[p], m); }
        m.set(L0mapped[p], (m.get(L0mapped[p]) ?? 0) + 1);
      }
      const main = new Map<number, number>();
      for (const [o, m] of votes) main.set(o, [...m.entries()].sort((x, y) => y[1] - x[1])[0][0]);
      L0in = Int32Array.from(L0mapped, (c, p) => (objectMoved![p] && main.has(objectId![p]) ? main.get(objectId![p])! : c));
      // an object must not vanish in the object around it: an object in front of a much larger one
      // (the steam in front of the background) does not use that object's main color – neither as
      // a whole nor in parts (soft edges of the steam that got the lilac of the background). Those
      // pixels take the object's own main color, or the closest other palette color
      const swap = new Map<number, [number, number]>();
      for (const [a, m] of votes) {
        const adjA = objectAdj[a];
        if (!adjA || objectArea[a] < minAreaPx) continue;
        let host = -1, best = -1, total = 0;
        for (const [b, len] of adjA) { total += len; if (len > best) { best = len; host = b; } }
        // only an object in front of a much larger one that surrounds it for the most part, not two
        // parts of one object (cup body and rim); the background counts from a quarter of the border
        const bgShare = a !== backgroundObject ? adjA.get(backgroundObject) ?? 0 : 0;
        if (bgShare >= 0.25 * total) host = backgroundObject;
        else if (host < 0 || objectArea[host] < 4 * objectArea[a] || best < 0.5 * total) continue;
        const ch = main.get(host);
        if (ch === undefined || !m.has(ch)) continue;
        let own = -1, ownCount = 0, sum = 0;
        for (const [c, cnt] of m) { sum += cnt; if (c !== ch && cnt > ownCount) { ownCount = cnt; own = c; } }
        let alt = ownCount >= 0.2 * sum ? own : -1;
        if (alt < 0) {
          const la = objectLab.subarray(3 * a, 3 * a + 3);
          let bd = Infinity;
          for (let c = 0; c < n; c++) {
            if (c === ch) continue;
            const d = Math.hypot(centers[3 * c] - la[0], centers[3 * c + 1] - la[1], centers[3 * c + 2] - la[2]);
            if (d < bd) { bd = d; alt = c; }
          }
        }
        if (alt >= 0) swap.set(a, [ch, alt]);
      }
      if (swap.size) L0in = Int32Array.from(L0in, (c, p) => { const s2 = swap.get(objectId![p]); return s2 && s2[0] === c ? s2[1] : c; });
    }
    const dE = deltaEMatrix(centers, n);
    // protect high-contrast tiny details (mouth, nostril, ...) from smoothing / minimum size
    // with objects: away from the focus a protected detail must be at least half as wide as the
    // brush and have a quarter of the minimum area (no slivers); in the focus, fine details such as
    // a closed eye or a mouth line stay as before
    const fineDetail = { minPx: Math.max(detailMinPx, DETAIL_AREA_FRACTION * minAreaPx), radiusPx: 0.5 * DETAIL_MIN_WIDTH_MM * ppm, from: 0.25 };
    let protect = protectDetails(L0in, W, H, dE, n, sal, minAreaPx, minRadiusPx,
      objectId ? Math.max(detailMinPx, 0.25 * minAreaPx) : detailMinPx,
      objectId ? Math.max(0.5 * DETAIL_MIN_WIDTH_MM * ppm, 0.5 * minRadiusPx) : 0.5 * DETAIL_MIN_WIDTH_MM * ppm, detailContrast,
      objectId ? fineDetail : undefined);
    if (objectId && objectMoved) {
      // narrow objects in the focus that lie inside another object and stayed because they stand
      // out from it (a closed eye: a dark line on a dark face – clear in Lab, less so in ΔE2000)
      // are details too
      const main = new Map<number, Map<number, number>>();
      for (let p = 0; p < N; p++) {
        const j = objectId[p];
        if (!objectDetail[j] || objectFocus[j] < fineDetail.from || objectArea[j] < fineDetail.minPx) continue;
        let m = main.get(j);
        if (!m) { m = new Map(); main.set(j, m); }
        m.set(L0in[p], (m.get(L0in[p]) ?? 0) + 1);
      }
      const own = new Map<number, number>();
      for (const [j, m] of main) own.set(j, [...m.entries()].sort((x, y) => y[1] - x[1])[0][0]);
      for (let p = 0; p < N; p++) if (own.get(objectId[p]) === L0in[p]) protect[p] = 1;
    }
    let L0 = L0in;
    if (protect.some((v) => v)) {
      // widen details by 1 px: otherwise too fine to paint and for the outline
      const rim = new Uint8Array(N);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (protect[p]) continue;
        for (let dy = -1; dy <= 1 && !rim[p]; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < W && yy < H && protect[yy * W + xx]) { rim[p] = 1; break; }
        }
      }
      const { nearest } = edt(protect, W, H);
      L0 = L0in.slice();
      const grown = protect.slice();
      for (let p = 0; p < N; p++) if (rim[p]) { L0[p] = L0in[nearest[p]]; grown[p] = 1; }
      protect = grown;
    }
    const sm = lineArt ? Math.min(st.smoothing, 1) : st.smoothing; // smoothing strength chosen by the user
    // coloring pages: no finer treatment in the focus (one blur per color instead of two – with
    // many colors this is most of the computing time)
    const s2 = (fine: number, coarse: number) => (coloring ? [0.5 * (fine + coarse), 0.5 * (fine + coarse)] : [fine, coarse]);
    // with objects, regions are shaped within objects: the labels are (object, color) pairs, so an
    // object border is a region border even between two areas of the same color
    let labels = L0, nl = n, labelColor: number[] | null = null;
    const key = new Map<number, number>(); // (object, color) → label
    if (objectId) {
      labelColor = [];
      labels = new Int32Array(N);
      for (let p = 0; p < N; p++) {
        const kk = objectId[p] * n + L0[p];
        let j = key.get(kk);
        if (j === undefined) { j = labelColor.length; key.set(kk, j); labelColor.push(L0[p]); }
        labels[p] = j;
      }
      nl = labelColor.length;
    }
    let L = smoothEdges(labels, W, H, nl, ...s2(0.45 * ppm * sm, 0.8 * ppm * sm) as [number, number], t, protect);
    L = removeSmallRegions(L, W, H, sal, minAreaPx, minRadiusPx, st.focus, protect);
    L = smoothEdges(L, W, H, nl, ...s2(0.25 * ppm * sm, 0.45 * ppm * sm) as [number, number], t, protect);
    L = removeSmallRegions(L, W, H, sal, minAreaPx, minRadiusPx, st.focus, protect);
    // paint by numbers: also thin parts of otherwise wide regions (arms, necks, slivers) must be
    // wide enough for the brush
    if (!coloring) {
      L = removeThinParts(L, W, H, minRadiusPx, protect);
      L = removeSmallRegions(L, W, H, sal, minAreaPx, minRadiusPx, st.focus, protect);
    }
    if (labelColor && original && keys.length) {
      // shape matching: every important area of the original needs an area of its color with a
      // similar shape in the template; where that is missing, the original shape is imprinted
      const R = connectedRegions(L, W, H);
      const depth = innerDistance(original.id, W, H);
      const originalDepth = new Float32Array(original.n);
      for (let p = 0; p < N; p++) if (depth[p] > originalDepth[original.id[p]]) originalDepth[original.id[p]] = depth[p];
      const shaped = new Uint8Array(N); // matching or restored areas: kept through the cleanup below
      let any = false;
      for (const k of [...keys].sort((x, y) => y.area - x.area)) {
        const la = original.lab.subarray(3 * k.obj, 3 * k.obj + 3);
        let cA = 0, bd = Infinity;
        for (let c = 0; c < n; c++) {
          const d = Math.hypot(centers[3 * c] - la[0], centers[3 * c + 1] - la[1], centers[3 * c + 2] - la[2]);
          if (d < bd) { bd = d; cA = c; }
        }
        // compared away from the border of the area (smoothed borders are no loss): the template
        // must cover the inner part (recall) and must not reach far beyond the area (precision)
        const t = Math.min(0.5 * minRadiusPx, 0.25 * originalDepth[k.obj]);
        let inA = 0, match = 0, matchAll = 0;
        const hit = new Set<number>();
        for (let y = k.box[1]; y < k.box[3]; y++) for (let x = k.box[0]; x < k.box[2]; x++) {
          const p = y * W + x;
          if (original.id[p] !== k.obj) continue;
          const same = labelColor[L[p]] === cA;
          if (same) { matchAll++; hit.add(R.reg[p]); }
          if (depth[p] < t) continue;
          inA++;
          if (same) match++;
        }
        let regionArea = 0;
        for (const r of hit) regionArea += R.area[r];
        const recall = inA ? match / inA : 1, precision = regionArea ? matchAll / regionArea : 0;
        // ... and must not break it into pieces (a drawn line with gaps)
        const fits = recall >= SHAPE_RECALL && precision >= SHAPE_PRECISION
          && countPieces((p) => original.id[p] === k.obj && labelColor![L[p]] === cA, k.box, W, 4) <= 1;
        if (fits) {
          // it matches: it is kept as it is through the cleanup after the repairs
          for (let y = k.box[1]; y < k.box[3]; y++) for (let x = k.box[0]; x < k.box[2]; x++) {
            const p = y * W + x;
            if (original.id[p] === k.obj && labelColor[L[p]] === cA) shaped[p] = 1;
          }
          continue;
        }
        // the original shape, as a whole (a drawn line stays a line, not dashes)
        for (let y = k.box[1]; y < k.box[3]; y++) for (let x = k.box[0]; x < k.box[2]; x++) {
          const p = y * W + x;
          if (original.id[p] !== k.obj) continue;
          const kk = objectId![p] * n + cA;
          let j = key.get(kk);
          if (j === undefined) { j = labelColor.length; key.set(kk, j); labelColor.push(cA); }
          L[p] = j; shaped[p] = 1; any = true;
        }
      }
      if (any) {
        nl = labelColor.length;
        const keepMask = Uint8Array.from(protect, (v, p) => v | shaped[p]);
        L = removeThinParts(L, W, H, minRadiusPx, keepMask);
        L = removeSmallRegions(L, W, H, sal, minAreaPx, minRadiusPx, st.focus, keepMask);
      }
    }
    // very light final smoothing (also for the staircase edges of protected details)
    L = smoothEdges(L, W, H, nl, 0.12 * ppm * Math.max(sm, 0.5), 0.12 * ppm * Math.max(sm, 0.5), t);
    if (labelColor) {
      // crumbs (a thin restored line that the smoothing broke up) are no paintable area
      L = removeSmallRegions(L, W, H, sal, fineDetail.minPx, 0, 0);
      // the objects already keep separate what was separate in the original
      // pieces that an object border cuts off an area of the same color go back to it
      L = mergeFragments(L, labelColor, W, H, minAreaPx, 2, minRadiusPx);
      objectLabels = L;
      return Int32Array.from(L, (j) => labelColor![j]);
    }
    // separate same-colored sections again that were separate in the original
    const r = restoreSeparations(L, L0, W, H, dE, n, minAreaPx, detailContrast);
    separatedTotal = r.separated;
    // reused outlines (with numbers): the narrow line regions are replaced by the neighboring
    // regions (coloring pages fill the shapes between the lines instead, see below)
    if (outlines && lineLab && !coloring) return substituteOutlines(r.L, outlines.mask, W, H, ppm, centers, lineLab, minAreaPx);
    return r.L;
  };

  // 2) merge nuances and clean up; if colors vanish (only in too small regions), retry with a
  //    slightly higher target – unless the image does not offer more colors
  let target = k, used = 0;
  let L: Int32Array = new Int32Array(0), centers: Float32Array = new Float32Array(0);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) progress(Math.min(0.75, 0.35 + 0.15 * attempt), "Refining regions");
    let m = mergePalette(candidates, candStats, target, st.minColorDistance, st.focus);
    if (original) {
      // shape matching: every important area needs a fitting color of its own – if some are
      // missing, the palette is merged to fewer colors and theirs are added
      const add = missingKeyColors(m.centers, keys, original, 0.5 * detailContrast, Math.max(1, Math.floor(target / 3)));
      const extra = m.centers.length / 3 + add.length / 3 - target;
      if (add.length && extra > 0) m = mergePalette(candidates, candStats, Math.max(2, target - extra), st.minColorDistance, st.focus);
      if (add.length) addColors(m, candidates, candStats.area, add);
    }
    centers = m.centers;
    L = cleanUp(Int32Array.from(Lcand, (c) => m.mapping[c]), centers);
    used = new Set(L).size;
    if (used >= k || m.reason === "distance") break;
    target += k - used;
  }
  if (used > k) {
    const m = mergePalette(centers, colorStats(L, centers.length / 3, sal, st.focus), k, st.minColorDistance, st.focus);
    centers = m.centers;
    L = Int32Array.from(L, (c) => m.mapping[c]);
  }

  const available = used;

  // coloring pages: with drawn lines, the lines come first and the shapes between them are
  // filled with their main color; without, the regions are simplified for children
  const sigma = Math.max(1, 0.25 * ppm * Math.sqrt(Math.max(st.smoothing, 0.25)));
  let shapes: { R: Int32Array; colorOf: Int32Array; n: number } | null = null;
  let holes: { mask: Int32Array; colors: number[] } | null = null;
  let ink: Uint8Array | null = null;
  if (coloring && outlines) {
    progress(0.78, "Following the drawn lines");
    // all ink of the picture (complete strokes and dark areas such as pupils) is printed in black;
    // the shapes between it are closed and filled with their main color
    ink = followLineColor(outlines.mask, lab, W, H, lineLab!, 18);
    const lines = closeGaps(outlines.mask, W, H, ppm);
    for (let p = 0; p < N; p++) if (ink[p]) lines[p] = 1;
    // shapes must be wide enough to color between the thick lines (≥ 2.2 mm; fixed, so the line
    // width stays a drawing-only setting)
    const minRadius = Math.max(2, 1.1 * ppm);
    const art = lineArtRegions(lines, L, centers, W, H, minAreaPx, minRadius, Math.max(1.5, 0.375 * ppm), st.colorEdges,
      st.detailContrast);
    shapes = art;
    // hairline gaps between two lines are inked: the two lines become one thick line
    for (let p = 0; p < N; p++) if (art.narrow[p]) ink[p] = 1;
    // close small breaks and hairline gaps in the ink, remove crumbs
    ink = cleanInk(ink, W, H, Math.max(1, Math.round(0.25 * ppm)), 0.8 * ppm * ppm);
    // light spots enclosed by ink (eye highlights, segments of a lime slice) stay open in the ink
    holes = inkHoles(ink, L, W, H, 40 * ppm * ppm, Math.max(1.5, 0.5 * ppm));
    L = Int32Array.from(shapes.R, (r) => shapes!.colorOf[r]);
  } else if (coloring) {
    // without drawn lines: regions are merged along their weakest edges until few are left, so the
    // outlines of the objects stay and shading disappears; then the borders are smoothed
    progress(0.78, "Simplifying regions");
    // minimum width and detail contrast follow the sliders (detail contrast 15 → ΔE 20 here)
    const merged = mergeRegions(L, lab, W, H, Math.round(st.maxRegions), centers, minAreaPx, Math.max(2, minRadiusPx),
      DETAIL_MIN_MM2 * ppm * ppm, 60 * ppm * ppm, (4 / 3) * detailContrast);
    const R = smoothRegions(merged.R, merged.n, W, H, 0.6 * ppm * Math.sqrt(Math.max(st.smoothing, 0.25) / 2.5), minAreaPx);
    shapes = { R, colorOf: merged.colorOf, n: merged.n };
    L = Int32Array.from(R, (r) => merged.colorOf[r]);
    // single thin dark strokes of the picture (closed eyes, mouths – too thin to be regions) are
    // printed in black, like the lines of a line drawing
    if (thinStrokes) ink = cleanInk(thinStrokes, W, H, Math.max(1, Math.round(0.25 * ppm)), 0.8 * ppm * ppm);
  }

  // sort and renumber the palette
  const usedSet = new Set(L);
  for (const c of holes?.colors ?? []) usedSet.add(c); // colors of the open spots in the ink
  const usedColors = [...usedSet];
  const order = sortPalette(centers, usedColors);
  const renumber = new Int32Array(centers.length / 3);
  order.forEach((c, i) => (renumber[c] = i));
  L = L.map((c) => renumber[c]);
  const kFinal = order.length;
  const paletteLab = new Float32Array(3 * kFinal);
  order.forEach((c, i) => paletteLab.set(centers.subarray(3 * c, 3 * c + 3), 3 * i));
  const paletteRgb = order.map((_, i) => labToRgb(paletteLab[3 * i], paletteLab[3 * i + 1], paletteLab[3 * i + 2]));
  // (coloring pages use as many colors as the picture offers: the maximum is only a limit)
  const note = available < k && !coloring
    ? `At this size the image only has ${available} distinguishable colors (color distance ≥ ${st.minColorDistance} ΔE2000, paintable region size).`
    : "";

  let numbers: Result["numbers"] = [], nRegions: number, lineStrokes: Float32Array[] = [], lineShapes: Float32Array[] = [];
  const solidLoops: Float32Array[] = [], holeLoops: Result["holeShapes"] = [];
  let colorOutlinesResult: Result["outlines"];
  if (shapes) {
    // outlines of every shape (also between shapes of the same color) and the drawn strokes inside them
    progress(0.85, "Tracing outlines");
    const colorOf = shapes.colorOf.map((c) => renumber[c]);
    const inkSigma = Math.max(1, 0.4 * ppm * Math.sqrt(Math.max(st.smoothing, 0.25) / 2.5));
    if (ink) solidLoops.push(...maskContours(ink, W, H, inkSigma));
    for (const c of holes?.colors ?? []) {
      const m = Uint8Array.from(holes!.mask, (v) => (v === c + 1 ? 1 : 0));
      holeLoops.push({ color: renumber[c], loops: maskContours(m, W, H, inkSigma) });
    }
    colorOutlinesResult = colorOutlines(shapes.R, W, H, shapes.n, sigma).map((o) => ({ color: colorOf[o.color], loops: o.loops }));
    nRegions = shapes.n;
  } else {
    // drawn outlines that do not lie on a region border (strands, folds) become extra lines that
    // run up to the borders; shapes they enclose get their own number
    const inner = outlines ? innerStrokes(outlines.mask, L, W, H, ppm, st.smoothing) : null;
    // objects: borders between two objects of the same color are region borders too (lines, and
    // a number on each side)
    let objLabels: { J: Int32Array; n: number; color: Int32Array } | null = null;
    if (objectLabels && !coloring) {
      const id = new Map<number, number>(), colors: number[] = [];
      const J = new Int32Array(N);
      for (let p = 0; p < N; p++) {
        let j = id.get(objectLabels[p]);
        if (j === undefined) { j = colors.length; id.set(objectLabels[p], j); colors.push(L[p]); }
        J[p] = j;
      }
      objLabels = { J, n: colors.length, color: Int32Array.from(colors) };
    }
    if (coloring) {
      progress(0.85, "Counting regions");
      nRegions = connectedRegions(L, W, H).n;
    } else {
      progress(0.8, "Placing numbers");
      ({ numbers, nRegions } = placeNumbers(L, W, H, ppm, 3.5, 9,
        outlines ? dilate(outlines.mask, W, H) : undefined, inner?.barrier, undefined, undefined, undefined, objLabels?.J));
    }
    progress(0.95, "Tracing outlines");
    colorOutlinesResult = objLabels
      ? colorOutlines(objLabels.J, W, H, objLabels.n, sigma).map((o) => ({ color: objLabels!.color[o.color], loops: o.loops }))
      : colorOutlines(L, W, H, kFinal, sigma);
    lineStrokes = inner ? inner.strokes : [];
    lineShapes = outlines ? maskContours(outlines.mask, W, H, Math.max(0.8, 0.15 * ppm)) : [];
  }
  const nLeaders = numbers.filter((n) => n.anchor).length;
  progress(0.97, "Computing mixing recipes");
  const recipes = mixingRecipes(paletteLab);
  void separatedTotal;

  return {
    name, settings: st, motif: ms, plan, cropBox, W, H, ppm, L, saliency: sal, paletteLab, paletteRgb,
    numbers, nRegions, nLeaders, recipes, outlines: colorOutlinesResult, outlinesUsed: !!outlines, lineStrokes, lineShapes,
    objects: objectId ?? undefined, nObjects,
    solidShapes: solidLoops, holeShapes: holeLoops,
    note, duration: (performance.now() - t0) / 1000,
  };
}
