// sRGB <-> CIELAB (D65) and the CIEDE2000 color difference.

const XN = 0.95047, YN = 1.0, ZN = 1.08883;
const EPS = (6 / 29) ** 3;

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgb(c: number): number {
  c = Math.min(1, Math.max(0, c));
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

function f(t: number): number {
  return t > EPS ? Math.cbrt(t) : t / (3 * (6 / 29) ** 2) + 4 / 29;
}

function finv(t: number): number {
  return t > 6 / 29 ? t * t * t : 3 * (6 / 29) ** 2 * (t - 4 / 29);
}

export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const lr = srgbToLinear(r), lg = srgbToLinear(g), lb = srgbToLinear(b);
  const x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / XN;
  const y = (0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb) / YN;
  const z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / ZN;
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function labToRgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const x = finv(fx) * XN, y = finv(fy) * YN, z = finv(fz) * ZN;
  const lr = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const lg = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
  const lb = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  return [linearToSrgb(lr), linearToSrgb(lg), linearToSrgb(lb)];
}

/** Converts an interleaved RGB float image to interleaved Lab. */
export function imageToLab(rgb: Float32Array): Float32Array {
  const n = rgb.length / 3;
  const out = new Float32Array(rgb.length);
  // lookup table for the sRGB transfer function (inputs are in [0, 1])
  const LUT = 4096;
  const lin = new Float32Array(LUT + 1);
  for (let i = 0; i <= LUT; i++) lin[i] = srgbToLinear(i / LUT);
  for (let i = 0; i < n; i++) {
    const lr = lin[Math.round(Math.min(1, Math.max(0, rgb[3 * i])) * LUT)];
    const lg = lin[Math.round(Math.min(1, Math.max(0, rgb[3 * i + 1])) * LUT)];
    const lb = lin[Math.round(Math.min(1, Math.max(0, rgb[3 * i + 2])) * LUT)];
    const fx = f((0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / XN);
    const fy = f(0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb);
    const fz = f((0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / ZN);
    out[3 * i] = 116 * fy - 16;
    out[3 * i + 1] = 500 * (fx - fy);
    out[3 * i + 2] = 200 * (fy - fz);
  }
  return out;
}

/** CIEDE2000 color difference (perceptual). `kL` < 1 weights lightness differences more. */
export function deltaE2000(L1: number, a1: number, b1: number, L2: number, a2: number, b2: number, kL = 1): number {
  const rad = Math.PI / 180;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
  const Cm7 = ((C1 + C2) / 2) ** 7;
  const G = 0.5 * (1 - Math.sqrt(Cm7 / (Cm7 + 25 ** 7)));
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  let h1p = Math.atan2(b1, a1p) / rad; if (h1p < 0) h1p += 360;
  let h2p = Math.atan2(b2, a2p) / rad; if (h2p < 0) h2p += 360;
  const gray = C1p * C2p === 0;
  let dhp = h2p - h1p;
  if (dhp > 180) dhp -= 360; else if (dhp < -180) dhp += 360;
  if (gray) dhp = 0;
  const dLp = L2 - L1, dCp = C2p - C1p;
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * rad);
  const Lpm = (L1 + L2) / 2, Cpm = (C1p + C2p) / 2;
  const hsum = h1p + h2p;
  let hpm: number;
  if (gray) hpm = hsum;
  else if (Math.abs(h1p - h2p) <= 180) hpm = hsum / 2;
  else hpm = hsum < 360 ? (hsum + 360) / 2 : (hsum - 360) / 2;
  const T = 1 - 0.17 * Math.cos((hpm - 30) * rad) + 0.24 * Math.cos(2 * hpm * rad)
    + 0.32 * Math.cos((3 * hpm + 6) * rad) - 0.2 * Math.cos((4 * hpm - 63) * rad);
  const dtheta = 30 * Math.exp(-(((hpm - 275) / 25) ** 2));
  const Cpm7 = Cpm ** 7;
  const Rc = 2 * Math.sqrt(Cpm7 / (Cpm7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lpm - 50) ** 2) / Math.sqrt(20 + (Lpm - 50) ** 2);
  const Sc = 1 + 0.045 * Cpm;
  const Sh = 1 + 0.015 * Cpm * T;
  const Rt = -Math.sin(2 * dtheta * rad) * Rc;
  const v = (dLp / (kL * Sl)) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh);
  return Math.sqrt(Math.max(v, 0));
}

/** Pairwise ΔE2000 matrix (k × k) of Lab colors given as flat array. */
export function deltaEMatrix(lab: Float32Array | Float64Array, k: number): Float64Array {
  const m = new Float64Array(k * k);
  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      const d = deltaE2000(lab[3 * i], lab[3 * i + 1], lab[3 * i + 2], lab[3 * j], lab[3 * j + 1], lab[3 * j + 2]);
      m[i * k + j] = d; m[j * k + i] = d;
    }
  }
  return m;
}
