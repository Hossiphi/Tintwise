<p align="center"><img src="assets/icon.png" width="128" alt="Tintwise icon"></p>

<h1 align="center">Tintwise</h1>

<p align="center"><b><a href="https://hossiphi.github.io/Tintwise/">▶ Open Tintwise in your browser</a></b></p>

**Turn any picture into a printable paint-by-numbers template or coloring page, with mixing recipes for seven acrylic paints.**

Tintwise reduces an image to a small set of paintable colors, draws smooth numbered outlines,
and creates a print-ready CMYK PDF. The PDF contains the template at actual size, a color palette
with mixing recipes, and a painted example picture. It runs completely in your browser: your
picture is processed locally and never uploaded.

<img src="docs/screenshot_gui.png" width="800">

## Example

`input/chibi-example.png` with level *Expert* and motif A4 (20 colors). Click **Try the example
picture** in the app and choose these in the setup dialog to reproduce it.

| Original | Template | Example picture | Palette |
|:---:|:---:|:---:|:---:|
| <img src="docs/example_original.jpg" width="200"> | <img src="docs/example_template.png" width="200"> | <img src="docs/example_painted.png" width="200"> | <img src="docs/example_palette.png" width="200"> |

The blurred bokeh background becomes a few calm regions. The sharp face keeps its details:
eye highlights, blush strokes, nose, mouth and the dark outlines. Because an A4 motif does not
fit into the printable area of an A4 sheet, the template is printed on two pages with a glue strip.

## Features

- **Made for the person who paints it.** Choose *Beginner*, *Intermediate* or *Expert*, and all
  settings are set accordingly: the higher the level, the more colors, the smaller and finer the
  regions and the thinner the lines. You can still fine-tune everything with sliders.
- **Asks for what matters.** For every new picture, a short setup asks who will paint it and how
  large the finished painting will be, with a preview of how the picture fits the format. The
  *Your project* card keeps both choices in sight.
- **Any motif size, always printed on A4.** Choose the final size of the painting as a DIN
  format (A0–A6, B0–B6) or as a custom size in cm or inches, since canvases often come in non-DIN
  sizes such as 40 × 50 cm or 16 × 20 in. Portrait and landscape are both supported. By default
  the picture is cropped to fill the format exactly, like a canvas, centered on the detected
  image focus. You can also keep the whole picture instead. If the motif is larger than a sheet
  of A4, the template is split across several pages with overlapping glue strips. Every part is
  centered on its sheet, so printers with larger margins cut evenly on all sides.
- **Paint by numbers or coloring page.** Two tabs, each with its own settings. The *Coloring page*
  tab makes a page for children: no numbers, bold black lines and few, large, closed shapes.
- **Reuses drawn outlines.** Comics, cartoons and line art keep their own lines: they are
  detected and used as template lines instead of becoming narrow regions. On a coloring page the
  lines come first: small gaps in them are closed and every shape between them gets one color.
- **Choose the crop yourself.** Drag the crop frame over the original picture; by default it is
  placed around the detected image focus.
- **Smart color reduction.** Nuances that are hard to tell apart are merged first. Tintwise
  detects the image focus and keeps more nuances there without oversimplifying the background.
  If the image only has *X* distinguishable colors, at most *X* are used.
- **Detail preservation.** Small, high-contrast details such as a mouth, a nostril or an eye
  line survive the smoothing. Same-colored areas that are separate in the original stay separate.
- **Smooth vector outlines** with numbers placed in the widest part of each region. Regions too
  small for a number get a thin leader line.
- **Mixing recipes** for every palette color from seven Liquitex Basics acrylics (see below).
  A spectral pigment-mixing model computes them.
- **Print-ready CMYK PDF.** All colors are separated for a standard printing press, so the printed
  palette matches the screen as closely as the inks allow. Every page shows the file name and the
  page number.
- **Live preview** that updates after every change, explanations on mouse-over, drag & drop,
  light and dark mode.

## The paints

Every recipe uses only these seven **Liquitex Basics** acrylics:

| Paint | Role |
|---|---|
| Titanium White | lightens and makes pastel tones |
| Primary Yellow | primary yellow |
| Pyrrole Red | warm, bright red (oranges, warm reds) |
| Quinacridone Magenta | primary magenta (cool red, pinks and violets) |
| Phthalocyanine Blue | primary cyan-blue (greens, turquoise) |
| Ultramarine Blue | warm, violet-leaning blue (violets, deep blues) |
| Mars Black | darkens and makes shades |

**With these seven paints you can mix practically any other color.** Yellow, magenta and cyan
form a full set of subtractive primaries. Pyrrole Red and Ultramarine Blue widen the range for
bright reds, oranges and violets. Titanium White and Mars Black control lightness. A few extremely
saturated colors can only be approximated. To show how close a recipe gets, the palette puts the
simulated mix next to each target color.

### Reading the palette table

| Entry | Meaning |
|---|---|
| `12` | 12 parts by volume (e.g. drops or spatula tips) |
| `+` | just a trace, less than 1 part. Common for very light tones: start with the white, then add trace colors with the tip of the brush until the tone matches. |
| `4+` / `4-` | the recipe is not exact: take a little more / less than 4 parts |

The recipes come from a simulation and are guide values, so test-mix a small amount before painting.

## Usage

1. Open **https://hossiphi.github.io/Tintwise/**.
2. Drop a picture onto the page or click the drop area to choose one, or click
   **Try the example picture**.
3. The setup dialog opens. Choose who will paint the picture (*Beginner*, *Intermediate* or
   *Expert*) and the final size – a DIN format or *Custom size* in cm or inches – with orientation
   and crop, then click **Create template**. You can change both later with **Change painter &
   size …** in the *Your project* card.
4. Choose the *Paint by numbers* or *Coloring page* tab at the top of the sidebar, then adjust the
   sliders if you like; the less frequently needed ones are under *More settings*. In the *Original Image* view you can drag the crop frame to choose the part of the picture
   (double-click it for the automatic crop again). Hover over a setting to see what it does. The preview recomputes after
   every change, which takes a few seconds. Switch between *Original Image* (crop area marked),
   *Focus Map*, *Template*, *Color Palette* and *Colored Template* at the top.
5. Click **Save PDF …**. In Chrome and Edge you choose folder and file name, other browsers
   download the file.
6. Print at **100 % / actual size**, not "fit to page", so the motif keeps its exact size.

## Options explained

In the app, hover over a setting (or its ⓘ) to see the same explanation, including what happens
when you move a slider to the left or to the right. All examples below use the example picture
with level *Expert* and motif A4 (20 colors) and change one setting at a time.

**Who will paint it (artist level).** Sets the defaults of all sliders, in both tabs. **Reset sliders
to the level defaults** goes back to them; the *Your project* card shows "adjusted" once you have
changed a slider.

| | Beginner | Intermediate | Expert |
|---|:---:|:---:|:---:|
| *Paint by numbers:* colors | 10 | 12 | 20 |
| minimum color distance | 10 ΔE | 8 ΔE | 5 ΔE |
| minimum width | 4 mm | 3 mm | 1.6 mm |
| line width / smoothing | 0.25 mm / 0.5 | 0.2 mm / 0.5 | 0.12 mm / 0.5 |
| detail contrast | 25 ΔE | 20 ΔE | 12 ΔE |
| *Coloring page:* maximum regions | 25 | 40 | 80 |
| minimum width | 4.5 mm | 3.5 mm | 2.5 mm |
| line width / smoothing | 2 mm / 3.5 | 1.6 mm / 3 | 1.2 mm / 2.5 |
| keep strong color edges (detail contrast) | off (35 ΔE) | off (30 ΔE) | on (25 ΔE) |

For the example picture (A4), paint by numbers gives 122, 147 and 239 regions; the coloring page
22, 22 and 48 shapes (it reuses the outlines drawn in the picture, so beginner and intermediate
differ only in line width there). Facial details – eyes with their highlights, nose, mouth – are kept at every
level.

**Shapes of the original (paint by numbers).** The picture is first divided into areas of one color
(finely in the focus, coarsely in the background). Areas in the focus that are large enough to
paint and stand out clearly from a neighbor – the white of an eye, an iris, teeth, a drawn outline
– must come out in the template with a similar shape: each such area needs a palette color of its
own (if the palette has none close enough, or would give it the color of a neighbor, the palette
is merged to fewer colors and its color is added), and if the template does not cover it, covers
much more than it or breaks it into pieces, its original shape is put back. So the eyes stay
round and outlines stay closed lines even at the beginner level; such outlines may be narrower
than the *Minimum width*.

**Paint by numbers / Coloring page.** Two tabs, each keeps its own settings. *Paint by numbers*
gives a classic template with numbered regions and light gray lines that disappear under the
paint. *Coloring page* gives a page for children that looks like a page from a coloring book: no
numbers, heavy black lines (1.2 mm) and smoother borders. Its colors are as fine as the picture
allows (up to 50 colors, minimum color distance 1): on a coloring page the number of colors does not
make the page more complicated – the lines decide that. The *Colored Template* shows
the colored page with its black lines. The coloring page defaults were tuned on several cartoon
pictures so that facial details – eyes with their highlights, nose, mouth, tongue, cheeks, a
winking eye – are always kept.

- With drawn outlines (*Reuse drawn outlines* on and lines found in the picture), the lines come
  first. Starting from the detected lines, everything connected to them in the color of the lines
  is collected – complete strokes, but also dark areas such as pupils, a nose or a helmet visor.
  This "ink" is printed in black in its original shape, so black things stay black areas, and
  light spots inside it (eye highlights, the segments of a lime slice) stay open. Small gaps of up
  to about 3 mm in the lines are closed, so every shape is really closed, and each shape between
  the lines gets the color that covers most of it; shading without a line of its own disappears.
  All borders are drawn at least as thick as the chosen *Line width*. Shapes down to 4 mm² are
  kept; shapes narrower than about 2 mm (too narrow to color between thick lines) are merged into
  their neighbor, and hairline gaps between two lines are inked, so they become one thick line.
  Small breaks, pinholes and crumbs in the ink are cleaned up and its edges smoothed. Whether a picture
  has drawn lines is decided independently of the chosen format, and the colors of such a page
  are computed finely, so small details such as a heart keep their color even on small formats.
- Without drawn outlines (photos, flat illustrations, or the switch off), the regions are
  merged until there are at most *Maximum regions* of them. The weakest borders go first: regions
  too small or too narrow to color, then shading and similar tones (differences in lightness count
  less than differences in hue), while strong edges between objects stay. Small details that stand
  out from everything around them – eyes, a nose, a mouth – are kept. Each region gets the palette
  color closest to its average color, and the borders are smoothed into calm curves. Details do not
  count against *Maximum regions*; *Detail contrast* and *Minimum width* decide what counts as a
  detail and what is too narrow to color. Single thin dark strokes in the picture – a closed eye,
  a mouth – are too thin to be regions; with *Reuse drawn outlines* on they are printed as black
  lines, like in a line drawing.

**Reuse drawn outlines.** If the picture already has drawn outlines (comics, cartoons, line art),
Tintwise detects them and uses them as the template lines. For paint by numbers, the regions are
computed as usual and the line areas are then given to the neighboring regions: they meet in the middle of each
line instead of every line becoming a narrow region with a number of its own, and strokes inside a
region (strands of hair, folds) are kept as lines that run up to the region borders, so every
shape is closed (enclosed shapes of the same color get their own number). All lines are drawn
with the chosen *Line width*; in the *Colored Template* the drawn lines appear in black. Default:
off for templates with numbers, on for coloring pages. Photos and flat
illustrations without outlines are left unchanged. Switch it off if thin dark details are wrongly
treated as lines. Coloring pages use the lines directly (see above).

**Keep strong color edges** (coloring page with drawn outlines only) – larger areas of a clearly
different color inside a shape, such as a strong shadow or a pattern without a line of its own,
keep their own line – for example rosy cheeks, a colored patch in the fur or a heart. How different
the color must be is set by *Detail contrast* (default 25 ΔE on coloring pages, so soft shading
does not get lines). On by default; off: every shape between the drawn lines has one color – the
simplest page.

**Maximum regions** (coloring page without drawn outlines only) – the template is simplified
until it has at most this many regions; the weakest borders are removed first (see above).
◀ fewer, larger regions, good for small children · ▶ more regions and details.

**Line width** (mm) – the width of the outlines in the PDF and the preview; changes are shown
immediately, without recomputing.
◀ thinner lines disappear under the paint, fine details stay visible ·
▶ thicker lines give a bolder look, good for coloring pages and children.

**Line smoothing** (0–4, default 0.5) – how strongly the borders between regions are smoothed;
at 0 they follow the picture as closely as possible. High-contrast details are protected either way.
◀ outlines follow the picture closely, with more corners and small bumps ·
▶ rounder, calmer outlines; small wiggles and tiny regions disappear.

**Final size** (setup dialog). The size of the finished painting: a DIN format, or *Custom size* to enter
width × height in cm or inches – canvases often come in non-DIN sizes such as 40 × 50 cm or
16 × 20 in. Larger sizes give more and finer regions. Printing is always on A4; larger motifs are
split across several pages.

**Orientation** (setup dialog). *Auto* follows the picture (a custom size is used exactly as entered).
*Portrait* and *Landscape* turn the final format accordingly.

**Crop to fill the format** (setup dialog, off by default). On: the picture is cropped so that it fills the format exactly, like a
canvas – automatically around the image focus, or wherever you drag the frame in the *Original Image*
view (double-click the frame for the automatic crop again). Off: the whole picture is kept and fitted into the format – the
motif gets smaller when the aspect ratios differ. The preview in the setup dialog shows the format as a sheet with the picture
in it, and warns when part of the format would stay empty.

<img src="docs/options/crop.png" width="760">

**Number of colors** – how many paint colors the template uses. It is capped at the number of
distinguishable colors in the picture. Note that painted and digital pictures contain many very
similar nuances (soft gradients, blended edges): at a minimum color distance of 1 even a picture
that looks like 15 flat colors offers 40–50 distinguishable ones.
◀ fewer colors give a simpler template with fewer, larger regions ·
▶ more colors give more shades and details, but more regions.

<img src="docs/options/colors.png" width="760">

**Minimum color distance** – how different two colors must be to stay separate (ΔE2000: about 2
is barely visible, 10 is clearly different). It decides how many colors the picture offers at
most. All three examples ask for 50 colors.
◀ subtle nuances stay separate, so more and very similar colors are possible ·
▶ similar tones are merged into fewer, clearly different colors.

<img src="docs/options/min_color_distance.png" width="760">

**Focus weighting** – how much the subject of the picture (see the *Focus Map*) is preferred
when colors are chosen. The examples use 8 colors, where the difference is easiest to see in the
background.
◀ 0 treats every part of the picture the same ·
▶ more shades for the subject, the background is simplified a little more.

<img src="docs/options/focus.png" width="760">

**Detail contrast** – small, high-contrast details such as eye highlights, eyelashes, the nose
or the mouth are kept even when they are narrower or smaller than the minimum width allows. On a
coloring page with drawn outlines it also decides which color edges keep a line
of their own (see *Keep strong color edges*).
◀ more details are kept, even faint ones, which means more tiny regions ·
▶ only very strong details are kept, which gives a cleaner template.

<img src="docs/options/detail_contrast.png" width="760">

**Minimum width** (mm) – how wide every part of a region must be, roughly the width of the brush
or pencil that will be used. This is what makes a template easy or hard to paint, so there is no
separate setting for the area: a region must be wide enough for the brush *everywhere* – thin
strips, thin arms and narrow necks of otherwise large regions are given to the neighboring
regions, and regions too small for a brush stroke (less than about the square of the width)
disappear. High-contrast details are excepted.
◀ finer brushes: thin strips and small regions are allowed, more detail ·
▶ thicker brushes: only wide regions, easier to paint.

<img src="docs/options/min_width.png" width="760">

**Printer margin** – the border your printer cannot print on. It is left blank on every page,
and the template parts are centered on the sheet.
◀ less blank border, so more of each sheet is used ·
▶ more blank border – choose this if your printer cuts off the edges.

## The PDF

All colors are in **CMYK**, ready for a print shop: the colors are separated for ISO Coated v2
(FOGRA39), the usual standard for coated paper in Europe, with relative colorimetric intent and
black point compensation, so the palette prints as close to the screen colors as the inks allow.
Very bright screen colors (pure green, blue or cyan) are outside what a printer can reproduce and
print duller; the *Print* column of the *Color Palette* view shows the expected printed color and
marks such colors with **!**. Lines, numbers and text use black ink only, so they stay crisp and
neutral. The footer of every page shows the file name and the page number.

1. **Template.** Outlines and numbers at actual size. Large motifs are split into framed parts
   with a small overview map in the header. The overlapping area is printed in gray on both
   neighboring parts. To assemble them, lay the gray strips on top of each other so the lines
   match, then glue.
2. **Palette.** A table with one row per template color and one column per paint.
3. **Example picture.** The painted result without outlines, fitted onto one page, as sharp vector
   areas.

## How it works

Everything runs in a Web Worker in your browser:

1. **Focus map.** Contrast to the image border, color contrast, spectral residual, detail
   density and a mild center bias are combined.
2. **Edge-preserving smoothing.** Bilateral filtering, slightly stronger in the background.
3. **Color reduction.** Focus-weighted k-means in CIELAB finds 100 candidate colors. These are
   merged by CIEDE2000 distance: barely distinguishable nuances first, then the most similar
   pairs, with only a damped influence of area and focus. Merging can chain colors through soft
   gradients (white – steam – lilac), so finally every candidate color whose palette color is
   clearly not the closest moves to the closest one, with lightness differences counting double:
   the white rim of a cup joins the cream cup instead of the lilac background, and the cup keeps its
   outline.
4. **Region cleanup.** Edges are smoothed by blurring and re-assigning the color masks. Regions
   too small to paint, and every part of a region narrower than the minimum width (thin arms,
   narrow necks), are dissolved into their neighbors. High-contrast details are
   protected, and separations that existed in the original are restored.
5. **Vectorization.** Marching squares on signed per-color fields give smooth contours, so
   neighboring regions share exactly one line. Numbers are placed at the largest inscribed
   circle of each region.
6. **Mixing recipes.** A spectral Kubelka-Munk model (400–700 nm) with estimated reflectance
   curves of the seven pigments searches more than 100,000 simple recipes for each palette color.
   It then fine-tunes them to suggest more/less corrections.
7. **PDF.** Generated in the browser with [jsPDF](https://github.com/parallax/jsPDF). For the CMYK
   separation, a press model stands in for an ICC profile: the measured solids and overprints of
   ISO 12647-2 / FOGRA39, dot gain and a Demichel mix of the 16 ink combinations. For every color,
   the C, M and Y that print closest to it are searched for each amount of black; then 75 % of
   the largest possible black is used (gray component replacement), within a total ink limit of
   320 %.

## Development

Requirements: [Node.js](https://nodejs.org/) 20.19 or newer.

```bash
git clone https://github.com/Hossiphi/Tintwise.git
cd Tintwise
npm install
npm run dev      # local development server with live reload
npm run build    # production build into dist/
```

Every push to `main` builds the site and publishes it to GitHub Pages
(`.github/workflows/deploy.yml`). In the repository settings, *Pages → Source* must be set to
*GitHub Actions*.

## Project structure

```
index.html                 page layout
src/main.ts                user interface
src/worker.ts              runs the pipeline off the main thread
src/render.ts              preview drawing (template, painted picture, focus map)
src/pdf.ts                 PDF export
src/pipeline/              the image processing pipeline
  process.ts               orchestration
  focus.ts                 focus map
  kmeans.ts, palette.ts    color reduction
  regions.ts, edt.ts       smoothing, region cleanup, detail protection
  contours.ts              vector outlines
  numbers.ts               number placement
  mixing.ts                paints and mixing recipes
  cmyk.ts                  CMYK separation for the PDF
  layout.ts                formats, motif size, page tiling
public/                    icon and example picture served with the site
assets/                    app icon (icon.svg / .png / .ico) and make_icon.py, which draws it
docs/                      images used in this README
input/                     example picture; your own pictures here stay local (git-ignored)
```

## Acknowledgements

Tintwise was developed with the help of [Claude Code](https://claude.com/claude-code),
Anthropic's agentic coding tool.

## License

Tintwise is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE).
You may use, modify and share it for any **noncommercial** purpose. Commercial use is not permitted.
