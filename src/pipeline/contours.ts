// Smooth vector outlines of the label map.
// Per color a field g_a = f_a − max_{b≠a} f_b of blurred color masks is built; its zero line is
// the smoothed border of the color. Neighboring regions therefore share exactly one line.

import type { ColorOutline } from "./types";
import { gaussianBlur } from "./image";

/** Closed outline loops of every color, in template pixel coordinates. */
export function colorOutlines(L: Int32Array, w: number, h: number, k: number, sigma: number): ColorOutline[] {
  const top1 = new Float32Array(w * h), top2 = new Float32Array(w * h);
  const idx1 = new Int32Array(w * h).fill(-1);
  const margin = Math.ceil(4 * sigma) + 2;
  const boxes: ([number, number, number, number] | null)[] = Array.from({ length: k }, () => null);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = L[y * w + x], b = boxes[c];
    if (!b) boxes[c] = [x, y, x + 1, y + 1];
    else { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x >= b[2]) b[2] = x + 1; if (y >= b[3]) b[3] = y + 1; }
  }
  const crops: { a: number; x0: number; y0: number; cw: number; ch: number; f: Float32Array }[] = [];
  for (let a = 0; a < k; a++) {
    const b = boxes[a];
    if (!b) continue;
    const x0 = Math.max(0, b[0] - margin), y0 = Math.max(0, b[1] - margin);
    const x1 = Math.min(w, b[2] + margin), y1 = Math.min(h, b[3] + margin);
    const cw = x1 - x0, ch = y1 - y0;
    const m = new Float32Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) m[y * cw + x] = L[(y + y0) * w + x + x0] === a ? 1 : 0;
    const f = gaussianBlur(m, cw, ch, sigma);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const p = (y + y0) * w + x + x0, v = f[y * cw + x];
      if (v > top1[p]) { top2[p] = top1[p]; top1[p] = v; idx1[p] = a; }
      else if (v > top2[p]) top2[p] = v;
    }
    crops.push({ a, x0, y0, cw, ch, f });
  }
  const outlines: ColorOutline[] = [];
  for (const { a, x0, y0, cw, ch, f } of crops) {
    // field padded by one sample of −1 on every side, so all contours are closed
    const gw = cw + 2, gh = ch + 2;
    const g = new Float32Array(gw * gh).fill(-1);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const p = (y + y0) * w + x + x0;
      const other = idx1[p] === a ? top2[p] : top1[p];
      g[(y + 1) * gw + x + 1] = f[y * cw + x] - other;
    }
    const loops = marchingSquares(g, gw, gh).map((loop) => {
      const s = simplify(loop, 0.15);
      for (let i = 0; i < s.length; i += 2) { s[i] += x0 - 0.5; s[i + 1] += y0 - 0.5; }
      return s;
    }).filter((l) => l.length >= 6);
    outlines.push({ color: a, loops });
  }
  return outlines;
}

/** Smooth closed outlines of a binary mask (e.g. the reused outlines of the picture). */
export function maskContours(mask: Uint8Array, w: number, h: number, sigma: number): Float32Array[] {
  const f = gaussianBlur(Float32Array.from(mask), w, h, sigma);
  const gw = w + 2, gh = h + 2;
  const g = new Float32Array(gw * gh).fill(-0.5);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) g[(y + 1) * gw + x + 1] = f[y * w + x] - 0.5;
  return marchingSquares(g, gw, gh).map((loop) => {
    const s = simplify(loop, 0.15);
    for (let i = 0; i < s.length; i++) s[i] -= 0.5;
    return s;
  }).filter((l) => l.length >= 6);
}

/** Zero-level contours of a grid (values at integer positions), as closed loops of flat
 *  [x, y, ...] coordinates. Positive values are inside. */
export function marchingSquares(g: Float32Array, w: number, h: number): Float32Array[] {
  // edge ids: horizontal edge (x, y)-(x+1, y) = 2 * (y * w + x), vertical (x, y)-(x, y+1) = 2 * (...) + 1
  const point = new Map<number, [number, number]>();
  const pt = (id: number): [number, number] => {
    let p = point.get(id);
    if (p) return p;
    const base = id >> 1, x = base % w, y = (base - x) / w;
    if (id & 1) {
      const a = g[y * w + x], b = g[(y + 1) * w + x];
      p = [x, y + a / (a - b)];
    } else {
      const a = g[y * w + x], b = g[y * w + x + 1];
      p = [x + a / (a - b), y];
    }
    point.set(id, p);
    return p;
  };
  const next = new Map<number, number>(); // directed segment: edge id -> edge id
  const add = (e1: number, e2: number) => next.set(e1, e2);
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const tl = g[y * w + x], tr = g[y * w + x + 1], br = g[(y + 1) * w + x + 1], bl = g[(y + 1) * w + x];
      const c = (tl > 0 ? 8 : 0) | (tr > 0 ? 4 : 0) | (br > 0 ? 2 : 0) | (bl > 0 ? 1 : 0);
      if (c === 0 || c === 15) continue;
      const top = 2 * (y * w + x), bottom = 2 * ((y + 1) * w + x);
      const left = 2 * (y * w + x) + 1, right = 2 * (y * w + x + 1) + 1;
      // segments are oriented so the inside lies to the right
      switch (c) {
        case 1: add(bottom, left); break;
        case 2: add(right, bottom); break;
        case 3: add(right, left); break;
        case 4: add(top, right); break;
        case 5: {
          const center = (tl + tr + br + bl) / 4;
          if (center > 0) { add(top, left); add(bottom, right); } else { add(top, right); add(bottom, left); }
          break;
        }
        case 6: add(top, bottom); break;
        case 7: add(top, left); break;
        case 8: add(left, top); break;
        case 9: add(bottom, top); break;
        case 10: {
          const center = (tl + tr + br + bl) / 4;
          if (center > 0) { add(left, bottom); add(right, top); } else { add(left, top); add(right, bottom); }
          break;
        }
        case 11: add(right, top); break;
        case 12: add(left, right); break;
        case 13: add(bottom, right); break;
        case 14: add(left, bottom); break;
      }
    }
  }
  const loops: Float32Array[] = [];
  const seen = new Set<number>();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const coords: number[] = [];
    let e: number | undefined = start;
    while (e !== undefined && !seen.has(e)) {
      seen.add(e);
      const p = pt(e);
      coords.push(p[0], p[1]);
      e = next.get(e);
    }
    loops.push(Float32Array.from(coords));
  }
  return loops;
}

/** Ramer–Douglas–Peucker simplification of a closed loop. */
export function simplify(loop: Float32Array, eps: number): Float32Array {
  const n = loop.length / 2;
  if (n < 8) return loop.slice();
  const keep = new Uint8Array(n);
  // split the loop at two far apart points
  const mid = Math.floor(n / 2);
  keep[0] = keep[mid] = 1;
  const stack: [number, number][] = [[0, mid], [mid, n]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = loop[2 * a], ay = loop[2 * a + 1];
    const bx = loop[2 * (b % n)], by = loop[2 * (b % n) + 1];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1e-9;
    let maxD = -1, mi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((loop[2 * i] - ax) * dy - (loop[2 * i + 1] - ay) * dx) / len;
      if (d > maxD) { maxD = d; mi = i; }
    }
    if (maxD > eps && mi > 0) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(loop[2 * i], loop[2 * i + 1]);
  return Float32Array.from(out);
}
