// Object detection (experimental): the picture is divided into objects before the template is
// shaped, so regions are shaped within objects and object borders stay lines. The focus map
// decides where objects are recognized: in the background, neighboring areas merge even across
// clear color differences (it becomes one or a few large objects); in the focus, only nuances
// and shading merge, so the cup, the steam and the dragon remain objects of their own.

import { MergeHeap } from "./coloring";
import { connectedRegions, innerDistance } from "./regions";

export interface Objects {
  id: Int32Array;      // object id per pixel (0..n−1)
  n: number;
  area: Float64Array;  // pixels per object
  lab: Float32Array;   // mean color per object (3 per object)
  focus: Float32Array; // mean focus value per object
}

export interface ObjectOptions {
  focusThreshold: number;      // color difference (Lab) that still merges in the focus
  backgroundThreshold: number; // ... in the background
  focusFrom: number;           // focus value from which on the focus threshold applies
  minAreaPx: number;           // smaller areas always merge (noise, anti-aliasing fringes)
}

/** Objects from a fine color map `L` (e.g. the candidate colors): connected areas of equal color
 *  are merged along their weakest borders (Ward-like cost: area-weighted squared color difference
 *  of the mean colors, eased by a long shared border). Two areas merge only while their colors
 *  differ by less than a threshold between `focusThreshold` (in focus) and `backgroundThreshold`
 *  (background), interpolated by the focus value of the more focused of the two. */
export function detectObjects(L: Int32Array, lab: Float32Array, sal: Float32Array, w: number, h: number,
  opt: ObjectOptions): Objects {
  const R0 = connectedRegions(L, w, h);
  const n = R0.n;
  const area = new Float64Array(n + 1), sum = new Float64Array(3 * (n + 1)), fsum = new Float64Array(n + 1);
  const perim = new Float64Array(n + 1);
  for (let p = 0; p < L.length; p++) {
    const r = R0.reg[p];
    area[r]++;
    sum[3 * r] += lab[3 * p]; sum[3 * r + 1] += lab[3 * p + 1]; sum[3 * r + 2] += lab[3 * p + 2];
    fsum[r] += sal[p];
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
  const dist = (a: number, b: number) => Math.hypot(sum[3 * a] / area[a] - sum[3 * b] / area[b],
    sum[3 * a + 1] / area[a] - sum[3 * b + 1] / area[b], sum[3 * a + 2] / area[a] - sum[3 * b + 2] / area[b]);
  const threshold = (a: number, b: number) => {
    // the smaller of the two also counts as in focus if it borders something in the focus (half of
    // that focus value): the outline of a face does not merge into the background behind it
    const small = area[a] < area[b] ? a : b;
    let near = 0;
    for (const t of adj[small].keys()) if (t !== a && t !== b) near = Math.max(near, fsum[t] / area[t]);
    const f = Math.min(1, Math.max(fsum[a] / area[a], fsum[b] / area[b], 0.5 * near) / opt.focusFrom);
    const s = f * f * (3 - 2 * f); // smoothstep
    return opt.backgroundThreshold + (opt.focusThreshold - opt.backgroundThreshold) * s;
  };
  /** Merge cost, or Infinity if the two must stay apart. */
  const cost = (a: number, b: number) => {
    const d = dist(a, b);
    if (Math.min(area[a], area[b]) < opt.minAreaPx) return d * 1e-6; // noise first, into the most similar neighbor
    if (d > threshold(a, b)) return Infinity;
    const share = adj[a].get(b)! / Math.min(perim[a], perim[b]);
    return (area[a] * area[b]) / (area[a] + area[b]) * d * d / (0.5 + share);
  };
  const version = new Int32Array(n + 1);
  const parent = Int32Array.from({ length: n + 1 }, (_, i) => i);
  const heap = new MergeHeap();
  const push = (a: number, b: number) => {
    const [x, y] = a < b ? [a, b] : [b, a];
    const c = cost(x, y);
    if (c < Infinity) heap.push(c, [x, y, version[x], version[y]]);
  };
  for (let a = 1; a <= n; a++) for (const b of adj[a].keys()) if (a < b) push(a, b);
  while (heap.size) {
    const [a, b, va, vb] = heap.pop();
    if (version[a] !== va || version[b] !== vb || parent[a] !== a || parent[b] !== b) continue;
    const [keep, gone] = area[a] >= area[b] ? [a, b] : [b, a];
    const shared = adj[keep].get(gone) ?? 0;
    parent[gone] = keep;
    area[keep] += area[gone];
    fsum[keep] += fsum[gone];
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
    version[keep]++;
    for (const t of adj[keep].keys()) version[t]++;
    for (const t of adj[keep].keys()) for (const u of adj[t].keys()) push(t, u);
  }
  const root = (r: number): number => {
    while (parent[r] !== r) { parent[r] = parent[parent[r]]; r = parent[r]; }
    return r;
  };
  const idOf = new Int32Array(n + 1).fill(-1);
  const areas: number[] = [], labs: number[] = [], foci: number[] = [];
  for (let r = 1; r <= n; r++) {
    const q = root(r);
    if (idOf[q] >= 0) continue;
    idOf[q] = areas.length;
    areas.push(area[q]);
    labs.push(sum[3 * q] / area[q], sum[3 * q + 1] / area[q], sum[3 * q + 2] / area[q]);
    foci.push(fsum[q] / area[q]);
  }
  const id = Int32Array.from(R0.reg, (r) => idOf[root(r)]);
  return { id, n: areas.length, area: Float64Array.from(areas), lab: Float32Array.from(labs), focus: Float32Array.from(foci) };
}

/** Objects that are narrower than `minRadiusPx` everywhere are absorbed by the neighboring object
 *  they share the longest border with – usually the object around them (the inner wall of a cup
 *  inside its rim). Objects that differ strongly from that object (`detailContrast`, Lab: the dark
 *  coffee in the cup, an eye) stay. Returns the new object per
 *  pixel, which pixels changed their object (they take the color of the new object) and which
 *  objects stayed although narrower than the brush, because they stand out from the object they
 *  lie in (`details`: a closed eye in the face). */
export function absorbNarrowObjects(o: Objects, w: number, h: number, minRadiusPx: number, detailContrast: number,
  maxPasses = 4): { id: Int32Array; moved: Uint8Array; details: Uint8Array } {
  let id = o.id;
  const parent = Int32Array.from({ length: o.n }, (_, i) => i);
  const root = (r: number): number => {
    while (parent[r] !== r) { parent[r] = parent[parent[r]]; r = parent[r]; }
    return r;
  };
  const area = Float64Array.from(o.area), lab = o.lab; // the host keeps its color
  const standsOut = new Uint8Array(o.n);
  for (let pass = 0; pass < maxPasses; pass++) {
    const radius = new Float32Array(o.n);
    const inner = innerDistance(id, w, h);
    for (let p = 0; p < id.length; p++) if (inner[p] > radius[id[p]]) radius[id[p]] = inner[p];
    const adj: Map<number, number>[] = Array.from({ length: o.n }, () => new Map());
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = y * w + x, a = id[p];
      for (const q of [x + 1 < w ? p + 1 : -1, y + 1 < h ? p + w : -1]) {
        if (q < 0 || id[q] === a) continue;
        const b = id[q];
        adj[a].set(b, (adj[a].get(b) ?? 0) + 1); adj[b].set(a, (adj[b].get(a) ?? 0) + 1);
      }
    }
    const dist = (a: number, b: number) => Math.hypot(lab[3 * a] - lab[3 * b], lab[3 * a + 1] - lab[3 * b + 1], lab[3 * a + 2] - lab[3 * b + 2]);
    let changed = false;
    // narrowest first.
    // An object that lies inside another one (at least 75 % of its border) may be wider: up to
    // 2.5 × the limit (the inner wall of a cup inside its rim)
    const enclosed = (a: number) => {
      let total = 0, most = 0;
      for (const len of adj[a].values()) { total += len; most = Math.max(most, len); }
      return most >= 0.75 * total;
    };
    const order = [...new Set(id)].filter((a) => adj[a].size
      && radius[a] + 0.5 < (enclosed(a) ? 2.5 : 1) * minRadiusPx).sort((a, b) => radius[a] - radius[b]);
    // a host may absorb several objects in one pass; an object that has just grown waits for the
    // next pass before it can be absorbed itself
    const grown = new Uint8Array(o.n);
    // the background: the largest object at the image border. A narrow part of the motif (a horn)
    // is not absorbed by it – that would delete it – but by its neighbor within the motif
    const atBorder = new Uint8Array(o.n);
    for (let x = 0; x < w; x++) { atBorder[id[x]] = 1; atBorder[id[(h - 1) * w + x]] = 1; }
    for (let y = 0; y < h; y++) { atBorder[id[y * w]] = 1; atBorder[id[y * w + w - 1]] = 1; }
    let background = -1;
    for (let a = 0; a < o.n; a++) if (atBorder[a] && (background < 0 || area[a] > area[background])) background = a;
    for (const a of order) {
      if (grown[a] || parent[a] !== a) continue;
      let host = -1, best = -1;
      for (const [b, len] of adj[a]) if (b !== background && len > best) { best = len; host = b; }
      if (host < 0) host = background; // only the background around it (a small star in the sky)
      if (host < 0) continue;
      // a narrow object that stands out clearly from the object around it stays (the dark coffee
      // inside the white rim, the dark cover of a book next to its pages)
      if (dist(a, host) >= detailContrast) { standsOut[a] = enclosed(a) ? 1 : 0; continue; }
      host = root(host);
      if (host === a) continue;
      parent[a] = host;
      area[host] += area[a];
      grown[host] = 1;
      changed = true;
    }
    if (!changed) break;
    id = Int32Array.from(id, (v) => root(v));
  }
  const moved = Uint8Array.from(id, (v, p) => (v !== o.id[p] ? 1 : 0));
  const details = Uint8Array.from(standsOut, (v, a) => (v && root(a) === a ? 1 : 0));
  return { id, moved, details };
}

/** Pieces of a (object, color) label map smaller than `maxAreaPx` – or narrower than `minRadiusPx`
 *  everywhere (a strip along a border) – that touch an area of the same color in another object
 *  are merged into it (the one with the longest shared border): an object border that only cuts a
 *  small piece or a strip off an area of one color is no useful line. */
export function mergeFragments(J: Int32Array, labelColor: number[], w: number, h: number, maxAreaPx: number, passes = 2,
  minRadiusPx = 0): Int32Array {
  for (let pass = 0; pass < passes; pass++) {
    const R = connectedRegions(J, w, h);
    const radius = new Float32Array(R.n + 1);
    if (minRadiusPx > 0) {
      const inner = innerDistance(R.reg, w, h);
      for (let p = 0; p < inner.length; p++) if (inner[p] > radius[R.reg[p]]) radius[R.reg[p]] = inner[p];
    }
    const small = new Uint8Array(R.n + 1);
    let any = false;
    for (let r = 1; r <= R.n; r++) if (R.area[r] < maxAreaPx || radius[r] + 0.5 < minRadiusPx) { small[r] = 1; any = true; }
    if (!any) break;
    // longest shared border with a same-colored region, per small region
    const contact = new Map<number, Map<number, number>>();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = y * w + x;
      for (const q of [x + 1 < w ? p + 1 : -1, y + 1 < h ? p + w : -1]) {
        if (q < 0) continue;
        const a = R.reg[p], b = R.reg[q];
        if (a === b || labelColor[J[p]] !== labelColor[J[q]]) continue;
        for (const [s1, s2] of [[a, b], [b, a]]) {
          if (!small[s1]) continue;
          let m = contact.get(s1);
          if (!m) contact.set(s1, (m = new Map()));
          m.set(s2, (m.get(s2) ?? 0) + 1);
        }
      }
    }
    if (!contact.size) break;
    const target = new Int32Array(R.n + 1).fill(-1);
    for (const [r, m] of contact) {
      let best = -1, bl = -1;
      for (const [q, len] of m) if (len > bl && R.area[q] >= R.area[r]) { bl = len; best = q; }
      if (best >= 0) target[r] = best;
    }
    // the label of the target region (any of its pixels)
    const labelOf = new Int32Array(R.n + 1);
    for (let p = 0; p < J.length; p++) labelOf[R.reg[p]] = J[p];
    let changed = false;
    const out = J.slice();
    for (let p = 0; p < J.length; p++) {
      const t = target[R.reg[p]];
      if (t >= 0) { out[p] = labelOf[t]; changed = true; }
    }
    J = out;
    if (!changed) break;
  }
  return J;
}
