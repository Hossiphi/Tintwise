// User interface: load a picture, adjust the settings, live preview, export the PDF.

import "./style.css";
import {
  DEFAULT_SETTINGS, MODE_KEYS, PROFILES, type Level, type ModeValues, type Result, type RGBImage, type Settings, type TemplateStyle,
  type WorkerResponse,
} from "./pipeline/types";
import { boxAround, cropSize, DIN_FORMATS, fileLabel, finalFormat, motifSizeFor, parseSize, tilePlan } from "./pipeline/layout";
import { BASE_PAINTS, kmMix, recipeDisplay } from "./pipeline/mixing";
import { labToRgb } from "./pipeline/color";
import { cmykToRgbProof, printDeviation, rgbToCmyk } from "./pipeline/cmyk";
import { focusCanvas, renderToCanvas } from "./render";

type Key = "colors" | "minColorDistance" | "focus" | "detailContrast" | "minWidth" | "printerMargin"
  | "lineWidth" | "smoothing" | "maxRegions";
/** The sliders: the most important ones are always visible, the others under "More settings". */
const SLIDERS: { host: string; items: [Key, string, number, number, number, (v: number) => string][] }[] = [
  { host: "mainSliders", items: [
    ["colors", "Number of colors", 2, 50, 1, (v) => v.toFixed(0)],
    ["maxRegions", "Maximum regions", 10, 300, 5, (v) => v.toFixed(0)],
    ["minWidth", "Minimum width", 0.5, 6, 0.1, (v) => `${v.toFixed(1)} mm`],
    ["lineWidth", "Line width", 0.05, 2, 0.01, (v) => `${v.toFixed(2)} mm`],
  ] },
  { host: "advancedSliders", items: [
    ["smoothing", "Line smoothing", 0, 4, 0.1, (v) => v.toFixed(1)],
    ["minColorDistance", "Minimum color distance", 1, 15, 0.5, (v) => `${v.toFixed(1)} ΔE`],
    ["focus", "Focus weighting", 0, 3, 0.1, (v) => v.toFixed(1)],
    ["detailContrast", "Detail contrast", 5, 40, 1, (v) => `${v.toFixed(0)} ΔE`],
    ["printerMargin", "Printer margin", 0, 15, 0.5, (v) => `${v.toFixed(1)} mm`],
  ] },
];
const LEVEL_NAMES: Record<Level, string> = { beginner: "Beginner", intermediate: "Intermediate", expert: "Expert" };

/** Explanations shown on mouse-over (same wording as in the README). */
const TIPS: Record<string, { title: string; text: string; left?: string; right?: string }> = {
  numbers: {
    title: "Paint by numbers / Coloring page",
    text: "<b>Paint by numbers:</b> a classic template with numbered regions and light gray lines that disappear under the paint. <b>Coloring page:</b> a page for children like from a coloring book – no numbers, heavy black lines, closed shapes; dark parts of drawn line art (pupils, a visor) stay black areas. Each tab keeps its own settings.",
  },
  outlines: {
    title: "Reuse drawn outlines",
    text: "If the picture already has drawn outlines (comics, cartoons, line art), Tintwise detects them and uses them as the template lines. <b>Paint by numbers:</b> the regions meet in the middle of each line instead of every line becoming a narrow region of its own; in the colored template the drawn lines are shown in black. <b>Coloring page:</b> the lines come first – everything connected to them in the color of the lines (complete strokes, pupils, a visor) is printed in black in its original shape, small gaps are closed and every shape between the lines gets its main color; shading without a line of its own disappears. Default: off for paint by numbers, on for coloring pages. Photos and pictures without outlines are not affected.",
  },
  colorEdges: {
    title: "Keep strong color edges",
    text: "Coloring page from drawn outlines: areas of a clearly different color inside a shape (e.g. rosy cheeks, a patch in the fur or a heart without a line of its own) keep their own line; how different is set by <i>Detail contrast</i>. On by default. Off: every shape between the drawn lines is one color – the simplest page.",
  },
  maxRegions: {
    title: "Maximum regions",
    text: "Coloring page from a picture without drawn outlines: the template is simplified until it has at most this many regions – the weakest borders (shading, similar tones) are removed first, strong edges between objects and small details such as eyes stay. Small details (eyes, spots – see <i>Detail contrast</i>) do not count against the limit. Not used when drawn outlines are reused (their shapes are kept).",
    left: "fewer, larger regions – good for small children",
    right: "more regions and details",
  },
  lineWidth: {
    title: "Line width",
    text: "The width of the outlines in the PDF and the preview (coloring pages also show them in the colored template). Changes are shown immediately, without recomputing.",
    left: "thinner lines – they disappear under the paint, fine details stay visible",
    right: "thicker lines – a bolder look, good for coloring pages and children",
  },
  smoothing: {
    title: "Line smoothing",
    text: "How strongly the borders between regions are smoothed. High-contrast details are protected either way.",
    left: "outlines follow the picture closely – more corners and small bumps",
    right: "rounder, calmer outlines – small wiggles and tiny regions disappear",
  },
  colors: {
    title: "Number of colors",
    text: "How many paint colors the template uses. The artist level sets a suitable default (beginner 10, intermediate 12, expert 20). It is capped at the number of distinguishable colors in the picture – which depends on the minimum color distance: soft gradients and blended edges give many very similar nuances, so at a distance of 1 even a picture with about 15 flat colors offers 40–50. Coloring pages use up to 50 by default: there the lines decide how complicated the page is, not the colors.",
    left: "fewer colors – a simpler template with fewer, larger regions",
    right: "more colors – more shades and details, but more regions",
  },
  minColorDistance: {
    title: "Minimum color distance",
    text: "How different two colors must be to stay separate (ΔE2000: about 2 is barely visible, 10 is clearly different). It decides how many colors the picture offers at most.",
    left: "subtle nuances stay separate – more, very similar colors are possible",
    right: "similar tones are merged – fewer, clearly different colors",
  },
  focus: {
    title: "Focus weighting",
    text: "How much the subject of the picture (see the <i>Focus Map</i>) is preferred when colors are chosen.",
    left: "0 = every part of the picture is treated the same",
    right: "more shades for the subject, the background is simplified a little more",
  },
  detailContrast: {
    title: "Detail contrast",
    text: "Small, high-contrast details such as eye highlights, eyelashes, the nose or the mouth are kept even when they are narrower or smaller than the minimum width allows. On a coloring page with drawn outlines it also decides how different a color must be to keep a line of its own (<i>Keep strong color edges</i>, default 25 ΔE).",
    left: "more details are kept, even faint ones – more tiny regions",
    right: "only very strong details are kept – a cleaner template",
  },
  minWidth: {
    title: "Minimum width",
    text: "How wide every part of a region must be, in mm – roughly the width of the brush or pencil that will be used. This decides how difficult a template is to paint: narrower strips, thin arms and narrow necks of regions are given to their neighbors, and regions that are too small for a brush stroke disappear (high-contrast details excepted).",
    left: "finer brushes – thin strips and small regions are allowed, more detail",
    right: "thicker brushes – only wide regions, easier to paint",
  },
  printerMargin: {
    title: "Printer margin",
    text: "The border your printer cannot print on. It is left blank on every page, and the template parts are centered on the sheet.",
    left: "less blank border – more of each sheet is used",
    right: "more blank border – choose this if your printer cuts off the edges",
  },
};
const PREVIEW_PX = 1800;
/** Names of the preview tabs. */
const V = {
  original: "Original Image", focus: "Focus Map", template: "Template", palette: "Color Palette", colored: "Colored Template",
};
const MAX_INPUT_PX = 4000;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const settings: Settings = { ...DEFAULT_SETTINGS };
let image: RGBImage | null = null;
let imageName = "";
let original: HTMLCanvasElement | null = null;
let result: Result | null = null;
let views: Record<string, HTMLCanvasElement | "palette"> = {};
let view = V.original;
let worker: Worker | null = null;
let timer = 0;
let running = false;
let autoCenter: [number, number] | null = null;               // crop center found automatically (relative)
let viewMap = { ox: 0, oy: 0, s: 1 };                         // image px -> canvas px of the current view
let drag: { sx: number; sy: number; cx: number; cy: number } | null = null;

const style = (): TemplateStyle => ({ numbers: settings.numbers, lineWidth: settings.lineWidth });
type Mode = "numbers" | "coloring";
const pickMode = (s: Settings): ModeValues => Object.fromEntries(MODE_KEYS.map((key) => [key, s[key]])) as ModeValues;
/** Who will paint the picture – null until chosen in the setup dialog. */
let level: Level | null = null;
const profile = (l: Level | null): Record<Mode, ModeValues> => {
  const p = PROFILES[l ?? "intermediate"];
  return { numbers: { ...p.numbers }, coloring: { ...p.coloring } };
};
/** Settings that every tab keeps separately. */
let modeValues = profile(level);
const testMode = new URLSearchParams(location.search).has("test");
/** Recent results, so switching tabs back and forth does not recompute. */
const cache = new Map<string, Result>();
const cacheKey = () => JSON.stringify({ ...settings, lineWidth: 0 });

// ------------------------------------------------------------------ controls
function setupControls(): void {
  const select = $<HTMLSelectElement>("format");
  for (const f of Object.keys(DIN_FORMATS)) {
    const [w, h] = DIN_FORMATS[f];
    select.add(new Option(`${f} (${w / 10} × ${h / 10} cm)`, f));
  }
  select.onchange = changed;
  segmented("sizeMode", (v) => {
    $("dinRow").hidden = v !== "din";
    $("customRow").hidden = v !== "custom";
    changed();
  });
  for (const id of ["customW", "customH"]) $<HTMLInputElement>(id).oninput = changed;
  segmented("unit", (v, prev) => {
    const f = v === "in" ? 1 / 2.54 : 2.54;
    for (const id of ["customW", "customH"]) {
      const el = $<HTMLInputElement>(id);
      const x = parseFloat(el.value.replace(",", "."));
      if (!isNaN(x) && v !== prev) el.value = String(Math.round(x * f * 10) / 10);
    }
    changed();
  });
  segmented("orientation", () => changed());
  segmented("numbersMode", (v, prev) => {
    // every tab keeps its own settings
    if (prev && prev !== v) { readSettings(); modeValues[prev as Mode] = pickMode(settings); }
    applyMode(modeValues[v as Mode]);
    refreshTemplate();
    changed();
  });
  $<HTMLInputElement>("crop").onchange = changed;
  $<HTMLInputElement>("detectOutlines").onchange = () => { updateVisibility(); changed(); };
  $<HTMLInputElement>("colorEdges").onchange = changed;
  segmented("theme", (v) => {
    if (v === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = v;
    localStorage.setItem("tintwise-theme", v);
  });
  const theme = localStorage.getItem("tintwise-theme");
  if (theme) clickSeg("theme", theme);

  for (const group of SLIDERS) {
    const sec = $(group.host);
    for (const [key, label, min, max, step, fmt] of group.items) {
      const div = document.createElement("div");
      div.className = "slider";
      div.dataset.tip = key;
      div.innerHTML = `<div class="head"><span>${label} <span class="i">i</span></span><span id="${key}-val"></span></div>
        <input type="range" id="${key}" min="${min}" max="${max}" step="${step}" value="${settings[key]}">`;
      sec.appendChild(div);
      const input = div.querySelector("input")!;
      const val = div.querySelector(`#${key}-val`)!;
      val.textContent = fmt(settings[key]);
      input.oninput = () => {
        val.textContent = fmt(parseFloat(input.value));
        if (key === "lineWidth") { readSettings(); refreshTemplate(); } // drawing only, no recomputation
        else changed();
      };
    }
  }
  $("reset").onclick = () => {
    // back to the defaults of the chosen artist level, in both tabs; size and level stay
    setSlider("focus", DEFAULT_SETTINGS.focus);
    setSlider("printerMargin", DEFAULT_SETTINGS.printerMargin);
    modeValues = profile(level);
    applyMode(modeValues[segValue("numbersMode") as Mode]);
    changed();
  };
  $("save").onclick = savePdf;
  setupDialog();
}

// ------------------------------------------------------------------ setup dialog
/** The two choices that every picture needs (who paints it, final size) are asked for in a
 *  dialog when a picture is loaded, and stay in sight in the "Your project" card. */
function setupDialog(): void {
  const dlg = $<HTMLDialogElement>("setup");
  segmented("level", (v) => {
    if (v === level) return;
    level = v as Level;
    modeValues = profile(level); // the level decides the defaults of all sliders, in both tabs
    applyMode(modeValues[segValue("numbersMode") as Mode]);
    changed();
  });
  $("openSetup").onclick = openSetup;
  $("setupOk").onclick = () => { if (setupComplete()) dlg.close(); };
  dlg.addEventListener("cancel", (e) => { if (!setupComplete()) e.preventDefault(); });
  dlg.addEventListener("close", () => {
    updateSummary();
    changed();
  });
}

function openSetup(): void {
  const dlg = $<HTMLDialogElement>("setup");
  if (!dlg.open) dlg.showModal();
  changed();
}

const setupOpen = () => $<HTMLDialogElement>("setup").open;
const sizeChosen = () => segValue("sizeMode") === "custom" || $<HTMLSelectElement>("format").value !== "";
const setupComplete = () => !!level && sizeChosen() && readSettings();

/** "Your project" card and the state of the dialog button. */
function updateSummary(): void {
  const mode = segValue("numbersMode") as Mode;
  const defaults = profile(level)[mode];
  const adjusted = MODE_KEYS.some((k) => Math.abs(Number(settings[k]) - Number(defaults[k])) > 1e-6);
  $("scLevel").textContent = level ? LEVEL_NAMES[level] + (adjusted ? " · adjusted" : "") : "not chosen yet";
  let size = "not chosen yet";
  if (sizeChosen() && readSettings()) {
    if (image) {
      const { fw, fh, label } = finalFormat(settings, image.w, image.h);
      const din = !settings.size;
      size = `${label} ${fw > fh ? "landscape" : "portrait"}${din ? ` (${fw / 10} × ${fh / 10} cm)` : ""}`;
    } else size = settings.size ? settings.size : settings.format;
    size += settings.crop ? " · cropped" : "";
  }
  $("scSize").textContent = size;
  $("setupCard").classList.toggle("missing", !level || !sizeChosen());
  const missing = [!level && "who will paint it", !sizeChosen() && "the final size"].filter(Boolean);
  $("setupMissing").textContent = missing.length ? `Please choose ${missing.join(" and ")}.` : "";
  $<HTMLButtonElement>("setupOk").disabled = !setupComplete();
}

/** The picture in the chosen format: crop frame, or the format with the fitted picture. */
function drawSetupPreview(): void {
  const canvas = $<HTMLCanvasElement>("setupPreview");
  const dpr = window.devicePixelRatio || 1;
  canvas.width = canvas.clientWidth * dpr;
  canvas.height = canvas.clientHeight * dpr;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const info = $("setupInfo");
  info.classList.remove("warn");
  if (!original || !image) { info.textContent = ""; return; }
  if (!sizeChosen() || !readSettings()) { info.textContent = "Choose the final size to see how the picture fits."; return; }
  const { fw, fh } = finalFormat(settings, image.w, image.h);
  const ms = motifSizeFor(image.w, image.h, settings);
  const pad = 14 * dpr;
  const fit = (w: number, h: number) => Math.min((canvas.width - 2 * pad) / w, (canvas.height - 2 * pad) / h);
  if (settings.crop) {
    // the whole picture, dimmed outside the part that is used
    const s = fit(image.w, image.h);
    const ox = (canvas.width - image.w * s) / 2, oy = (canvas.height - image.h * s) / 2;
    ctx.drawImage(original, ox, oy, image.w * s, image.h * s);
    const [x0, y0, x1, y1] = cropFrame() ?? [0, 0, image.w, image.h];
    ctx.fillStyle = "rgba(20, 20, 20, 0.55)";
    ctx.beginPath();
    ctx.rect(ox, oy, image.w * s, image.h * s);
    ctx.rect(ox + x0 * s, oy + y0 * s, (x1 - x0) * s, (y1 - y0) * s);
    ctx.fill("evenodd");
    ctx.strokeStyle = "white";
    ctx.lineWidth = 2 * dpr;
    ctx.strokeRect(ox + x0 * s, oy + y0 * s, (x1 - x0) * s, (y1 - y0) * s);
  } else {
    // the format as a sheet, the picture fitted into it
    const s = fit(fw, fh);
    const ox = (canvas.width - fw * s) / 2, oy = (canvas.height - fh * s) / 2;
    ctx.fillStyle = "white";
    ctx.fillRect(ox, oy, fw * s, fh * s);
    ctx.drawImage(original, ox + ((fw - ms.dw) / 2) * s, oy + ((fh - ms.dh) / 2) * s, ms.dw * s, ms.dh * s);
    ctx.strokeStyle = "#888";
    ctx.lineWidth = dpr;
    ctx.setLineDash([5 * dpr, 4 * dpr]);
    ctx.strokeRect(ox, oy, fw * s, fh * s);
    ctx.setLineDash([]);
  }
  const n = tilePlan(ms.dw, ms.dh, settings.printerMargin).tiles.length;
  let text = `Motif ${(ms.dw / 10).toFixed(1)} × ${(ms.dh / 10).toFixed(1)} cm · template on ${n} A4 page${n > 1 ? "s" : ""}`;
  if (!settings.crop && (fw - ms.dw > 2 || fh - ms.dh > 2)) {
    text += ` · the picture leaves ${fw - ms.dw > 2 ? `${((fw - ms.dw) / 10).toFixed(1)} cm of the width` : `${((fh - ms.dh) / 10).toFixed(1)} cm of the height`} empty – switch on cropping to fill the format`;
    info.classList.add("warn");
  }
  info.textContent = text;
}

/** Shows the explanation of the hovered setting next to the sidebar. */
function setupTooltips(): void {
  const tip = $("tooltip");
  const show = (el: HTMLElement) => {
    const t = TIPS[el.dataset.tip!];
    if (!t) return;
    tip.innerHTML = `<b>${t.title}</b><p>${t.text}</p>` + (t.left ? `<div class="dir">
      <span>◀ Left / lower</span><span>${t.left}</span><span>Right / higher ▶</span><span>${t.right}</span></div>` : "");
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const sidebar = document.querySelector(".sidebar")!.getBoundingClientRect();
    const wide = window.innerWidth > 800;
    const left = wide ? sidebar.right + 10 : Math.max(8, r.left);
    const top = wide ? r.top : r.bottom + 6;
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(8, Math.min(top, window.innerHeight - tip.offsetHeight - 8))}px`;
  };
  document.querySelectorAll<HTMLElement>("[data-tip]").forEach((el) => {
    el.addEventListener("mouseenter", () => show(el));
    el.addEventListener("mouseleave", () => (tip.hidden = true));
  });
  document.querySelector(".sidebar")!.addEventListener("scroll", () => (tip.hidden = true));
}

/** Shows the settings of a tab in the controls. */
function applyMode(values: ModeValues): void {
  for (const key of MODE_KEYS) {
    const v = values[key];
    if (typeof v === "boolean") $<HTMLInputElement>(key).checked = v;
    else setSlider(key as Key, v);
  }
  readSettings();
  updateVisibility();
}

/** Controls that only matter for one template type. */
function updateVisibility(): void {
  const coloring = segValue("numbersMode") === "coloring";
  $("colorEdgesRow").hidden = !coloring || !$<HTMLInputElement>("detectOutlines").checked;
  $("maxRegions").closest<HTMLElement>(".slider")!.hidden = !coloring;
}

function setSlider(key: Key, value: number): void {
  $<HTMLInputElement>(key).value = String(value);
  const fmt = SLIDERS.flatMap((g) => g.items).find((i) => i[0] === key)![5];
  $(`${key}-val`).textContent = fmt(value);
}

function segmented(id: string, onChange: (value: string, previous: string) => void): void {
  const seg = $(id);
  seg.querySelectorAll("button").forEach((b) => (b.onclick = () => {
    const prev = seg.querySelector("button.on")?.getAttribute("data-v") ?? "";
    seg.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    onChange(b.dataset.v!, prev);
  }));
}

function clickSeg(id: string, value: string): void {
  ($(id).querySelector(`button[data-v="${value}"]`) as HTMLButtonElement | null)?.click();
}

function segValue(id: string): string {
  return $(id).querySelector("button.on")?.getAttribute("data-v") ?? "";
}

/** Reads all controls into `settings`; returns false if the custom size is invalid. */
function readSettings(): boolean {
  const custom = segValue("sizeMode") === "custom";
  settings.orientation = segValue("orientation") as Settings["orientation"];
  settings.crop = $<HTMLInputElement>("crop").checked;
  settings.numbers = segValue("numbersMode") === "numbers";
  settings.detectOutlines = $<HTMLInputElement>("detectOutlines").checked;
  settings.colorEdges = $<HTMLInputElement>("colorEdges").checked;
  for (const g of SLIDERS) for (const [key] of g.items) settings[key] = parseFloat($<HTMLInputElement>(key).value);
  const wEl = $<HTMLInputElement>("customW"), hEl = $<HTMLInputElement>("customH");
  if (custom) {
    const text = `${wEl.value}x${hEl.value}${segValue("unit")}`;
    try {
      parseSize(text);
      settings.size = text;
      wEl.classList.remove("invalid"); hEl.classList.remove("invalid");
    } catch {
      wEl.classList.add("invalid"); hEl.classList.add("invalid");
      return false;
    }
  } else {
    const f = $<HTMLSelectElement>("format").value;
    if (!f) return false;
    settings.format = f;
    settings.size = "";
  }
  return true;
}

function showSize(valid: boolean): void {
  const el = $("sizeInfo");
  if (!sizeChosen()) { el.textContent = "Choose the final size of your painting first."; return; }
  if (!valid) { el.textContent = "Please enter a valid size (2 cm – 5 m)."; return; }
  if (!image) { el.textContent = ""; return; }
  const ms = motifSizeFor(image.w, image.h, settings);
  const n = tilePlan(ms.dw, ms.dh, settings.printerMargin).tiles.length;
  el.textContent = `Motif ${ms.dw.toFixed(0)} × ${ms.dh.toFixed(0)} mm · template on ${n} A4 page${n > 1 ? "s" : ""}`;
}

function changed(): void {
  const valid = readSettings();
  showSize(valid);
  updateSummary();
  if (setupOpen()) { drawSetupPreview(); return; } // computed when the dialog is closed
  if (!image || !valid || !level) return;
  clearTimeout(timer);
  timer = window.setTimeout(start, 600); // wait briefly in case the slider keeps moving
}

// ------------------------------------------------------------------ loading
function setupDrop(): void {
  const zone = $("dropzone");
  const input = $<HTMLInputElement>("file");
  input.onchange = () => { if (input.files?.[0]) loadFile(input.files[0]); };
  $("example").onclick = loadExample;
  for (const target of [zone, $("stage")]) {
    target.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("drag"); });
    target.addEventListener("dragleave", () => zone.classList.remove("drag"));
    target.addEventListener("drop", (e) => {
      e.preventDefault();
      zone.classList.remove("drag");
      const f = e.dataTransfer?.files?.[0];
      if (f) loadFile(f);
    });
  }
}

async function loadExample(): Promise<void> {
  const blob = await (await fetch("./chibi-example.png")).blob();
  await loadFile(new File([blob], "chibi-example.png", { type: blob.type }));
}

async function loadFile(file: File): Promise<void> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    try {
      // older browsers (Chromium < 118, e.g. older Brave versions) do not know "from-image";
      // their default already follows the EXIF orientation
      bitmap = await createImageBitmap(file);
    } catch {
      setStatus("This file could not be read as an image.");
      return;
    }
  }
  const s = Math.min(1, MAX_INPUT_PX / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * s), h = Math.round(bitmap.height * s);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "white"; // transparency becomes white
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const data = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) { data[3 * i] = px[4 * i] / 255; data[3 * i + 1] = px[4 * i + 1] / 255; data[3 * i + 2] = px[4 * i + 2] / 255; }
  image = { w, h, data };
  imageName = file.name;
  original = c;
  const thumb = $<HTMLImageElement>("thumb");
  thumb.src = c.toDataURL("image/jpeg", 0.7);
  thumb.hidden = false;
  $("dropText").innerHTML = `${escapeHtml(file.name)}<br>${bitmap.width} × ${bitmap.height} px`;
  result = null;
  cache.clear();
  settings.cropCenter = null;
  autoCenter = null;
  views = { [V.original]: c };
  setViews(V.original);
  $("info").textContent = "";
  // every picture needs a conscious choice of painter and final size
  if (testMode && setupComplete()) changed(); else openSetup();
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
}

// ------------------------------------------------------------------ computation
function start(): void {
  if (!image || !level || setupOpen()) return;
  if (!readSettings()) return;
  worker?.terminate(); // an outdated computation is simply stopped
  worker = null;
  const key = cacheKey();
  const cached = cache.get(key);
  if (cached) { done(cached); return; }
  worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  running = true;
  $<HTMLButtonElement>("save").disabled = true;
  busy(0, "Starting …");
  setStatus("");
  worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
    const msg = ev.data;
    if (msg.type === "progress") busy(msg.fraction * 0.9, msg.text);
    else if (msg.type === "done") {
      cache.set(key, msg.result);
      if (cache.size > 6) cache.delete(cache.keys().next().value!);
      done(msg.result);
    }
    else { idle(); setStatus("Error during computation"); console.error(msg.message); alert(msg.message); }
  };
  worker.postMessage({ type: "process", image: { ...image, data: image.data.slice() }, settings: { ...settings }, name: imageName });
}

function done(res: Result): void {
  result = res;
  if (!res.settings.cropCenter) {
    const [x0, y0, x1, y1] = res.cropBox;
    autoCenter = [(x0 + x1) / 2 / original!.width, (y0 + y1) / 2 / original!.height];
  }
  busy(0.93, "Drawing preview");
  setTimeout(() => {
    views = {
      [V.original]: original!,
      [V.focus]: focusCanvas(res),
      [V.template]: renderToCanvas(res, "template", PREVIEW_PX, style()),
      [V.palette]: "palette",
      [V.colored]: renderToCanvas(res, "painted", PREVIEW_PX, style()),
    };
    buildPaletteView(res);
    idle();
    setViews(views[view] ? view : V.colored);
    const n = res.plan.tiles.length;
    $("info").textContent = `${res.paletteRgb.length} colors · ${res.nRegions} regions · ${n} template page${n > 1 ? "s" : ""}`
      + (res.outlinesUsed ? " · outlines reused" : "");
    const outlineNote = !res.outlinesUsed
      ? (res.settings.numbers ? "" : `Simplified for children (at most ${Math.round(res.settings.maxRegions)} regions). `)
      : res.settings.numbers ? "Outlines detected in the picture and reused as template lines. "
        : "Drawn lines detected: the coloring page uses them, every shape between them gets one color. ";
    setStatus(outlineNote + (res.note || `Done in ${res.duration.toFixed(1)} s`));
    $<HTMLButtonElement>("save").disabled = false;
  }, 20);
}

function busy(fraction: number, text: string): void {
  running = true;
  $("overlay").hidden = false;
  $("pct").textContent = `${Math.round(fraction * 100)}%`;
  $("step").textContent = text;
}

function idle(): void {
  running = false;
  $("overlay").hidden = true;
}

function setStatus(text: string): void {
  $("status").textContent = text;
}

// ------------------------------------------------------------------ preview
function setViews(selected: string): void {
  const tabs = $("tabs");
  tabs.innerHTML = "";
  for (const name of Object.keys(views)) {
    const b = document.createElement("button");
    b.textContent = name;
    b.dataset.v = name;
    b.className = name === selected ? "on" : "";
    b.onclick = () => { view = name; setViews(name); };
    tabs.appendChild(b);
  }
  view = selected;
  draw();
}

function draw(): void {
  const canvas = $<HTMLCanvasElement>("view");
  const stage = $("stage");
  const dpr = window.devicePixelRatio || 1;
  canvas.width = stage.clientWidth * dpr;
  canvas.height = stage.clientHeight * dpr;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  $("empty").hidden = !!image;
  const v = views[view];
  $("paletteView").hidden = v !== "palette";
  canvas.hidden = v === "palette";
  if (!v || v === "palette") return;
  const pad = 16 * dpr;
  const s = Math.min((canvas.width - 2 * pad) / v.width, (canvas.height - 2 * pad) / v.height);
  const w = v.width * s, h = v.height * s;
  ctx.imageSmoothingQuality = "high";
  if (view === V.template) { ctx.shadowColor = "rgba(0,0,0,0.15)"; ctx.shadowBlur = 12 * dpr; }
  const ox = (canvas.width - w) / 2, oy = (canvas.height - h) / 2;
  ctx.drawImage(v, ox, oy, w, h);
  ctx.shadowBlur = 0;
  viewMap = { ox, oy, s };
  if (view === V.original) drawCropFrame(ctx, dpr);
}

/** Crop frame on the original picture (image pixels), or null if not cropping. */
function cropFrame(): [number, number, number, number] | null {
  if (!image || !settings.crop) return null;
  let fw: number, fh: number;
  try { ({ fw, fh } = finalFormat(settings, image.w, image.h)); } catch { return null; }
  const [cw, ch] = cropSize(image.w, image.h, fw / fh);
  if (cw === image.w && ch === image.h) return null;
  const c = settings.cropCenter ?? autoCenter ?? [0.5, 0.5];
  return boxAround(image.w, image.h, cw, ch, c[0] * image.w, c[1] * image.h);
}

function drawCropFrame(ctx: CanvasRenderingContext2D, dpr: number): void {
  const box = cropFrame();
  if (!box) return;
  const { ox, oy, s } = viewMap;
  const [x0, y0, x1, y1] = box.map((v) => v * s);
  const W = image!.w * s, H = image!.h * s;
  ctx.fillStyle = "rgba(20, 20, 20, 0.5)";
  ctx.beginPath();
  ctx.rect(ox, oy, W, H);
  ctx.rect(ox + x0, oy + y0, x1 - x0, y1 - y0);
  ctx.fill("evenodd");
  ctx.strokeStyle = "white";
  ctx.lineWidth = 2 * dpr;
  ctx.strokeRect(ox + x0, oy + y0, x1 - x0, y1 - y0);
  // corner marks
  const m = 14 * dpr;
  ctx.lineWidth = 4 * dpr;
  for (const [cx, cy, dx, dy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
    ctx.beginPath();
    ctx.moveTo(ox + cx + dx * m, oy + cy); ctx.lineTo(ox + cx, oy + cy); ctx.lineTo(ox + cx, oy + cy + dy * m);
    ctx.stroke();
  }
  const label = settings.cropCenter ? "Drag the frame to move the crop · double-click: automatic" : "Automatic crop around the focus · drag the frame to move it";
  ctx.font = `${13 * dpr}px "Segoe UI", system-ui, sans-serif`;
  const tw = ctx.measureText(label).width + 20 * dpr;
  ctx.fillStyle = "rgba(0, 0, 0, 0.65)";
  ctx.fillRect((ctx.canvas.width - tw) / 2, oy + H - 34 * dpr, tw, 26 * dpr);
  ctx.fillStyle = "white";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, ctx.canvas.width / 2, oy + H - 21 * dpr);
}

/** Drag the crop frame in the Original view; double-click resets it to automatic. */
function setupCropDrag(): void {
  const canvas = $<HTMLCanvasElement>("view");
  const toImage = (e: PointerEvent | MouseEvent): [number, number] => {
    const dpr = window.devicePixelRatio || 1;
    return [(e.offsetX * dpr - viewMap.ox) / viewMap.s, (e.offsetY * dpr - viewMap.oy) / viewMap.s];
  };
  const inside = (p: [number, number]) => {
    const b = view === V.original ? cropFrame() : null;
    return !!b && p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3] ? b : null;
  };
  canvas.addEventListener("pointerdown", (e) => {
    const p = toImage(e), b = inside(p);
    if (!b) return;
    drag = { sx: p[0], sy: p[1], cx: (b[0] + b[2]) / 2, cy: (b[1] + b[3]) / 2 };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = toImage(e);
    if (!drag) { canvas.style.cursor = inside(p) ? "move" : "default"; return; }
    const b = cropFrame()!;
    const cw = b[2] - b[0], ch = b[3] - b[1];
    const box = boxAround(image!.w, image!.h, cw, ch, drag.cx + p[0] - drag.sx, drag.cy + p[1] - drag.sy);
    settings.cropCenter = [(box[0] + box[2]) / 2 / image!.w, (box[1] + box[3]) / 2 / image!.h];
    draw();
  });
  canvas.addEventListener("pointerup", () => {
    if (!drag) return;
    drag = null;
    changed();
  });
  canvas.addEventListener("dblclick", (e) => {
    if (!inside(toImage(e)) || !settings.cropCenter) return;
    settings.cropCenter = null;
    draw();
    changed();
  });
}

/** Redraws the template preview after a drawing-only change (line width). */
function refreshTemplate(): void {
  if (!result || result.settings.numbers !== settings.numbers) return;
  views[V.template] = renderToCanvas(result, "template", PREVIEW_PX, style());
  if (!settings.numbers) views[V.colored] = renderToCanvas(result, "painted", PREVIEW_PX, style());
  if (view === V.template || view === V.colored) draw();
}

function buildPaletteView(res: Result): void {
  const pct = (v: number) => Math.round(v * 100);
  const hex = (c: [number, number, number]) => `rgb(${c.map((v) => Math.round(v * 255)).join(",")})`;
  const head = BASE_PAINTS.map((p, j) => {
    const unit = BASE_PAINTS.map((_, i) => (i === j ? 1 : 0));
    const lab = kmMix(unit);
    return `<th><span class="dot" style="background:${hex(labToRgb(lab[0], lab[1], lab[2]))}"></span>${p.name.replace(" ", "<br>")}</th>`;
  }).join("");
  const rows = res.recipes.map((rec, i) => {
    const c = res.paletteRgb[i];
    const light = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] > 0.5;
    const cells = recipeDisplay(rec.parts).map((e, j) => {
      const sign = !e || e === "+" ? "" : rec.direction[j] === 1 ? "+" : rec.direction[j] === -1 ? "−" : "";
      return `<td>${e}${sign}</td>`;
    }).join("");
    const cmyk = rgbToCmyk(c), dev = printDeviation(c);
    const title = `Printed in CMYK as C ${pct(cmyk[0])} · M ${pct(cmyk[1])} · Y ${pct(cmyk[2])} · K ${pct(cmyk[3])} %`
      + (dev > 6 ? " – outside the printable range, the printed swatch is duller than on screen" : "");
    return `<tr><td><div class="swatch" style="background:${hex(c)};color:${light ? "#000" : "#fff"}">${i + 1}</div></td>
      <td><div class="mix" style="background:${hex(rec.rgb)}"></div></td>
      <td title="${title}"><div class="mix" style="background:${hex(cmykToRgbProof(cmyk))}">${dev > 6 ? "!" : ""}</div></td>${cells}</tr>`;
  }).join("");
  $("paletteView").innerHTML = `<table><thead><tr><th>No.</th><th>Mix</th><th>Print</th>${head}</tr></thead><tbody>${rows}</tbody>
    <caption>Liquitex Basics acrylics · numbers = parts by volume · + = a trace · 4+ / 4− = a little more / less than 4 parts ·
    Mix = simulated result of the recipe (guide values – test-mix a small amount first) ·
    Print = expected look of the swatch in the CMYK PDF on a standard press (! = outside the printable range)</caption></table>`;
}

// ------------------------------------------------------------------ PDF
async function savePdf(): Promise<void> {
  if (!result || running) return;
  const res = result;
  const kind = settings.numbers ? `${res.paletteRgb.length}colors` : "coloring-page";
  const name = `${imageName.replace(/\.[^.]+$/, "")}_${fileLabel(res.motif.format)}_${kind}.pdf`;
  // Chrome/Edge: let the user choose folder and file name; other browsers: normal download
  type SavePicker = (o: object) => Promise<FileSystemFileHandle>;
  const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  let handle: FileSystemFileHandle | null = null;
  if (picker) {
    try {
      handle = await picker({ suggestedName: name, types: [{ description: "PDF", accept: { "application/pdf": [".pdf"] } }] });
    } catch {
      return; // cancelled
    }
  }
  $<HTMLButtonElement>("save").disabled = true;
  busy(0.5, "Writing PDF …");
  await new Promise((r) => setTimeout(r, 30));
  try {
    const { buildPdf } = await import("./pdf");
    const doc = buildPdf(res, style(), handle ? handle.name : name);
    if (handle) {
      const writable = await (handle as unknown as { createWritable: () => Promise<FileSystemWritableFileStream> }).createWritable();
      await writable.write(doc.output("blob"));
      await writable.close();
      setStatus(`PDF saved: ${handle.name}`);
    } else {
      doc.save(name);
      setStatus(`PDF downloaded: ${name}`);
    }
  } catch (e) {
    console.error(e);
    setStatus("The PDF could not be written.");
  } finally {
    idle();
    $<HTMLButtonElement>("save").disabled = false;
  }
}

// ------------------------------------------------------------------ start
setupControls();
updateVisibility();
setupTooltips();
setupDrop();
setupCropDrag();
new ResizeObserver(draw).observe($("stage"));
setViews(V.original);
const params = new URLSearchParams(location.search);
if (testMode) {
  // automated tests skip the setup dialog: intermediate level, A4 (or ?level=…&format=…)
  clickSeg("level", params.get("level") ?? "intermediate");
  $<HTMLSelectElement>("format").value = params.get("format") ?? "A4";
}
updateSummary();
if (params.has("example")) loadExample();
if (testMode) {
  // hooks for automated browser tests
  Object.assign(window, {
    tintwiseTest: {
      ready: () => !!result && !running,
      show: (name: string) => setViews(name),
      level: (v: Level) => clickSeg("level", v),
      mode: (v: Mode) => clickSeg("numbersMode", v),
      png: (name: string) => (views[name] as HTMLCanvasElement).toDataURL("image/png").split(",")[1],
      pdfBase64: async () => {
        const { buildPdf } = await import("./pdf");
        return buildPdf(result!, style(), "test.pdf").output("datauristring").split(",")[1];
      },
      summary: () => result && { colors: result.paletteRgb.length, regions: result.nRegions, numbers: result.numbers.length, leaders: result.nLeaders, objects: result.nObjects, pages: result.plan.tiles.length, duration: result.duration },
      focusAt: (x: number, y: number) => result!.saliency[y * result!.W + x],
      objectsPng: () => {
        // objects in random colors, for checking the object detection
        const r = result!;
        if (!r.objects) return "";
        const c = document.createElement("canvas");
        c.width = r.W; c.height = r.H;
        const ctx = c.getContext("2d")!;
        const img = ctx.createImageData(r.W, r.H);
        const hash = (v: number, s: number) => ((Math.imul(v + 1, 2654435761) >>> s) & 255);
        for (let p = 0; p < r.objects.length; p++) {
          const o = r.objects[p];
          img.data[4 * p] = 60 + (hash(o, 3) % 180); img.data[4 * p + 1] = 60 + (hash(o, 11) % 180); img.data[4 * p + 2] = 60 + (hash(o, 19) % 180);
          img.data[4 * p + 3] = 255;
        }
        ctx.putImageData(img, 0, 0);
        return c.toDataURL("image/png").split(",")[1];
      },
    },
  });
}
