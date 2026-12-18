// Final format of the painting, motif size and how the template is split across A4 pages.

import type { Settings } from "./types";

/** DIN 476 / ISO 216, portrait (width, height) in mm */
export const DIN_FORMATS: Record<string, [number, number]> = {
  A0: [841, 1189], A1: [594, 841], A2: [420, 594], A3: [297, 420],
  A4: [210, 297], A5: [148, 210], A6: [105, 148],
  B0: [1000, 1414], B1: [707, 1000], B2: [500, 707], B3: [353, 500],
  B4: [250, 353], B5: [176, 250], B6: [125, 176],
};

export const PAPER_MM: [number, number] = [210, 297]; // output is always A4
export const HEADER_MM = 8; // header line on every template page
export const FOOTER_MM = 4; // footer line (file name, page number) on every page
export const OVERLAP_MM = 10; // glue strip between two parts of a multi-page template

const UNITS_MM: Record<string, number> = { mm: 1, cm: 10, in: 25.4, inch: 25.4, inches: 25.4, '"': 25.4 };

/** Parses a custom final size such as "40x50cm", "16 x 20 in" or "300x400mm". */
export function parseSize(text: string): { w: number; h: number; label: string } {
  const m = /^\s*([0-9]+(?:[.,][0-9]+)?)\s*[x×*]\s*([0-9]+(?:[.,][0-9]+)?)\s*(mm|cm|in|inch|inches|")?\s*$/i.exec(text);
  if (!m) throw new Error(`invalid size '${text}' – expected e.g. 40x50cm or 16x20in`);
  const a = m[1].replace(",", "."), b = m[2].replace(",", ".");
  const unit = (m[3] ?? "cm").toLowerCase();
  const w = parseFloat(a) * UNITS_MM[unit], h = parseFloat(b) * UNITS_MM[unit];
  if (!(w >= 20 && w <= 5000 && h >= 20 && h <= 5000)) throw new Error("width and height must be between 2 cm and 5 m");
  const short = ["inch", "inches", '"'].includes(unit) ? "in" : unit;
  return { w, h, label: `${a} × ${b} ${short}` };
}

export function resolvedOrientation(orientation: Settings["orientation"], w: number, h: number): "portrait" | "landscape" {
  if (orientation === "auto") return w > h ? "landscape" : "portrait";
  return orientation;
}

/** Final format for this image: width/height in mm and a label. DIN formats follow the
 *  orientation setting ("auto" = like the image); a custom size is taken literally with
 *  "auto", "portrait"/"landscape" rotate it if needed. */
export function finalFormat(st: Settings, imgW: number, imgH: number): { fw: number; fh: number; label: string } {
  let fw: number, fh: number, label: string;
  if (st.size) {
    const p = parseSize(st.size);
    fw = p.w; fh = p.h; label = p.label;
    if ((st.orientation === "portrait" && fw > fh) || (st.orientation === "landscape" && fw < fh)) [fw, fh] = [fh, fw];
  } else {
    [fw, fh] = DIN_FORMATS[st.format];
    label = st.format;
    if (resolvedOrientation(st.orientation, imgW, imgH) === "landscape") [fw, fh] = [fh, fw];
  }
  return { fw, fh, label };
}

export interface MotifSize { format: string; fw: number; fh: number; dw: number; dh: number; landscape: boolean }

/** The image (keeping its aspect ratio) fitted into the final format. */
export function motifSize(label: string, fw: number, fh: number, imgW: number, imgH: number): MotifSize {
  const s = Math.min(fw / imgW, fh / imgH);
  const dw = imgW * s, dh = imgH * s;
  return { format: label, fw, fh, dw, dh, landscape: dw > dh };
}

export function motifSizeFor(imgW: number, imgH: number, st: Settings): MotifSize {
  const { fw, fh, label } = finalFormat(st, imgW, imgH);
  return st.crop ? motifSize(label, fw, fh, fw, fh) : motifSize(label, fw, fh, imgW, imgH);
}

/** Size (w, h) of the largest crop with the given aspect ratio (width / height). */
export function cropSize(w: number, h: number, aspect: number): [number, number] {
  return w / h > aspect ? [Math.max(1, Math.round(h * aspect)), h] : [w, Math.max(1, Math.round(w / aspect))];
}

/** Crop box (x0, y0, x1, y1) of size cw × ch centered on (cx, cy), kept inside the image. */
export function boxAround(w: number, h: number, cw: number, ch: number, cx: number, cy: number): [number, number, number, number] {
  const x0 = Math.min(w - cw, Math.max(0, Math.round(cx - cw / 2)));
  const y0 = Math.min(h - ch, Math.max(0, Math.round(cy - ch / 2)));
  return [x0, y0, x0 + cw, y0 + ch];
}

/** Format label for file names, e.g. "40 × 50 cm" -> "40x50cm". */
export function fileLabel(label: string): string {
  return label.replace(" × ", "x").replace(/ /g, "");
}

export interface Tile { nr: number; r: number; c: number; x0: number; x1: number; y0: number; y1: number }
export interface TilePlan {
  landscape: boolean; nx: number; ny: number; aw: number; ah: number; overlap: number;
  tiles: Tile[]; printerMargin: number;
}

export function paperSize(landscape: boolean): [number, number] {
  return landscape ? [PAPER_MM[1], PAPER_MM[0]] : PAPER_MM;
}

/** Splits a motif of dw × dh mm across as few A4 pages as possible (portrait or landscape).
 *  Neighboring parts overlap by `overlap` mm; all parts have the same size. */
export function tilePlan(dw: number, dh: number, printerMargin: number, overlap = OVERLAP_MM): TilePlan {
  let best: { count: number; landscape: boolean; nx: number; ny: number; aw: number; ah: number } | null = null;
  for (const landscape of [false, true]) {
    const [pw, ph] = paperSize(landscape);
    const aw = pw - 2 * printerMargin, ah = ph - 2 * printerMargin - HEADER_MM - FOOTER_MM;
    const nx = dw <= aw + 1e-6 ? 1 : Math.ceil((dw - overlap) / (aw - overlap));
    const ny = dh <= ah + 1e-6 ? 1 : Math.ceil((dh - overlap) / (ah - overlap));
    if (!best || nx * ny < best.count) best = { count: nx * ny, landscape, nx, ny, aw, ah };
  }
  const { landscape, nx, ny, aw, ah } = best!;
  const tw = (dw + (nx - 1) * overlap) / nx, th = (dh + (ny - 1) * overlap) / ny;
  const tiles: Tile[] = [];
  for (let r = 0; r < ny; r++) {
    for (let c = 0; c < nx; c++) {
      const x0 = c * (tw - overlap), y0 = r * (th - overlap);
      tiles.push({ nr: tiles.length + 1, r, c, x0, x1: Math.min(x0 + tw, dw), y0, y1: Math.min(y0 + th, dh) });
    }
  }
  return { landscape, nx, ny, aw, ah, overlap, tiles, printerMargin };
}
