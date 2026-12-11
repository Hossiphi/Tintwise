// PDF export (always A4): template at actual size (split into parts for large motifs),
// color palette with mixing recipes and the painted example picture.

import { jsPDF } from "jspdf";
import type { Result, TemplateStyle } from "./pipeline/types";
import { HEADER_MM, paperSize, type Tile, type TilePlan } from "./pipeline/layout";
import { BASE_PAINTS, kmMix, recipeDisplay } from "./pipeline/mixing";
import { labToRgb } from "./pipeline/color";
import { labelRadiusPx, PT_PER_MM } from "./pipeline/numbers";
import { renderToCanvas } from "./render";

const HEADER_NAMES: Record<string, string[]> = {
  W: ["Titanium", "White"], Y: ["Primary", "Yellow"], R: ["Pyrrole", "Red"], M: ["Quinacridone", "Magenta"],
  P: ["Phthalo-", "cyanine Blue"], U: ["Ultramarine", "Blue"], K: ["Mars", "Black"],
};
const LINE_RGB: [number, number, number] = [127, 127, 127];          // disappears under paint
const COLORING_LINE_RGB: [number, number, number] = [0, 0, 0];       // coloring pages for children: black
const NUMBER_RGB: [number, number, number] = [90, 90, 90];
const ptToMm = (pt: number) => pt / PT_PER_MM;
const to255 = (c: [number, number, number]): [number, number, number] => [c[0] * 255, c[1] * 255, c[2] * 255];

function newPage(doc: jsPDF | null, landscape: boolean): jsPDF {
  const orientation = landscape ? "landscape" : "portrait";
  if (!doc) return new jsPDF({ unit: "mm", format: "a4", orientation, compress: true });
  doc.addPage("a4", orientation);
  return doc;
}

function header(doc: jsPDF, margin: number, lines: string[]): void {
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.5);
  doc.setTextColor(68, 68, 68);
  doc.text(lines, margin, margin + 0.5, { baseline: "top", lineHeightFactor: 1.25 });
}

function footer(doc: jsPDF, margin: number, textMargin: number, text: string): void {
  const ph = doc.internal.pageSize.getHeight();
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6);
  doc.setTextColor(136, 136, 136);
  doc.text(text, textMargin, ph - margin - 1.5, { baseline: "bottom" });
}

/** Mini overview of the parts in the header, current part highlighted. */
function miniMap(doc: jsPDF, plan: TilePlan, tile: Tile, margin: number): void {
  const pw = doc.internal.pageSize.getWidth();
  const cell = Math.min(4, 6 / plan.ny);
  const x0 = pw - margin - plan.nx * cell, y0 = margin + 0.5;
  doc.setLineWidth(0.15);
  doc.setDrawColor(85, 85, 85);
  doc.setFontSize(4);
  for (const t of plan.tiles) {
    const current = t === tile;
    doc.setFillColor(...(current ? [85, 85, 85] as [number, number, number] : [255, 255, 255] as [number, number, number]));
    doc.rect(x0 + t.c * cell, y0 + t.r * cell, cell, cell, "FD");
    doc.setTextColor(...(current ? [255, 255, 255] as [number, number, number] : [85, 85, 85] as [number, number, number]));
    doc.text(String(t.nr), x0 + (t.c + 0.5) * cell, y0 + (t.r + 0.5) * cell, { align: "center", baseline: "middle" });
  }
}

/** Draws the template window (x0, x1, y0, y1 in template pixels) at (ox, oy) mm with
 *  `mmPerPx` mm per template pixel. */
function drawTemplate(doc: jsPDF, res: Result, style: TemplateStyle, win: [number, number, number, number],
  ox: number, oy: number, mmPerPx: number, fontScale = 1): void {
  const [x0, x1, y0, y1] = win;
  const X = (x: number) => ox + (x - x0) * mmPerPx, Y = (y: number) => oy + (y - y0) * mmPerPx;
  const w = (x1 - x0) * mmPerPx, h = (y1 - y0) * mmPerPx;
  doc.saveGraphicsState();
  doc.rect(ox, oy, w, h, null);
  doc.clip();
  doc.discardPath();
  const lw = style.lineWidth * Math.max(fontScale, 0.4);
  doc.setLineWidth(lw);
  doc.setDrawColor(...(style.numbers ? LINE_RGB : COLORING_LINE_RGB));
  doc.setLineJoin("round");
  doc.setLineCap("round");
  const margin = 8 * res.ppm;
  for (const o of res.outlines) {
    for (const loop of o.loops) {
      // skip loops completely outside the window
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < loop.length; i += 2) {
        if (loop[i] < minX) minX = loop[i]; if (loop[i] > maxX) maxX = loop[i];
        if (loop[i + 1] < minY) minY = loop[i + 1]; if (loop[i + 1] > maxY) maxY = loop[i + 1];
      }
      if (maxX < x0 || minX > x1 || maxY < y0 || minY > y1) continue;
      const deltas: [number, number][] = [];
      for (let i = 2; i < loop.length; i += 2) deltas.push([(loop[i] - loop[i - 2]) * mmPerPx, (loop[i + 1] - loop[i - 1]) * mmPerPx]);
      doc.lines(deltas, X(loop[0]), Y(loop[1]), [1, 1], "S", true);
    }
  }
  doc.rect(X(0), Y(0), res.W * mmPerPx, res.H * mmPerPx, "S");
  // reused outlines of the picture inside regions, drawn like all other lines
  doc.setLineCap("round");
  for (const pts of res.lineStrokes) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      if (pts[i] < minX) minX = pts[i]; if (pts[i] > maxX) maxX = pts[i];
      if (pts[i + 1] < minY) minY = pts[i + 1]; if (pts[i + 1] > maxY) maxY = pts[i + 1];
    }
    if (maxX < x0 || minX > x1 || maxY < y0 || minY > y1) continue;
    const deltas: [number, number][] = [];
    for (let i = 2; i < pts.length; i += 2) deltas.push([(pts[i] - pts[i - 2]) * mmPerPx, (pts[i + 1] - pts[i - 1]) * mmPerPx]);
    doc.lines(deltas, X(pts[0]), Y(pts[1]), [1, 1], "S", false);
  }
  doc.setLineCap("butt");
  if (!style.numbers) {
    // coloring page: pupils, noses, ... in black, their highlights white
    const fillLoops = (loops: Float32Array[]) => {
      for (const loop of loops) {
        doc.moveTo(X(loop[0]), Y(loop[1]));
        for (let i = 2; i < loop.length; i += 2) doc.lineTo(X(loop[i]), Y(loop[i + 1]));
        doc.close();
      }
    };
    if (res.solidShapes.length) {
      doc.setFillColor(...COLORING_LINE_RGB);
      fillLoops(res.solidShapes);
      doc.fillEvenOdd();
      doc.setFillColor(255, 255, 255);
      for (const o of res.holeShapes) { fillLoops(o.loops); doc.fillEvenOdd(); }
    }
    doc.restoreGraphicsState();
    return;
  }
  doc.setFont("helvetica", "normal");
  doc.setTextColor(...NUMBER_RGB);
  doc.setFillColor(...NUMBER_RGB);
  for (const n of res.numbers) {
    if (n.x < x0 - margin || n.x > x1 + margin || n.y < y0 - margin || n.y > y1 + margin) continue;
    if (n.anchor) {
      const [ax, ay] = n.anchor;
      const rl = labelRadiusPx(n.fs, String(n.color + 1).length, res.ppm);
      const len = Math.max(Math.hypot(n.x - ax, n.y - ay), 1e-6);
      const ex = n.x + ((ax - n.x) / len) * rl, ey = n.y + ((ay - n.y) / len) * rl;
      doc.setLineWidth(ptToMm(0.25) * Math.max(fontScale, 0.4));
      doc.line(X(ex), Y(ey), X(ax), Y(ay));
      doc.circle(X(ax), Y(ay), ptToMm(0.45) * Math.max(fontScale, 0.4), "F");
      doc.setLineWidth(lw);
    }
    doc.setFontSize(n.fs * fontScale);
    doc.text(String(n.color + 1), X(n.x), Y(n.y), { align: "center", baseline: "middle" });
  }
  doc.restoreGraphicsState();
}

/** Position (x, y, w, h in mm) and scale to show the whole motif on one A4 page. */
function fullPage(res: Result, landscape: boolean): [number, number, number, number, number] {
  const [pw, ph] = paperSize(landscape);
  const m = res.settings.printerMargin;
  const aw = pw - 2 * m, ah = ph - 2 * m - HEADER_MM;
  const s = Math.min(1, aw / res.motif.dw, ah / res.motif.dh);
  const w = res.motif.dw * s, h = res.motif.dh * s;
  return [m + (aw - w) / 2, m + HEADER_MM + (ah - h) / 2, w, h, s];
}

function palettePages(doc: jsPDF, res: Result, title: string): void {
  const m = res.settings.printerMargin;
  const [pw, ph] = paperSize(false);
  const r = m + 5, footerH = 6;
  const entries = res.paletteRgb.map((rgb, i) => ({ label: String(i + 1), rgb, recipe: res.recipes[i] }));
  const k = entries.length;
  const titleH = 29, headH = 11;
  const avail = ph - r - titleH - headH - r - footerH;
  let perPage = Math.max(1, Math.floor(avail / 5.6));
  const nPages = Math.ceil(k / perPage);
  perPage = Math.ceil(k / nPages);
  const rh = Math.min(9, avail / perPage);
  const tw = pw - 2 * r;
  const wNr = 0.13 * tw, wMix = 0.07 * tw;
  const wCol = (tw - wNr - wMix) / BASE_PAINTS.length;
  const fs = Math.min(10, Math.max(5, rh * 0.4 * PT_PER_MM));
  const fsHead = Math.min(7.5, Math.max(4.5, wCol * 0.155 * PT_PER_MM));
  const xCol0 = r + wNr + wMix;
  const names = BASE_PAINTS.map((p) => p.name);
  for (let s = 0; s < nPages; s++) {
    newPage(doc, false);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.setTextColor(0, 0, 0);
    doc.text("Color palette & mixing recipes" + (nPages > 1 ? `  (${s + 1}/${nPages})` : ""), r, r, { baseline: "top" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.setTextColor(102, 102, 102);
    doc.text(title, r, r + 7, { baseline: "top" });
    doc.setFontSize(6.8);
    doc.setTextColor(68, 68, 68);
    doc.text([`Liquitex Basics acrylics: ${names.slice(0, 4).join(", ")},`,
      `${names.slice(4).join(", ")} – these seven paints are enough to mix practically any color.`], r, r + 11, { baseline: "top", lineHeightFactor: 1.3 });
    doc.text("Numbers = parts by volume · 4+ / 4- = a little more / less than 4 parts · + alone = just a trace (less than 1 part)",
      r, r + 18, { baseline: "top" });
    doc.text("Very light tones: start with the white, then add the trace colors with the tip of the brush until the tone matches.",
      r, r + 21.5, { baseline: "top" });
    const y0 = r + titleH;
    // table header
    doc.setFontSize(fsHead);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(0, 0, 0);
    doc.text("No.", r + wNr / 2, y0 + headH * 0.6, { align: "center", baseline: "middle" });
    doc.setFont("helvetica", "normal");
    doc.setTextColor(85, 85, 85);
    doc.text("Mix", r + wNr + wMix / 2, y0 + headH * 0.6, { align: "center", baseline: "middle" });
    doc.setDrawColor(85, 85, 85);
    doc.setLineWidth(0.1);
    BASE_PAINTS.forEach((p, j) => {
      const cx = xCol0 + (j + 0.5) * wCol;
      const unit = new Array(BASE_PAINTS.length).fill(0); unit[j] = 1;
      const lab = kmMix(unit);
      doc.setFillColor(...to255(labToRgb(lab[0], lab[1], lab[2])));
      doc.circle(cx, y0 + 2, 1.5, "FD");
      doc.setTextColor(0, 0, 0);
      doc.text(HEADER_NAMES[p.short], cx, y0 + 4.2, { align: "center", baseline: "top", lineHeightFactor: 1.05 });
    });
    const yTab = y0 + headH;
    const rows = Array.from({ length: Math.min(k, (s + 1) * perPage) - s * perPage }, (_, i) => s * perPage + i);
    rows.forEach((i, ri) => {
      const yt = yTab + ri * rh, ym = yt + rh / 2, sh = rh * 0.76;
      if (ri % 2 === 1) { doc.setFillColor(240, 240, 240); doc.rect(r, yt, tw, rh, "F"); }
      const color = entries[i].rgb;
      doc.setDrawColor(85, 85, 85);
      doc.setLineWidth(0.14);
      doc.setFillColor(...to255(color));
      doc.rect(r + 0.6, ym - sh / 2, wNr - 1.2, sh, "FD");
      const light = 0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2] > 0.5;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(fs);
      doc.setTextColor(...(light ? [0, 0, 0] as [number, number, number] : [255, 255, 255] as [number, number, number]));
      doc.text(entries[i].label, r + wNr / 2, ym, { align: "center", baseline: "middle" });
      const rec = entries[i].recipe;
      doc.setFillColor(...to255(rec.rgb));
      doc.rect(r + wNr + 0.6, ym - sh / 2, wMix - 1.2, sh, "FD");
      doc.setFont("helvetica", "normal");
      doc.setTextColor(26, 26, 26);
      recipeDisplay(rec.parts).forEach((entry, j) => {
        if (!entry) return;
        const sign = entry === "+" ? "" : rec.direction[j] === 1 ? "+" : rec.direction[j] === -1 ? "-" : "";
        doc.text(entry + sign, xCol0 + (j + 0.5) * wCol, ym, { align: "center", baseline: "middle" });
      });
    });
    const yEnd = yTab + rows.length * rh;
    doc.setDrawColor(68, 68, 68);
    doc.setLineWidth(0.21);
    doc.line(r, yTab, pw - r, yTab);
    doc.line(r, yEnd, pw - r, yEnd);
    doc.setDrawColor(204, 204, 204);
    doc.setLineWidth(0.1);
    for (let j = 0; j <= BASE_PAINTS.length; j++) doc.line(xCol0 + j * wCol, y0, xCol0 + j * wCol, yEnd);
    footer(doc, m, r, "No. = template color · Mix = simulated result of the recipe · guide values – test-mix a small amount first");
  }
}

export function buildPdf(res: Result, style: TemplateStyle): jsPDF {
  const { motif, plan } = res;
  const m = res.settings.printerMargin;
  const k = res.paletteRgb.length;
  const title = `${res.name} · ${k} colors · motif ${motif.format} (${motif.dw.toFixed(0)}×${motif.dh.toFixed(0)} mm) · ${res.nRegions} regions`;
  const nParts = plan.tiles.length;
  const mmPerPx = 1 / res.ppm;
  let doc: jsPDF | null = null;

  // template
  if (nParts === 1) {
    doc = newPage(doc, plan.landscape);
    const [x, y] = fullPage(res, plan.landscape);
    drawTemplate(doc, res, style, [0, res.W, 0, res.H], x, y, mmPerPx);
    header(doc, m, [`${style.numbers ? "Paint by numbers – template" : "Coloring page"} at actual size`, title]);
  } else {
    const [pw, ph] = paperSize(plan.landscape);
    const ov = plan.overlap;
    for (const t of plan.tiles) {
      doc = newPage(doc, plan.landscape);
      const w = t.x1 - t.x0, h = t.y1 - t.y0;
      // centered on the sheet, so a printer with larger margins cuts evenly on all sides
      const areaH = ph - 2 * m - HEADER_MM;
      const ox = (pw - w) / 2, oy = m + HEADER_MM + (areaH - h) / 2;
      // overlap strips (printed on both neighboring parts) under the outlines
      doc.setFillColor(237, 237, 237);
      const strips: [number, number, number, number][] = [];
      const lines: [number, number, number, number][] = [];
      const neighbors: string[] = [];
      if (t.c > 0) { strips.push([ox, oy, ov, h]); lines.push([ox + ov, oy, ox + ov, oy + h]); neighbors.push(`left: part ${t.nr - 1}`); }
      if (t.c < plan.nx - 1) { strips.push([ox + w - ov, oy, ov, h]); lines.push([ox + w - ov, oy, ox + w - ov, oy + h]); neighbors.push(`right: part ${t.nr + 1}`); }
      if (t.r > 0) { strips.push([ox, oy, w, ov]); lines.push([ox, oy + ov, ox + w, oy + ov]); neighbors.push(`above: part ${t.nr - plan.nx}`); }
      if (t.r < plan.ny - 1) { strips.push([ox, oy + h - ov, w, ov]); lines.push([ox, oy + h - ov, ox + w, oy + h - ov]); neighbors.push(`below: part ${t.nr + plan.nx}`); }
      for (const s of strips) doc.rect(s[0], s[1], s[2], s[3], "F");
      drawTemplate(doc, res, style, [t.x0 * res.ppm, t.x1 * res.ppm, t.y0 * res.ppm, t.y1 * res.ppm], ox, oy, mmPerPx);
      doc.setDrawColor(85, 85, 85);
      doc.setLineWidth(ptToMm(0.5));
      doc.setLineDashPattern([1.4, 1.05], 0);
      for (const l of lines) doc.line(l[0], l[1], l[2], l[3]);
      doc.setLineDashPattern([], 0);
      doc.setDrawColor(51, 51, 51);
      doc.setLineWidth(ptToMm(0.8));
      doc.rect(ox, oy, w, h, "S");
      header(doc, m, [`${style.numbers ? "Template" : "Coloring page"} – part ${t.nr} of ${nParts} (row ${t.r + 1}, column ${t.c + 1}) · ${neighbors.join(" · ")}`,
        "Lay the gray strips of neighboring parts on top of each other so the lines match, then glue."]);
      miniMap(doc, plan, t, m);
    }
  }

  palettePages(doc!, res, title);

  // example picture (raster, fitted onto one portrait page)
  doc = newPage(doc, false);
  const [x, y, w, h, s] = fullPage(res, false);
  const canvas = renderToCanvas(res, "painted", Math.min(2400, Math.round(Math.max(w, h) * 8)), style);
  doc.addImage(canvas.toDataURL("image/png"), "PNG", x, y, w, h);
  if (nParts > 1) {
    doc.setDrawColor(51, 51, 51);
    doc.setLineWidth(0.14);
    doc.setLineDashPattern([1, 0.7], 0);
    doc.setFontSize(7);
    for (const t of plan.tiles) {
      doc.rect(x + t.x0 * s, y + t.y0 * s, (t.x1 - t.x0) * s, (t.y1 - t.y0) * s, "S");
      doc.setFillColor(255, 255, 255);
      doc.rect(x + t.x0 * s + 1.5, y + t.y0 * s + 1.5, 4, 3.6, "F");
      doc.setTextColor(51, 51, 51);
      doc.text(String(t.nr), x + t.x0 * s + 3.5, y + t.y0 * s + 3.3, { align: "center", baseline: "middle" });
    }
    doc.setLineDashPattern([], 0);
  }
  header(doc, m, [`Example picture${s < 0.999 ? ` · scaled to ${Math.round(s * 100)} %` : ""}` +
    (nParts > 1 ? ` · dashed: how the template is split across ${nParts} pages` : ""), title]);
  doc.setProperties({ title: `Paint by numbers – ${res.name}`, creator: "Tintwise" });
  return doc;
}
