<p align="center"><img src="assets/icon.png" width="128" alt="Tintwise icon"></p>

<h1 align="center">Tintwise</h1>

**Turn any picture into a printable paint-by-numbers template, with mixing recipes for seven acrylic paints.**

Tintwise reduces an image to a small set of paintable colors, draws smooth numbered outlines,
and creates a print-ready PDF. The PDF contains the template at actual size, a color palette
with mixing recipes, and a painted example picture. You can use it through a graphical
interface with a live preview or from the command line.

## Example

`input/chibi-example.png` with the defaults (motif A4, 20 colors):

| Original | Template | Example picture | Palette |
|:---:|:---:|:---:|:---:|
| <img src="docs/example_original.jpg" width="200"> | <img src="docs/example_template.png" width="200"> | <img src="docs/example_painted.png" width="200"> | <img src="docs/example_palette.png" width="200"> |

The blurred bokeh background becomes a few calm regions. The sharp face keeps its details:
eye highlights, blush strokes, nose, mouth and the dark outlines. Because an A4 motif does not
fit into the printable area of an A4 sheet, the template is printed on two pages with a glue strip.

```bash
python paint_by_numbers.py input/chibi-example.png
```

## Features

- **Any motif size, always printed on A4.** Choose the final size of the painting as a DIN
  format (A0–A6, B0–B6) or as a custom size in cm or inches, since canvases often come in non-DIN
  sizes such as 40 × 50 cm or 16 × 20 in. Portrait and landscape are both supported. By default the picture is cropped to fill the
  format exactly, like a canvas, centered on the detected image focus. You can also keep the
  whole picture instead. If the motif is larger than a sheet of A4, the template is split across
  several pages with overlapping glue strips. Every part is centered on its sheet, so printers
  with larger margins cut evenly on all sides. The printer margin is left blank.
- **Smart color reduction.** Nuances that are hard to tell apart are merged first. The program
  detects the image focus and keeps more nuances there without oversimplifying the background.
  If the image only has *X* distinguishable colors, at most *X* are used.
- **Detail preservation.** Small, high-contrast details such as a mouth, a nostril or an eye
  line survive the smoothing. Same-colored areas that are separate in the original stay separate.
- **Smooth vector outlines** with numbers placed in the widest part of each region. Regions too
  small for a number get a thin leader line.
- **Mixing recipes** for every palette color from seven Liquitex Basics acrylics (see below).
  A spectral pigment-mixing model computes them.
- **GUI with drag & drop**, live preview with loading animation, and light/dark mode.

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
saturated colors can only be approximated. To show how close a recipe gets, the palette page
puts the simulated mix next to each target color.

### Reading the palette table

| Entry | Meaning |
|---|---|
| `12` | 12 parts by volume (e.g. drops or spatula tips) |
| `+` | just a trace, less than 1 part. Common for very light tones: start with the white, then add trace colors with the tip of the brush until the tone matches. |
| `4+` / `4−` | the recipe is not exact: take a little more / less than 4 parts |

The recipes come from a simulation and are guide values, so test-mix a small amount before painting.

## Installation

Requirements: **Python 3.9 or newer** with Tk. Tk is included in the python.org installers for
Windows and macOS. On Debian/Ubuntu, install it with `sudo apt install python3-tk`.

```bash
git clone https://github.com/Hossiphi/Tintwise.git
cd Tintwise

# optional but recommended: a virtual environment
python -m venv .venv
# Windows:      .venv\Scripts\activate
# macOS/Linux:  source .venv/bin/activate

pip install -r requirements.txt
```

## Usage

### Graphical user interface

```bash
python paint_by_numbers_gui.py
```

<img src="docs/screenshot_gui.png" width="800">

Drag an image onto the window, or click the drop area to choose a file. Choose a DIN format or
*Custom size* (width × height in cm or inches), the orientation, and adjust the sliders. The preview recomputes automatically after each change, which takes a
few seconds. Switch between *Original* (with the crop area marked), *Focus*, *Template*,
*Palette* and *Example* at the top. Click **Save PDF …** to choose a folder and file name.
Afterwards, **Show in folder** opens the saved file in your file manager. You can also pass an image directly:
`python paint_by_numbers_gui.py input/chibi-example.png`.

### Command line

```bash
python paint_by_numbers.py input/chibi-example.png --format A3 --colors 24
python paint_by_numbers.py input/chibi-example.png --size 16x20in --orientation landscape
```

The PDF is written to `output/<name>_<size>_<n>colors.pdf` unless you pass `-o`.

| Option | Default | Description |
|---|---|---|
| `-f, --format` | `A4` | Final size as DIN format (`A0`–`A6`, `B0`–`B6`). Printing is always on A4. |
| `-s, --size` | | Custom final size instead of a DIN format, e.g. `40x50cm`, `16x20in` or `300x400mm`. |
| `-n, --colors` | `20` | Number of colors (2–50). Capped at the number of distinguishable colors in the image. |
| `--orientation` | `auto` | `auto`, `portrait` or `landscape`. With `auto`, DIN formats follow the picture and custom sizes are used as entered. |
| `--no-crop` | | Keep the whole picture. The motif is fitted into the format instead of filling it. |
| `--focus` | `1.5` | How strongly nuances in the image focus are preferred (0 = uniform, 3 = strong). |
| `--min-color-distance` | `5` | Colors closer than this (ΔE2000) are always merged. |
| `--detail-contrast` | `12` | Minimum contrast (ΔE2000) for small details to be kept. Lower = more details. |
| `--min-area` | `5` | Minimum area of a regular paint region in mm². |
| `--min-width` | `1.6` | Minimum width of a regular paint region in mm. |
| `--printer-margin` | `5` | Border in mm your printer cannot print on. It is left blank. |
| `-o, --output` | | Target PDF file. |
| `--debug` | | Also save the focus map and a preview as PNG. |

## Options explained

All examples use `input/chibi-example.png` with the defaults (motif A4, 20 colors) and change
one option at a time. The GUI sliders work the same way as the command line options.

**Final size: `--format` / `--size`, `--orientation`, `--no-crop`.** These set the size of the
finished painting. Larger sizes give more and finer regions. By default the picture is cropped
around its focus so that it fills the format exactly. With `--no-crop` the whole picture is kept
and fitted into the format, which makes the motif smaller when the aspect ratios differ.

<img src="docs/options/crop.png" width="760">

**`--colors`** is the number of paint colors. Fewer colors give a simpler template with fewer,
larger regions. It is capped at the number of distinguishable colors in the picture.

<img src="docs/options/colors.png" width="760">

**`--min-color-distance`** sets how different two colors must be to stay separate (ΔE2000:
about 2 is barely visible, 10 is clearly different). It decides how many colors the picture
offers at most. All three examples ask for 50 colors.

<img src="docs/options/min_color_distance.png" width="760">

**`--focus`** sets how much the subject of the picture is preferred when colors are chosen.
Higher values spend more of the color budget on the subject and simplify the background a little
more. The examples use 8 colors, where the difference is easiest to see in the background.

<img src="docs/options/focus.png" width="760">

**`--detail-contrast`** controls small, high-contrast details such as eye highlights, eyelashes,
the nose or the mouth. They are kept even when they are smaller or narrower than the minimum size,
but only down to a tenth of `--min-area`. Lower values keep more details, higher values give a
cleaner template.

<img src="docs/options/detail_contrast.png" width="760">

**`--min-area`** is the smallest area of a regular region in mm², and **`--min-width`** is its
smallest width in mm. Smaller regions are merged into their neighbors. Both mainly affect the
background, because high-contrast details are protected (see above). Very small values change
little, because smoothing already removes the tiniest regions.

<img src="docs/options/min_area.png" width="760">

<img src="docs/options/min_width.png" width="760">

**`--printer-margin`** is the border in mm that your printer cannot print on. It is left blank on
every page, and the template parts are centered on the sheet. Raise it if your printer cuts off
the edges.

## The PDF

1. **Template.** Outlines and numbers at actual size. Large motifs are split into framed parts
   with a small overview map in the header. The overlapping area is printed in gray on both
   neighboring parts. To assemble them, lay the gray strips on top of each other so the lines
   match, then glue.
2. **Palette.** A table with one row per template color and one column per paint.
3. **Example picture.** The painted result without outlines, fitted onto one page.

**Printing:** print at **100 % / actual size**, not "fit to page", so the motif keeps its exact size.

## How it works

1. **Focus map.** Contrast to the image border, color contrast, spectral residual, detail
   density and a mild center bias are combined.
2. **Edge-preserving smoothing.** Bilateral filtering, slightly stronger in the background.
3. **Color reduction.** Focus-weighted k-means in CIELAB finds 100 candidate colors. These are
   merged by CIEDE2000 distance: barely distinguishable nuances first, then the most similar
   pairs, with only a damped influence of area and focus.
4. **Region cleanup.** Edges are smoothed by blurring and re-assigning the color masks. Regions
   too small or too narrow to paint are dissolved into their neighbors. High-contrast details are
   protected, and separations that existed in the original are restored.
5. **Vectorization.** Sub-pixel contours come from signed per-color fields, so neighboring regions
   share exactly one line. Numbers are placed at the largest inscribed circle of each region.
6. **Mixing recipes.** A spectral Kubelka-Munk model (400–700 nm) with estimated reflectance
   curves of the seven pigments searches more than 100,000 simple recipes for each palette color.
   It then fine-tunes them to suggest more/less corrections.

## Project structure

```
paint_by_numbers.py       core library + command line interface
paint_by_numbers_gui.py   graphical user interface
requirements.txt          Python dependencies
input/                    example picture (chibi-example.png); your own pictures here stay local (git-ignored)
docs/                     images used in this README; make_option_examples.py creates docs/options/
assets/                   app icon (icon.svg / .png / .ico) and make_icon.py, which draws it
output/                   generated PDFs (created automatically)
```

## Acknowledgements

Tintwise was developed with the help of [Claude Code](https://claude.com/claude-code),
Anthropic's agentic coding tool.

## License

Tintwise is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE).
You may use, modify and share it for any **noncommercial** purpose. Commercial use is not permitted.
