// Shared types between the UI, the worker and the PDF export.

import type { MotifSize, TilePlan } from "./layout";

export interface Settings {
  format: string;              // DIN format of the painting ...
  size: string;                // ... or a custom final size, e.g. "40x50cm" / "16x20in"
  colors: number;
  orientation: "auto" | "portrait" | "landscape";
  focus: number;
  minColorDistance: number;    // ΔE2000
  detailContrast: number;      // ΔE2000
  minWidth: number;            // mm
  printerMargin: number;       // mm
  crop: boolean;               // crop the image so the motif fills the format exactly
  cropCenter: [number, number] | null; // chosen crop center (relative 0..1), null = around the image focus
  smoothing: number;           // factor for smoothing the region borders (1 = normal)
  numbers: boolean;            // false = coloring page for children (without numbers)
  lineWidth: number;           // outline width in mm (only affects drawing)
  detectOutlines: boolean;     // reuse outlines already drawn in the picture (line art)
  colorEdges: boolean;         // coloring page from drawn lines: keep strong color edges as extra lines
  maxRegions: number;          // coloring page without drawn lines: at most this many regions
}

export const DEFAULT_SETTINGS: Settings = {
  format: "A4", size: "", colors: 20, orientation: "auto", focus: 1.5, minColorDistance: 5,
  detailContrast: 12, minWidth: 1.6, printerMargin: 5, crop: false, cropCenter: null,
  smoothing: 0.5, numbers: true, lineWidth: 0.12, detectOutlines: false, colorEdges: false, maxRegions: 80,
};

/** Settings that every template type (tab) keeps separately. */
export const MODE_KEYS = ["colors", "minColorDistance", "lineWidth", "smoothing", "minWidth", "detailContrast", "maxRegions",
  "detectOutlines", "colorEdges"] as const;
export type ModeValues = Pick<Settings, (typeof MODE_KEYS)[number]>;

/** Who will paint the picture: decides the defaults of all settings above. */
export type Level = "beginner" | "intermediate" | "expert";
export const LEVELS: Level[] = ["beginner", "intermediate", "expert"];

/** Defaults per artist level and template type. The higher the level, the more colors, the
 *  smaller and finer the regions and the thinner the lines. A coloring page for children gets
 *  bold, clearly smoother lines and larger regions; its colors are as fine as the picture allows,
 *  because there the lines decide how complicated the page is. "intermediate" are the classic
 *  defaults the coloring page was tuned with. */
export const PROFILES: Record<Level, { numbers: ModeValues; coloring: ModeValues }> = {
  beginner: {
    numbers: { colors: 10, minColorDistance: 10, lineWidth: 0.25, smoothing: 0.5, minWidth: 4, detailContrast: 25, maxRegions: 80,
      detectOutlines: false, colorEdges: false },
    coloring: { colors: 50, minColorDistance: 1, lineWidth: 2, smoothing: 3.5, minWidth: 4.5, detailContrast: 35, maxRegions: 25,
      detectOutlines: true, colorEdges: false },
  },
  intermediate: {
    numbers: { colors: 12, minColorDistance: 8, lineWidth: 0.2, smoothing: 0.5, minWidth: 3, detailContrast: 20, maxRegions: 80,
      detectOutlines: false, colorEdges: false },
    coloring: { colors: 50, minColorDistance: 1, lineWidth: 1.6, smoothing: 3, minWidth: 3.5, detailContrast: 30, maxRegions: 40,
      detectOutlines: true, colorEdges: false },
  },
  expert: {
    numbers: { colors: 20, minColorDistance: 5, lineWidth: 0.12, smoothing: 0.5, minWidth: 1.6, detailContrast: 12, maxRegions: 80,
      detectOutlines: false, colorEdges: false },
    coloring: { colors: 50, minColorDistance: 1, lineWidth: 1.2, smoothing: 2.5, minWidth: 2.5, detailContrast: 25, maxRegions: 80,
      detectOutlines: true, colorEdges: true },
  },
};

/** How the template is drawn (can change without recomputing). */
export interface TemplateStyle { numbers: boolean; lineWidth: number }

/** An RGB image with float channels in [0, 1], interleaved. */
export interface RGBImage { w: number; h: number; data: Float32Array }

export interface NumberLabel {
  x: number; y: number;        // position in template pixels
  color: number;               // palette index
  fs: number;                  // font size in pt
  anchor: [number, number] | null; // point inside a too-small region (leader line), or null
}

export interface Recipe {
  parts: number[];             // per base paint
  rgb: [number, number, number]; // simulated mixture
  dE: number;                  // ΔE2000 to the target color
  direction: number[];         // per base paint: +1 a little more, -1 a little less, 0
}

/** Closed outline loops of one palette color, as flat [x0, y0, x1, y1, ...] arrays in template pixels. */
export interface ColorOutline { color: number; loops: Float32Array[] }

export interface Result {
  name: string;
  settings: Settings;
  motif: MotifSize;
  plan: TilePlan;
  cropBox: [number, number, number, number]; // in pixels of the loaded image
  W: number; H: number; ppm: number;         // template size in pixels, pixels per mm
  L: Int32Array;                             // palette index per template pixel
  saliency: Float32Array;                    // focus map (W × H)
  objects?: Int32Array;                      // detected objects (W × H, experimental)
  nObjects: number;
  paletteLab: Float32Array;
  paletteRgb: [number, number, number][];
  numbers: NumberLabel[];
  nRegions: number;
  nLeaders: number;
  recipes: Recipe[];
  outlines: ColorOutline[];
  outlinesUsed: boolean;                     // outlines of the picture were detected and reused
  lineStrokes: Float32Array[];               // their center lines inside regions (open polylines)
  lineShapes: Float32Array[];                // their original shapes (closed loops, even-odd) for the colored template
  solidShapes: Float32Array[];               // coloring page: shapes filled in black (pupils, noses; even-odd)
  holeShapes: ColorOutline[];                // coloring page: light shapes inside them that stay white (highlights)
  note: string;
  duration: number;
}

export type WorkerRequest = { type: "process"; image: RGBImage; settings: Settings; name: string };
export type WorkerResponse =
  | { type: "progress"; fraction: number; text: string }
  | { type: "done"; result: Result }
  | { type: "error"; message: string };
