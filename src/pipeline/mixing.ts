// Mixing recipes from seven Liquitex Basics acrylics, based on a spectral Kubelka-Munk model
// (31 samples, 400–700 nm). The pigment reflectance curves are estimated from typical pigment
// data (PW6, PY74, PR254, PR122, PB15:3, PB29, PBk11) – the results are guide values.

import type { Recipe } from "./types";
import { deltaE2000, labToRgb } from "./color";

const WL = Array.from({ length: 31 }, (_, i) => 400 + 10 * i);
const sig = (c: number, w: number) => WL.map((l) => 1 / (1 + Math.exp(-(l - c) / w)));
const bell = (c: number, w: number) => WL.map((l) => Math.exp(-0.5 * ((l - c) / w) ** 2));
const add = (...curves: (number[] | number)[]) =>
  WL.map((_, i) => curves.reduce<number>((s, c) => s + (typeof c === "number" ? c : c[i]), 0));
const scale = (c: number[], f: number) => c.map((v) => v * f);

export interface Paint { name: string; short: string; reflectance: number[]; strength: number }

/** Order of the palette table columns; white must stay first. */
export const BASE_PAINTS: Paint[] = [
  { name: "Titanium White", short: "W", reflectance: add(0.9, scale(sig(430, 15), 0.03)), strength: 1.0 },
  { name: "Primary Yellow", short: "Y", reflectance: add(0.04, scale(sig(516, 10), 0.86)), strength: 0.7 },
  { name: "Pyrrole Red", short: "R", reflectance: add(0.04, scale(sig(597, 9), 0.86)), strength: 1.4 },
  { name: "Quinacridone Magenta", short: "M", reflectance: add(0.04, scale(bell(415, 30), 0.3), scale(sig(612, 16), 0.7)), strength: 1.4 },
  { name: "Phthalocyanine Blue", short: "P", reflectance: add(0.03, scale(bell(475, 32), 0.5), scale(sig(690, 10), 0.04)), strength: 3.0 },
  { name: "Ultramarine Blue", short: "U", reflectance: add(0.03, scale(bell(445, 28), 0.55), scale(sig(680, 15), 0.2)), strength: 1.0 },
  { name: "Mars Black", short: "K", reflectance: WL.map(() => 0.035), strength: 2.0 },
];
const NP = BASE_PAINTS.length;

/** CIE 1931 color matching functions, analytic approximation (Wyman et al. 2013). */
const CMF = (() => {
  const g = (l: number, mu: number, s1: number, s2: number) => Math.exp(-0.5 * ((l - mu) / (l < mu ? s1 : s2)) ** 2);
  return WL.map((l) => [
    1.056 * g(l, 599.8, 37.9, 31.0) + 0.362 * g(l, 442.0, 16.0, 26.7) - 0.065 * g(l, 501.1, 20.4, 26.2),
    0.821 * g(l, 568.8, 46.9, 40.5) + 0.286 * g(l, 530.9, 16.3, 31.1),
    1.217 * g(l, 437.0, 11.8, 36.0) + 0.681 * g(l, 459.0, 26.0, 13.8),
  ]);
})();
const CMF_SUM = [0, 1, 2].map((c) => CMF.reduce((s, v) => s + v[c], 0));
const KS = BASE_PAINTS.map((p) => p.reflectance.map((r) => { r = Math.min(1, Math.max(1e-4, r)); return (1 - r) ** 2 / (2 * r); }));

/** Lab of a mixture of the base paints (amounts per paint). */
export function kmMix(parts: ArrayLike<number>): [number, number, number] {
  let wsum = 0;
  for (let j = 0; j < NP; j++) wsum += parts[j] * BASE_PAINTS[j].strength;
  const xyz = [0, 0, 0];
  for (let l = 0; l < WL.length; l++) {
    let ks = 0;
    for (let j = 0; j < NP; j++) if (parts[j]) ks += parts[j] * BASE_PAINTS[j].strength * KS[j][l];
    ks /= wsum;
    const R = 1 + ks - Math.sqrt(ks * ks + 2 * ks);
    for (let c = 0; c < 3; c++) xyz[c] += (R * CMF[l][c]) / CMF_SUM[c];
  }
  const f = (t: number) => (t > (6 / 29) ** 3 ? Math.cbrt(t) : t / (3 * (6 / 29) ** 2) + 4 / 29);
  const fx = f(xyz[0]), fy = f(xyz[1]), fz = f(xyz[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

let RECIPES: { parts: Uint16Array; lab: Float32Array; count: number } | null = null;

function gcd(a: number, b: number): number { while (b) [a, b] = [b, a % b]; return a; }

/** All recipes of optional white + 1–3 further paints with easily measurable integer parts. */
function recipes() {
  if (RECIPES) return RECIPES;
  const white = [0, 1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 50, 75, 100, 150, 200, 300, 400, 600, 800, 1200, 2000, 3000];
  const colorValues: Record<number, number[]> = { 1: [1], 2: [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20], 3: [1, 2, 3, 4, 6, 8, 12] };
  const rows: number[][] = [[1, 0, 0, 0, 0, 0, 0]];
  const combos = (n: number, start: number): number[][] =>
    n === 0 ? [[]] : Array.from({ length: NP - start }, (_, i) => start + i).flatMap((i) => combos(n - 1, i + 1).map((c) => [i, ...c]));
  const product = (vals: number[], n: number): number[][] =>
    n === 0 ? [[]] : vals.flatMap((v) => product(vals, n - 1).map((p) => [v, ...p]));
  for (const count of [1, 2, 3]) {
    for (const combo of combos(count, 1)) {
      for (const t of product(colorValues[count], count)) {
        for (const wt of white) {
          if ([...t, wt].reduce(gcd) !== 1) continue;
          const row = [0, 0, 0, 0, 0, 0, 0];
          combo.forEach((ci, i) => (row[ci] = t[i]));
          row[0] = wt;
          rows.push(row);
        }
      }
    }
  }
  const parts = new Uint16Array(rows.length * NP), lab = new Float32Array(rows.length * 3);
  rows.forEach((r, i) => { parts.set(r, i * NP); lab.set(kmMix(r), 3 * i); });
  RECIPES = { parts, lab, count: rows.length };
  return RECIPES;
}

/** Simple Nelder–Mead minimizer. */
function nelderMead(fn: (x: number[]) => number, x0: number[], step: number, maxIter = 400): { x: number[]; f: number } {
  const n = x0.length;
  let pts = [x0, ...x0.map((_, i) => x0.map((v, j) => (i === j ? v + step : v)))];
  let vals = pts.map(fn);
  for (let it = 0; it < maxIter; it++) {
    const order = vals.map((v, i) => [v, i] as [number, number]).sort((a, b) => a[0] - b[0]).map((p) => p[1]);
    pts = order.map((i) => pts[i]); vals = order.map((i) => vals[i]);
    if (Math.abs(vals[n] - vals[0]) < 0.02 && Math.max(...pts.map((p) => Math.max(...p.map((v, j) => Math.abs(v - pts[0][j]))))) < 0.01) break;
    const c = Array.from({ length: n }, (_, j) => pts.slice(0, n).reduce((s, p) => s + p[j], 0) / n);
    const along = (t: number) => c.map((v, j) => v + t * (pts[n][j] - v));
    const xr = along(-1), fr = fn(xr);
    if (fr < vals[0]) {
      const xe = along(-2), fe = fn(xe);
      if (fe < fr) { pts[n] = xe; vals[n] = fe; } else { pts[n] = xr; vals[n] = fr; }
    } else if (fr < vals[n - 1]) { pts[n] = xr; vals[n] = fr; }
    else {
      const xc = along(fr < vals[n] ? -0.5 : 0.5), fc = fn(xc);
      if (fc < Math.min(fr, vals[n])) { pts[n] = xc; vals[n] = fc; }
      else {
        for (let i = 1; i <= n; i++) { pts[i] = pts[i].map((v, j) => pts[0][j] + 0.5 * (v - pts[0][j])); vals[i] = fn(pts[i]); }
      }
    }
  }
  const bi = vals.indexOf(Math.min(...vals));
  return { x: pts[bi], f: vals[bi] };
}

/** Continuous fine-tuning: per paint +1 (take a little more), −1 (a little less) or 0,
 *  relative to the main paint of the recipe. */
function correctionDirection(parts: number[], target: [number, number, number]): number[] {
  const dir = new Array(NP).fill(0);
  const idx = parts.map((v, i) => (v > 0 ? i : -1)).filter((i) => i >= 0);
  if (idx.length < 2) return dir;
  const base = idx.map((i) => parts[i]);
  const main = base.indexOf(Math.max(...base));
  const deviation = (x: number[]) => {
    const t = new Array(NP).fill(0);
    idx.forEach((pi, j) => (t[pi] = base[j] * Math.exp(x[j])));
    const lab = kmMix(t);
    return deltaE2000(lab[0], lab[1], lab[2], target[0], target[1], target[2]);
  };
  const zero = new Array(idx.length).fill(0);
  const start = deviation(zero);
  const res = nelderMead(deviation, zero, 0.4);
  if (start - res.f < 1) return dir; // fine-tuning hardly helps
  const x = res.x.map((v) => v - res.x[main]);
  idx.forEach((pi, j) => { if (x[j] > Math.log(1.15)) dir[pi] = 1; else if (x[j] < -Math.log(1.15)) dir[pi] = -1; });
  return dir;
}

/** For every palette color the best simple recipe. Fewer paints and smaller numbers are
 *  preferred as long as the color is hardly matched worse. */
export function mixingRecipes(paletteLab: Float32Array): Recipe[] {
  const R = recipes();
  const out: Recipe[] = [];
  for (let c = 0; c < paletteLab.length / 3; c++) {
    const target: [number, number, number] = [paletteLab[3 * c], paletteLab[3 * c + 1], paletteLab[3 * c + 2]];
    let best = -1, bestScore = Infinity, bestDE = 0;
    for (let i = 0; i < R.count; i++) {
      const dE = deltaE2000(R.lab[3 * i], R.lab[3 * i + 1], R.lab[3 * i + 2], target[0], target[1], target[2]);
      let used = 0, total = 0;
      for (let j = 0; j < NP; j++) { const v = R.parts[i * NP + j]; if (v) used++; total += v; }
      const score = dE + 0.6 * (used - 1) + 0.002 * total;
      if (score < bestScore) { bestScore = score; best = i; bestDE = dE; }
    }
    const parts = Array.from(R.parts.subarray(best * NP, best * NP + NP));
    const lab = R.lab.subarray(3 * best, 3 * best + 3);
    out.push({
      parts, rgb: labToRgb(lab[0], lab[1], lab[2]), dE: bestDE,
      direction: bestDE >= 2 ? correctionDirection(parts, target) : new Array(NP).fill(0),
    });
  }
  return out;
}

const TRACE_LIMIT = 0.75; // scaled amounts below this are shown as "+" (trace)
const MAX_PARTS = 60;     // recipes are scaled to at most this many parts of the main paint

/** Recipe for the table: per paint "" (not needed), "+" (trace, less than 1 part) or the
 *  number of parts, scaled to handy numbers. */
export function recipeDisplay(parts: number[]): string[] {
  const max = Math.max(...parts);
  if (max <= MAX_PARTS) return parts.map((v) => (v ? String(v) : ""));
  let best: { score: number; sk: number[] } | null = null;
  for (let c = 10; c <= MAX_PARTS; c++) {
    const sk = parts.map((v) => (v * c) / max);
    let error = 0, traces = 0;
    sk.forEach((v, i) => {
      if (!parts[i]) return;
      if (v < TRACE_LIMIT) { traces++; return; }
      error = Math.max(error, Math.abs(Math.max(1, Math.round(v)) - v) / v);
    });
    const score = error + 0.25 * traces + 0.002 * c;
    if (!best || score < best.score - 1e-9) best = { score, sk };
  }
  return best!.sk.map((v, i) => (!parts[i] ? "" : v < TRACE_LIMIT ? "+" : String(Math.max(1, Math.round(v)))));
}
