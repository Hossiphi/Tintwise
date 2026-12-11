// Exact Euclidean distance transform (Felzenszwalb & Huttenlocher) with nearest-feature indices.

const INF = 1e20;

/** For every pixel: squared distance to the nearest feature pixel and that pixel's index.
 *  Pixels with isFeature[p] != 0 are features (distance 0). Without any feature the
 *  distances stay "infinite" and the index is -1. */
export function edt(isFeature: Uint8Array, w: number, h: number): { dist2: Float32Array; nearest: Int32Array } {
  const n = w * h;
  const colD = new Float64Array(n);
  const colY = new Int32Array(n);
  const len = Math.max(w, h);
  const f = new Float64Array(len), d = new Float64Array(len), z = new Float64Array(len + 1);
  const v = new Int32Array(len), arg = new Int32Array(len);

  const dt1d = (count: number) => {
    let k = 0;
    // skip leading "infinite" samples to keep the envelope numerically clean
    let first = -1;
    for (let q = 0; q < count; q++) if (f[q] < INF) { first = q; break; }
    if (first < 0) { for (let q = 0; q < count; q++) { d[q] = INF; arg[q] = -1; } return; }
    v[0] = first; z[0] = -Infinity; z[1] = Infinity;
    for (let q = first + 1; q < count; q++) {
      if (f[q] >= INF) continue;
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < count; q++) {
      while (z[k + 1] < q) k++;
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
      arg[q] = v[k];
    }
  };

  // columns
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = isFeature[y * w + x] ? 0 : INF;
    dt1d(h);
    for (let y = 0; y < h; y++) { colD[y * w + x] = d[y]; colY[y * w + x] = arg[y]; }
  }
  // rows
  const dist2 = new Float32Array(n), nearest = new Int32Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = colD[y * w + x];
    dt1d(w);
    for (let x = 0; x < w; x++) {
      const xs = arg[x];
      if (xs < 0) { dist2[y * w + x] = INF; nearest[y * w + x] = -1; continue; }
      const ys = colY[y * w + xs];
      dist2[y * w + x] = d[x];
      nearest[y * w + x] = ys < 0 ? -1 : ys * w + xs;
    }
  }
  return { dist2, nearest };
}
