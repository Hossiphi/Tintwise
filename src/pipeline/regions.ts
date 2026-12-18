// Regions of the label map: connected components, smoothing, clean-up of small regions,
// protection of high-contrast details and restoring separations.

import { edt } from "./edt";
import { gaussianBlur } from "./image";

export const DETAIL_MIN_MM2 = 0.3;        // smaller high-contrast dots are treated as image noise
export const DETAIL_MIN_WIDTH_MM = 0.5;   // narrower strips are usually edge fringes (anti-aliasing)
export const DETAIL_AREA_FRACTION = 0.1;  // protected details may be at most this much smaller than minArea

export interface Regions {
  reg: Int32Array;     // region id per pixel (1..n)
  n: number;
  colorOf: Int32Array; // color per region id (index 0 unused)
  area: Int32Array;    // pixel count per region id
  box: Int32Array;     // per region id: x0, y0, x1, y1 (exclusive)
}

/** 4-connected regions of equal label. */
export function connectedRegions(L: Int32Array, w: number, h: number, barrier?: Uint8Array): Regions {
  const N = w * h;
  const reg = new Int32Array(N);
  const stack = new Int32Array(N);
  const colors: number[] = [0], areas: number[] = [0], boxes: number[] = [0, 0, 0, 0];
  let n = 0;
  // with a barrier (lines drawn inside a color), regions do not grow across barrier pixels;
  // the barrier pixels themselves join a neighboring region of the same color afterwards
  const free = (q: number) => !barrier || !barrier[q];
  for (let p = 0; p < N; p++) {
    if (reg[p] || !free(p)) continue;
    n++;
    const c = L[p];
    let top = 0, area = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
    stack[top++] = p; reg[p] = n;
    while (top) {
      const q = stack[--top];
      const x = q % w, y = (q - x) / w;
      area++;
      if (x < x0) x0 = x; if (x >= x1) x1 = x + 1; if (y < y0) y0 = y; if (y >= y1) y1 = y + 1;
      if (x > 0 && !reg[q - 1] && L[q - 1] === c && free(q - 1)) { reg[q - 1] = n; stack[top++] = q - 1; }
      if (x < w - 1 && !reg[q + 1] && L[q + 1] === c && free(q + 1)) { reg[q + 1] = n; stack[top++] = q + 1; }
      if (y > 0 && !reg[q - w] && L[q - w] === c && free(q - w)) { reg[q - w] = n; stack[top++] = q - w; }
      if (y < h - 1 && !reg[q + w] && L[q + w] === c && free(q + w)) { reg[q + w] = n; stack[top++] = q + w; }
    }
    colors.push(c); areas.push(area); boxes.push(x0, y0, x1, y1);
  }
  if (barrier) {
    let changed = true;
    while (changed) {
      changed = false;
      for (let q = 0; q < N; q++) {
        if (reg[q]) continue;
        const x = q % w, y = (q - x) / w;
        const nb = [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, y > 0 ? q - w : -1, y < h - 1 ? q + w : -1];
        for (const r of nb) {
          if (r < 0 || !reg[r] || L[r] !== L[q]) continue;
          const id = reg[r];
          reg[q] = id; areas[id]++; changed = true;
          if (x < boxes[4 * id]) boxes[4 * id] = x; if (x >= boxes[4 * id + 2]) boxes[4 * id + 2] = x + 1;
          if (y < boxes[4 * id + 1]) boxes[4 * id + 1] = y; if (y >= boxes[4 * id + 3]) boxes[4 * id + 3] = y + 1;
          break;
        }
      }
    }
    // barrier pixels without a same-colored neighbor form their own (tiny) regions
    for (let q = 0; q < N; q++) {
      if (reg[q]) continue;
      n++; reg[q] = n;
      const x = q % w, y = (q - x) / w;
      colors.push(L[q]); areas.push(1); boxes.push(x, y, x + 1, y + 1);
    }
  }
  return { reg, n, colorOf: Int32Array.from(colors), area: Int32Array.from(areas), box: Int32Array.from(boxes) };
}

/** Distance of every pixel to the nearest region border (or image border, or blocked pixel). */
export function innerDistance(L: Int32Array, w: number, h: number, blocked?: Uint8Array): Float32Array {
  const edge = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || (blocked && blocked[p])) { edge[p] = 1; continue; }
      const c = L[p];
      if (L[p - 1] !== c || L[p + 1] !== c || L[p - w] !== c || L[p + w] !== c) edge[p] = 1;
    }
  }
  const { dist2 } = edt(edge, w, h);
  return dist2.map(Math.sqrt);
}

function regionMax(values: Float32Array, R: Regions): Float32Array {
  const m = new Float32Array(R.n + 1).fill(-Infinity);
  for (let p = 0; p < R.reg.length; p++) if (values[p] > m[R.reg[p]]) m[R.reg[p]] = values[p];
  return m;
}

function regionMean(values: Float32Array, R: Regions): Float32Array {
  const s = new Float64Array(R.n + 1);
  for (let p = 0; p < R.reg.length; p++) s[R.reg[p]] += values[p];
  return Float32Array.from(s, (v, i) => (i ? v / Math.max(1, R.area[i]) : 0));
}

/** Bounding box of every color (x0, y0, x1, y1 exclusive), or null if the color is unused. */
function colorBoxes(L: Int32Array, w: number, h: number, k: number): (number[] | null)[] {
  const boxes: (number[] | null)[] = Array.from({ length: k }, () => null);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = L[y * w + x];
      const b = boxes[c];
      if (!b) boxes[c] = [x, y, x + 1, y + 1];
      else { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x >= b[2]) b[2] = x + 1; if (y >= b[3]) b[3] = y + 1; }
    }
  }
  return boxes;
}

/** Blur every color mask and reassign each pixel by argmax. Smaller sigma in focus, larger in
 *  the background (blended with t). Protected detail pixels keep their color. */
export function smoothEdges(L: Int32Array, w: number, h: number, k: number, sigmaFine: number, sigmaCoarse: number,
  t: Float32Array, protect?: Uint8Array): Int32Array {
  const best = new Float32Array(w * h).fill(-1);
  const out = new Int32Array(w * h);
  const boxes = colorBoxes(L, w, h, k);
  const margin = Math.ceil(4 * Math.max(sigmaFine, sigmaCoarse)) + 2;
  for (let a = 0; a < k; a++) {
    const b = boxes[a];
    if (!b) continue;
    const x0 = Math.max(0, b[0] - margin), y0 = Math.max(0, b[1] - margin);
    const x1 = Math.min(w, b[2] + margin), y1 = Math.min(h, b[3] + margin);
    const cw = x1 - x0, ch = y1 - y0;
    const m = new Float32Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) m[y * cw + x] = L[(y + y0) * w + x + x0] === a ? 1 : 0;
    const fine = gaussianBlur(m, cw, ch, sigmaFine);
    const coarse = sigmaCoarse === sigmaFine ? fine : gaussianBlur(m, cw, ch, sigmaCoarse);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const p = (y + y0) * w + x + x0, q = y * cw + x;
        const f = t[p] * fine[q] + (1 - t[p]) * coarse[q];
        if (f > best[p]) { best[p] = f; out[p] = a; }
      }
    }
  }
  if (protect) for (let p = 0; p < out.length; p++) if (protect[p]) out[p] = L[p];
  return out;
}

/** Mask of pixels belonging to small/narrow but high-contrast details (mouth, nostril, eye
 *  line). Contrast = ΔE2000 to the dominant color in a ring of about 3 px around the region,
 *  measured across narrow anti-aliasing fringes. In focus a little less contrast is needed. */
export function protectDetails(L0: Int32Array, w: number, h: number, dE: Float64Array, k: number, sal: Float32Array,
  minAreaPx: number, minRadiusPx: number, detailMinPx: number, detailRadiusPx: number, contrast: number,
  focusDetail?: { minPx: number; radiusPx: number; from: number }): Uint8Array {
  const R = connectedRegions(L0, w, h);
  const maxd = regionMax(innerDistance(L0, w, h), R);
  const salM = regionMean(sal, R);
  const protectedRegion = new Uint8Array(R.n + 1);
  const minDetail = Math.max(detailMinPx, DETAIL_AREA_FRACTION * minAreaPx);
  const rr = 3;
  // region pixel lists only for candidates
  const candidate = new Uint8Array(R.n + 1);
  for (let r = 1; r <= R.n; r++) {
    const endangered = R.area[r] < minAreaPx || maxd[r] + 0.5 < minRadiusPx;
    // optionally smaller details in the focus (an eye line), larger ones elsewhere
    let needArea = minDetail, needRadius = detailRadiusPx;
    if (focusDetail) {
      const f = Math.min(1, salM[r] / focusDetail.from);
      needArea += (focusDetail.minPx - needArea) * f;
      needRadius += (focusDetail.radiusPx - needRadius) * f;
    }
    if (endangered && R.area[r] >= needArea && maxd[r] + 0.5 >= needRadius) candidate[r] = 1;
  }
  const counts = new Int32Array(k);
  for (let r = 1; r <= R.n; r++) {
    if (!candidate[r]) continue;
    const own = R.colorOf[r];
    const bx0 = Math.max(0, R.box[4 * r] - rr), by0 = Math.max(0, R.box[4 * r + 1] - rr);
    const bx1 = Math.min(w, R.box[4 * r + 2] + rr), by1 = Math.min(h, R.box[4 * r + 3] + rr);
    const cw = bx1 - bx0, ch = by1 - by0;
    const ring = new Uint8Array(cw * ch);
    for (let y = R.box[4 * r + 1]; y < R.box[4 * r + 3]; y++) {
      for (let x = R.box[4 * r]; x < R.box[4 * r + 2]; x++) {
        if (R.reg[y * w + x] !== r) continue;
        for (let dy = -rr; dy <= rr; dy++) {
          for (let dx = -rr; dx <= rr; dx++) {
            if (dx * dx + dy * dy > rr * rr + rr) continue;
            const xx = x + dx, yy = y + dy;
            if (xx < bx0 || yy < by0 || xx >= bx1 || yy >= by1) continue;
            ring[(yy - by0) * cw + (xx - bx0)] = 1;
          }
        }
      }
    }
    counts.fill(0);
    let any = false;
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        if (!ring[y * cw + x]) continue;
        const c = L0[(y + by0) * w + x + bx0];
        if (c !== own) { counts[c]++; any = true; }
      }
    }
    if (!any) continue;
    let surrounding = 0;
    for (let c = 1; c < k; c++) if (counts[c] > counts[surrounding]) surrounding = c;
    const threshold = contrast * (1.15 - 0.3 * salM[r]);
    if (dE[own * k + surrounding] >= threshold) protectedRegion[r] = 1;
  }
  const mask = new Uint8Array(w * h);
  for (let p = 0; p < mask.length; p++) mask[p] = protectedRegion[R.reg[p]];
  return mask;
}

/** Dissolves regions that are too small or too narrow into their neighbors (nearest pixel). */
export function removeSmallRegions(L: Int32Array, w: number, h: number, sal: Float32Array, minAreaPx: number,
  minRadiusPx: number, focus: number, protect?: Uint8Array, maxIter = 8): Int32Array {
  const strength = Math.min(focus / 1.5, 1);
  for (let it = 0; it < maxIter; it++) {
    const R = connectedRegions(L, w, h);
    if (R.n <= 1) break;
    const maxd = regionMax(innerDistance(L, w, h), R);
    const salM = regionMean(sal, R);
    const share = protect ? regionMean(Float32Array.from(protect), R) : null;
    const small = new Uint8Array(R.n + 1);
    let anySmall = false;
    for (let r = 1; r <= R.n; r++) {
      // in focus regions may be somewhat smaller (up to 40 %) to preserve details
      const limit = minAreaPx * (1 - 0.4 * strength * salM[r]);
      let s = R.area[r] < limit || maxd[r] + 0.5 < minRadiusPx;
      if (share && share[r] >= 0.5) s = false; // high-contrast details are kept
      if (s) { small[r] = 1; anySmall = true; }
    }
    if (!anySmall) break;
    const keep = new Uint8Array(w * h);
    let anyKeep = false;
    for (let p = 0; p < keep.length; p++) if (!small[R.reg[p]]) { keep[p] = 1; anyKeep = true; }
    if (!anyKeep) break;
    const { nearest } = edt(keep, w, h);
    const next = new Int32Array(L.length);
    for (let p = 0; p < L.length; p++) next[p] = L[nearest[p]];
    L = next;
  }
  return L;
}

/** Removes the parts of regions that are narrower than the minimum width, even when the rest of
 *  the region is wide (a thin arm, a narrow neck, a sliver along a border): a pixel stays only if
 *  a circle of the minimum width that lies completely inside its region covers it – the parts a
 *  brush of that width can reach. The other pixels go to the nearest remaining region.
 *  Protected high-contrast details are kept. */
export function removeThinParts(L: Int32Array, w: number, h: number, minRadiusPx: number, protect?: Uint8Array,
  maxIter = 2): Int32Array {
  if (minRadiusPx <= 1) return L;
  const r2 = minRadiusPx * minRadiusPx;
  for (let it = 0; it < maxIter; it++) {
    const inner = innerDistance(L, w, h);
    // centers of circles that fit into their region
    const center = new Uint8Array(w * h);
    for (let p = 0; p < center.length; p++) if (inner[p] + 0.5 >= minRadiusPx) center[p] = 1;
    const { dist2, nearest } = edt(center, w, h);
    const keep = new Uint8Array(w * h);
    let removed = 0, anyKeep = false;
    for (let p = 0; p < keep.length; p++) {
      if ((protect && protect[p]) || (dist2[p] <= r2 && L[nearest[p]] === L[p])) { keep[p] = 1; anyKeep = true; } else removed++;
    }
    if (!removed || !anyKeep) break;
    const near = edt(keep, w, h).nearest;
    const next = new Int32Array(L.length);
    for (let p = 0; p < L.length; p++) next[p] = keep[p] ? L[p] : L[near[p]];
    L = next;
  }
  return L;
}

/** Finds regions that combine several same-colored sections which were separate in the
 *  original (e.g. two corners came close and smoothing closed the gap) and re-opens the
 *  separation with the original separating color. */
export function restoreSeparations(L: Int32Array, L0: Int32Array, w: number, h: number, dE: Float64Array, k: number,
  minAreaPx: number, contrast: number, maxRounds = 3): { L: Int32Array; separated: number } {
  const R0 = connectedRegions(L0, w, h);
  let separated = 0;
  L = L.slice();
  for (let round = 0; round < maxRounds; round++) {
    const R = connectedRegions(L, w, h);
    // overlap counts between final regions and original sections of the same color
    const overlap = new Map<number, number>();
    for (let p = 0; p < L.length; p++) {
      if (L[p] !== L0[p]) continue;
      const key = R.reg[p] * (R0.n + 1) + R0.reg[p];
      overlap.set(key, (overlap.get(key) ?? 0) + 1);
    }
    const seedsOf = new Map<number, number[]>();
    for (const [key, cnt] of overlap) {
      const r = Math.floor(key / (R0.n + 1)), c = key % (R0.n + 1);
      // only significant original sections that mostly ended up in the region
      if (R0.area[c] >= minAreaPx && cnt >= 0.5 * R0.area[c]) {
        if (!seedsOf.has(r)) seedsOf.set(r, []);
        seedsOf.get(r)!.push(c);
      }
    }
    let changed = false;
    for (const [r, seedIds] of seedsOf) {
      if (seedIds.length < 2) continue;
      const x0 = Math.max(0, R.box[4 * r] - 2), y0 = Math.max(0, R.box[4 * r + 1] - 2);
      const x1 = Math.min(w, R.box[4 * r + 2] + 2), y1 = Math.min(h, R.box[4 * r + 3] + 2);
      const cw = x1 - x0, ch = y1 - y0, cn = cw * ch;
      const inR = new Uint8Array(cn), seeds = new Uint8Array(cn), seedLabel = new Int32Array(cn);
      const seedSet = new Set(seedIds);
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          const p = (y + y0) * w + x + x0, q = y * cw + x;
          if (R.reg[p] !== r) continue;
          inR[q] = 1;
          if (seedSet.has(R0.reg[p])) { seeds[q] = 1; seedLabel[q] = R0.reg[p]; }
        }
      }
      const { nearest } = edt(seeds, cw, ch);
      const part = new Int32Array(cn);
      for (let q = 0; q < cn; q++) if (inR[q] && nearest[q] >= 0) part[q] = seedLabel[nearest[q]];
      // border between the parts (center line between the original sections)
      const border = new Uint8Array(cn);
      let anyBorder = false;
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          const q = y * cw + x;
          if (!part[q]) continue;
          if (x + 1 < cw && part[q + 1] && part[q + 1] !== part[q]) { border[q] = border[q + 1] = 1; anyBorder = true; }
          if (y + 1 < ch && part[q + cw] && part[q + cw] !== part[q]) { border[q] = border[q + cw] = 1; anyBorder = true; }
        }
      }
      if (!anyBorder) continue;
      const { dist2 } = edt(border, cw, ch);
      const a = R.colorOf[r];
      const band = new Uint8Array(cn);
      const counts = new Int32Array(k);
      let any = false;
      for (let q = 0; q < cn; q++) {
        if (dist2[q] <= 2.25 && inR[q] && !seeds[q]) {
          band[q] = 1;
          const c = L0[(Math.floor(q / cw) + y0) * w + (q % cw) + x0];
          if (c !== a) { counts[c]++; any = true; }
        }
      }
      if (!any) continue;
      let separator = 0;
      for (let c = 1; c < k; c++) if (counts[c] > counts[separator]) separator = c;
      if (dE[a * k + separator] < contrast) continue; // only a fine nuance – merging is fine
      const before = new Int32Array(cn);
      for (let q = 0; q < cn; q++) {
        const p = (Math.floor(q / cw) + y0) * w + (q % cw) + x0;
        before[q] = L[p];
        if (band[q]) L[p] = separator;
      }
      // skip the separation if it only creates a tiny, unpaintable separator piece
      const sub = new Int32Array(cn);
      for (let q = 0; q < cn; q++) sub[q] = L[(Math.floor(q / cw) + y0) * w + (q % cw) + x0] === separator ? 1 : 0;
      const pieces = connectedRegions(sub, cw, ch);
      const touched = new Set<number>();
      for (let q = 0; q < cn; q++) if (band[q]) touched.add(pieces.reg[q]);
      let pieceArea = 0;
      for (const id of touched) pieceArea += pieces.area[id];
      if (pieceArea < DETAIL_AREA_FRACTION * minAreaPx) {
        for (let q = 0; q < cn; q++) L[(Math.floor(q / cw) + y0) * w + (q % cw) + x0] = before[q];
        continue;
      }
      changed = true;
      separated++;
    }
    if (!changed) break;
  }
  return { L, separated };
}
