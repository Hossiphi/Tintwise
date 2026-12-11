// Focus (saliency) map: 1 = image focus, 0 = background.

import { imageToLab } from "./color";
import { gaussianBlur, normalize, resize, sobelMagnitude } from "./image";
import { nearestCenter, weightedKmeans } from "./kmeans";

/** In-place iterative radix-2 FFT (inverse if inv). Length must be a power of two. */
function fft(re: Float64Array, im: Float64Array, inv: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inv ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const ar = re[i + j], ai = im[i + j];
        const br = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci;
        const bi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr;
        re[i + j] = ar + br; im[i + j] = ai + bi;
        re[i + j + len / 2] = ar - br; im[i + j + len / 2] = ai - bi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inv) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

function fft2(re: Float64Array, im: Float64Array, n: number, inv: boolean): void {
  const r = new Float64Array(n), i2 = new Float64Array(n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) { r[x] = re[y * n + x]; i2[x] = im[y * n + x]; }
    fft(r, i2, inv);
    for (let x = 0; x < n; x++) { re[y * n + x] = r[x]; im[y * n + x] = i2[x]; }
  }
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) { r[y] = re[y * n + x]; i2[y] = im[y * n + x]; }
    fft(r, i2, inv);
    for (let y = 0; y < n; y++) { re[y * n + x] = r[y]; im[y * n + x] = i2[y]; }
  }
}

export function focusMap(rgb: Float32Array, w: number, h: number): Float32Array {
  const s = 400 / Math.max(w, h);
  const sw = Math.max(8, Math.round(w * s)), sh = Math.max(8, Math.round(h * s));
  const small = resize(rgb, w, h, 3, sw, sh);
  const lab = imageToLab(small);
  const n = sw * sh, size = Math.max(sw, sh);

  // 1) contrast to the image border (the border is usually background)
  const b = Math.max(2, Math.floor(0.05 * Math.min(sw, sh)));
  const border: number[] = [];
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      if (y < b || y >= sh - b || x < b || x >= sw - b) border.push(lab[3 * (y * sw + x)], lab[3 * (y * sw + x) + 1], lab[3 * (y * sw + x) + 2]);
    }
  }
  const bx = Float32Array.from(border);
  const bc = weightedKmeans(bx, new Float64Array(bx.length / 3).fill(1), 6, 15, 1);
  const { d2 } = nearestCenter(lab, bc, bc.length / 3);
  const cBorder = normalize(d2.map(Math.sqrt));

  // 2) color contrast to the image mean (frequency-tuned saliency)
  const mean = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) mean[c] += lab[3 * i + c] / n;
  const soft = [0, 1, 2].map((c) => gaussianBlur(Float32Array.from({ length: n }, (_, i) => lab[3 * i + c]), sw, sh, 1.5));
  const cMean = normalize(Float32Array.from({ length: n }, (_, i) =>
    Math.hypot(soft[0][i] - mean[0], soft[1][i] - mean[1], soft[2][i] - mean[2])));

  // 3) spectral residual (structural conspicuousness) on a 128 × 128 version
  const N = 128;
  const L = Float32Array.from({ length: n }, (_, i) => lab[3 * i]);
  const g = resize(L, sw, sh, 1, N, N);
  const re = Float64Array.from(g), im = new Float64Array(N * N);
  fft2(re, im, N, false);
  const logA = new Float32Array(N * N), phase = new Float64Array(N * N);
  for (let i = 0; i < N * N; i++) { logA[i] = Math.log(Math.hypot(re[i], im[i]) + 1e-8); phase[i] = Math.atan2(im[i], re[i]); }
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let acc = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        acc += logA[Math.min(N - 1, Math.max(0, y + dy)) * N + Math.min(N - 1, Math.max(0, x + dx))];
      }
      const res = logA[y * N + x] - acc / 9;
      const mag = Math.exp(res);
      re[y * N + x] = mag * Math.cos(phase[y * N + x]);
      im[y * N + x] = mag * Math.sin(phase[y * N + x]);
    }
  }
  fft2(re, im, N, true);
  let sr: Float32Array = Float32Array.from({ length: N * N }, (_, i) => re[i] * re[i] + im[i] * im[i]);
  sr = gaussianBlur(sr, N, N, 2.5);
  const cSr = normalize(resize(sr, N, N, 1, sw, sh));

  // 4) detail density / sharpness (the focus is usually sharp and detailed)
  const cDetail = normalize(gaussianBlur(sobelMagnitude(L, sw, sh), sw, sh, 0.03 * size));

  // 5) mild center bias, combined
  let sal: Float32Array = new Float32Array(n);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = y * sw + x;
      const cx = x / (sw - 1) - 0.5, cy = y / (sh - 1) - 0.5;
      const center = Math.exp(-(cx * cx + cy * cy) / (2 * 0.32 * 0.32));
      sal[i] = (0.35 * cBorder[i] + 0.2 * cMean[i] + 0.2 * cSr[i] + 0.25 * cDetail[i]) * (0.55 + 0.45 * center);
    }
  }
  sal = normalize(gaussianBlur(sal, sw, sh, 0.025 * size), 2, 99.5);
  return resize(sal, sw, sh, 1, w, h);
}
