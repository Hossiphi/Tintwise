// Weighted k-means in Lab space.

/** Small deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function weightedChoice(cum: Float64Array, total: number, r: number): number {
  const target = r * total;
  let lo = 0, hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < target) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** Index of the nearest center and squared distance for every point (interleaved xyz). */
export function nearestCenter(X: Float32Array, centers: Float32Array, k: number): { idx: Int32Array; d2: Float32Array } {
  const n = X.length / 3;
  const idx = new Int32Array(n), d2 = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x0 = X[3 * i], x1 = X[3 * i + 1], x2 = X[3 * i + 2];
    let best = Infinity, bi = 0;
    for (let c = 0; c < k; c++) {
      const a = x0 - centers[3 * c], b = x1 - centers[3 * c + 1], e = x2 - centers[3 * c + 2];
      const d = a * a + b * b + e * e;
      if (d < best) { best = d; bi = c; }
    }
    idx[i] = bi; d2[i] = best;
  }
  return { idx, d2 };
}

export function weightedKmeans(X: Float32Array, w: Float64Array, k: number, iterations = 40, attempts = 3, seed = 0): Float32Array {
  const n = X.length / 3;
  k = Math.min(k, n);
  const random = rng(seed + 1);
  let best: { error: number; centers: Float32Array } | null = null;
  const cum = new Float64Array(n);
  for (let attempt = 0; attempt < attempts; attempt++) {
    // weighted k-means++ initialization
    const centers = new Float32Array(k * 3);
    let total = 0;
    for (let i = 0; i < n; i++) { total += w[i]; cum[i] = total; }
    let pick = weightedChoice(cum, total, random());
    centers.set(X.subarray(3 * pick, 3 * pick + 3), 0);
    const d2 = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = X[3 * i] - centers[0], b = X[3 * i + 1] - centers[1], c = X[3 * i + 2] - centers[2];
      d2[i] = a * a + b * b + c * c;
    }
    for (let c = 1; c < k; c++) {
      total = 0;
      for (let i = 0; i < n; i++) { total += w[i] * d2[i]; cum[i] = total; }
      pick = total > 0 ? weightedChoice(cum, total, random()) : Math.floor(random() * n);
      centers.set(X.subarray(3 * pick, 3 * pick + 3), 3 * c);
      for (let i = 0; i < n; i++) {
        const a = X[3 * i] - centers[3 * c], b = X[3 * i + 1] - centers[3 * c + 1], e = X[3 * i + 2] - centers[3 * c + 2];
        const d = a * a + b * b + e * e;
        if (d < d2[i]) d2[i] = d;
      }
    }
    // Lloyd iterations
    const sw = new Float64Array(k), sum = new Float64Array(3 * k);
    for (let it = 0; it < iterations; it++) {
      const { idx, d2: dd } = nearestCenter(X, centers, k);
      sw.fill(0); sum.fill(0);
      for (let i = 0; i < n; i++) {
        const c = idx[i];
        sw[c] += w[i];
        sum[3 * c] += w[i] * X[3 * i]; sum[3 * c + 1] += w[i] * X[3 * i + 1]; sum[3 * c + 2] += w[i] * X[3 * i + 2];
      }
      let shift = 0;
      const empty: number[] = [];
      for (let c = 0; c < k; c++) {
        if (sw[c] <= 0) { empty.push(c); continue; }
        for (let j = 0; j < 3; j++) {
          const nv = sum[3 * c + j] / sw[c];
          shift = Math.max(shift, Math.abs(nv - centers[3 * c + j]));
          centers[3 * c + j] = nv;
        }
      }
      if (empty.length) {
        // move empty clusters to the worst explained points
        const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => w[b] * dd[b] - w[a] * dd[a]);
        empty.forEach((c, i) => centers.set(X.subarray(3 * order[i], 3 * order[i] + 3), 3 * c));
        shift = Infinity;
      }
      if (shift < 0.05) break;
    }
    const { d2: dd } = nearestCenter(X, centers, k);
    let error = 0;
    for (let i = 0; i < n; i++) error += w[i] * dd[i];
    if (!best || error < best.error) best = { error, centers };
  }
  return best!.centers;
}
