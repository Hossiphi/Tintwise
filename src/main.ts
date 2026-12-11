// User interface: load a picture, adjust the settings, live preview, export the PDF.

import "./style.css";
import { DEFAULT_SETTINGS, type Result, type RGBImage, type Settings, type WorkerResponse } from "./pipeline/types";
import { DIN_FORMATS, fileLabel, motifSizeFor, parseSize, tilePlan } from "./pipeline/layout";
import { BASE_PAINTS, kmMix, recipeDisplay } from "./pipeline/mixing";
import { labToRgb } from "./pipeline/color";
import { focusCanvas, originalWithCrop, renderToCanvas } from "./render";

type Key = "colors" | "minColorDistance" | "focus" | "detailContrast" | "minArea" | "minWidth" | "printerMargin";
const SLIDERS: { title: string; items: [Key, string, number, number, number, (v: number) => string][] }[] = [
  { title: "Colors", items: [
    ["colors", "Number of colors", 2, 50, 1, (v) => v.toFixed(0)],
    ["minColorDistance", "Minimum color distance", 1, 15, 0.5, (v) => `${v.toFixed(1)} ΔE`],
    ["focus", "Focus weighting", 0, 3, 0.1, (v) => v.toFixed(1)],
  ] },
  { title: "Details", items: [
    ["detailContrast", "Detail contrast", 5, 40, 1, (v) => `${v.toFixed(0)} ΔE`],
    ["minArea", "Minimum area", 1, 30, 0.5, (v) => `${v.toFixed(1)} mm²`],
    ["minWidth", "Minimum width", 0.5, 5, 0.1, (v) => `${v.toFixed(1)} mm`],
  ] },
  { title: "Printing", items: [
    ["printerMargin", "Printer margin", 0, 15, 0.5, (v) => `${v.toFixed(1)} mm`],
  ] },
];

/** Explanations shown on mouse-over (same wording as in the README). */
const TIPS: Record<string, { title: string; text: string; left?: string; right?: string }> = {
  size: {
    title: "Final size",
    text: "The size of the finished painting. Choose a DIN format, or <i>Custom size</i> to enter width × height in cm or inches – canvases often come in non-DIN sizes such as 40 × 50 cm or 16 × 20 in. Larger sizes give more and finer regions. Printing is always on A4; larger motifs are split across several pages.",
  },
  orientation: {
    title: "Orientation",
    text: "<i>Auto</i> follows the picture (a custom size is used exactly as entered). <i>Portrait</i> and <i>Landscape</i> turn the final format accordingly.",
  },
  crop: {
    title: "Crop to fill the format",
    text: "<b>On:</b> the picture is cropped around its focus so that it fills the format exactly, like a canvas. <b>Off:</b> the whole picture is kept and fitted into the format – the motif gets smaller when the aspect ratios differ.",
  },
  colors: {
    title: "Number of colors",
    text: "How many paint colors the template uses. It is capped at the number of distinguishable colors in the picture.",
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
    text: "How much the subject of the picture (see the <i>Focus</i> view) is preferred when colors are chosen.",
    left: "0 = every part of the picture is treated the same",
    right: "more shades for the subject, the background is simplified a little more",
  },
  detailContrast: {
    title: "Detail contrast",
    text: "Small, high-contrast details such as eye highlights, eyelashes, the nose or the mouth are kept even when they are smaller than the minimum size – down to a tenth of the minimum area.",
    left: "more details are kept, even faint ones – more tiny regions",
    right: "only very strong details are kept – a cleaner template",
  },
  minArea: {
    title: "Minimum area",
    text: "The smallest regular region in mm². Smaller regions are merged into their neighbors. It mainly affects the background, because high-contrast details are protected. Below about 5 mm² it changes little, because smoothing already removes the tiniest regions.",
    left: "smaller regions are allowed – more detail, more tiny regions to paint",
    right: "small regions are merged – fewer, larger regions that are easier to paint",
  },
  minWidth: {
    title: "Minimum width",
    text: "The narrowest regular region in mm. Narrower strips are merged into their neighbors (high-contrast details excepted).",
    left: "thin strips are allowed – finer lines, but harder to paint",
    right: "only wide regions – comfortable for thicker brushes",
  },
  printerMargin: {
    title: "Printer margin",
    text: "The border your printer cannot print on. It is left blank on every page, and the template parts are centered on the sheet.",
    left: "less blank border – more of each sheet is used",
    right: "more blank border – choose this if your printer cuts off the edges",
  },
};
const PREVIEW_PX = 1800;
const MAX_INPUT_PX = 4000;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const settings: Settings = { ...DEFAULT_SETTINGS };
let image: RGBImage | null = null;
let imageName = "";
let original: HTMLCanvasElement | null = null;
let result: Result | null = null;
let views: Record<string, HTMLCanvasElement | "palette"> = {};
let view = "Original";
let worker: Worker | null = null;
let timer = 0;
let running = false;

// ------------------------------------------------------------------ controls
function setupControls(): void {
  const select = $<HTMLSelectElement>("format");
  for (const f of Object.keys(DIN_FORMATS)) select.add(new Option(f, f));
  select.value = settings.format;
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
  $<HTMLInputElement>("crop").onchange = changed;
  segmented("theme", (v) => {
    if (v === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = v;
    localStorage.setItem("tintwise-theme", v);
  });
  const theme = localStorage.getItem("tintwise-theme");
  if (theme) clickSeg("theme", theme);

  const host = $("sliders");
  for (const group of SLIDERS) {
    const sec = document.createElement("section");
    sec.innerHTML = `<h2>${group.title}</h2>`;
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
      input.oninput = () => { val.textContent = fmt(parseFloat(input.value)); changed(); };
    }
    host.appendChild(sec);
  }
  $("reset").onclick = () => {
    Object.assign(settings, DEFAULT_SETTINGS);
    select.value = settings.format;
    clickSeg("sizeMode", "din");
    clickSeg("orientation", "auto");
    $<HTMLInputElement>("crop").checked = true;
    for (const g of SLIDERS) for (const [key, , , , , fmt] of g.items) {
      $<HTMLInputElement>(key).value = String(settings[key]);
      $(`${key}-val`).textContent = fmt(settings[key]);
    }
    changed();
  };
  $("save").onclick = savePdf;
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
    settings.format = $<HTMLSelectElement>("format").value;
    settings.size = "";
  }
  return true;
}

function showSize(valid: boolean): void {
  const el = $("sizeInfo");
  if (!valid) { el.textContent = "Please enter a valid size (2 cm – 5 m)."; return; }
  if (!image) { el.textContent = ""; return; }
  const ms = motifSizeFor(image.w, image.h, settings);
  const n = tilePlan(ms.dw, ms.dh, settings.printerMargin).tiles.length;
  el.textContent = `Motif ${ms.dw.toFixed(0)} × ${ms.dh.toFixed(0)} mm · template on ${n} A4 page${n > 1 ? "s" : ""}`;
}

function changed(): void {
  const valid = readSettings();
  showSize(valid);
  if (!image || !valid) return;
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
    setStatus("This file could not be read as an image.");
    return;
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
  views = { Original: c };
  setViews("Original");
  readSettings();
  showSize(true);
  start();
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
}

// ------------------------------------------------------------------ computation
function start(): void {
  if (!image) return;
  if (!readSettings()) return;
  worker?.terminate(); // an outdated computation is simply stopped
  worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  running = true;
  $<HTMLButtonElement>("save").disabled = true;
  busy(0, "Starting …");
  setStatus("");
  worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
    const msg = ev.data;
    if (msg.type === "progress") busy(msg.fraction * 0.9, msg.text);
    else if (msg.type === "done") done(msg.result);
    else { idle(); setStatus("Error during computation"); console.error(msg.message); alert(msg.message); }
  };
  worker.postMessage({ type: "process", image: { ...image, data: image.data.slice() }, settings: { ...settings }, name: imageName });
}

function done(res: Result): void {
  result = res;
  busy(0.93, "Drawing preview");
  setTimeout(() => {
    views = {
      Original: originalWithCrop(original!, res.cropBox),
      Focus: focusCanvas(res),
      Template: renderToCanvas(res, "template", PREVIEW_PX),
      Palette: "palette",
      Example: renderToCanvas(res, "painted", PREVIEW_PX),
    };
    buildPaletteView(res);
    idle();
    setViews(views[view] ? view : "Example");
    const n = res.plan.tiles.length;
    $("info").textContent = `${res.paletteRgb.length} colors · ${res.nRegions} regions · ${n} template page${n > 1 ? "s" : ""}`;
    setStatus(res.note || `Done in ${res.duration.toFixed(1)} s`);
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
  if (view === "Template") { ctx.shadowColor = "rgba(0,0,0,0.15)"; ctx.shadowBlur = 12 * dpr; }
  ctx.drawImage(v, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
}

function buildPaletteView(res: Result): void {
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
    return `<tr><td><div class="swatch" style="background:${hex(c)};color:${light ? "#000" : "#fff"}">${i + 1}</div></td>
      <td><div class="mix" style="background:${hex(rec.rgb)}"></div></td>${cells}</tr>`;
  }).join("");
  $("paletteView").innerHTML = `<table><thead><tr><th>No.</th><th>Mix</th>${head}</tr></thead><tbody>${rows}</tbody>
    <caption>Liquitex Basics acrylics · numbers = parts by volume · + = a trace · 4+ / 4− = a little more / less than 4 parts ·
    Mix = simulated result of the recipe (guide values – test-mix a small amount first)</caption></table>`;
}

// ------------------------------------------------------------------ PDF
async function savePdf(): Promise<void> {
  if (!result || running) return;
  const res = result;
  const name = `${imageName.replace(/\.[^.]+$/, "")}_${fileLabel(res.motif.format)}_${res.paletteRgb.length}colors.pdf`;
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
    const doc = buildPdf(res);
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
setupTooltips();
setupDrop();
new ResizeObserver(draw).observe($("stage"));
setViews("Original");
const params = new URLSearchParams(location.search);
if (params.has("example")) loadExample();
if (params.has("test")) {
  // hooks for automated browser tests
  Object.assign(window, {
    tintwiseTest: {
      ready: () => !!result && !running,
      show: (name: string) => setViews(name),
      pdfBase64: async () => {
        const { buildPdf } = await import("./pdf");
        return buildPdf(result!).output("datauristring").split(",")[1];
      },
      summary: () => result && { colors: result.paletteRgb.length, regions: result.nRegions, pages: result.plan.tiles.length, duration: result.duration },
    },
  });
}
