// sRGB -> CMYK for the PDF. A small press model stands in for an ICC profile: the solid inks and
// overprints of ISO 12647-2 / FOGRA39 ("ISO Coated v2", the usual standard of European print
// shops), dot gain, and a Demichel mix of the 16 ink combinations. Colors are separated with
// relative colorimetric intent and black point compensation by searching the CMYK values whose
// simulated print is closest to the screen color – so the printed palette matches the screen as
// closely as the inks allow. Grays of lines and text are printed with black ink only (grayCmyk).

import { rgbToLab, srgbToLinear } from "./color";

export type CMYK = [number, number, number, number];
type V3 = [number, number, number];

const D50: V3 = [0.9642, 1, 0.8251];
const PAPER_LAB: V3 = [95, 0, -2];
/** CIELAB (D50) of the solids and overprints, index = bit mask (1 = C, 2 = M, 4 = Y). */
const PRIMARIES_LAB: V3[] = [
  PAPER_LAB, [55, -37, -50], [48, 74, -3], [24, 22, -46], // paper, C, M, C+M
  [89, -5, 93], [50, -65, 27], [47, 68, 48], [23, 0, -1], // Y, C+Y, M+Y, C+M+Y
];
const BLACK_LAB: V3 = [16, 0, 0];
const TVI_CMY = 0.14, TVI_K = 0.17;      // tone value increase at 50 %
const MAX_INK = 3.2;                     // total area coverage limit (320 %)
const GCR = 0.75;                        // share of the possible black that replaces C, M and Y

function labToXyz(L: number, a: number, b: number, white: V3): V3 {
  const fi = (t: number) => (t > 6 / 29 ? t ** 3 : 3 * (6 / 29) ** 2 * (t - 4 / 29));
  const fy = (L + 16) / 116;
  return [white[0] * fi(fy + a / 500), white[1] * fi(fy), white[2] * fi(fy - b / 200)];
}

function xyzToLab(x: number, y: number, z: number, white: V3): V3 {
  const f = (t: number) => (t > (6 / 29) ** 3 ? Math.cbrt(t) : t / (3 * (6 / 29) ** 2) + 4 / 29);
  const fx = f(x / white[0]), fy = f(y / white[1]), fz = f(z / white[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

const PAPER = labToXyz(...PAPER_LAB, D50);
const BLACK = labToXyz(...BLACK_LAB, D50);
/** XYZ of all 16 ink combinations (bit 8 = K). Black over other inks darkens less than the
 *  product of their densities would suggest (exponent < 1), like real ink layers. */
const PRIMARIES: V3[] = [];
for (let i = 0; i < 16; i++) {
  const base = labToXyz(...PRIMARIES_LAB[i & 7], D50);
  PRIMARIES.push(i & 8 ? [0, 1, 2].map((c) => BLACK[c] * (base[c] / PAPER[c]) ** 0.35) as V3 : base);
}

const gain = (a: number, tvi: number) => a + 4 * tvi * a * (1 - a);

/** Simulated print of a CMYK value (0..1): XYZ relative to D50. */
function printXyz(c: number, m: number, y: number, k: number): V3 {
  const ink = [gain(c, TVI_CMY), gain(m, TVI_CMY), gain(y, TVI_CMY), gain(k, TVI_K)];
  const out: V3 = [0, 0, 0];
  for (let i = 0; i < 16; i++) {
    let w = 1;
    for (let j = 0; j < 4; j++) w *= i & (1 << j) ? ink[j] : 1 - ink[j];
    if (w === 0) continue;
    const p = PRIMARIES[i];
    out[0] += w * p[0]; out[1] += w * p[1]; out[2] += w * p[2];
  }
  return out;
}

/** Lab of the simulated print relative to the paper (paper white = L 100). */
function printLab(c: number, m: number, y: number, k: number): V3 {
  const [x, yy, z] = printXyz(c, m, y, k);
  return xyzToLab((x / PAPER[0]) * D50[0], (yy / PAPER[1]) * D50[1], (z / PAPER[2]) * D50[2], D50);
}

/** Darkest printable tone (relative luminance), for black point compensation. */
const BLACK_POINT = (() => {
  const Ls = printLab(0.8, 0.7, 0.7, 1)[0];
  return labToXyz(Ls, 0, 0, D50)[1];
})();

/** Screen color (sRGB 0..1) as Lab relative to white, with black point compensation. */
function targetLab(rgb: V3): V3 {
  const lin = rgb.map(srgbToLinear);
  const x = 0.4124564 * lin[0] + 0.3575761 * lin[1] + 0.1804375 * lin[2];
  const y = 0.2126729 * lin[0] + 0.7151522 * lin[1] + 0.072175 * lin[2];
  const z = 0.0193339 * lin[0] + 0.119192 * lin[1] + 0.9503041 * lin[2];
  const W: V3 = [0.95047, 1, 1.08883];
  const bp = BLACK_POINT;
  return xyzToLab(x * (1 - bp) + bp * W[0], y * (1 - bp) + bp * W[1], z * (1 - bp) + bp * W[2], W);
}

/** Squared color difference with a hue shift counting double: colors outside the printable
 *  range (bright greens, blues) keep their hue and give up lightness and chroma evenly. */
function error(t: V3, p: V3): number {
  const C1 = Math.hypot(t[1], t[2]), C2 = Math.hypot(p[1], p[2]);
  const dL = t[0] - p[0], dC = C1 - C2;
  const dH2 = Math.max(0, (t[1] - p[1]) ** 2 + (t[2] - p[2]) ** 2 - dC * dC);
  return dL * dL + dC * dC + 4 * dH2;
}

function cost(t: V3, c: number, m: number, y: number, k: number): number {
  const over = Math.max(0, c + m + y + k - MAX_INK);
  return error(t, printLab(c, m, y, k)) + 1e4 * over * over + 1e-3 * (c + m + y); // ties: less ink
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Best C, M, Y for a fixed K: pattern search from `start`. */
function solveCmy(t: V3, k: number, start: V3): { cmy: V3; err: number } {
  const x: V3 = [...start];
  let best = cost(t, x[0], x[1], x[2], k);
  for (let step = 0.1; step > 2e-4; step /= 2) {
    let improved = true;
    while (improved) {
      improved = false;
      for (let d = 0; d < 3; d++) {
        for (const s of [step, -step]) {
          const v = clamp01(x[d] + s);
          if (v === x[d]) continue;
          const old = x[d];
          x[d] = v;
          const e = cost(t, x[0], x[1], x[2], k);
          if (e < best - 1e-9) { best = e; improved = true; } else x[d] = old;
        }
      }
    }
  }
  return { cmy: x, err: Math.sqrt(error(t, printLab(x[0], x[1], x[2], k))) };
}

/** Black ink only for a neutral gray (sRGB 0..1) – for lines, text and other page elements, which
 *  stay crisp and neutral that way. Pure black gives 100 % black ink. */
export function grayCmyk(v: number): CMYK {
  const L = targetLab([v, v, v])[0];
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (printLab(0, 0, 0, mid)[0] > L) lo = mid; else hi = mid;
  }
  return [0, 0, 0, Math.round((lo + hi) * 500) / 1000];
}

function separate(rgb: V3): CMYK {
  const t = targetLab(rgb);
  // coarse search without black as the starting point
  let start: V3 = [0, 0, 0], bestE = Infinity;
  for (let c = 0; c <= 1; c += 0.125) for (let m = 0; m <= 1; m += 0.125) for (let y = 0; y <= 1; y += 0.125) {
    const e = cost(t, c, m, y, 0);
    if (e < bestE) { bestE = e; start = [c, m, y]; }
  }
  // how much black is possible without losing accuracy (gray component replacement)
  const sweep: { k: number; cmy: V3; err: number }[] = [];
  for (let k = 0; k <= 1.0001; k += 0.05) {
    const r = solveCmy(t, k, start);
    sweep.push({ k, ...r });
    start = r.cmy;
  }
  const minErr = Math.min(...sweep.map((s) => s.err));
  const kMax = Math.max(...sweep.filter((s) => s.err <= minErr + 0.5).map((s) => s.k));
  const k = kMax * GCR;
  const near = sweep.reduce((a, b) => (Math.abs(b.k - k) < Math.abs(a.k - k) ? b : a));
  const { cmy } = solveCmy(t, k, near.cmy);
  return [cmy[0], cmy[1], cmy[2], k];
}

const cache = new Map<string, CMYK>();

/** CMYK (0..1) for printing a screen color (sRGB 0..1), e.g. a palette color: dark colors get a
 *  rich black (black ink with C, M and Y). */
export function rgbToCmyk(rgb: readonly number[]): CMYK {
  const q = rgb.map((v) => Math.round(clamp01(v) * 1000) / 1000) as V3;
  const key = q.join(",");
  let r = cache.get(key);
  if (!r) {
    r = separate(q).map((v) => Math.round(clamp01(v) * 1000) / 1000) as CMYK;
    cache.set(key, r);
  }
  return r;
}

/** How a CMYK value is expected to look on paper, as sRGB (0..1) – a soft proof. */
export function cmykToRgbProof(cmyk: CMYK): V3 {
  const [L, a, b] = printLab(...cmyk);
  // undo the black point compensation, so an exact match gives back the screen color
  const W: V3 = [0.95047, 1, 1.08883];
  const xyz = labToXyz(L, a, b, W), bp = BLACK_POINT;
  const lab = xyzToLab(...xyz.map((v, i) => (v - bp * W[i]) / (1 - bp)) as V3, W);
  return labToRgbClamped(lab);
}

function labToRgbClamped(lab: V3): V3 {
  const W: V3 = [0.95047, 1, 1.08883];
  const [x, y, z] = labToXyz(...lab, W);
  const lin = [
    3.2404542 * x - 1.5371385 * y - 0.4985314 * z,
    -0.969266 * x + 1.8760108 * y + 0.041556 * z,
    0.0556434 * x - 0.2040259 * y + 1.0572252 * z,
  ];
  return lin.map((v) => {
    v = clamp01(v);
    return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  }) as V3;
}

/** ΔE (CIE76) between a screen color and its expected print – large values: outside the printable range. */
export function printDeviation(rgb: readonly number[]): number {
  const p = cmykToRgbProof(rgbToCmyk(rgb));
  const a = rgbToLab(rgb[0], rgb[1], rgb[2]), b = rgbToLab(p[0], p[1], p[2]);
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
