// Shape matching (experimental): the template should reproduce the areas of the original. The
// original areas are the detected objects (areas of one color, see objects.ts). For every area
// that matters – in the focus, large enough to paint and clearly different from its surroundings –
// the template is checked: does it have an area of that color with a similar shape there? If not
// (the white of an eye that became skin color, a round iris that came out as a blob), the shape of
// the original is imprinted into the template.

import { innerDistance } from "./regions";
import type { Objects } from "./objects";

export interface KeyArea {
  obj: number;   // object index
  host: number;  // the neighboring object with the longest shared border
  neighbors: number[]; // neighboring objects with at least 15 % of the border
  area: number;  // pixels
  box: [number, number, number, number]; // x0, y0, x1, y1 (exclusive)
}

/** Objects the template has to reproduce: at least `minAreaPx` large, in the focus (mean focus
 *  value ≥ `focusFrom`) and at least `contrast` (Lab) away from one of the neighbors they share at
 *  least 15 % of their border with (a dark outline between brown hair and the skin). */
export function keyAreas(o: Objects, w: number, h: number, minAreaPx: number, minRadiusPx: number, focusFrom: number,
  contrast: number): KeyArea[] {
  const inner = innerDistance(o.id, w, h);
  const radius = new Float32Array(o.n);
  for (let p = 0; p < inner.length; p++) if (inner[p] > radius[o.id[p]]) radius[o.id[p]] = inner[p];
  const adj: Map<number, number>[] = Array.from({ length: o.n }, () => new Map());
  const box = new Int32Array(4 * o.n);
  for (let a = 0; a < o.n; a++) { box[4 * a] = w; box[4 * a + 1] = h; box[4 * a + 2] = 0; box[4 * a + 3] = 0; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x, a = o.id[p];
    if (x < box[4 * a]) box[4 * a] = x;
    if (y < box[4 * a + 1]) box[4 * a + 1] = y;
    if (x + 1 > box[4 * a + 2]) box[4 * a + 2] = x + 1;
    if (y + 1 > box[4 * a + 3]) box[4 * a + 3] = y + 1;
    for (const q of [x + 1 < w ? p + 1 : -1, y + 1 < h ? p + w : -1]) {
      if (q < 0 || o.id[q] === a) continue;
      const b = o.id[q];
      adj[a].set(b, (adj[a].get(b) ?? 0) + 1); adj[b].set(a, (adj[b].get(a) ?? 0) + 1);
    }
  }
  const out: KeyArea[] = [];
  for (let a = 0; a < o.n; a++) {
    if (o.area[a] < minAreaPx || o.focus[a] < focusFrom) continue;
    let host = -1, best = -1, total = 0;
    for (const [b, len] of adj[a]) { total += len; if (len > best) { best = len; host = b; } }
    if (host < 0) continue;
    const neighbors = [...adj[a]].filter(([, len]) => len >= 0.15 * total).map(([b]) => b);
    const d = (b: number) => Math.hypot(o.lab[3 * a] - o.lab[3 * b], o.lab[3 * a + 1] - o.lab[3 * b + 1], o.lab[3 * a + 2] - o.lab[3 * b + 2]);
    if (neighbors.every((b) => d(b) < contrast)) continue;
    // a soft edge between two areas (anti-aliasing, a shadow fringe) is narrow and has a color
    // between theirs – unlike a drawn line, which differs from both sides
    if (radius[a] + 0.5 < minRadiusPx && isBlend(o.lab, a, neighbors, 0.5 * contrast)) continue;
    out.push({ obj: a, host, neighbors, area: o.area[a], box: [box[4 * a], box[4 * a + 1], box[4 * a + 2], box[4 * a + 3]] });
  }
  return out;
}

/** Whether the color of `a` lies within `tol` (Lab) of the line between the colors of two of the
 *  given neighbors, between them. */
function isBlend(lab: Float32Array, a: number, neighbors: number[], tol: number): boolean {
  for (let i = 0; i < neighbors.length; i++) for (let j = i + 1; j < neighbors.length; j++) {
    const b = neighbors[i], c = neighbors[j];
    let dot = 0, len2 = 0;
    for (let k = 0; k < 3; k++) {
      const u = lab[3 * c + k] - lab[3 * b + k];
      dot += (lab[3 * a + k] - lab[3 * b + k]) * u; len2 += u * u;
    }
    if (len2 <= 0) continue;
    const t = dot / len2;
    if (t < 0 || t > 1) continue;
    let d2 = 0;
    for (let k = 0; k < 3; k++) d2 += (lab[3 * a + k] - (lab[3 * b + k] + t * (lab[3 * c + k] - lab[3 * b + k]))) ** 2;
    if (d2 < tol * tol) return true;
  }
  return false;
}

const dist3 = (c: ArrayLike<number>, i: number, d: ArrayLike<number>, j: number) =>
  Math.hypot(c[3 * i] - d[3 * j], c[3 * i + 1] - d[3 * j + 1], c[3 * i + 2] - d[3 * j + 2]);

/** The palette must offer every important area a color of its own. Returns the colors (Lab) of the
 *  areas that would get the same palette color as a neighboring area (the belly of a dragon in the
 *  color of the sky behind it), or none within `tolerance`
 *  (Lab) of their own color (the white of an eye that became skin color) – at most `max`, the most
 *  important (large, in focus) first; an added color also serves the following areas. */
export function missingKeyColors(centers: Float32Array, keys: KeyArea[], o: Objects, tolerance: number, max: number): number[] {
  const C: number[] = Array.from(centers);
  const nearest = (lab: ArrayLike<number>, i: number) => {
    let best = -1, bd = Infinity;
    for (let c = 0; c < C.length / 3; c++) { const d = dist3(C, c, lab, i); if (d < bd) { bd = d; best = c; } }
    return best;
  };
  const out: number[] = [];
  for (const k of [...keys].sort((x, y) => y.area * o.focus[y.obj] - x.area * o.focus[x.obj])) {
    if (out.length >= 3 * max) break;
    const ca = nearest(o.lab, k.obj);
    if (k.neighbors.every((b) => nearest(o.lab, b) !== ca) && dist3(C, ca, o.lab, k.obj) < tolerance) continue;
    for (let c = 0; c < 3; c++) { C.push(o.lab[3 * k.obj + c]); out.push(o.lab[3 * k.obj + c]); }
  }
  return out;
}

/** Adds colors to a palette; candidate colors closer to an added color than to their own (by a
 *  small margin) go to it. */
export function addColors(m: { mapping: Int32Array; centers: Float32Array }, cand: Float32Array, candArea: Float64Array, add: number[]): void {
  const n0 = m.centers.length / 3;
  const C = Float32Array.from([...m.centers, ...add]);
  for (let c = 0; c < m.mapping.length; c++) {
    if (m.mapping[c] < 0 || candArea[c] <= 0) continue;
    let best = m.mapping[c], bd = dist3(cand, c, C, best) - 3;
    for (let f = n0; f < C.length / 3; f++) { const d = dist3(cand, c, C, f); if (d < bd) { bd = d; best = f; } }
    m.mapping[c] = best;
  }
  m.centers = C;
}

/** Number of connected pieces (4-neighborhood, at least `minPx` pixels) of the pixels inside `box`
 *  for which `inside` holds. */
export function countPieces(inside: (p: number) => boolean, box: [number, number, number, number], w: number, minPx: number): number {
  const [x0, y0, x1, y1] = box, cw = x1 - x0, ch = y1 - y0;
  const seen = new Uint8Array(cw * ch);
  const stack: number[] = [];
  let pieces = 0;
  for (let q0 = 0; q0 < cw * ch; q0++) {
    if (seen[q0] || !inside((y0 + ((q0 / cw) | 0)) * w + x0 + (q0 % cw))) continue;
    seen[q0] = 1; stack.push(q0);
    let size = 0;
    while (stack.length) {
      const q = stack.pop()!;
      size++;
      const x = q % cw, y = (q / cw) | 0;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
        const nq = ny * cw + nx;
        if (seen[nq] || !inside((y0 + ny) * w + x0 + nx)) continue;
        seen[nq] = 1; stack.push(nq);
      }
    }
    if (size >= minPx) pieces++;
  }
  return pieces;
}
