#!/usr/bin/env python3
"""
Tintwise – graphical user interface for paint_by_numbers.py

Load an image via drag & drop (or click), adjust the settings with the sliders – the
preview is recomputed automatically after every change. "Save PDF" writes the current
template (always A4; large motifs are split across several pages).

Start:  python paint_by_numbers_gui.py [image]
"""

import io
import math
import os
import queue
import subprocess
import sys
import threading
import traceback
import tkinter as tk
from tkinter import filedialog, messagebox

import numpy as np
from PIL import Image, ImageDraw, ImageTk
import customtkinter as ctk
from tkinterdnd2 import TkinterDnD, DND_FILES

import paint_by_numbers as pbn

# (attribute, label, from, to, steps, value format, explanation)
SLIDERS = {
    "Colors": [
        ("colors", "Number of colors", 2, 50, 48, "{:.0f}",
         "At most as many as the image has distinguishable colors."),
        ("min_color_distance", "Minimum color distance", 1, 15, 28, "{:.1f} ΔE",
         "More similar nuances are always merged into one color."),
        ("focus", "Focus weighting", 0, 3, 30, "{:.1f}",
         "How strongly nuances in the image focus are preferred. 0 = uniform."),
    ],
    "Details": [
        ("detail_contrast", "Detail contrast", 5, 40, 35, "{:.0f} ΔE",
         "Lower = more small details such as a mouth or nostril are kept."),
        ("min_area", "Minimum area", 1, 30, 58, "{:.1f} mm²", "Smallest regular paint region."),
        ("min_width", "Minimum width", 0.5, 5, 45, "{:.1f} mm", "Narrowest regular paint region."),
    ],
    "Printing": [
        ("printer_margin", "Printer margin", 0, 15, 30, "{:.1f} mm",
         "Border your printer cannot print on. It is left blank on every page."),
    ],
}
ORIENTATION = {"Auto": "auto", "Portrait": "portrait", "Landscape": "landscape"}
CUSTOM = "Custom size"
SETTING_KEYS = {"format", "orientation", "crop"}  # plus the slider attributes
PREVIEW_PX = 1600            # longer page edge of the rendered preview pages
GRAY = ("gray45", "gray60")  # (light, dark)
ASSETS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets")
ACCENT = "#3b8ed0"


class App(ctk.CTk, TkinterDnD.DnDWrapper):
    def __init__(self, image_path=None):
        super().__init__()
        self.TkdndVersion = TkinterDnD._require(self)
        self.title("Tintwise – paint-by-numbers generator")
        self._set_icon()
        self.geometry("1360x900")
        self.minsize(1000, 640)

        self.q = queue.Queue()
        self.gen = 0                # number of the currently valid computation
        self.running = False
        self.after_id = None
        self.rgb = None
        self.image_path = None
        self.original = None        # PIL image of the loaded picture (preview size)
        self.res = None             # result of the last finished computation
        self.pages = {}             # name -> PIL image
        self.save_dir = os.path.abspath("output")
        self.saved_path = None
        self._tk_image = None
        self._busy_text = ""
        self._busy_fraction = 0.0
        self._spin_angle = 0
        self._spin_id = None

        d = pbn.Settings()
        self.values = {"format": tk.StringVar(value=d.format),
                       "orientation": tk.StringVar(value="Auto"),
                       "crop": tk.BooleanVar(value=d.crop),
                       "custom_w": tk.StringVar(value="40"),
                       "custom_h": tk.StringVar(value="50"),
                       "unit": tk.StringVar(value="cm")}
        self._unit = "cm"
        for group in SLIDERS.values():
            for attr, *_ in group:
                self.values[attr] = tk.DoubleVar(value=getattr(d, attr))
        self.view = tk.StringVar(value="")

        self._build_sidebar()
        self._build_main_area()
        for v in self.values.values():
            v.trace_add("write", lambda *_: self._changed())

        for w in (self, self.dropzone, self.drop_text, self.canvas):
            w.drop_target_register(DND_FILES)
            w.dnd_bind("<<Drop>>", self._dropped)
        self.after(100, self._poll_queue)
        if image_path:
            self.after(200, lambda: self._load_image(image_path))

    def _set_icon(self):
        """Window and taskbar icon (assets/icon.ico on Windows, icon.png elsewhere)."""
        try:
            if sys.platform.startswith("win"):
                self.iconbitmap(os.path.join(ASSETS, "icon.ico"))
            self._icon_photo = ImageTk.PhotoImage(Image.open(os.path.join(ASSETS, "icon.png")).resize((256, 256)))
            self.iconphoto(True, self._icon_photo)
        except Exception:
            pass  # icon is optional

    # ------------------------------------------------------------------ layout
    def _build_sidebar(self):
        bar = ctk.CTkScrollableFrame(self, width=320, corner_radius=0)
        bar.pack(side="left", fill="y")
        self.sidebar = bar

        logo = None
        try:
            icon = Image.open(os.path.join(ASSETS, "icon.png"))
            logo = ctk.CTkImage(light_image=icon, dark_image=icon, size=(44, 44))
        except Exception:
            pass
        ctk.CTkLabel(bar, text="  Tintwise", image=logo, compound="left",
                     font=ctk.CTkFont(size=24, weight="bold"), anchor="w").pack(fill="x", padx=12, pady=(14, 0))
        ctk.CTkLabel(bar, text="Paint-by-numbers generator", text_color=GRAY, anchor="w",
                     font=ctk.CTkFont(size=12)).pack(fill="x", padx=16, pady=(0, 12))

        self.dropzone = ctk.CTkFrame(bar, height=120, corner_radius=14, border_width=2,
                                     border_color=("gray75", "gray30"), fg_color=("gray95", "gray17"))
        self.dropzone.pack(fill="x", padx=16)
        self.dropzone.pack_propagate(False)
        self.drop_text = ctk.CTkLabel(self.dropzone, text="Drop an image here\nor click to choose one",
                                      text_color=GRAY, compound="left", padx=10)
        self.drop_text.pack(expand=True, fill="both", padx=8, pady=8)
        for w in (self.dropzone, self.drop_text):
            w.bind("<Button-1>", lambda _e: self._choose_image())
            w.configure(cursor="hand2")

        self._section("Motif")
        row = ctk.CTkFrame(bar, fg_color="transparent")
        row.pack(fill="x", padx=16, pady=(0, 6))
        ctk.CTkLabel(row, text="Final size").pack(side="left")
        ctk.CTkOptionMenu(row, variable=self.values["format"], values=list(pbn.DIN_FORMATS) + [CUSTOM],
                          width=140).pack(side="right")
        # custom size (e.g. canvas formats, which are often not DIN)
        self.custom_row = ctk.CTkFrame(bar, fg_color="transparent")
        self.entry_w = ctk.CTkEntry(self.custom_row, textvariable=self.values["custom_w"], width=70,
                                    justify="center")
        self.entry_w.pack(side="left")
        ctk.CTkLabel(self.custom_row, text="×", width=20).pack(side="left")
        self.entry_h = ctk.CTkEntry(self.custom_row, textvariable=self.values["custom_h"], width=70,
                                    justify="center")
        self.entry_h.pack(side="left")
        ctk.CTkSegmentedButton(self.custom_row, values=["cm", "in"], variable=self.values["unit"],
                               command=self._unit_changed, width=90).pack(side="right")
        self.orientation_buttons = ctk.CTkSegmentedButton(bar, values=list(ORIENTATION),
                                                          variable=self.values["orientation"])
        self.orientation_buttons.pack(fill="x", padx=16, pady=(2, 8))
        self.values["format"].trace_add("write", lambda *_: self._toggle_custom())
        ctk.CTkSwitch(bar, text="Crop to fill the format", variable=self.values["crop"],
                      onvalue=True, offvalue=False).pack(fill="x", padx=16)
        ctk.CTkLabel(bar, text="On: the motif fills the format exactly, cropped around the image focus. "
                               "Off: the whole image is kept.", text_color=GRAY, anchor="w", justify="left",
                     wraplength=280, font=ctk.CTkFont(size=11)).pack(fill="x", padx=16, pady=(2, 4))
        self.lbl_size = ctk.CTkLabel(bar, text="", text_color=GRAY, anchor="w", justify="left",
                                     font=ctk.CTkFont(size=12))
        self.lbl_size.pack(fill="x", padx=16)

        self.value_labels = {}
        for title, group in SLIDERS.items():
            self._section(title)
            for attr, text, lo, hi, steps, fmt, hint in group:
                head = ctk.CTkFrame(bar, fg_color="transparent")
                head.pack(fill="x", padx=16)
                ctk.CTkLabel(head, text=text).pack(side="left")
                lbl = ctk.CTkLabel(head, text=fmt.format(self.values[attr].get()), text_color=GRAY)
                lbl.pack(side="right")
                self.value_labels[attr] = (lbl, fmt)
                slider = ctk.CTkSlider(bar, from_=lo, to=hi, number_of_steps=steps, variable=self.values[attr])
                slider.pack(fill="x", padx=10, pady=(2, 0))
                # the mouse wheel should scroll the sidebar, not silently change slider values
                for seq in ("<MouseWheel>", "<Button-4>", "<Button-5>"):
                    slider._canvas.unbind(seq)
                ctk.CTkLabel(bar, text=hint, text_color=GRAY, anchor="w", justify="left",
                             wraplength=280, font=ctk.CTkFont(size=11)).pack(fill="x", padx=16, pady=(0, 8))

        ctk.CTkFrame(bar, height=1, fg_color=("gray80", "gray25")).pack(fill="x", padx=16, pady=(8, 12))
        self.btn_pdf = ctk.CTkButton(bar, text="Save PDF …", height=40, state="disabled",
                                     font=ctk.CTkFont(size=14, weight="bold"), command=self._save_pdf)
        self.btn_pdf.pack(fill="x", padx=16, pady=(0, 8))
        ctk.CTkButton(bar, text="Reset to defaults", fg_color="transparent", border_width=1,
                      text_color=("gray20", "gray85"), command=self._defaults).pack(fill="x", padx=16)
        mode = ctk.CTkSegmentedButton(bar, values=["Light", "System", "Dark"], command=self._appearance)
        mode.set("System")
        mode.pack(fill="x", padx=16, pady=(16, 20))

    def _section(self, title):
        ctk.CTkLabel(self.sidebar, text=title.upper(), anchor="w", text_color=GRAY,
                     font=ctk.CTkFont(size=11, weight="bold")).pack(fill="x", padx=16, pady=(18, 4))

    def _build_main_area(self):
        main = ctk.CTkFrame(self, corner_radius=0, fg_color=("gray90", "gray13"))
        main.pack(side="left", fill="both", expand=True)
        top = ctk.CTkFrame(main, fg_color="transparent")
        top.pack(fill="x", padx=16, pady=(14, 8))
        self.view_buttons = ctk.CTkSegmentedButton(top, values=["Original"], variable=self.view,
                                                   command=lambda _v: self._show())
        self.view_buttons.pack(side="left")
        self.lbl_info = ctk.CTkLabel(top, text="", text_color=GRAY, anchor="e", justify="right")
        self.lbl_info.pack(side="right")

        self.canvas = tk.Canvas(main, highlightthickness=0, borderwidth=0)
        self.canvas.pack(fill="both", expand=True, padx=16)
        self.canvas.bind("<Configure>", lambda _e: self._show())

        bottom = ctk.CTkFrame(main, fg_color="transparent", height=36)
        bottom.pack(fill="x", padx=16, pady=(6, 10))
        bottom.pack_propagate(False)
        self.btn_folder = ctk.CTkButton(bottom, text="Show in folder", width=130, height=28,
                                        fg_color="transparent", border_width=1,
                                        text_color=("gray20", "gray85"), command=self._open_folder)
        self.lbl_status = ctk.CTkLabel(bottom, text="", text_color=GRAY, anchor="w", font=ctk.CTkFont(size=12))
        self.lbl_status.pack(side="left", fill="x", expand=True)

    # ------------------------------------------------------------------ helpers
    def _appearance(self, choice):
        ctk.set_appearance_mode({"Light": "light", "Dark": "dark"}.get(choice, "system"))
        self.after(50, self._show)

    def _status(self, text, show_folder=False):
        self.lbl_status.configure(text=text)
        if show_folder:
            self.btn_folder.pack(side="right")
        else:
            self.btn_folder.pack_forget()

    def _toggle_custom(self):
        if self.values["format"].get() == CUSTOM:
            self.custom_row.pack(fill="x", padx=16, pady=(0, 6), before=self.orientation_buttons)
        else:
            self.custom_row.pack_forget()

    def _unit_changed(self, unit):
        """Converts the entered size when switching between cm and inches."""
        if unit == self._unit:
            return
        factor = 1 / 2.54 if unit == "in" else 2.54
        for key in ("custom_w", "custom_h"):
            try:
                value = float(self.values[key].get().replace(",", ".")) * factor
                self.values[key].set(f"{value:.1f}".rstrip("0").rstrip("."))
            except ValueError:
                pass
        self._unit = unit

    def _custom_size(self):
        """Custom size as text for pbn.Settings.size, or None if the input is invalid."""
        text = f"{self.values['custom_w'].get()}x{self.values['custom_h'].get()}{self.values['unit'].get()}"
        try:
            pbn.parse_size(text)
        except ValueError:
            return None
        return text

    def _settings(self):
        try:
            v = {k: var.get() for k, var in self.values.items()
                 if k in SETTING_KEYS or k in self.value_labels}
        except tk.TclError:
            return None
        v["colors"] = int(round(v["colors"]))
        v["orientation"] = ORIENTATION.get(v["orientation"], "auto")
        v["crop"] = bool(v["crop"])
        if v["format"] == CUSTOM:
            size = self._custom_size()
            if size is None:
                return None
            v["format"], v["size"] = "A4", size
        return pbn.Settings(**v)

    def _show_size(self):
        st = self._settings()
        if st is None and self.values["format"].get() == CUSTOM:
            self.lbl_size.configure(text="Please enter a valid size (2 cm – 5 m).")
            return
        if self.rgb is None or st is None:
            self.lbl_size.configure(text="")
            return
        h, w = self.rgb.shape[:2]
        ms = pbn.motif_size_for(w, h, st)
        n = len(pbn.tile_plan(ms.dw, ms.dh, st.printer_margin).tiles)
        self.lbl_size.configure(text=f"Motif {ms.dw:.0f} × {ms.dh:.0f} mm · template on "
                                     f"{n} A4 page{'s' if n > 1 else ''}")

    # ------------------------------------------------------------------ loading
    def _dropped(self, event):
        files = self.tk.splitlist(event.data)
        if files:
            self._load_image(files[0])

    def _choose_image(self):
        path = filedialog.askopenfilename(
            title="Choose image",
            filetypes=[("Images", "*.png *.jpg *.jpeg *.bmp *.tif *.tiff *.webp"), ("All files", "*.*")])
        if path:
            self._load_image(path)

    def _load_image(self, path):
        try:
            self.rgb = pbn.load_image(path)
        except Exception as ex:
            messagebox.showerror("Load image", f"The image could not be loaded:\n{ex}")
            return
        self.image_path = path
        self.res = None
        self.btn_pdf.configure(state="disabled")
        original = Image.fromarray((self.rgb * 255).astype(np.uint8))
        thumb = original.copy()
        thumb.thumbnail((80, 80))
        self._thumb = ctk.CTkImage(light_image=thumb, dark_image=thumb, size=thumb.size)
        self.drop_text.configure(image=self._thumb, text=f"  {os.path.basename(path)}\n  "
                                                         f"{original.width} × {original.height} px")
        original.thumbnail((PREVIEW_PX, PREVIEW_PX))
        self.original = original
        self.pages = {"Original": original}
        self._set_views("Original")
        self._show_size()
        self._start()

    def _defaults(self):
        d = pbn.Settings()
        for name, var in self.values.items():
            if name == "orientation":
                var.set("Auto")
            elif hasattr(d, name):
                var.set(getattr(d, name))

    # ------------------------------------------------------------------ computation
    def _changed(self):
        for attr, (lbl, fmt) in self.value_labels.items():
            try:
                lbl.configure(text=fmt.format(self.values[attr].get()))
            except tk.TclError:
                pass
        self._show_size()
        if self.rgb is None:
            return
        if self.after_id is not None:
            self.after_cancel(self.after_id)
        self.after_id = self.after(600, self._start)  # wait briefly in case the slider keeps moving

    def _start(self):
        self.after_id = None
        st = self._settings()
        if self.rgb is None or st is None:
            return
        self.gen += 1
        gen = self.gen
        self.btn_pdf.configure(state="disabled")
        self._status("")
        self._busy(0.0, "Starting …")
        threading.Thread(target=self._work, args=(gen, self.rgb, st, os.path.basename(self.image_path)),
                         daemon=True).start()

    def _work(self, gen, rgb, st, name):
        cancel = lambda: gen != self.gen  # noqa: E731
        try:
            res = pbn.process(rgb, st, name=name, cancel=cancel, message=lambda s: None,
                              progress=lambda f, t: self.q.put(("progress", gen, (f * 0.9, t))))
            self.q.put(("progress", gen, (0.92, "Drawing preview")))
            pages = self._render(res, cancel)
            self.q.put(("done", gen, (res, pages)))
        except pbn.Cancelled:
            pass
        except Exception:
            self.q.put(("error", gen, traceback.format_exc()))

    @staticmethod
    def _render(res, cancel):
        pages = {"Focus": Image.fromarray((pbn.matplotlib.cm.magma(res.saliency)[..., :3] * 255).astype(np.uint8))}
        for name, fig in pbn.build_pages(res, preview=True):
            if cancel():
                raise pbn.Cancelled()
            dpi = PREVIEW_PX / max(fig.get_size_inches())
            buf = io.BytesIO()
            fig.savefig(buf, format="png", dpi=dpi)
            buf.seek(0)
            pages[name] = Image.open(buf).convert("RGB")
        return pages

    def _poll_queue(self):
        try:
            while True:
                kind, gen, data = self.q.get_nowait()
                if gen is not None and gen != self.gen:
                    continue  # outdated computation
                if kind == "progress":
                    self._busy(*data)
                elif kind == "done":
                    self._done(*data)
                elif kind == "saved":
                    self._idle()
                    self.saved_path = data
                    self._status(f"PDF saved: {data}", show_folder=True)
                    self.btn_pdf.configure(state="normal")
                elif kind == "error":
                    self._idle()
                    self._status("Error during computation")
                    messagebox.showerror("Error", data)
        except queue.Empty:
            pass
        self.after(80, self._poll_queue)

    def _done(self, res, pages):
        self.res = res
        self.btn_pdf.configure(state="normal")
        self.pages = {"Original": self._original_with_crop(res), **pages}
        self._idle()
        self._set_views(self.view.get() if self.view.get() in self.pages else "Example")
        k = len(res.palette_rgb)
        n = len(res.plan.tiles)
        self.lbl_info.configure(text=f"{k} colors · {res.n_regions} regions · "
                                     f"{n} template page{'s' if n > 1 else ''}")
        self._status(res.note or f"Done in {res.duration:.1f} s")

    def _original_with_crop(self, res):
        """Original picture with the used crop area highlighted (outside dimmed)."""
        img = self.original.copy()
        H, W = self.rgb.shape[:2]
        x0, y0, x1, y1 = res.crop_box
        if (x0, y0, x1, y1) == (0, 0, W, H):
            return img
        s = img.width / W
        box = (round(x0 * s), round(y0 * s), round(x1 * s) - 1, round(y1 * s) - 1)
        mask = Image.new("L", img.size, 110)
        ImageDraw.Draw(mask).rectangle(box, fill=0)
        img = Image.composite(Image.new("RGB", img.size, (20, 20, 20)), img, mask)
        ImageDraw.Draw(img).rectangle(box, outline=(255, 255, 255), width=max(2, img.width // 300))
        return img

    # ------------------------------------------------------------------ loading animation
    def _busy(self, fraction, text):
        self.running = True
        self._busy_fraction = fraction
        self._busy_text = text
        if self._spin_id is None:
            self._show()
            self._spin()
        else:
            self._draw_overlay()

    def _idle(self):
        self.running = False
        if self._spin_id is not None:
            self.after_cancel(self._spin_id)
            self._spin_id = None
        self._show()

    def _spin(self):
        self._spin_angle = (self._spin_angle - 9) % 360
        self._draw_overlay()
        self._spin_id = self.after(30, self._spin)

    def _draw_overlay(self):
        """Spinner + current step on top of the (dimmed) preview."""
        self.canvas.delete("overlay")
        if not self.running:
            return
        cw, ch = max(self.canvas.winfo_width(), 50), max(self.canvas.winfo_height(), 50)
        try:
            k = self._get_window_scaling()  # canvas works in physical pixels
        except Exception:
            k = 1.0
        r, lw = 40 * k, max(3, round(7 * k))
        cx, cy = cw / 2, ch / 2 - 18 * k
        light = ctk.get_appearance_mode() == "Light"
        panel = "#f7f7f7" if light else "#2b2b2b"
        ring = "#dddddd" if light else "#454545"
        fg = "#333333" if light else "#eeeeee"
        # rounded panel behind spinner and text
        pw, ph, rad = 300 * k, 170 * k, 22 * k
        x0, y0, x1, y1 = cw / 2 - pw / 2, cy - r - 28 * k, cw / 2 + pw / 2, cy - r - 28 * k + ph
        pts = [x0 + rad, y0, x1 - rad, y0, x1, y0, x1, y0 + rad, x1, y1 - rad, x1, y1, x1 - rad, y1,
               x0 + rad, y1, x0, y1, x0, y1 - rad, x0, y0 + rad, x0, y0]
        self.canvas.create_polygon(pts, smooth=True, fill=panel, outline="", tags="overlay")
        self.canvas.create_oval(cx - r, cy - r, cx + r, cy + r, outline=ring, width=lw, tags="overlay")
        # rotating arc, its length breathes a little
        extent = 70 + 40 * math.sin(math.radians(self._spin_angle * 2))
        self.canvas.create_arc(cx - r, cy - r, cx + r, cy + r, start=self._spin_angle, extent=extent,
                               style="arc", outline=ACCENT, width=lw, tags="overlay")
        self.canvas.create_text(cx, cy, text=f"{self._busy_fraction * 100:.0f}%", fill=fg,
                                font=("Segoe UI", 12, "bold"), tags="overlay")
        self.canvas.create_text(cx, cy + r + 28 * k, text=self._busy_text, fill=fg,
                                font=("Segoe UI", 12), tags="overlay")

    # ------------------------------------------------------------------ preview
    def _set_views(self, selection):
        names = list(self.pages)
        self.view_buttons.configure(values=names)
        self.view.set(selection if selection in names else names[0])
        self._show()

    def _show(self):
        light = ctk.get_appearance_mode() == "Light"
        bg = "#e5e5e5" if light else "#212121"
        self.canvas.configure(background=bg)
        self.canvas.delete("all")
        cw, ch = max(self.canvas.winfo_width(), 50), max(self.canvas.winfo_height(), 50)
        img = self.pages.get(self.view.get())
        if img is None:
            self.canvas.create_text(cw // 2, ch // 2, text="Drop an image here",
                                    fill="#888888", font=("Segoe UI", 20))
            return
        s = min((cw - 24) / img.width, (ch - 24) / img.height)
        size = (max(1, int(img.width * s)), max(1, int(img.height * s)))
        shown = img.resize(size, Image.LANCZOS)
        if self.running:  # dim the old preview while a new one is computed
            shown = Image.blend(shown, Image.new("RGB", size, bg), 0.65)
        self._tk_image = ImageTk.PhotoImage(shown)
        self.canvas.create_image(cw // 2, ch // 2, image=self._tk_image)
        self._draw_overlay()

    # ------------------------------------------------------------------ PDF
    def _save_pdf(self):
        if self.res is None or self.running:
            return
        stem = os.path.splitext(os.path.basename(self.image_path))[0]
        os.makedirs(self.save_dir, exist_ok=True)
        path = filedialog.asksaveasfilename(
            title="Save PDF – choose folder and file name", defaultextension=".pdf",
            filetypes=[("PDF", "*.pdf")], initialdir=self.save_dir,
            initialfile=f"{stem}_{pbn.file_label(self.res.motif.format)}_{len(self.res.palette_rgb)}colors.pdf")
        if not path:
            return
        self.save_dir = os.path.dirname(os.path.abspath(path))  # remember for next time
        self.btn_pdf.configure(state="disabled")
        self._status("")
        self._busy(0.5, "Writing PDF …")
        res = self.res

        def write():
            try:
                pbn.write_pdf(res, path)
                self.q.put(("saved", None, path))
            except Exception:
                self.q.put(("error", None, traceback.format_exc()))
        threading.Thread(target=write, daemon=True).start()

    def _open_folder(self):
        """Opens the folder of the last saved PDF in the file manager (file selected)."""
        path = self.saved_path
        if not path or not os.path.exists(path):
            return
        if sys.platform.startswith("win"):
            subprocess.run(["explorer", "/select,", os.path.normpath(path)])
        elif sys.platform == "darwin":
            subprocess.run(["open", "-R", path])
        else:
            subprocess.run(["xdg-open", os.path.dirname(path)])


def main():
    image = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else None
    if sys.platform.startswith("win"):
        try:  # own taskbar entry with the Tintwise icon instead of the Python icon
            import ctypes
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("Tintwise.PaintByNumbers")
        except Exception:
            pass
    os.chdir(os.path.dirname(os.path.abspath(__file__)))  # "output/" lives next to the script
    ctk.set_appearance_mode("system")
    ctk.set_default_color_theme("blue")
    App(image).mainloop()


if __name__ == "__main__":
    main()
