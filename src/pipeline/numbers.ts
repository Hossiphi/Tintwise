// Where the numbers go: center of the largest inscribed circle of every region; regions that
// are too small get their number next to them with a leader line.

import type { NumberLabel } from "./types";
import { connectedRegions, innerDistance, type Regions } from "./regions";

export const PT_PER_MM = 72 / 25.4;

export function fontSizePt(radiusMm: number, digits: number, minPt: number, maxPt: number): number {
  const emMm = (2 * 0.85 * radiusMm) / Math.hypot(0.64 * digits, 0.73);
  return Math.min(maxPt, Math.max(minPt, emMm * PT_PER_MM));
}

export function labelRadiusPx(fsPt: number, digits: number, ppm: number): number {
  const emMm = fsPt / PT_PER_MM;
  return 0.5 * Math.hypot(0.64 * digits * emMm, 0.73 * emMm) * ppm;
}

/** Shapes cut off by drawn lines that are too small for a number of their own are merged back
 *  into the largest shape of the same color region. */
function mergeTinyCells(R: Regions, R0: Regions, w: number, minArea: number): void {
  const parent = new Int32Array(R.n + 1);
  for (let p = 0; p < R.reg.length; p++) parent[R.reg[p]] = R0.reg[p];
  const largest = new Int32Array(R0.n + 1);
  for (let r = 1; r <= R.n; r++) {
    const P = parent[r];
    if (!largest[P] || R.area[r] > R.area[largest[P]]) largest[P] = r;
  }
  const target = new Int32Array(R.n + 1);
  for (let r = 1; r <= R.n; r++) {
    const t = largest[parent[r]];
    if (t === r || R.area[r] >= minArea) continue;
    target[r] = t;
    R.area[t] += R.area[r]; R.area[r] = 0;
    R.box[4 * t] = Math.min(R.box[4 * t], R.box[4 * r]); R.box[4 * t + 1] = Math.min(R.box[4 * t + 1], R.box[4 * r + 1]);
    R.box[4 * t + 2] = Math.max(R.box[4 * t + 2], R.box[4 * r + 2]); R.box[4 * t + 3] = Math.max(R.box[4 * t + 3], R.box[4 * r + 3]);
  }
  for (let p = 0; p < R.reg.length; p++) if (target[R.reg[p]]) R.reg[p] = target[R.reg[p]];
  void w;
}

export function placeNumbers(L: Int32Array, w: number, h: number, ppm: number, minPt: number, maxPt: number,
  blocked?: Uint8Array, barrier?: Uint8Array, leaderPt = 4.5, spacingMm = 45, maxPerRegion = 6,
  regionMap?: Int32Array): { numbers: NumberLabel[]; nRegions: number } {
  // `regionMap`: label map whose connected areas are exactly the regions that are drawn (objects:
  // (object, color) labels), so every drawn region gets its number; the color comes from L
  const base = regionMap ?? L;
  const R = connectedRegions(base, w, h, barrier);
  if (barrier) mergeTinyCells(R, connectedRegions(base, w, h), w, (2 * ppm) ** 2);
  if (regionMap) for (let p = 0; p < L.length; p++) R.colorOf[R.reg[p]] = L[p];
  const dist = innerDistance(regionMap ?? L, w, h, blocked); // numbers keep clear of reused outlines
  const spacingPx = spacingMm * ppm;
  const occupied = new Uint8Array(w * h);
  const numbers: NumberLabel[] = [];
  const tooSmall: [number, number, number][] = [];

  const occupy = (cx: number, cy: number, r: number) => {
    const rr = Math.ceil(r);
    for (let y = Math.max(0, Math.round(cy) - rr); y <= Math.min(h - 1, Math.round(cy) + rr); y++) {
      for (let x = Math.max(0, Math.round(cx) - rr); x <= Math.min(w - 1, Math.round(cx) + rr); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= rr * rr) occupied[y * w + x] = 1;
      }
    }
  };

  for (let r = 1; r <= R.n; r++) {
    if (!R.area[r]) continue;
    const x0 = R.box[4 * r], y0 = R.box[4 * r + 1], x1 = R.box[4 * r + 2], y1 = R.box[4 * r + 3];
    const cw = x1 - x0, ch = y1 - y0;
    const d = new Float32Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const p = (y + y0) * w + x + x0;
      d[y * cw + x] = R.reg[p] === r ? dist[p] : -1;
    }
    const color = R.colorOf[r];
    const digits = String(color + 1).length;
    const areaMm2 = R.area[r] / (ppm * ppm);
    // long regions (the steam rising from a cup) get more than one number, spaced apart
    const extentMm = Math.max(cw, ch) / ppm;
    const count = areaMm2 < spacingMm * spacingMm && extentMm < 1.5 * spacingMm ? 1 : maxPerRegion;
    for (let i = 0; i < count; i++) {
      let j = 0;
      for (let q = 1; q < d.length; q++) if (d[q] > d[j]) j = q;
      const rad = d[j];
      const ly = Math.floor(j / cw), lx = j % cw;
      const gx = lx + x0 + 0.5, gy = ly + y0 + 0.5;
      const fsRaw = fontSizePt((rad + 0.5) / ppm, digits, 0, 99);
      if (rad < 0 || (i > 0 && fsRaw < Math.max(minPt, 5))) break;
      if (fsRaw < minPt) { tooSmall.push([gx, gy, color]); break; } // later with a leader line
      const fs = Math.min(fsRaw, maxPt);
      numbers.push({ x: gx, y: gy, color, fs, anchor: null });
      occupy(gx, gy, labelRadiusPx(fs, digits, ppm));
      // block the surroundings so further numbers in the same region keep their distance
      for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
        if ((x - lx) ** 2 + (y - ly) ** 2 < spacingPx * spacingPx) d[y * cw + x] = -1;
      }
    }
  }

  // numbers for very small regions go next to them: into free region interiors, close to the
  // detail, without covering other numbers
  for (const [ax, ay, color] of tooSmall) {
    const digits = String(color + 1).length;
    const rl = labelRadiusPx(leaderPt, digits, ppm);
    let best: [number, number, number] | null = null;
    for (const dMm of [2.5, 3.5, 5, 7, 9]) {
      for (let k = 0; k < 16; k++) {
        const ang = (k * 22.5 * Math.PI) / 180;
        const cx = ax + Math.cos(ang) * dMm * ppm, cy = ay + Math.sin(ang) * dMm * ppm;
        if (!(rl < cx && cx < w - rl && rl < cy && cy < h - rl)) continue;
        let blocked = false;
        for (let y = Math.floor(cy - rl); y <= Math.floor(cy + rl) && !blocked; y++) {
          for (let x = Math.floor(cx - rl); x <= Math.floor(cx + rl); x++) if (occupied[y * w + x]) { blocked = true; break; }
        }
        if (blocked) continue;
        const free = Math.min(dist[Math.floor(cy) * w + Math.floor(cx)] / rl, 1.5);
        const score = free - 0.12 * dMm;
        if (!best || score > best[0]) best = [score, cx, cy];
      }
    }
    if (!best) { numbers.push({ x: ax, y: ay, color, fs: minPt * 0.75, anchor: null }); continue; }
    numbers.push({ x: best[1], y: best[2], color, fs: leaderPt, anchor: [ax, ay] });
    occupy(best[1], best[2], rl);
  }
  // cells merged back into their region (mergeTinyCells) do not count
  let nRegions = 0;
  for (let r = 1; r <= R.n; r++) if (R.area[r] > 0) nRegions++;
  return { numbers, nRegions };
}
