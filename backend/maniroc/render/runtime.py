"""Render one slide with Manim. Runs inside the sandbox.

This file is copied into each job directory and run as
``python runtime.py job.json``. It imports only Manim and the standard
library, never Maniroc, and it builds the scene from data: user text is
passed to Manim as strings, never turned into Python code.

job.json:
  {"slide": <validated Slide>, "width": 854, "height": 480, "fps": 15,
   "frame_width": 14.22, "frame_height": 8.0,
   "background": "#1e1e1e", "total": 3.0, "enter_effects": ["Write", ...]}

On success writes result.json: {"video": "<path relative to job dir>"}.

Figure preview mode, job.json {"figure": {"tikz": "...", "color": "#ffffff"}}:
compiles the TikZ picture to SVG without starting Manim and writes
result.json {"svg": "<path>"} (or {"error": "..."} with exit code 1).
The same compile is used for figures in renders, so previews match videos.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import subprocess
import sys
from pathlib import Path

RUNTIME_VERSION = 6  # bump when output for the same input changes (busts render cache)

# Size of one TeX point in Manim units at the default font size (48), measured
# with Manim 0.22. Text boxes are given in units and converted to points.
UNITS_PER_PT = 0.04981
# Manim draws a stroke of width w as w * 0.01 units (Camera.cairo_line_width_multiple).
STROKE_UNITS = 0.01

TIKZ_LIBRARIES = ("arrows.meta,calc,positioning,patterns,decorations.pathreplacing,decorations.markings,"
                  "shapes.geometric,angles,quotes,intersections,through,backgrounds")


def figure_tex(tikz: str, color: str) -> str:
    """A standalone document around one tikzpicture. ``color`` (#rrggbb, checked by the
    schema) is the default ink; colours named in the figure win."""
    uses_axis = re.search(r"\\begin\s*\{axis\}|\\addplot", tikz) is not None
    lines = [
        r"\documentclass[dvisvgm]{standalone}",  # pgf's dvisvgm driver: real SVG strokes, no Ghostscript
        r"\usepackage[utf8]{inputenc}",
        r"\usepackage{amsmath}", r"\usepackage{amssymb}", r"\usepackage{mathrsfs}",
        r"\usepackage{tikz}",
        rf"\usetikzlibrary{{{TIKZ_LIBRARIES}}}",
    ]
    if uses_axis:  # pgfplots is slow to load: only when the figure plots
        lines += [r"\usepackage{pgfplots}", r"\pgfplotsset{compat=1.18}"]
    lines += [
        rf"\definecolor{{maniroc}}{{HTML}}{{{color.lstrip('#').upper()}}}",
        r"\tikzset{every picture/.style={color=maniroc}}",
    ]
    if uses_axis:
        # pgfplots draws axes, ticks and labels in black unless told otherwise.
        lines.append(r"\pgfplotsset{every axis/.append style={color=maniroc, axis line style={maniroc}, "
                     r"tick style={maniroc}, every axis label/.append style={maniroc}}}")
    lines += [r"\begin{document}", tikz.strip(), r"\end{document}", ""]
    return "\n".join(lines)


class FigureError(Exception):
    pass


def compile_figure(work: Path, tikz: str, color: str) -> Path:
    """TikZ source -> SVG file in ``work``/figures (latex, then dvisvgm). Raises FigureError
    with TeX's first error lines."""
    key = hashlib.sha256(f"{color}\n{tikz}".encode()).hexdigest()[:16]
    out_dir = work / "figures"
    out_dir.mkdir(exist_ok=True)
    svg = out_dir / f"{key}.svg"
    if svg.is_file():
        return svg
    tex = out_dir / f"{key}.tex"
    tex.write_text(figure_tex(tikz, color), encoding="utf-8")
    run = subprocess.run(["latex", "-interaction=nonstopmode", "-halt-on-error", "-no-shell-escape",
                          f"-output-directory={out_dir}", str(tex)],
                         cwd=out_dir, capture_output=True, text=True, errors="replace", timeout=120)
    dvi = out_dir / f"{key}.dvi"
    if run.returncode != 0 or not dvi.is_file():
        lines = run.stdout.splitlines()
        first = next((k for k, ln in enumerate(lines) if ln.startswith("!")), None)
        detail = "\n".join(lines[first:first + 4]) if first is not None else "\n".join(lines[-6:])
        raise FigureError(detail.strip() or "latex failed")
    run = subprocess.run(["dvisvgm", "--no-fonts", "--exact-bbox", str(dvi), "-o", str(svg)],
                         cwd=out_dir, capture_output=True, text=True, errors="replace", timeout=120)
    if run.returncode != 0 or not svg.is_file():
        raise FigureError((run.stderr or run.stdout).strip()[-600:] or "dvisvgm failed")
    return svg


def figure_main(work: Path, job: dict) -> int:
    fig = job["figure"]
    try:
        svg = compile_figure(work, fig["tikz"], fig["color"])
    except FigureError as e:
        (work / "result.json").write_text(json.dumps({"error": str(e)}))
        return 1
    (work / "result.json").write_text(json.dumps({"svg": str(svg.relative_to(work))}))
    return 0


# ---- pictures --------------------------------------------------------------------------
# picture_state mirrors pictureState in frontend/src/editor/pictures.ts: same formulas, so
# the video shows what the editor's preview showed. Change both together.

PICTURE_UNITS = 4.0  # longest side of a picture at scale 1
PICTURE_ENTER = {"FadeIn", "GrowFromCenter", "SpinInFromNothing", "SlideIn", "DropIn", "BounceIn", "ZoomIn", "WipeIn",
                 "FlipIn"}
PICTURE_EXIT = {"FadeOut", "ShrinkToCenter", "SlideOut", "ZoomOut", "WipeOut", "SpinOut", "FlipOut"}
DIRECTIONS = {"up": (0, 1), "down": (0, -1), "left": (-1, 0), "right": (1, 0)}
# Which way a picture goes when no direction was chosen.
DEFAULT_DIRECTION = {"SlideIn": "up", "SlideOut": "down", "WipeIn": "right", "WipeOut": "right"}
OPPOSITE = {"up": "down", "down": "up", "left": "right", "right": "left"}


def _bounce(p: float) -> float:
    """Falls, then bounces three times, each lower."""
    n, d = 7.5625, 2.75
    if p < 1 / d:
        return n * p * p
    if p < 2 / d:
        return n * (p - 1.5 / d) ** 2 + 0.75
    if p < 2.5 / d:
        return n * (p - 2.25 / d) ** 2 + 0.9375
    return n * (p - 2.625 / d) ** 2 + 0.984375


def _overshoot(p: float) -> float:
    c = 2.2
    return 1 + (c + 1) * (p - 1) ** 3 + c * (p - 1) ** 2


def picture_state(items: list[dict], position, scale: float, frame: tuple[float, float], t: float,
                  easings: dict) -> dict | None:
    """How a picture stands at time ``t``, or None when it is not on screen. ``items`` are its
    effects in order of start; an entrance hides it until it begins.

    dx, dy in units; rotate in degrees, clockwise; flip is a horizontal stretch; ``reveal`` is
    the part shown, missing on the side ``cut``."""
    s = {"opacity": 1.0, "scale": 1.0, "dx": 0.0, "dy": 0.0, "rotate": 0.0, "flip": 1.0, "reveal": 1.0, "cut": "right"}
    if items and items[0]["effect"] in PICTURE_ENTER and t < items[0]["start"]:
        return None
    x, y = position
    there_and_back = easings["there_and_back"]

    def travel(direction: str, leaving: bool) -> tuple[float, float]:
        """The way between the picture's place and just outside the frame."""
        vx, vy = DIRECTIONS[direction]
        along = x * vx + y * vy
        half = PICTURE_UNITS * scale * s["scale"] / 2  # a slow zoom may have enlarged it
        far = (frame[0] if vx else frame[1]) / 2 + half + (-along if leaving else along)
        return vx * far, vy * far

    for a in items:
        if t < a["start"]:
            break
        name, params = a["effect"], a.get("params") or {}
        factor = params.get("scale")
        if t >= a["start"] + a["duration"]:
            if name in PICTURE_EXIT:
                return None
            if name == "SlowZoom":
                s["scale"] *= factor or 1.2
            continue
        p = (t - a["start"]) / a["duration"]
        e = easings[a["easing"]](p)
        chosen = params.get("shift") or "none"
        direction = chosen if chosen != "none" else DEFAULT_DIRECTION.get(name)
        nudge = DIRECTIONS.get(chosen, (0, 0))
        if name == "FadeIn":
            s["opacity"] = e
            s["dx"], s["dy"] = -nudge[0] * 0.5 * (1 - e), -nudge[1] * 0.5 * (1 - e)
        elif name == "SlideIn":
            fx, fy = travel(direction, False)
            s["dx"], s["dy"] = -fx * (1 - e), -fy * (1 - e)
        elif name == "DropIn":
            s["dy"] = -travel("down", False)[1] * (1 - _bounce(p))
        elif name == "BounceIn":
            s["scale"] *= _overshoot(p)
            s["opacity"] = min(1.0, p * 4)
        elif name == "GrowFromCenter":
            s["scale"] *= e
        elif name == "ZoomIn":
            s["scale"] *= 1.8 - 0.8 * e
            s["opacity"] = min(1.0, max(0.0, 2 * e))
        elif name == "SpinInFromNothing":
            s["scale"] *= e
            s["rotate"] = -180 * (1 - e)
        elif name == "WipeIn":
            s["reveal"], s["cut"] = e, direction
        elif name in ("FlipIn", "FlipOut"):
            s["flip"] = e if name == "FlipIn" else 1 - e
        elif name == "SlowZoom":
            s["scale"] *= 1 + ((factor or 1.2) - 1) * p
        elif name == "Pulse":
            s["scale"] *= 1 + ((factor or 1.15) - 1) * there_and_back(p)
        elif name == "Shake":
            k = there_and_back(p)
            s["dx"] = 0.12 * math.sin(16 * math.pi * p) * k
            s["rotate"] = 2.5 * math.sin(12 * math.pi * p) * k
        elif name == "Swing":
            s["rotate"] = 12 * math.sin(4 * math.pi * p) * (1 - p)
        elif name == "Float":
            s["dy"] = 0.25 * math.sin(2 * math.pi * p)
        elif name == "Blink":
            s["opacity"] = 0.0 if math.floor(p * 4) % 2 == 1 else 1.0
        elif name == "FadeOut":
            s["opacity"] = 1 - e
            s["dx"], s["dy"] = nudge[0] * 0.5 * e, nudge[1] * 0.5 * e
        elif name == "SlideOut":
            fx, fy = travel(direction, True)
            s["dx"], s["dy"] = fx * e, fy * e
        elif name == "ShrinkToCenter":
            s["scale"] *= 1 - e
        elif name == "ZoomOut":
            s["scale"] *= 1 + 0.8 * e
            s["opacity"] = 1 - e
        elif name == "SpinOut":
            s["scale"] *= 1 - e
            s["rotate"] = 180 * e
        elif name == "WipeOut":
            s["reveal"], s["cut"] = 1 - e, OPPOSITE[direction]
        else:  # pragma: no cover - schema forbids it
            raise ValueError(f"unknown picture effect {name!r}")
        break  # effects on one object never overlap
    s["opacity"] = min(1.0, max(0.0, s["opacity"]))
    s["reveal"] = min(1.0, max(0.0, s["reveal"]))
    s["scale"] = max(0.0, s["scale"])
    return s


def largest_scale(items: list[dict]) -> float:
    """The most a picture's effects enlarge it."""
    zoomed, most = 1.0, 1.8  # ZoomIn and ZoomOut
    for a in items:
        factor = (a.get("params") or {}).get("scale")
        if a["effect"] == "SlowZoom":
            zoomed *= max(1.0, factor or 1.2)
        elif a["effect"] == "Pulse":
            most = max(most, factor or 1.15)
    return zoomed * most


PAD = 3  # clear pixels around a picture, so that its edges are smoothed too


def picture_levels(path: Path, max_px: float) -> list:
    """The picture in halving sizes, largest first: each frame starts from the size nearest above
    the one drawn, for a clean reduction. Nothing larger than ``max_px`` is kept."""
    from PIL import Image

    with Image.open(path) as im:
        im = im.convert("RGBA")
    limit = max(8, math.ceil(max_px))
    if max(im.size) > limit:
        im.thumbnail((limit, limit), Image.Resampling.LANCZOS)
    levels = []
    while True:
        padded = Image.new("RGBA", (im.width + 2 * PAD, im.height + 2 * PAD))
        padded.paste(im, (PAD, PAD))
        levels.append(padded)
        if max(im.size) < 64 or min(im.size) < 4:
            return levels
        im = im.resize((max(1, im.width // 2), max(1, im.height // 2)), Image.Resampling.BOX, reducing_gap=None)


def draw_picture(pixels, levels: list, centre: tuple[float, float], size: tuple[float, float], state: dict) -> None:
    """Draw a picture on ``pixels`` (an RGBA uint8 array, changed in place). ``centre`` and ``size``
    in pixels, not rounded: Manim draws images at whole pixels and degrees, which makes slow
    movements tremble."""
    import numpy as np
    from PIL import Image

    w, h = size[0] * abs(state["flip"]), size[1]
    if w < 0.5 or h < 0.5 or state["opacity"] <= 0 or state["reveal"] <= 0:
        return
    source = next((lv for lv in reversed(levels) if lv.width - 2 * PAD >= size[0] and lv.height - 2 * PAD >= size[1]),
                  levels[0])
    sw, sh = source.width - 2 * PAD, source.height - 2 * PAD
    if state["reveal"] < 1:
        r = state["reveal"]
        # The kept part, with the padding of its uncut sides.
        box = {"right": (0, 0, PAD + round(sw * r), source.height),
               "left": (PAD + round(sw * (1 - r)), 0, source.width, source.height),
               "down": (0, 0, source.width, PAD + round(sh * r)),
               "up": (0, PAD + round(sh * (1 - r)), source.width, source.height)}[state["cut"]]
        kept = Image.new("RGBA", source.size)
        kept.paste(source.crop(box), box[:2])
        source = kept
    a = math.radians(state["rotate"])
    cos, sin = math.cos(a), math.sin(a)
    cx, cy = centre
    half_w = (abs(w * cos) + abs(h * sin)) / 2 + 2
    half_h = (abs(w * sin) + abs(h * cos)) / 2 + 2
    height, width = pixels.shape[:2]
    x0, x1 = max(0, math.floor(cx - half_w)), min(width, math.ceil(cx + half_w))
    y0, y1 = max(0, math.floor(cy - half_h)), min(height, math.ceil(cy + half_h))
    if x0 >= x1 or y0 >= y1:
        return
    # Where each drawn pixel comes from in the source (the inverse of: stretch, turn, move).
    kx = sw / (size[0] * state["flip"])
    ky = sh / h
    ox, oy = x0 - cx, y0 - cy
    matrix = (kx * cos, kx * sin, kx * (cos * ox + sin * oy) + sw / 2 + PAD,
              -ky * sin, ky * cos, ky * (cos * oy - sin * ox) + sh / 2 + PAD)
    layer = source.transform((x1 - x0, y1 - y0), Image.Transform.AFFINE, matrix, Image.Resampling.BICUBIC)
    if state["opacity"] < 1:
        layer.putalpha(layer.getchannel("A").point(lambda v: round(v * state["opacity"])))
    under = Image.fromarray(np.ascontiguousarray(pixels[y0:y1, x0:x1]))
    pixels[y0:y1, x0:x1] = np.asarray(Image.alpha_composite(under, layer))


def main(job_path: str) -> None:
    work = Path(job_path).resolve().parent
    job = json.loads(Path(job_path).read_text(encoding="utf-8"))
    if "figure" in job:
        sys.exit(figure_main(work, job))

    import manim as m
    import numpy as np
    from manim.utils import rate_functions as rf

    m.config.media_dir = str(work / "media")
    m.config.pixel_width = int(job["width"])
    m.config.pixel_height = int(job["height"])
    m.config.frame_rate = int(job["fps"])
    m.config.frame_width = float(job.get("frame_width", 8.0 * 16 / 9))
    m.config.frame_height = float(job.get("frame_height", 8.0))
    m.config.background_color = job["background"]
    m.config.disable_caching = True
    m.config.write_to_movie = True
    m.config.format = "mp4"
    m.config.output_file = "slide"
    m.config.verbosity = "WARNING"
    m.config.progress_bar = "none"

    tex_template = m.TexTemplate(
        documentclass=r"\documentclass[preview]{standalone}",
        preamble="\n".join([
            r"\usepackage{amsmath}", r"\usepackage{amssymb}", r"\usepackage{mathrsfs}",
            r"\usepackage{xcolor}",  # \textcolor in texts and formulas
            # French guillemets exist only in T1 fonts; draw them from math symbols.
            r"\DeclareUnicodeCharacter{00AB}{\mbox{$\scriptstyle\ll$\,}}",
            r"\DeclareUnicodeCharacter{00BB}{\mbox{\,$\scriptstyle\gg$}}",
        ]),
    )

    easings = {name: getattr(rf, name) for name in (
        "smooth", "linear", "rush_into", "rush_from", "there_and_back",
        "ease_in_out_cubic", "ease_in_cubic", "ease_out_cubic", "ease_out_back")}
    shifts = {"none": None, "up": m.UP * 0.5, "down": m.DOWN * 0.5,
              "left": m.LEFT * 0.5, "right": m.RIGHT * 0.5}

    pixels_per_unit = int(job["height"]) / m.config.frame_height

    class Picture(m.ImageMobject):
        """Placed and drawn by draw_picture from its ``state``; Manim only keeps its rank."""

        def __init__(self, obj: dict):
            super().__init__(np.zeros((2, 2, 4), dtype=np.uint8))
            self.obj = obj
            own = [a for a in slide["timeline"] if a["target"] == obj["id"]]
            self.unit_px = PICTURE_UNITS * float(obj["scale"]) * pixels_per_unit
            self.levels = picture_levels(work / "pictures" / f"{obj['asset']}.webp",
                                         largest_scale(own) * self.unit_px)
            self.state = picture_state([], obj["position"], obj["scale"], (0, 0), 0, easings)

    class PictureCamera(m.Camera):
        def display_image_mobject(self, image_mobject, pixel_array) -> None:
            state = image_mobject.state
            if state is None:
                return
            x, y = image_mobject.obj["position"]
            w, h = (n - 2 * PAD for n in image_mobject.levels[0].size)
            k = image_mobject.unit_px * state["scale"] / max(w, h)
            draw_picture(pixel_array, image_mobject.levels,
                         (pixel_array.shape[1] / 2 + (x + state["dx"]) * pixels_per_unit,
                          pixel_array.shape[0] / 2 - (y + state["dy"]) * pixels_per_unit),
                         (w * k, h * k), state)

    class PictureTrack(m.Animation):
        """All the effects of one picture, over the whole slide."""

        def __init__(self, picture, items: list[dict], total: float):
            self.items = items
            super().__init__(picture, run_time=total, rate_func=rf.linear)
            self.interpolate(0)

        def begin(self) -> None:
            self.interpolate(0)

        def interpolate(self, alpha: float) -> None:
            obj = self.mobject.obj
            self.mobject.state = picture_state(
                self.items, obj["position"], obj["scale"], (m.config.frame_width, m.config.frame_height),
                alpha * self.run_time, easings)

        def update_mobjects(self, dt: float) -> None:
            pass

        def finish(self) -> None:
            self.interpolate(1)

        def clean_up_from_scene(self, scene) -> None:
            pass

    def build_object(obj: dict):
        if obj["type"] == "image":
            return Picture(obj)
        x, y = obj["position"]
        if obj["type"] == "math":
            # The object's colour goes to the parts without a \textcolor of their own.
            mob = m.MathTex(obj["latex"], tex_template=tex_template, color=obj["color"])
        elif obj["type"] == "text":
            # The box width is on-screen units after scaling, so the text reflows
            # instead of overflowing when the object is scaled up.
            width_pt = float(obj["width"]) / (float(obj["scale"]) * UNITS_PER_PT)
            align = r"\raggedright" if obj["align"] == "left" else r"\centering"
            body = (rf"\begin{{minipage}}{{{width_pt:.2f}pt}}\setlength{{\parindent}}{{0pt}}"
                    rf"\setlength{{\parskip}}{{4pt}}{align}{{}}{obj['text']}\end{{minipage}}")
            mob = m.Tex(body, tex_template=tex_template, tex_environment=None, color=obj["color"])
        elif obj["type"] == "figure":
            return build_figure(obj, x, y)
        else:  # pragma: no cover - schema forbids it
            raise ValueError(f"unknown object type {obj['type']!r}")
        mob.scale(obj["scale"])
        mob.move_to([x, y, 0.0])  # Manim points are 3D
        if obj["type"] == "text" and obj["align"] == "left":
            # The glyphs' bounding box ignores the empty end of short lines: put the
            # text's left edge on the box's left edge, as the editor preview does.
            mob.shift(m.RIGHT * ((x - float(obj["width"]) / 2) - mob.get_left()[0]))
        return mob

    def build_figure(obj: dict, x: float, y: float):
        """TikZ keeps its own colours and line widths: load the SVG as is, then size it
        so one TeX point is UNITS_PER_PT units (as for text), strokes included."""
        try:
            svg = compile_figure(work, obj["tikz"], obj["color"])
        except FigureError as e:
            raise RuntimeError(f"figure {obj['id']}: {e}") from None
        mob = m.SVGMobject(str(svg), height=None, should_center=False)
        # Centre the figure's TikZ frame (the SVG's viewBox, as the editor shows it), not its
        # drawing: steps sharing a \useasboundingbox then line up. Manim flips y about the
        # drawing's centre c, so the SVG point (u, v) lands at (u, 2*c_y - v).
        box = re.search(r"viewBox=['\"]([^'\"]+)['\"]", svg.read_text(encoding="utf-8"))
        c = mob.get_center()
        if box:
            vx, vy, vw, vh = (float(n) for n in re.split(r"[,\s]+", box.group(1).strip()))
            frame_centre = np.array([vx + vw / 2, 2 * c[1] - (vy + vh / 2), 0.0])
        else:  # pragma: no cover - dvisvgm always writes one
            frame_centre = c
        mob.shift(-frame_centre)
        k = UNITS_PER_PT * float(obj["scale"])
        mob.scale(k, about_point=m.ORIGIN)
        for part in mob.family_members_with_points():
            part.set_stroke(width=part.get_stroke_width() * k / STROKE_UNITS, family=False)
        mob.shift([x, y, 0.0])
        return mob

    highlight = "#F7D96F"  # Manim's YELLOW; the browser preview uses the same default
    emphasis = {"Indicate", "Circumscribe", "Flash", "Wiggle", "FocusOn", "ApplyWave", "Blink",
                "ShowPassingFlash"}
    edges = {"none": m.DOWN, "up": m.UP, "down": m.DOWN, "left": m.LEFT, "right": m.RIGHT}
    transforms = {"TransformMatchingShapes", "ReplacementTransform", "FadeTransform"}

    def build_effect(item: dict, mob):
        name = item["effect"]
        params = item.get("params") or {}
        kw = {"run_time": float(item["duration"])}
        # Emphasis effects keep Manim's own motion (e.g. Indicate goes there and back);
        # a user easing would leave the object stuck in its highlighted state.
        if name not in emphasis:
            kw["rate_func"] = easings[item["easing"]]
        color = params.get("color")
        shift = shifts[params.get("shift", "none")]
        scale = params.get("scale")
        if name in ("FadeIn", "FadeOut"):
            return getattr(m, name)(mob, shift=shift, **kw) if shift is not None else getattr(m, name)(mob, **kw)
        if name == "Indicate":
            return m.Indicate(mob, color=color or highlight, scale_factor=scale or 1.2, **kw)
        if name in ("Circumscribe", "Flash", "FocusOn"):
            return getattr(m, name)(mob, color=color or highlight, **kw)
        if name == "Wiggle":
            return m.Wiggle(mob, scale_value=scale or 1.1, **kw)
        if name == "GrowFromEdge":
            return m.GrowFromEdge(mob, edges[params.get("shift", "none")], **kw)
        if name == "FadeToColor":
            return m.FadeToColor(mob, color or highlight, **kw)
        if name == "ShowPassingFlash":
            # A flash of light running along a line under the object.
            line = m.Underline(mob, color=color or highlight, stroke_width=6)
            return m.ShowPassingFlash(line, time_width=0.5, **kw)
        if name == "Blink":
            return m.Blink(mob, blinks=2, **kw)
        if name == "DrawInOrder":
            return DrawInOrder(mob, **kw)
        if name in ("Write", "Create", "GrowFromCenter", "DrawBorderThenFill", "Unwrite",
                    "Uncreate", "ShrinkToCenter", "ApplyWave", "SpinInFromNothing", "SpiralIn",
                    "AddTextLetterByLetter"):
            return getattr(m, name)(mob, **kw)
        raise ValueError(f"unknown effect {name!r}")  # pragma: no cover - schema forbids it

    class Timed(m.Animation):
        """Run ``inner`` from ``start`` for its run_time, inside one play() lasting ``total``.

        This lets overlapping timeline items with arbitrary start times play in a
        single ``Scene.play`` call. Effects that bring a mobject in, and effects whose
        mobject is a helper shape (Circumscribe, Flash, FocusOn), are begun at time 0 so
        their mobject stays invisible until the item starts. Other effects are begun
        when their start time is reached, so they see the object's state at that moment.
        """

        def __init__(self, inner, start: float, total: float, target):
            self.inner = inner
            self.start = start
            self.end = start + inner.run_time
            self.early = inner.is_introducer() or inner.mobject is not target
            self.started = False
            self.done = False
            super().__init__(inner.mobject, run_time=total, rate_func=rf.linear,
                             introducer=inner.is_introducer(), suspend_mobject_updating=False)

        def _ensure_started(self) -> None:
            if not self.started:
                self.inner.begin()
                self.started = True

        def begin(self) -> None:
            if self.early:
                self._ensure_started()

        def interpolate(self, alpha: float) -> None:
            t = alpha * self.run_time
            if t < self.start:
                return
            self._ensure_started()
            if t >= self.end:
                if not self.done:
                    self.inner.finish()
                    self.done = True
                return
            self.inner.interpolate((t - self.start) / self.inner.run_time)

        def update_mobjects(self, dt: float) -> None:
            if self.started and not self.done:
                self.inner.update_mobjects(dt)

        def finish(self) -> None:
            self._ensure_started()
            if not self.done:
                self.inner.finish()
                self.done = True

        def _setup_scene(self, scene) -> None:
            # Compound effects (Succession, e.g. Circumscribe) keep the scene to set up
            # their parts; an introducer's own setup adds its mobject.
            self.inner._setup_scene(scene)

        def clean_up_from_scene(self, scene) -> None:
            self.inner.clean_up_from_scene(scene)

    class DrawInOrder(m.Animation):
        """Draw an object part by part, in the order of its source, at a steady pen speed.

        A TikZ figure's SVG keeps the drawing order of the code, so axes drawn first are
        traced first. Each part gets a share of the time in proportion to its length:
        lines are traced, filled shapes (areas, letters) fade in during their share.
        """

        def __init__(self, mob, **kw):
            super().__init__(mob, introducer=True, **kw)

        def begin(self) -> None:
            self.parts = self.mobject.family_members_with_points()
            self.full = [p.copy() for p in self.parts]
            self.filled = [p.get_fill_opacity() > 0.01 for p in self.parts]
            lengths = []
            for p, filled in zip(self.parts, self.filled):
                pts = p.points
                if filled or len(pts) < 8:
                    lengths.append(max(p.width, p.height) * 2)
                else:  # sum of the distances between successive anchors
                    lengths.append(float(np.linalg.norm(np.diff(pts[::4], axis=0), axis=1).sum()))
            share = np.maximum(np.array(lengths, dtype=float), 1e-3)
            share /= share.sum()
            ends = np.cumsum(share)
            self.windows = list(zip(ends - share, ends))
            super().begin()

        def interpolate_mobject(self, alpha: float) -> None:
            for part, full, filled, (a, b) in zip(self.parts, self.full, self.filled, self.windows):
                k = min(1.0, max(0.0, (alpha - a) / (b - a)))
                if filled:
                    part.set_fill(opacity=full.get_fill_opacity() * k, family=False)
                    part.set_stroke(opacity=full.get_stroke_opacity() * k, family=False)
                else:
                    part.pointwise_become_partial(full, 0, k)

    class Transforming(m.Animation):
        """A transform of one object into another, inside the slide's single play().

        Manim's transforms read the source's shape when they are built and swap the two
        objects in the scene when they end; here both happen at the item's own times.
        The objects drawn each frame are recomputed after each swap (the Cairo renderer
        draws only the "moving" objects it listed when the play began).
        """

        def __init__(self, item: dict, source, target, total: float):
            self.item = item
            self.source = source
            self.target_mob = target
            self.start = float(item["start"])
            self.end = self.start + float(item["duration"])
            self.inner = None
            self.done = False
            self.scene = None
            super().__init__(source, run_time=total, rate_func=rf.linear)

        def _setup_scene(self, scene) -> None:
            self.scene = scene

        def begin(self) -> None:
            pass

        def _redraw_list(self) -> None:
            s = self.scene
            s.moving_mobjects = s.get_moving_mobjects(*s.animations)

        def interpolate(self, alpha: float) -> None:
            t = alpha * self.run_time
            if t < self.start or self.scene is None:
                return
            if self.inner is None:
                cls = getattr(m, self.item["effect"])
                self.inner = cls(self.source, self.target_mob, run_time=float(self.item["duration"]),
                                 rate_func=easings[self.item["easing"]])
                self.inner._setup_scene(self.scene)
                self.inner.begin()
                if isinstance(self.inner, m.FadeTransform):
                    # It animates a group of the source and a copy of the target, and removes
                    # that group when it ends: the group stands in for the source meanwhile.
                    self.scene.remove(self.source)
                    self.scene.add(self.inner.mobject)
                self._redraw_list()
            if t >= self.end:
                if not self.done:
                    self.inner.finish()
                    self.inner.clean_up_from_scene(self.scene)
                    self.done = True
                    self._redraw_list()
                return
            self.inner.interpolate((t - self.start) / (self.end - self.start))

        def update_mobjects(self, dt: float) -> None:
            pass

        def finish(self) -> None:
            self.interpolate(1.0)

        def clean_up_from_scene(self, scene) -> None:
            pass  # done at the transform's own end

    slide = job["slide"]
    total = float(job["total"])
    enter_effects = set(job["enter_effects"])

    pictures = {o["id"] for o in slide["objects"] if o["type"] == "image"}

    class SlideScene(m.Scene):
        def get_moving_mobjects(self, *animations):
            # A picture can hide what is behind it, so the order of the objects must hold: Manim
            # paints what does not move first, whatever its rank. Here everything is painted again.
            return list(self.mobjects) if pictures else super().get_moving_mobjects(*animations)

        def construct(self) -> None:
            mobs = {o["id"]: build_object(o) for o in slide["objects"]}
            if pictures:  # the slide's order, from back to front; under helper shapes (rank 0)
                for rank, mob in enumerate(mobs.values()):
                    mob.set_z_index(rank - len(mobs))
            items = sorted(slide["timeline"], key=lambda a: a["start"])
            first_role = {}
            for item in items:
                first_role.setdefault(item["target"], item["effect"])
            introduced = {t for t, eff in first_role.items() if eff in enter_effects and t not in pictures}
            # Objects that a transform turns another one into appear through it.
            introduced |= {a["params"]["into"] for a in items if a["effect"] in transforms}
            # Objects without an "in" effect are on screen from the start.
            for oid, mob in mobs.items():
                if oid not in introduced:
                    self.add(mob)
            if not items:
                self.wait(total)
                return
            tracks = []
            for oid in pictures & set(first_role):
                tracks.append(PictureTrack(mobs[oid], [a for a in items if a["target"] == oid], total))
            timed = [Transforming(a, mobs[a["target"]], mobs[a["params"]["into"]], total)
                     if a["effect"] in transforms else
                     Timed(build_effect(a, mobs[a["target"]]), float(a["start"]), total, mobs[a["target"]])
                     for a in items if a["target"] not in pictures]
            self.play(*tracks, *timed, run_time=total)

    scene = SlideScene(camera_class=PictureCamera) if pictures else SlideScene()
    scene.render()
    video = Path(scene.renderer.file_writer.movie_file_path)
    (work / "result.json").write_text(json.dumps({"video": str(video.relative_to(work))}))


if __name__ == "__main__":
    main(sys.argv[1])
