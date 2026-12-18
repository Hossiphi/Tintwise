// Merging candidate colors into the final palette.

import { deltaE2000 } from "./color";

/** Final assignment of every color to a palette color: lightness differences count double (kL
 *  of ΔE2000), because light and dark carry the shapes. */
const VALUE_KL = 0.5;
/** A color moves to another palette color only if that is closer by more than this (ΔE). */
const REMAP_MARGIN = 3;

export interface ColorStats { weight: Float64Array; area: Float64Array; focusValue: Float64Array }

export function colorStats(L: Int32Array, n: number, sal: Float32Array, focus: number): ColorStats {
  const count = new Float64Array(n), weight = new Float64Array(n), fsum = new Float64Array(n);
  for (let p = 0; p < L.length; p++) {
    const c = L[p];
    count[c]++; weight[c] += 1 + focus * sal[p]; fsum[c] += sal[p];
  }
  const area = count.map((c) => c / L.length);
  const focusValue = fsum.map((s, i) => s / Math.max(count[i], 1));
  return { weight, area, focusValue };
}

/** Merges candidate colors.
 *  Phase A: colors that are barely distinguishable (ΔE2000 < minDistance) are always merged –
 *           this yields the number X of actually distinguishable colors of the image.
 *  Phase B: while there are more than kMax, merge the pair with the lowest cost. The cost is
 *           dominated by the color distance (fine nuances first); area and focus only have a
 *           damped influence, so similar tones merge before the background is simplified.
 *  Finally, colors whose group ended up with a clearly unsuitable palette color are moved to the
 *  closest one (see below).
 *  Returns the mapping old -> new index, the new centers and why merging stopped. */
export function mergePalette(centersIn: Float32Array, stats: ColorStats, kMax: number, minDistance: number, focus: number):
  { mapping: Int32Array; centers: Float32Array; reason: "distance" | "count" } {
  const m = centersIn.length / 3;
  const centers = Float64Array.from(centersIn);
  const weight = Float64Array.from(stats.weight), area = Float64Array.from(stats.area);
  const fv = Float64Array.from(stats.focusValue);
  const group = Int32Array.from({ length: m }, (_, i) => i);
  let active: number[] = [];
  for (let i = 0; i < m; i++) if (area[i] > 0) active.push(i);
  const dE = (i: number, j: number) => deltaE2000(centers[3 * i], centers[3 * i + 1], centers[3 * i + 2],
    centers[3 * j], centers[3 * j + 1], centers[3 * j + 2]);
  while (active.length > 1) {
    let bi = -1, bj = -1, best = Infinity;
    const n = active.length;
    const D = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const d = dE(active[i], active[j]);
        D[i * n + j] = d;
        if (d < best) { best = d; bi = i; bj = j; }
      }
    }
    if (best >= minDistance) {
      if (n <= kMax) break;
      let bc = Infinity;
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const ai = area[active[i]], aj = area[active[j]];
          const pairFocus = (ai * fv[active[i]] + aj * fv[active[j]]) / (ai + aj);
          const cost = D[i * n + j] * Math.min(ai, aj) ** 0.2 * (1 + 0.5 * focus * pairFocus);
          if (cost < bc) { bc = cost; bi = i; bj = j; }
        }
      }
    }
    let a = active[bi], b = active[bj];
    if (area[b] > area[a]) [a, b] = [b, a]; // b is merged into a
    for (let c = 0; c < 3; c++) centers[3 * a + c] = (centers[3 * a + c] * weight[a] + centers[3 * b + c] * weight[b]) / (weight[a] + weight[b]);
    fv[a] = (fv[a] * area[a] + fv[b] * area[b]) / (area[a] + area[b]);
    weight[a] += weight[b]; area[a] += area[b]; area[b] = 0;
    for (let i = 0; i < m; i++) if (group[i] === b) group[i] = a;
    active = active.filter((x) => x !== b);
  }
  const reason = active.length < kMax ? "distance" : "count";
  const newIndex = new Int32Array(m).fill(-1);
  active.forEach((a, i) => (newIndex[a] = i));
  const out = new Float32Array(active.length * 3);
  active.forEach((a, i) => out.set(centers.subarray(3 * a, 3 * a + 3), 3 * i));
  // merging pairwise can chain colors through gradients (white – steam – lilac), so a color may end
  // up in a group whose final color is clearly not the closest – e.g. the white rim of a cup gets the
  // lilac of the background, and the cup loses its outline. Such colors go to the closest palette
  // color (a white rim to the cream cup); near ties stay, so soft gradients are not split anew
  const mapping = Int32Array.from(group, (g) => newIndex[g]);
  const dv = (i: number, j: number) =>
    deltaE2000(centersIn[3 * i], centersIn[3 * i + 1], centersIn[3 * i + 2], out[3 * j], out[3 * j + 1], out[3 * j + 2], VALUE_KL);
  for (let i = 0; i < m; i++) {
    if (stats.area[i] <= 0) continue;
    const own = dv(i, mapping[i]);
    let best = own - REMAP_MARGIN;
    for (let j = 0; j < active.length; j++) {
      const d = dv(i, j);
      if (d < best) { best = d; mapping[i] = j; }
    }
  }
  return { mapping, centers: out, reason };
}

/** Grays first (light → dark), then grouped by hue, light → dark within each group. */
export function sortPalette(lab: Float32Array, indices: number[]): number[] {
  const key = (i: number) => {
    const L = lab[3 * i], a = lab[3 * i + 1], b = lab[3 * i + 2];
    const chroma = Math.hypot(a, b);
    const hue = ((Math.atan2(b, a) * 180) / Math.PI + 360 - 20) % 360; // red starts at ~20°
    return { group: chroma < 10 ? -1 : Math.floor(hue / 30), L };
  };
  return indices.slice().sort((i, j) => {
    const ki = key(i), kj = key(j);
    return ki.group - kj.group || kj.L - ki.L;
  });
}
