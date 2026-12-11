// Basic image filters on Float32Array images (single channel or interleaved RGB).

/** Gaussian blur of a single-channel image. Small sigmas use an exact separable kernel,
 *  large sigmas three box blurs (practically identical, but O(1) per pixel). */
export function gaussianBlur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0) return src.slice();
  return sigma < 2.5 ? exactGauss(src, w, h, sigma) : boxGauss(src, w, h, sigma);
}

function reflect(i: number, n: number): number {
  if (n === 1) return 0;
  while (i < 0 || i >= n) i = i < 0 ? -i : 2 * n - 2 - i;
  return i;
}

function exactGauss(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const r = Math.max(1, Math.ceil(3 * sigma));
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      if (x >= r && x < w - r) for (let i = -r; i <= r; i++) acc += k[i + r] * src[row + x + i];
      else for (let i = -r; i <= r; i++) acc += k[i + r] * src[row + reflect(x + i, w)];
      tmp[row + x] = acc;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      if (y >= r && y < h - r) for (let i = -r; i <= r; i++) acc += k[i + r] * tmp[(y + i) * w + x];
      else for (let i = -r; i <= r; i++) acc += k[i + r] * tmp[reflect(y + i, h) * w + x];
      out[y * w + x] = acc;
    }
  }
  return out;
}

function boxSizes(sigma: number, n: number): number[] {
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  return Array.from({ length: n }, (_, i) => (i < m ? wl : wu));
}

function boxBlurH(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const iarr = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let i = -r - 1; i < r; i++) acc += src[row + Math.min(w - 1, Math.max(0, i))];
    for (let x = 0; x < w; x++) {
      acc += src[row + Math.min(w - 1, x + r)] - src[row + Math.max(0, x - r - 1)];
      dst[row + x] = acc * iarr;
    }
  }
}

function boxBlurV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const iarr = 1 / (2 * r + 1);
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let i = -r - 1; i < r; i++) acc += src[Math.min(h - 1, Math.max(0, i)) * w + x];
    for (let y = 0; y < h; y++) {
      acc += src[Math.min(h - 1, y + r) * w + x] - src[Math.max(0, y - r - 1) * w + x];
      dst[y * w + x] = acc * iarr;
    }
  }
}

function boxGauss(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  let a = src.slice();
  let b = new Float32Array(w * h);
  for (const size of boxSizes(sigma, 3)) {
    const r = (size - 1) / 2;
    boxBlurH(a, b, w, h, r);
    boxBlurV(b, a, w, h, r);
  }
  return a;
}

/** 3×3 median per channel of an interleaved RGB image. */
export function median3(rgb: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(rgb.length);
  const v = new Float32Array(9);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = Math.min(h - 1, Math.max(0, y + dy));
          for (let dx = -1; dx <= 1; dx++) {
            const xx = Math.min(w - 1, Math.max(0, x + dx));
            v[n++] = rgb[3 * (yy * w + xx) + c];
          }
        }
        // partial insertion sort is enough for 9 values
        for (let i = 1; i < 9; i++) {
          const t = v[i];
          let j = i - 1;
          while (j >= 0 && v[j] > t) { v[j + 1] = v[j]; j--; }
          v[j + 1] = t;
        }
        out[3 * (y * w + x) + c] = v[4];
      }
    }
  }
  return out;
}

/** Edge-preserving bilateral filter (separable approximation) of an RGB image in [0, 1].
 *  sigmaColor is given on the 0–255 scale like OpenCV. */
export function bilateral(rgb: Float32Array, w: number, h: number, sigmaColor: number, sigmaSpace: number): Float32Array {
  const r = Math.max(1, Math.ceil(2 * sigmaSpace));
  const ws = new Float32Array(2 * r + 1);
  for (let i = -r; i <= r; i++) ws[i + r] = Math.exp(-(i * i) / (2 * sigmaSpace * sigmaSpace));
  // color weight lookup on the squared distance in 0–255 units
  const maxD2 = 3 * 255 * 255, step = 16;
  const wc = new Float32Array(Math.ceil(maxD2 / step) + 2);
  for (let i = 0; i < wc.length; i++) wc[i] = Math.exp(-(i * step) / (2 * sigmaColor * sigmaColor));
  const pass = (src: Float32Array, horizontal: boolean): Float32Array => {
    const out = new Float32Array(src.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = 3 * (y * w + x);
        const r0 = src[p], g0 = src[p + 1], b0 = src[p + 2];
        let sr = 0, sg = 0, sb = 0, sw = 0;
        for (let i = -r; i <= r; i++) {
          let q: number;
          if (horizontal) { const xx = x + i; if (xx < 0 || xx >= w) continue; q = p + 3 * i; }
          else { const yy = y + i; if (yy < 0 || yy >= h) continue; q = p + 3 * i * w; }
          const dr = (src[q] - r0) * 255, dg = (src[q + 1] - g0) * 255, db = (src[q + 2] - b0) * 255;
          const wt = ws[i + r] * wc[((dr * dr + dg * dg + db * db) / step) | 0];
          sr += wt * src[q]; sg += wt * src[q + 1]; sb += wt * src[q + 2]; sw += wt;
        }
        out[p] = sr / sw; out[p + 1] = sg / sw; out[p + 2] = sb / sw;
      }
    }
    return out;
  };
  return pass(pass(rgb, true), false);
}

/** Resamples one axis: area averaging when shrinking, linear interpolation when enlarging. */
function resampleAxis(src: Float32Array, w: number, h: number, ch: number, newLen: number, horizontal: boolean): Float32Array {
  const oldLen = horizontal ? w : h;
  const outW = horizontal ? newLen : w, outH = horizontal ? h : newLen;
  const out = new Float32Array(outW * outH * ch);
  const scale = oldLen / newLen;
  const other = horizontal ? h : w;
  const idx = (i: number, o: number) => (horizontal ? o * w + i : i * w + o);
  const oidx = (i: number, o: number) => (horizontal ? o * outW + i : i * outW + o);
  for (let i = 0; i < newLen; i++) {
    if (scale > 1) {
      const a = i * scale, b = (i + 1) * scale;
      const i0 = Math.floor(a), i1 = Math.min(oldLen, Math.ceil(b));
      for (let o = 0; o < other; o++) {
        for (let c = 0; c < ch; c++) {
          let acc = 0, wsum = 0;
          for (let j = i0; j < i1; j++) {
            const wt = Math.min(b, j + 1) - Math.max(a, j);
            acc += wt * src[idx(j, o) * ch + c]; wsum += wt;
          }
          out[oidx(i, o) * ch + c] = acc / wsum;
        }
      }
    } else {
      const pos = Math.min(oldLen - 1, Math.max(0, (i + 0.5) * scale - 0.5));
      const j0 = Math.floor(pos), j1 = Math.min(oldLen - 1, j0 + 1), t = pos - j0;
      for (let o = 0; o < other; o++) {
        for (let c = 0; c < ch; c++) {
          out[oidx(i, o) * ch + c] = (1 - t) * src[idx(j0, o) * ch + c] + t * src[idx(j1, o) * ch + c];
        }
      }
    }
  }
  return out;
}

/** Resizes an image with `ch` interleaved channels. */
export function resize(src: Float32Array, w: number, h: number, ch: number, newW: number, newH: number): Float32Array {
  const a = newW === w ? src : resampleAxis(src, w, h, ch, newW, true);
  return newH === h ? a : resampleAxis(a, newW, h, ch, newH, false);
}

/** Gradient magnitude with the Sobel operator. */
export function sobelMagnitude(src: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  const at = (x: number, y: number) => src[reflect(y, h) * w + reflect(x, w)];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      out[y * w + x] = Math.hypot(gx, gy);
    }
  }
  return out;
}

export function percentile(values: Float32Array, p: number): number {
  const s = values.slice().sort();
  const pos = (p / 100) * (s.length - 1);
  const i = Math.floor(pos), t = pos - i;
  return i + 1 < s.length ? s[i] * (1 - t) + s[i + 1] * t : s[i];
}

/** Maps the lo-th..hi-th percentile range to [0, 1]. */
export function normalize(m: Float32Array, loP = 1, hiP = 99): Float32Array {
  const lo = percentile(m, loP), hi = percentile(m, hiP);
  const out = new Float32Array(m.length);
  for (let i = 0; i < m.length; i++) out[i] = Math.min(1, Math.max(0, (m[i] - lo) / (hi - lo + 1e-9)));
  return out;
}
