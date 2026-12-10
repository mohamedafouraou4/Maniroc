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
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

RUNTIME_VERSION = 3  # bump when output for the same input changes (busts render cache)

# Size of one TeX point in Manim units at the default font size (48), measured
# with Manim 0.22. Text boxes are given in units and converted to points.
UNITS_PER_PT = 0.04981


def main(job_path: str) -> None:
    work = Path(job_path).resolve().parent
    job = json.loads(Path(job_path).read_text(encoding="utf-8"))

    import manim as m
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

    def build_object(obj: dict):
        x, y = obj["position"]
        if obj["type"] == "math":
            mob = m.MathTex(obj["latex"], tex_template=tex_template)
        elif obj["type"] == "text":
            # The box width is on-screen units after scaling, so the text reflows
            # instead of overflowing when the object is scaled up.
            width_pt = float(obj["width"]) / (float(obj["scale"]) * UNITS_PER_PT)
            align = r"\raggedright" if obj["align"] == "left" else r"\centering"
            body = (rf"\begin{{minipage}}{{{width_pt:.2f}pt}}\setlength{{\parindent}}{{0pt}}"
                    rf"\setlength{{\parskip}}{{4pt}}{align}{{}}{obj['text']}\end{{minipage}}")
            mob = m.Tex(body, tex_template=tex_template, tex_environment=None)
        else:  # pragma: no cover - schema forbids it
            raise ValueError(f"unknown object type {obj['type']!r}")
        mob.set_color(obj["color"])
        mob.scale(obj["scale"])
        mob.move_to([x, y, 0.0])  # Manim points are 3D
        if obj["type"] == "text" and obj["align"] == "left":
            # The glyphs' bounding box ignores the empty end of short lines: put the
            # text's left edge on the box's left edge, as the editor preview does.
            mob.shift(m.RIGHT * ((x - float(obj["width"]) / 2) - mob.get_left()[0]))
        return mob

    highlight = "#F7D96F"  # Manim's YELLOW; the browser preview uses the same default
    emphasis = {"Indicate", "Circumscribe", "Flash", "Wiggle", "FocusOn", "ApplyWave"}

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
        if name in ("Write", "Create", "GrowFromCenter", "DrawBorderThenFill", "Unwrite",
                    "Uncreate", "ShrinkToCenter", "ApplyWave"):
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

    slide = job["slide"]
    total = float(job["total"])
    enter_effects = set(job["enter_effects"])

    class SlideScene(m.Scene):
        def construct(self) -> None:
            mobs = {o["id"]: build_object(o) for o in slide["objects"]}
            items = sorted(slide["timeline"], key=lambda a: a["start"])
            first_role = {}
            for item in items:
                first_role.setdefault(item["target"], item["effect"])
            introduced = {t for t, eff in first_role.items() if eff in enter_effects}
            # Objects without an "in" effect are on screen from the start.
            for oid, mob in mobs.items():
                if oid not in introduced:
                    self.add(mob)
            if not items:
                self.wait(total)
                return
            timed = [Timed(build_effect(a, mobs[a["target"]]), float(a["start"]), total, mobs[a["target"]])
                     for a in items]
            self.play(*timed, run_time=total)

    scene = SlideScene()
    scene.render()
    video = Path(scene.renderer.file_writer.movie_file_path)
    (work / "result.json").write_text(json.dumps({"video": str(video.relative_to(work))}))


if __name__ == "__main__":
    main(sys.argv[1])
