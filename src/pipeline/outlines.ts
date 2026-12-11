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

/** Substitutes the drawn outlines in a finished label image: pixels of the line regions are
 *  given to the neighboring regions, which then meet in the middle of each line. Wide dark
 *  areas (e.g. a helmet visor) are not part of the outline mask and stay. Small leftovers of
 *  line-like colors (dark like the lines, or mostly made of line pixels) next to the lines are
 *  replaced as well. */
export function substituteOutlines(L: Int32Array, mask: Uint8Array, w: number, h: number, ppm: number,
  centers: Float32Array, lineLab: [number, number, number], minArea: number): Int32Array {
  const n = w * h, k = centers.length / 3;
  let M = mask;
  for (let i = 0; i < Math.max(1, Math.round(0.4 * ppm)); i++) M = dilate(M, w, h);
  const total = new Float64Array(k), inside = new Float64Array(k);
  for (let p = 0; p < n; p++) { total[L[p]]++; if (M[p]) inside[L[p]]++; }
  const lineLike = new Uint8Array(k);
  for (let c = 0; c < k; c++) {
    const dl = centers[3 * c] - lineLab[0], da = centers[3 * c + 1] - lineLab[1], db = centers[3 * c + 2] - lineLab[2];
    const close = Math.hypot(dl, da, db) < 20 && centers[3 * c] < 45;
    if (total[c] && (close || inside[c] / total[c] >= 0.6)) lineLike[c] = 1;
  }
  const replace = new Uint8Array(n);
  // every line pixel (whatever color it got) is replaced; wide dark areas are not part of the mask
  for (let p = 0; p < n; p++) if (M[p]) replace[p] = 1;
  // leftovers: small pieces of line-like colors that touch the replaced pixels
  const seen = new Uint8Array(n), stack = new Int32Array(n), comp: number[] = [];
  for (let p = 0; p < n; p++) {
    if (seen[p] || replace[p] || !lineLike[L[p]]) continue;
    comp.length = 0;
    let top = 0, touches = false;
    stack[top++] = p; seen[p] = 1;
    while (top) {
      const q = stack[--top];
      comp.push(q);
      const x = q % w, y = (q - x) / w;
      for (const r of [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, y > 0 ? q - w : -1, y < h - 1 ? q + w : -1]) {
        if (r < 0) continue;
        if (replace[r]) { touches = true; continue; }
        if (!seen[r] && L[r] === L[p]) { seen[r] = 1; stack[top++] = r; }
      }
    }
    if (touches && comp.length < minArea) for (const q of comp) replace[q] = 1;
  }
  const keep = Uint8Array.from(replace, (v) => (v ? 0 : 1));
  const { nearest } = edt(keep, w, h);
  const out = L.slice();
  for (let p = 0; p < n; p++) if (replace[p] && nearest[p] >= 0) out[p] = L[nearest[p]];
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
export function thin(mask: Uint8Array, w: number, h: number): Uint8Array {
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
 *  (e.g. strands of hair or folds inside one color). They are drawn like the other lines and run
 *  up to the region border they meet, so every shape they enclose is closed. `barrier` marks
 *  their pixels (used to give enclosed same-color shapes their own number). */
export function innerStrokes(mask: Uint8Array, L: Int32Array, w: number, h: number, ppm: number,
  smoothing: number): { strokes: Float32Array[]; barrier: Uint8Array } {
  const n = w * h;
  const border = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if ((x + 1 < w && L[p] !== L[p + 1]) || (y + 1 < h && L[p] !== L[p + w])) border[p] = 1;
  }
  const { dist2, nearest } = edt(border, w, h);
  // bridge small gaps in thin, tapering strokes before reducing them to center lines
  let closed = mask;
  for (let i = 0; i < Math.max(1, Math.round(0.4 * ppm)); i++) closed = dilate(closed, w, h);
  const skel = thin(closed, w, h);
  const deg = (p: number) => {
    let d = 0;
    const x = p % w, y = (p - x) / w;
    for (const [dx, dy] of N8) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h && skel[yy * w + xx]) d++;
    }
    return d;
  };
  const r = Math.max(2, 0.6 * ppm);
  const passes = Math.round(2 + 2 * smoothing);
  const minLen = Math.max(6, 3 * ppm); // shorter dangling pieces are mostly fragments of shading
  const strokes: Float32Array[] = [];
  const barrier = new Uint8Array(n);
  const pix = (pts: number[], i: number) => Math.floor(pts[2 * i + 1]) * w + Math.floor(pts[2 * i]);

  // end a piece exactly on the region border, slightly overshooting so no gap remains
  const toBorder = (x: number, y: number): number[] => {
    const p = Math.floor(y) * w + Math.floor(x);
    const q = nearest[p];
    if (q < 0 || dist2[p] > (r + 1.5) ** 2) return []; // only close the gap to a nearby border
    const bx = q % w + 0.5, by = Math.floor(q / w) + 0.5;
    const dx = bx - x, dy = by - y, len = Math.hypot(dx, dy) || 1;
    return [bx, by, bx + dx / len, by + dy / len];
  };
  const pieces: { pts: number[]; jStart: number; jEnd: number; startFree: boolean; endFree: boolean; len: number }[] = [];
  for (const line of traceSkeleton(skel, w, h)) {
    const m = line.length / 2;
    const cov = Array.from({ length: m }, (_, i) => dist2[pix(line, i)] <= r * r);
    // a stroke that only crosses a border (or a sliver region) stays one continuous line;
    // only longer stretches that run along a border are left to the border line
    const gap = Math.ceil(2 * r + 3);
    for (let i = 1; i < m; i++) {
      if (!cov[i] || cov[i - 1]) continue;
      let j = i;
      while (j < m && cov[j]) j++;
      if (j < m && j - i <= gap) for (let t = i; t < j; t++) cov[t] = false;
      i = j;
    }
    for (let a = 0; a < m; a++) {
      if (cov[a]) continue;
      let b = a;
      while (b + 1 < m && !cov[b + 1]) b++;
      // run a..b lies inside a region; extend both ends along the line up to the border
      let s0 = a, s1 = b;
      while (s0 > 0 && cov[s0 - 1] && dist2[pix(line, s0)] > 1) s0--;
      while (s1 < m - 1 && cov[s1 + 1] && dist2[pix(line, s1)] > 1) s1++;
      let pts: number[] = [];
      for (let i = s0; i <= s1; i++) pts.push(line[2 * i], line[2 * i + 1]);
      const p0 = pix(line, s0), p1 = pix(line, s1);
      const startOpen = s0 === 0 && !cov[0], endOpen = s1 === m - 1 && !cov[m - 1];
      if (!startOpen) { const t = toBorder(pts[0], pts[1]); pts = [t[2], t[3], t[0], t[1], ...pts].slice(t.length ? 0 : 4); }
      if (!endOpen) pts.push(...toBorder(pts[pts.length - 2], pts[pts.length - 1]));
      const startFree = startOpen && deg(p0) <= 1, endFree = endOpen && deg(p1) <= 1;
      let len = 0;
      for (let i = 2; i < pts.length; i += 2) len += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
      a = b;
      if (pts.length < 4) continue;
      pieces.push({ pts, jStart: startOpen && !startFree ? p0 : -1, jEnd: endOpen && !endFree ? p1 : -1, startFree, endFree, len });
    }
  }
  // a piece ending at a junction whose other branches all lie on region borders (and are
  // therefore not drawn separately) is connected to the border as well
  const ends = new Map<number, number>();
  for (const pc of pieces) for (const j of [pc.jStart, pc.jEnd]) if (j >= 0) ends.set(j, (ends.get(j) ?? 0) + 1);
  const othersAt = (j: number) => {
    let c = -1; // the piece itself
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) c += ends.get(j + dy * w + dx) ?? 0;
    return c;
  };
  for (const pc of pieces) {
    if (pc.jStart >= 0 && othersAt(pc.jStart) <= 0) {
      const t = toBorder(pc.pts[0], pc.pts[1]);
      if (t.length) pc.pts.unshift(t[2], t[3], t[0], t[1]); else pc.startFree = true; // junction of thinning debris
    }
    if (pc.jEnd >= 0 && othersAt(pc.jEnd) <= 0) {
      const t = toBorder(pc.pts[pc.pts.length - 2], pc.pts[pc.pts.length - 1]);
      if (t.length) pc.pts.push(...t); else pc.endFree = true;
    }
  }
  for (const pc of pieces) {
    // dangling pieces need a minimum length, isolated ones (both ends free) twice that
    if (((pc.startFree || pc.endFree) && pc.len < minLen) || (pc.startFree && pc.endFree && pc.len < 2 * minLen)) continue;
    let p: Float32Array = Float32Array.from(pc.pts);
    const k = p.length / 2;
    // moving-average smoothing, endpoints fixed
    for (let it = 0; it < passes; it++) {
      const q = p.slice();
      for (let i = 1; i < k - 1; i++) {
        q[2 * i] = (p[2 * i - 2] + 2 * p[2 * i] + p[2 * i + 2]) / 4;
        q[2 * i + 1] = (p[2 * i - 1] + 2 * p[2 * i + 1] + p[2 * i + 3]) / 4;
      }
      p = q;
    }
    p = simplifyOpen(p, 0.15);
    strokes.push(p);
    // rasterize the stroke as a barrier (8-connected, blocks 4-connected flood fills)
    for (let i = 1; i < p.length / 2; i++) {
      const x0 = p[2 * i - 2], y0 = p[2 * i - 1], x1 = p[2 * i], y1 = p[2 * i + 1];
      const steps = Math.ceil(2 * Math.hypot(x1 - x0, y1 - y0)) + 1;
      for (let t = 0; t <= steps; t++) {
        const x = Math.floor(x0 + ((x1 - x0) * t) / steps), y = Math.floor(y0 + ((y1 - y0) * t) / steps);
        if (x >= 0 && y >= 0 && x < w && y < h) barrier[y * w + x] = 1;
      }
    }
  }
  return { strokes, barrier };
}
