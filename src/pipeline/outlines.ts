// Detection of drawn outlines (comics, cartoons, line art): thin, dark, high-contrast strokes.
// Detected outlines are reused as template lines instead of becoming narrow regions of their own.

import { imageToLab } from "./color";
import { edt } from "./edt";

export interface OutlineDetection {
  used: boolean;              // true if the picture contains outlines worth reusing
  mask: Uint8Array;           // outline pixels (W × H)
  coverage: number;           // share of pixels that belong to outlines
  color: [number, number, number]; // mean color of the outline cores (sRGB 0..1)
}

/** Grayscale dilation (max) or erosion (min) with a square of radius r (separable). */
function morph(src: Float32Array, w: number, h: number, r: number, max: boolean): Float32Array {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  const pick = max ? Math.max : Math.min;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = src[y * w + x];
      for (let i = Math.max(0, x - r); i <= Math.min(w - 1, x + r); i++) v = pick(v, src[y * w + i]);
      tmp[y * w + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = tmp[y * w + x];
      for (let i = Math.max(0, y - r); i <= Math.min(h - 1, y + r); i++) v = pick(v, tmp[i * w + x]);
      out[y * w + x] = v;
    }
  }
  return out;
}

/** 8-connected components of a binary mask: label per pixel and area per label. */
function components8(mask: Uint8Array, w: number, h: number): { label: Int32Array; area: number[] } {
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const area = [0];
  let n = 0;
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p] || label[p]) continue;
    n++;
    let top = 0, count = 0;
    stack[top++] = p; label[p] = n;
    while (top) {
      const q = stack[--top];
      count++;
      const x = q % w, y = (q - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const r = yy * w + xx;
        if (mask[r] && !label[r]) { label[r] = n; stack[top++] = r; }
      }
    }
    area.push(count);
  }
  return { label, area };
}

/** Finds thin dark strokes. `ppm` = pixels per mm of the working image. */
export function detectOutlines(rgb: Float32Array, w: number, h: number, ppm: number): OutlineDetection {
  const n = w * h;
  const lab = imageToLab(rgb);
  const L = Float32Array.from({ length: n }, (_, i) => lab[3 * i]);
  // black-hat: closing − image highlights dark structures narrower than the structuring element
  const r = Math.max(3, Math.round(2 * ppm));
  const closing = morph(morph(L, w, h, r, true), w, h, r, false);
  const strong = new Uint8Array(n), weak = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    const bh = closing[p] - L[p];
    if (bh > 25 && L[p] < 45) strong[p] = 1;
    if (bh > 10 && L[p] < 65) weak[p] = 1;
  }
  // hysteresis: weak pixels belong to a stroke if they are connected to a strong one
  const mask = new Uint8Array(n);
  const stack = new Int32Array(n);
  let top = 0;
  for (let p = 0; p < n; p++) if (strong[p]) { mask[p] = 1; stack[top++] = p; }
  while (top) {
    const q = stack[--top];
    const x = q % w, y = (q - x) / w;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const s = yy * w + xx;
      if (weak[s] && !mask[s]) { mask[s] = 1; stack[top++] = s; }
    }
  }
  // drop short specks; keep strokes of at least a few mm²
  const { label, area } = components8(mask, w, h);
  const minArea = 4 * ppm * ppm, longArea = 40 * ppm * ppm;
  let count = 0, longStrokes = 0;
  for (let i = 1; i < area.length; i++) if (area[i] >= longArea) longStrokes++;
  const sum = [0, 0, 0];
  let cores = 0;
  for (let p = 0; p < n; p++) {
    if (!mask[p]) continue;
    if (area[label[p]] < minArea) { mask[p] = 0; continue; }
    count++;
    if (strong[p]) { for (let c = 0; c < 3; c++) sum[c] += rgb[3 * p + c]; cores++; }
  }
  const coverage = count / n;
  let largest = 0;
  for (let i = 1; i < area.length; i++) if (area[i] >= minArea && area[i] > largest) largest = area[i];

  const color: [number, number, number] = cores ? [sum[0] / cores, sum[1] / cores, sum[2] / cores] : [0, 0, 0];
  // outlines are worth reusing if they form a real connected network of strokes (line art: the
  // largest stroke network covers several percent of the picture) – scattered thin dark shapes
  // of a flat illustration stay below 1 %
  const used = coverage >= 0.02 && largest / n >= 0.02 && longStrokes >= 3;
  return { used, mask, coverage, color };
}

/** Replaces the outline pixels (plus a 1 px fringe) by the color of the nearest non-outline
 *  pixel, so neighboring regions meet in the middle of each line. */
export function removeOutlines(rgb: Float32Array, mask: Uint8Array, w: number, h: number): Float32Array {
  const grown = dilate(mask, w, h);
  const keep = Uint8Array.from(grown, (v) => (v ? 0 : 1));
  const { nearest } = edt(keep, w, h);
  const out = rgb.slice();
  for (let p = 0; p < w * h; p++) {
    if (!grown[p] || nearest[p] < 0) continue;
    const q = nearest[p];
    out[3 * p] = rgb[3 * q]; out[3 * p + 1] = rgb[3 * q + 1]; out[3 * p + 2] = rgb[3 * q + 2];
  }
  return out;
}

/** Binary dilation by one pixel (8-neighborhood). */
export function dilate(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = mask.slice();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!mask[y * w + x]) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h) out[yy * w + xx] = 1;
    }
  }
  return out;
}
