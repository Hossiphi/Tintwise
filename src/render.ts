// Drawing the results onto canvases (preview and the raster image of the example page).

import type { Result, TemplateStyle } from "./pipeline/types";
import { labelRadiusPx, PT_PER_MM } from "./pipeline/numbers";

export const LINE_COLOR = "#7f7f7f";        // light enough to disappear under paint
export const COLORING_LINE_COLOR = "#000000"; // coloring pages for children: black lines
export const NUMBER_COLOR = "#5a5a5a";
export const DRAWN_LINE_COLOR = "#000000";  // reused outlines in the colored template

const css = (c: [number, number, number]) =>
  `rgb(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)})`;

function loopPath(loop: Float32Array, s: number): Path2D {
  const path = new Path2D();
  path.moveTo(loop[0] * s, loop[1] * s);
  for (let i = 2; i < loop.length; i += 2) path.lineTo(loop[i] * s, loop[i + 1] * s);
  path.closePath();
  return path;
}

/** Painted picture: raster base (fills hairline gaps) + smooth vector areas; coloring pages keep
 *  their black lines, like a finished coloring book page. */
export function drawPainted(ctx: CanvasRenderingContext2D, res: Result, scale: number, style: TemplateStyle): void {
  const base = new ImageData(res.W, res.H);
  for (let p = 0; p < res.W * res.H; p++) {
    const c = res.paletteRgb[res.L[p]];
    base.data[4 * p] = c[0] * 255; base.data[4 * p + 1] = c[1] * 255; base.data[4 * p + 2] = c[2] * 255; base.data[4 * p + 3] = 255;
  }
  const tmp = document.createElement("canvas");
  tmp.width = res.W; tmp.height = res.H;
  tmp.getContext("2d")!.putImageData(base, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmp, 0, 0, res.W * scale, res.H * scale);
  for (const o of res.outlines) {
    const path = new Path2D();
    for (const loop of o.loops) path.addPath(loopPath(loop, scale));
    ctx.fillStyle = css(res.paletteRgb[o.color]);
    ctx.fill(path, "evenodd");
  }
  // reused outlines of the picture in black, with their original shape
  if (res.lineShapes.length) {
    const path = new Path2D();
    for (const loop of res.lineShapes) path.addPath(loopPath(loop, scale));
    ctx.fillStyle = DRAWN_LINE_COLOR;
    ctx.fill(path, "evenodd");
  }
  if (!style.numbers) {
    strokeLines(ctx, res, scale, Math.max(0.6, style.lineWidth * scale * res.ppm), COLORING_LINE_COLOR);
    fillSolids(ctx, res, scale, (i) => css(res.paletteRgb[i]));
  }
}

/** Coloring page: pupils, noses, ... in black, their highlights white (drawn over the lines). */
function fillSolids(ctx: CanvasRenderingContext2D, res: Result, scale: number, holeColor: (color: number) => string): void {
  if (!res.solidShapes.length) return;
  const path = new Path2D();
  for (const loop of res.solidShapes) path.addPath(loopPath(loop, scale));
  ctx.fillStyle = COLORING_LINE_COLOR;
  ctx.fill(path, "evenodd");
  for (const o of res.holeShapes) {
    const hp = new Path2D();
    for (const loop of o.loops) hp.addPath(loopPath(loop, scale));
    ctx.fillStyle = holeColor(o.color);
    ctx.fill(hp, "evenodd");
  }
}

/** All template lines: region outlines, picture border and reused strokes inside regions. */
function strokeLines(ctx: CanvasRenderingContext2D, res: Result, scale: number, lw: number, color: string): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.lineJoin = "round";
  const path = new Path2D();
  for (const o of res.outlines) for (const loop of o.loops) path.addPath(loopPath(loop, scale));
  ctx.stroke(path);
  ctx.strokeRect(0, 0, res.W * scale, res.H * scale);
  if (res.lineStrokes.length) {
    const lines = new Path2D();
    for (const pts of res.lineStrokes) {
      lines.moveTo(pts[0] * scale, pts[1] * scale);
      for (let i = 2; i < pts.length; i += 2) lines.lineTo(pts[i] * scale, pts[i + 1] * scale);
    }
    ctx.lineCap = "round";
    ctx.stroke(lines);
    ctx.lineCap = "butt";
  }
}

/** Template: outlines and (optionally) numbers. `scale` = canvas pixels per template pixel. */
export function drawTemplate(ctx: CanvasRenderingContext2D, res: Result, scale: number, style: TemplateStyle): void {
  const pxPerMm = scale * res.ppm;
  const lw = Math.max(0.6, style.lineWidth * pxPerMm);
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, res.W * scale, res.H * scale);
  strokeLines(ctx, res, scale, lw, style.numbers ? LINE_COLOR : COLORING_LINE_COLOR);
  if (!style.numbers) fillSolids(ctx, res, scale, () => "white");
  if (!style.numbers) return;
  ctx.fillStyle = NUMBER_COLOR;
  ctx.strokeStyle = NUMBER_COLOR;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const n of res.numbers) {
    const fsPx = (n.fs / PT_PER_MM) * pxPerMm;
    if (n.anchor) {
      const [ax, ay] = n.anchor;
      const rl = labelRadiusPx(n.fs, String(n.color + 1).length, res.ppm);
      const len = Math.max(Math.hypot(n.x - ax, n.y - ay), 1e-6);
      const ex = n.x + ((ax - n.x) / len) * rl, ey = n.y + ((ay - n.y) / len) * rl;
      ctx.lineWidth = Math.max(0.6, (0.25 / PT_PER_MM) * pxPerMm);
      ctx.beginPath(); ctx.moveTo(ex * scale, ey * scale); ctx.lineTo(ax * scale, ay * scale); ctx.stroke();
      ctx.beginPath(); ctx.arc(ax * scale, ay * scale, Math.max(0.6, lw), 0, 2 * Math.PI); ctx.fill();
    }
    ctx.font = `${fsPx.toFixed(2)}px Helvetica, Arial, sans-serif`;
    ctx.fillText(String(n.color + 1), n.x * scale, n.y * scale);
  }
}

/** Focus map as a heat map (dark = background, bright = focus). */
export function focusCanvas(res: Result): HTMLCanvasElement {
  const stops: [number, number, number][] = [[0, 0, 4], [80, 18, 123], [183, 55, 121], [252, 137, 97], [252, 253, 191]];
  const img = new ImageData(res.W, res.H);
  for (let p = 0; p < res.W * res.H; p++) {
    const v = Math.min(0.9999, Math.max(0, res.saliency[p])) * (stops.length - 1);
    const i = Math.floor(v), t = v - i, a = stops[i], b = stops[i + 1];
    img.data[4 * p] = a[0] + t * (b[0] - a[0]); img.data[4 * p + 1] = a[1] + t * (b[1] - a[1]);
    img.data[4 * p + 2] = a[2] + t * (b[2] - a[2]); img.data[4 * p + 3] = 255;
  }
  const c = document.createElement("canvas");
  c.width = res.W; c.height = res.H;
  c.getContext("2d")!.putImageData(img, 0, 0);
  return c;
}

/** Canvas with the painted picture or the template, longest side `size` pixels. */
export function renderToCanvas(res: Result, kind: "painted" | "template", size: number,
  style: TemplateStyle = { numbers: true, lineWidth: 0.12 }): HTMLCanvasElement {
  const scale = size / Math.max(res.W, res.H);
  const c = document.createElement("canvas");
  c.width = Math.round(res.W * scale); c.height = Math.round(res.H * scale);
  const ctx = c.getContext("2d")!;
  if (kind === "painted") drawPainted(ctx, res, scale, style); else drawTemplate(ctx, res, scale, style);
  return c;
}
