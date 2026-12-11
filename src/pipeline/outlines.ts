// Detection of drawn outlines (comics, cartoons, line art): thin, dark, high-contrast strokes.
// Detected outlines are reused as template lines instead of becoming narrow regions of their own.

import { imageToLab } from "./color";
import { edt } from "./edt";

export interface OutlineDetection {
  used: boolean;              // true if the picture contains outlines worth reusing
  mask: Uint8Array;           // outline pixels (W × H)
  coverage: number;           // share of pixels that belong to outlines
  color: [number, number, number]; // mean color of the outline cores (sRGB 0..1)
}

/** Grayscale dilation (max) or erosion (min) with a square of radius r (separable). */
function morph(src: Float32Array, w: number, h: number, r: number, max: boolean): Float32Array {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  const pick = max ? Math.max : Math.min;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = src[y * w + x];
      for (let i = Math.max(0, x - r); i <= Math.min(w - 1, x + r); i++) v = pick(v, src[y * w + i]);
      tmp[y * w + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = tmp[y * w + x];
      for (let i = Math.max(0, y - r); i <= Math.min(h - 1, y + r); i++) v = pick(v, tmp[i * w + x]);
      out[y * w + x] = v;
    }
  }
  return out;
}

/** 8-connected components of a binary mask: label per pixel and area per label. */
function components8(mask: Uint8Array, w: number, h: number): { label: Int32Array; area: number[] } {
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const area = [0];
  let n = 0;
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p] || label[p]) continue;
    n++;
    let top = 0, count = 0;
    stack[top++] = p; label[p] = n;
    while (top) {
      const q = stack[--top];
      count++;
      const x = q % w, y = (q - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const r = yy * w + xx;
        if (mask[r] && !label[r]) { label[r] = n; stack[top++] = r; }
      }
    }
    area.push(count);
  }
  return { label, area };
}

/** Finds thin dark strokes. `ppm` = pixels per mm of the working image. */
export function detectOutlines(rgb: Float32Array, w: number, h: number, ppm: number): OutlineDetection {
  const n = w * h;
  const lab = imageToLab(rgb);
  const L = Float32Array.from({ length: n }, (_, i) => lab[3 * i]);
  // black-hat: closing − image highlights dark structures narrower than the structuring element
  const r = Math.max(3, Math.round(2 * ppm));
  const closing = morph(morph(L, w, h, r, true), w, h, r, false);
  const strong = new Uint8Array(n), weak = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    const bh = closing[p] - L[p];
    if (bh > 25 && L[p] < 45) strong[p] = 1;
    if (bh > 10 && L[p] < 65) weak[p] = 1;
  }
  // hysteresis: weak pixels belong to a stroke if they are connected to a strong one
  const mask = new Uint8Array(n);
  const stack = new Int32Array(n);
  let top = 0;
  for (let p = 0; p < n; p++) if (strong[p]) { mask[p] = 1; stack[top++] = p; }
  while (top) {
    const q = stack[--top];
    const x = q % w, y = (q - x) / w;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const s = yy * w + xx;
      if (weak[s] && !mask[s]) { mask[s] = 1; stack[top++] = s; }
    }
  }
  // drop short specks; keep strokes of at least a few mm²
  const { label, area } = components8(mask, w, h);
  const minArea = 4 * ppm * ppm, longArea = 40 * ppm * ppm;
  let count = 0, longStrokes = 0;
  for (let i = 1; i < area.length; i++) if (area[i] >= longArea) longStrokes++;
  const sum = [0, 0, 0];
  let cores = 0;
  for (let p = 0; p < n; p++) {
    if (!mask[p]) continue;
    if (area[label[p]] < minArea) { mask[p] = 0; continue; }
    count++;
    if (strong[p]) { for (let c = 0; c < 3; c++) sum[c] += rgb[3 * p + c]; cores++; }
  }
  const coverage = count / n;
  let largest = 0;
  for (let i = 1; i < area.length; i++) if (area[i] >= minArea && area[i] > largest) largest = area[i];

  const color: [number, number, number] = cores ? [sum[0] / cores, sum[1] / cores, sum[2] / cores] : [0, 0, 0];
  // outlines are worth reusing if they form a real connected network of strokes (line art: the
  // largest stroke network covers several percent of the picture) – scattered thin dark shapes
  // of a flat illustration stay below 1 %
  const used = coverage >= 0.02 && largest / n >= 0.02 && longStrokes >= 3;
  return { used, mask, coverage, color };
}

/** Replaces the outline pixels (plus a 1 px fringe) by the color of the nearest non-outline
 *  pixel, so neighboring regions meet in the middle of each line. */
export function removeOutlines(rgb: Float32Array, mask: Uint8Array, w: number, h: number): Float32Array {
  const grown = dilate(mask, w, h);
  const keep = Uint8Array.from(grown, (v) => (v ? 0 : 1));
  const { nearest } = edt(keep, w, h);
  const out = rgb.slice();
  for (let p = 0; p < w * h; p++) {
    if (!grown[p] || nearest[p] < 0) continue;
    const q = nearest[p];
    out[3 * p] = rgb[3 * q]; out[3 * p + 1] = rgb[3 * q + 1]; out[3 * p + 2] = rgb[3 * q + 2];
  }
  return out;
}

/** Binary dilation by one pixel (8-neighborhood). */
export function dilate(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = mask.slice();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!mask[y * w + x]) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h) out[yy * w + xx] = 1;
    }
  }
  return out;
}

const N8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const;

/** Zhang–Suen thinning: reduces strokes to 1 px wide center lines. */
function thin(mask: Uint8Array, w: number, h: number): Uint8Array {
  const s = mask.slice();
  for (let x = 0; x < w; x++) { s[x] = 0; s[(h - 1) * w + x] = 0; }
  for (let y = 0; y < h; y++) { s[y * w] = 0; s[y * w + w - 1] = 0; }
  const del: number[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      del.length = 0;
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const p = y * w + x;
        if (!s[p]) continue;
        // neighbors P2..P9 clockwise starting north
        const P2 = s[p - w], P3 = s[p - w + 1], P4 = s[p + 1], P5 = s[p + w + 1];
        const P6 = s[p + w], P7 = s[p + w - 1], P8 = s[p - 1], P9 = s[p - w - 1];
        const B = P2 + P3 + P4 + P5 + P6 + P7 + P8 + P9;
        if (B < 2 || B > 6) continue;
        const seq = [P2, P3, P4, P5, P6, P7, P8, P9, P2];
        let A = 0;
        for (let i = 0; i < 8; i++) if (!seq[i] && seq[i + 1]) A++;
        if (A !== 1) continue;
        if (pass === 0 ? (P2 * P4 * P6 || P4 * P6 * P8) : (P2 * P4 * P8 || P2 * P6 * P8)) continue;
        del.push(p);
      }
      for (const p of del) s[p] = 0;
      if (del.length) changed = true;
    }
  }
  return s;
}

/** Traces a 1 px skeleton into polylines (pixel centers), split at junctions. */
function traceSkeleton(s: Uint8Array, w: number, h: number): number[][] {
  const deg = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x;
    if (!s[p]) continue;
    let d = 0;
    for (const [dx, dy] of N8) if (s[p + dy * w + dx]) d++;
    deg[p] = d;
  }
  const visited = new Uint8Array(w * h);
  const lines: number[][] = [];
  const walk = (start: number, first: number) => {
    const pts = [start % w + 0.5, Math.floor(start / w) + 0.5];
    if (deg[start] <= 2) visited[start] = 1;
    let cur = first;
    for (;;) {
      pts.push(cur % w + 0.5, Math.floor(cur / w) + 0.5);
      if (deg[cur] !== 2 && cur !== first) break;   // reached an endpoint or junction
      if (deg[cur] > 2) break;
      visited[cur] = 1;
      let next = -1, junction = -1;
      for (const [dx, dy] of N8) {
        const q = cur + dy * w + dx;
        if (!s[q]) continue;
        if (deg[q] > 2) { if (q !== start || pts.length > 6) junction = q; continue; }
        if (!visited[q]) { if (next < 0 || dx === 0 || dy === 0) next = q; }
      }
      if (next >= 0) cur = next;
      else if (junction >= 0) { pts.push(junction % w + 0.5, Math.floor(junction / w) + 0.5); break; }
      else break;
    }
    lines.push(pts);
  };
  // open strokes from endpoints and junctions
  for (const want of [1, 3])
    for (let p = 0; p < w * h; p++) {
      if (!s[p] || (want === 1 ? deg[p] !== 1 : deg[p] < 3) || (want === 1 && visited[p])) continue;
      for (const [dx, dy] of N8) {
        const q = p + dy * w + dx;
        if (s[q] && !visited[q] && deg[q] <= 2) walk(p, q);
      }
    }
  // closed loops without endpoints or junctions
  for (let p = 0; p < w * h; p++) {
    if (!s[p] || visited[p] || deg[p] !== 2) continue;
    visited[p] = 1;
    for (const [dx, dy] of N8) {
      const q = p + dy * w + dx;
      if (s[q] && !visited[q]) { walk(p, q); lines[lines.length - 1].push(p % w + 0.5, Math.floor(p / w) + 0.5); break; }
    }
  }
  return lines;
}

/** Douglas–Peucker simplification of an open polyline. */
function simplifyOpen(pts: Float32Array, eps: number): Float32Array {
  const n = pts.length / 2;
  if (n < 3) return pts;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = pts[2 * a], ay = pts[2 * a + 1], bx = pts[2 * b], by = pts[2 * b + 1];
    const len = Math.hypot(bx - ax, by - ay) || 1e-9;
    let best = -1, bestD = eps;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((bx - ax) * (ay - pts[2 * i + 1]) - (ax - pts[2 * i]) * (by - ay)) / len;
      if (d > bestD) { bestD = d; best = i; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[2 * i], pts[2 * i + 1]);
  return Float32Array.from(out);
}

/** Center lines of the drawn outlines that do not already coincide with a region border
 *  (e.g. strands of hair or folds inside one color). They are drawn like the other lines. */
export function innerStrokes(mask: Uint8Array, L: Int32Array, w: number, h: number, ppm: number, smoothing: number): Float32Array[] {
  const n = w * h;
  const border = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if ((x + 1 < w && L[p] !== L[p + 1]) || (y + 1 < h && L[p] !== L[p + w])) border[p] = 1;
  }
  const { dist2 } = edt(border, w, h);
  // bridge small gaps in thin, tapering strokes before reducing them to center lines
  let closed = mask;
  for (let i = 0; i < Math.max(1, Math.round(0.4 * ppm)); i++) closed = dilate(closed, w, h);
  const skel = thin(closed, w, h);
  const r = Math.max(2, 0.6 * ppm);
  for (let p = 0; p < n; p++) if (skel[p] && dist2[p] <= r * r) skel[p] = 0;
  const passes = Math.round(2 + 2 * smoothing);
  const minLen = Math.max(6, 3 * ppm); // shorter pieces are mostly fragments of tapering shading
  const out: Float32Array[] = [];
  for (const line of traceSkeleton(skel, w, h)) {
    let pts = Float32Array.from(line);
    const m = pts.length / 2;
    let len = 0;
    for (let i = 1; i < m; i++) len += Math.hypot(pts[2 * i] - pts[2 * i - 2], pts[2 * i + 1] - pts[2 * i - 1]);
    if (len < minLen) continue;
    // moving-average smoothing, endpoints fixed
    for (let k = 0; k < passes; k++) {
      const q = pts.slice();
      for (let i = 1; i < m - 1; i++) {
        q[2 * i] = (pts[2 * i - 2] + 2 * pts[2 * i] + pts[2 * i + 2]) / 4;
        q[2 * i + 1] = (pts[2 * i - 1] + 2 * pts[2 * i + 1] + pts[2 * i + 3]) / 4;
      }
      pts = q;
    }
    out.push(simplifyOpen(pts, 0.15));
  }
  return out;
}
