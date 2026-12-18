// Coloring pages for children (template without numbers): few, large, closed shapes.
// With drawn outlines the lines come first and the shapes between them are filled
// (closeGaps + lineArtRegions); without outlines the regions are merged along their weakest edges (mergeRegions).

import { deltaEMatrix } from "./color";
import { edt } from "./edt";
import { dilate, thin } from "./outlines";
import { connectedRegions, innerDistance, smoothEdges } from "./regions";

const N8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const;

/** Closes small gaps in drawn lines, so the shapes between them are really closed: every free
 *  end of a line is extended in its direction to the nearest other line (or the image border)
 *  if it is at most ~3 mm away. Returns the closed line mask. */
export function closeGaps(mask: Uint8Array, w: number, h: number, ppm: number): Uint8Array {
  const n = w * h;
  const lines = dilate(mask, w, h);
  const skel = thin(lines, w, h);
  const out = lines.slice();
  const maxGap = Math.max(4, 3 * ppm);
  const back = Math.max(4, Math.round(1.2 * ppm)); // ends of shorter branches are thinning debris
  const half = Math.max(1, Math.round(0.2 * ppm));
  const R = Math.ceil(maxGap);
  const nbs = (p: number): number[] => {
    const x = p % w, y = (p - x) / w, r: number[] = [];
    for (const [dx, dy] of N8) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h && skel[yy * w + xx]) r.push(yy * w + xx);
    }
    return r;
  };
  // geodesic distance inside the lines (to tell the own line apart from other lines)
  const geo = new Int32Array(n).fill(-1);
  const touched: number[] = [];
  const queue = new Int32Array(n);
  const geoCap = Math.ceil(4 * maxGap);

  const stamp = (x0: number, y0: number, x1: number, y1: number) => {
    const steps = Math.ceil(2 * Math.hypot(x1 - x0, y1 - y0)) + 1;
    for (let t = 0; t <= steps; t++) {
      const cx = x0 + ((x1 - x0) * t) / steps, cy = y0 + ((y1 - y0) * t) / steps;
      for (let dy = -half; dy <= half; dy++) for (let dx = -half; dx <= half; dx++) {
        if (dx * dx + dy * dy > half * half + 0.5) continue;
        const x = Math.round(cx + dx), y = Math.round(cy + dy);
        if (x >= 0 && y >= 0 && x < w && y < h) out[y * w + x] = 1;
      }
    }
  };

  const adjacent = (a: number, b: number) => Math.abs(a % w - b % w) <= 1 && Math.abs(Math.floor(a / w) - Math.floor(b / w)) <= 1;
  // the next pixel along a line (or -1 at a junction / the end); `seen` = pixels walked so far
  const step = (cur: number, seen: Set<number>): number => {
    const c = nbs(cur).filter((q) => !seen.has(q));
    if (c.length === 1) return c[0];
    if (c.length === 2 && adjacent(c[0], c[1])) return c.find((q) => q % w === cur % w || Math.floor(q / w) === Math.floor(cur / w)) ?? c[0];
    return -1;
  };
  for (let e = 0; e < n; e++) {
    if (!skel[e]) continue;
    const ne = nbs(e);
    if (!(ne.length === 1 || (ne.length === 2 && adjacent(ne[0], ne[1])))) continue;
    // walk back along the line to find its direction
    const seen = new Set<number>([e]);
    let cur = e, steps = 0;
    while (steps < back) {
      const next = step(cur, seen);
      if (next < 0) break;
      for (const q of nbs(cur)) seen.add(q); // skip staircase neighbors
      cur = next; steps++;
    }
    if (steps < back) continue;
    const ex = e % w, ey = (e - ex) / w;
    let dx = ex - cur % w, dy = ey - Math.floor(cur / w);
    const dl = Math.hypot(dx, dy) || 1;
    dx /= dl; dy /= dl;
    // geodesic distances from the end along its own line
    for (const p of touched) geo[p] = -1;
    touched.length = 0;
    let head = 0, tail = 0;
    queue[tail++] = e; geo[e] = 0; touched.push(e);
    while (head < tail) {
      const q = queue[head++];
      if (geo[q] >= geoCap) continue;
      const x = q % w, y = (q - x) / w;
      for (const [ox, oy] of N8) {
        const xx = x + ox, yy = y + oy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const r = yy * w + xx;
        if (!lines[r] || geo[r] >= 0) continue;
        geo[r] = geo[q] + 1; touched.push(r); queue[tail++] = r;
      }
    }
    // nearest line pixel ahead that does not belong to the own line
    let best = -1, bestD = Infinity;
    for (let oy = -R; oy <= R; oy++) for (let ox = -R; ox <= R; ox++) {
      const d = Math.hypot(ox, oy);
      if (d > maxGap || d < 1.5 || d >= bestD) continue;
      if ((ox * dx + oy * dy) / d < 0.7) continue; // within ±45° of the line direction
      const x = ex + ox, y = ey + oy;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const q = y * w + x;
      if (!lines[q]) continue;
      if (geo[q] >= 0 && geo[q] <= 2.5 * d + 2 * half + 3) continue; // part of the own line
      best = q; bestD = d;
    }
    // ... or the image border
    const tb = Math.min(dx > 0 ? (w - 0.5 - ex) / dx : dx < 0 ? (ex + 0.5) / -dx : Infinity,
      dy > 0 ? (h - 0.5 - ey) / dy : dy < 0 ? (ey + 0.5) / -dy : Infinity);
    if (tb <= maxGap && tb < bestD) stamp(ex, ey, ex + dx * (tb + 1), ey + dy * (tb + 1));
    else if (best >= 0) {
      const bx = best % w, by = (best - bx) / w, bl = Math.hypot(bx - ex, by - ey);
      stamp(ex, ey, bx + (bx - ex) / bl, by + (by - ey) / bl);
    }
  }
  return out;
}

/** Shapes between the (closed) drawn lines. Every shape gets the tone that covers most of it;
 *  shading without a line of its own disappears. Shapes smaller than `minArea` and the lines
 *  themselves are given to the neighboring shapes, which then meet in the middle of each line.
 *  With `colorEdges`, larger areas of a clearly different color (ΔE2000 ≥ `contrast`) inside a
 *  shape stay separate shapes. Shapes narrower than 2 × `minRadius` cannot be colored (the lines
 *  would cover them) and are given to their neighbors as well; shapes narrower than 2 ×
 *  `inkRadius` (hairline gaps between two lines) are returned in `narrow`, to be inked. `L` =
 *  color index per pixel, `lab` = Lab colors of the indices. Returns the shape id per pixel
 *  (0..n−1) and the color of every shape. */
export function lineArtRegions(lines: Uint8Array, L: Int32Array, lab: Float32Array, w: number, h: number,
  minArea: number, minRadius: number, inkRadius: number, colorEdges: boolean, contrast: number):
  { R: Int32Array; colorOf: Int32Array; n: number; narrow: Uint8Array } {
  const N = w * h, k = lab.length / 3;
  const shapes = connectedRegions(Int32Array.from(lines), w, h);
  const isLine = (p: number) => lines[p] === 1;
  // majority color of every shape (only pixels between the lines)
  const hist = new Map<number, Float64Array>();
  for (let p = 0; p < N; p++) {
    if (isLine(p)) continue;
    const r = shapes.reg[p];
    if (shapes.area[r] < minArea) continue;
    let hst = hist.get(r);
    if (!hst) { hst = new Float64Array(k); hist.set(r, hst); }
    hst[L[p]]++;
  }
  // the main tone: with a fine palette one tone is spread over several barely different colors,
  // so every color also collects the votes of its close neighbors (ΔE2000 < 6)
  const dE = deltaEMatrix(lab, k);
  const dominant = (hst: Float64Array) => {
    let best = 0, bestVotes = -1;
    for (let c = 0; c < k; c++) {
      if (!hst[c]) continue;
      let v = 0;
      for (let c2 = 0; c2 < k; c2++) if (dE[c * k + c2] < 6) v += hst[c2];
      if (v > bestVotes) { bestVotes = v; best = c; }
    }
    return best;
  };
  const major = new Int32Array(shapes.n + 1).fill(-1);
  for (const [r, hst] of hist) major[r] = dominant(hst);
  // provisional ids: shape ids, or new ids for kept color areas inside a shape
  const id = new Int32Array(N);
  const colorOf: number[] = [-1];
  const parentOf: number[] = [0]; // for color areas: the shape they lie in
  const shapeId = new Int32Array(shapes.n + 1);
  for (let r = 1; r <= shapes.n; r++) if (major[r] >= 0) { shapeId[r] = colorOf.length; colorOf.push(major[r]); parentOf.push(0); }
  for (let p = 0; p < N; p++) if (!isLine(p)) id[p] = shapeId[shapes.reg[p]];
  if (colorEdges) {
    // areas clearly different from the shape's main tone; barely different colors count as one
    // tone (group leader: first color closer than ΔE2000 6)
    const leader = Int32Array.from({ length: k }, (_, c) => c);
    for (let c = 1; c < k; c++) for (let c2 = 0; c2 < c; c2++) if (leader[c2] === c2 && dE[c * k + c2] < 6) { leader[c] = c2; break; }
    const key = new Int32Array(N).fill(-1);
    for (let p = 0; p < N; p++) {
      if (id[p] && dE[L[p] * k + colorOf[id[p]]] >= contrast) key[p] = id[p] * k + leader[L[p]];
    }
    const parts = connectedRegions(key, w, h);
    const partHist = new Map<number, Float64Array>();
    for (let p = 0; p < N; p++) {
      const q = parts.reg[p];
      if (key[p] < 0 || parts.area[q] < minArea) continue;
      let hst = partHist.get(q);
      if (!hst) { hst = new Float64Array(k); partHist.set(q, hst); }
      hst[L[p]]++;
    }
    const newId = new Int32Array(parts.n + 1);
    for (const [q, hst] of partHist) {
      newId[q] = colorOf.length; colorOf.push(dominant(hst)); parentOf.push(Math.floor(parts.colorOf[q] / k));
    }
    for (let p = 0; p < N; p++) { const q = newId[parts.reg[p]]; if (q && id[p]) id[p] = q; }
  }
  // too narrow shapes (slivers along the lines, thin shading strips): color areas go back to
  // their shape, other shapes to the neighbors
  const radius = new Float32Array(colorOf.length);
  const dist = innerDistance(id, w, h);
  for (let p = 0; p < N; p++) if (id[p] && dist[p] > radius[id[p]]) radius[id[p]] = dist[p];
  const narrow = new Uint8Array(N);
  // color areas inside a shape (cheeks, a heart) only border thin color edges: a lower minimum
  const minColorRadius = 0.6 * minRadius;
  for (let p = 0; p < N; p++) {
    const v = id[p];
    if (!v || radius[v] >= (parentOf[v] ? minColorRadius : minRadius)) continue;
    if (!parentOf[v] && radius[v] < inkRadius) narrow[p] = 1;
    id[p] = parentOf[v] && radius[parentOf[v]] >= minRadius ? parentOf[v] : 0;
  }
  // removed shapes go as a whole to the neighbor most of their pixels are closest to (split
  // pixel by pixel, the new border would zigzag through them); the lines are split between the
  // shapes on both sides, so the shapes meet in the middle of each line
  const keep = Uint8Array.from(id, (v) => (v ? 1 : 0));
  const { nearest } = edt(keep, w, h);
  const votes = new Map<number, Map<number, number>>();
  for (let p = 0; p < N; p++) {
    if (id[p] || isLine(p) || nearest[p] < 0) continue;
    const r = shapes.reg[p], t = id[nearest[p]];
    let m = votes.get(r);
    if (!m) { m = new Map(); votes.set(r, m); }
    m.set(t, (m.get(t) ?? 0) + 1);
  }
  const target = new Map<number, number>();
  for (const [r, m] of votes) target.set(r, [...m.entries()].sort((a, b) => b[1] - a[1])[0][0]);
  for (let p = 0; p < N; p++) {
    if (id[p] || nearest[p] < 0) continue;
    id[p] = isLine(p) ? id[nearest[p]] : target.get(shapes.reg[p]) ?? id[nearest[p]];
  }
  // compact ids 0..n−1 (only shapes that still own pixels)
  const remap = new Int32Array(colorOf.length).fill(-1);
  const colors: number[] = [];
  const R = new Int32Array(N);
  for (let p = 0; p < N; p++) {
    const v = id[p];
    if (remap[v] < 0) { remap[v] = colors.length; colors.push(Math.max(0, colorOf[v])); }
    R[p] = remap[v];
  }
  return { R, colorOf: Int32Array.from(colors), n: colors.length, narrow };
}

/** All "ink" of the picture: starting from the detected outlines, every connected pixel in the
 *  color of the lines is added (Euclidean Lab distance < `tol`) – complete strokes, but also dark
 *  areas such as pupils or a helmet visor. Falls back to the outlines if the color spreads over
 *  a large part of the picture (e.g. a dark background). */
export function followLineColor(mask: Uint8Array, lab: Float32Array, w: number, h: number,
  lineLab: [number, number, number], tol: number): Uint8Array {
  const n = w * h;
  const ink = mask.slice();
  const stack = new Int32Array(n);
  let top = 0, count = 0;
  for (let p = 0; p < n; p++) if (mask[p]) { stack[top++] = p; count++; }
  const close = (p: number) =>
    Math.hypot(lab[3 * p] - lineLab[0], lab[3 * p + 1] - lineLab[1], lab[3 * p + 2] - lineLab[2]) < tol;
  while (top) {
    const q = stack[--top];
    const x = q % w, y = (q - x) / w;
    for (const [dx, dy] of N8) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const r = yy * w + xx;
      if (ink[r] || !close(r)) continue;
      ink[r] = 1; count++; stack[top++] = r;
    }
  }
  return count > 0.4 * n ? mask.slice() : ink;
}

/** Cleans up the ink: small breaks and hairline gaps are closed (morphological closing with a
 *  disc of radius `r`), tiny light holes in it are filled and tiny specks of ink removed. */
export function cleanInk(ink: Uint8Array, w: number, h: number, r: number, minArea: number): Uint8Array {
  const n = w * h;
  const grown = Uint8Array.from(edt(ink, w, h).dist2, (d) => (d <= r * r ? 1 : 0));
  const outside = edt(Uint8Array.from(grown, (v) => 1 - v), w, h).dist2;
  const closed = Uint8Array.from(outside, (d) => (d > r * r ? 1 : 0));
  for (let p = 0; p < n; p++) if (ink[p]) closed[p] = 1;
  // tiny holes and specks (8-connected ink, 4-connected holes – see connectedRegions)
  const parts = connectedRegions(Int32Array.from(closed), w, h);
  const atBorder = new Uint8Array(parts.n + 1);
  for (let x = 0; x < w; x++) { atBorder[parts.reg[x]] = 1; atBorder[parts.reg[(h - 1) * w + x]] = 1; }
  for (let y = 0; y < h; y++) { atBorder[parts.reg[y * w]] = 1; atBorder[parts.reg[y * w + w - 1]] = 1; }
  for (let p = 0; p < n; p++) {
    const q = parts.reg[p];
    if (parts.area[q] < minArea && !(parts.colorOf[q] === 0 && atBorder[q])) closed[p] = 1 - parts.colorOf[q];
  }
  return closed;
}

/** Binary min-heap of merge candidates (cost, region a, region b, versions of a and b). */
export class MergeHeap {
  private cost: number[] = []; private data: number[][] = [];
  get size(): number { return this.cost.length; }
  push(c: number, item: number[]): void {
    this.cost.push(c); this.data.push(item);
    let i = this.cost.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.cost[p] <= this.cost[i]) break;
      [this.cost[p], this.cost[i]] = [this.cost[i], this.cost[p]];
      [this.data[p], this.data[i]] = [this.data[i], this.data[p]];
      i = p;
    }
  }
  pop(): number[] {
    const top = this.data[0];
    const lc = this.cost.pop()!, ld = this.data.pop()!;
    if (this.cost.length) {
      this.cost[0] = lc; this.data[0] = ld;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < this.cost.length && this.cost[l] < this.cost[m]) m = l;
        if (r < this.cost.length && this.cost[r] < this.cost[m]) m = r;
        if (m === i) break;
        [this.cost[m], this.cost[i]] = [this.cost[i], this.cost[m]];
        [this.data[m], this.data[i]] = [this.data[i], this.data[m]];
        i = m;
      }
    }
    return top;
  }
}

/** Coloring page from a picture without drawn lines: the regions of `L` are merged until at most
 *  `maxRegions` are left. Merged first are small regions and regions whose actual colors (mean of
 *  `lab`, the smoothed picture) are similar – shading and nuances –, while strong edges between
 *  objects stay until the end (Ward-like cost: area-weighted squared color difference, eased by a
 *  long shared border); regions too small or too narrow to color go first. Small regions that stand out strongly from all neighbors (an eye, a nose)
 *  are kept and do not count against the limit. Every region gets the palette color (`centers`) closest to its mean color.
 *  Returns the region id per pixel (0..n−1) and the color of every region. */
export function mergeRegions(L: Int32Array, lab: Float32Array, w: number, h: number, maxRegions: number,
  centers: Float32Array, minArea: number, minRadius: number, detailMin: number, detailMax: number, detailContrast: number):
  { R: Int32Array; colorOf: Int32Array; n: number } {
  const R0 = connectedRegions(L, w, h);
  const n = R0.n;
  // too narrow to color between thick lines: merged first, like too small regions
  const radius = new Float32Array(n + 1);
  const inner = innerDistance(R0.reg, w, h);
  for (let p = 0; p < L.length; p++) if (inner[p] > radius[R0.reg[p]]) radius[R0.reg[p]] = inner[p];
  const area = new Float64Array(n + 1), sum = new Float64Array(3 * (n + 1)), perim = new Float64Array(n + 1);
  for (let p = 0; p < L.length; p++) {
    const r = R0.reg[p];
    area[r]++;
    sum[3 * r] += lab[3 * p]; sum[3 * r + 1] += lab[3 * p + 1]; sum[3 * r + 2] += lab[3 * p + 2];
  }
  const adj: Map<number, number>[] = Array.from({ length: n + 1 }, () => new Map());
  const link = (a: number, b: number) => {
    adj[a].set(b, (adj[a].get(b) ?? 0) + 1); adj[b].set(a, (adj[b].get(a) ?? 0) + 1);
    perim[a]++; perim[b]++;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x, a = R0.reg[p];
    if (x + 1 < w && R0.reg[p + 1] !== a) link(a, R0.reg[p + 1]);
    if (y + 1 < h && R0.reg[p + w] !== a) link(a, R0.reg[p + w]);
  }
  // shading changes mostly the lightness of a color, the border between two objects mostly the
  // hue: lightness differences count less
  const LW = 0.6;
  const dist = (a: number, b: number) => Math.hypot(
    LW * (sum[3 * a] / area[a] - sum[3 * b] / area[b]), sum[3 * a + 1] / area[a] - sum[3 * b + 1] / area[b],
    sum[3 * a + 2] / area[a] - sum[3 * b + 2] / area[b]);
  // details: small regions that differ strongly from every neighbor (full Lab distance: a dark
  // eye on a light face differs mostly in lightness)
  const fullDist = (a: number, b: number) => Math.hypot(
    sum[3 * a] / area[a] - sum[3 * b] / area[b], sum[3 * a + 1] / area[a] - sum[3 * b + 1] / area[b],
    sum[3 * a + 2] / area[a] - sum[3 * b + 2] / area[b]);
  const isDetail = (a: number) => {
    if (area[a] < detailMin || area[a] > detailMax) return false;
    for (const b of adj[a].keys()) if (fullDist(a, b) < detailContrast) return false;
    return adj[a].size > 0;
  };
  const cost = (a: number, b: number) => {
    const small = Math.min(area[a], area[b]);
    const detail = isDetail(a) || isDetail(b);
    // unpaintable (too small or too narrow): merge first, into the most similar neighbor
    if ((small < minArea || radius[a] < minRadius || radius[b] < minRadius) && !detail) return dist(a, b) * 1e-6;
    const d = dist(a, b);
    const share = adj[a].get(b)! / Math.min(perim[a], perim[b]); // 0..1: how much of the smaller region's border is shared
    let c = (area[a] * area[b]) / (area[a] + area[b]) * d * d / (0.5 + share);
    if (detail) c *= 1000; // details (eyes, nose, mouth) merge only when nothing else is left
    return c;
  };
  const version = new Int32Array(n + 1);
  const parent = Int32Array.from({ length: n + 1 }, (_, i) => i);
  const heap = new MergeHeap();
  for (let a = 1; a <= n; a++) for (const b of adj[a].keys()) if (a < b) heap.push(cost(a, b), [a, b, 0, 0]);
  let count = n;
  // details do not count against the limit (but at most twice the limit of them)
  let details = 0;
  for (let a = 1; a <= n; a++) if (isDetail(a)) details++;
  const target = maxRegions + Math.min(details, 2 * maxRegions);
  while (heap.size && count > target) {
    const [a, b, va, vb] = heap.pop();
    if (version[a] !== va || version[b] !== vb || parent[a] !== a || parent[b] !== b) continue;
    // details (eyes, nose, mouth, spots) are kept and do not count against the limit – unless a
    // picture has far too many of them
    if (isDetail(a) || isDetail(b)) continue;
    // merge the smaller region into the larger one
    const [keep, gone] = area[a] >= area[b] ? [a, b] : [b, a];
    const shared = adj[keep].get(gone) ?? 0;
    parent[gone] = keep;
    area[keep] += area[gone];
    for (let c = 0; c < 3; c++) sum[3 * keep + c] += sum[3 * gone + c];
    perim[keep] += perim[gone] - 2 * shared;
    adj[keep].delete(gone);
    for (const [t, len] of adj[gone]) {
      if (t === keep) continue;
      adj[t].delete(gone);
      adj[keep].set(t, (adj[keep].get(t) ?? 0) + len);
      adj[t].set(keep, (adj[t].get(keep) ?? 0) + len);
    }
    adj[gone].clear();
    count--;
    // all candidates around the merged region are outdated (sizes, colors, details): new versions
    version[keep]++;
    for (const t of adj[keep].keys()) version[t]++;
    for (const t of adj[keep].keys()) for (const u of adj[t].keys()) {
      const [x, y] = t < u ? [t, u] : [u, t];
      heap.push(cost(x, y), [x, y, version[x], version[y]]);
    }
  }
  const root = (r: number): number => {
    while (parent[r] !== r) { parent[r] = parent[parent[r]]; r = parent[r]; }
    return r;
  };
  // compact ids and palette colors
  const id = new Int32Array(n + 1).fill(-1);
  const colorOf: number[] = [];
  const k = centers.length / 3;
  for (let r = 1; r <= n; r++) {
    const q = root(r);
    if (id[q] >= 0) continue;
    id[q] = colorOf.length;
    const m = [sum[3 * q] / area[q], sum[3 * q + 1] / area[q], sum[3 * q + 2] / area[q]];
    let best = 0, bd = Infinity;
    for (let c = 0; c < k; c++) {
      const d = (centers[3 * c] - m[0]) ** 2 + (centers[3 * c + 1] - m[1]) ** 2 + (centers[3 * c + 2] - m[2]) ** 2;
      if (d < bd) { bd = d; best = c; }
    }
    colorOf.push(best);
  }
  const R = Int32Array.from(R0.reg, (r) => id[root(r)]);
  return { R, colorOf: Int32Array.from(colorOf), n: colorOf.length };
}

/** Smooths the borders of a region map (calm curves instead of pixel steps and wiggles) and gives
 *  fragments smaller than `minArea` that the smoothing leaves behind to their neighbors. */
export function smoothRegions(R: Int32Array, n: number, w: number, h: number, sigma: number, minArea: number): Int32Array {
  const ones = new Float32Array(w * h).fill(1);
  const S = smoothEdges(R, w, h, n, sigma, sigma, ones);
  const parts = connectedRegions(S, w, h);
  const keep = Uint8Array.from(parts.reg, (q) => (parts.area[q] >= minArea ? 1 : 0));
  const { nearest } = edt(keep, w, h);
  return Int32Array.from(S, (v, p) => (keep[p] || nearest[p] < 0 ? v : S[nearest[p]]));
}
