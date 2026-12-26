"""Project document format (version 1), validated on every save and render.

Unknown fields are rejected everywhere. Positions are [x, y] in Manim units,
origin at the centre. The frame is 14.2 x 8 units in 16:9 and 8 x 14.2 units
in 9:16 (vertical, for Instagram Reels and similar).

Older documents are upgraded on load: the Arabic-era ``font`` of text objects
and the ``language`` setting are dropped.
"""

from __future__ import annotations

import math
from typing import Annotated, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .latex import MAX_FIGURE_LENGTH, check_figure, check_latex, check_text

Id = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,32}$")]
AssetId = Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
Color = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
Coord = Annotated[float, Field(ge=-8.0, le=8.0)]

MAX_SLIDE_SECONDS = 600.0
MAX_AUDIO_SECONDS = 3600.0

Aspect = Literal["16:9", "9:16"]
FRAME_LONG = 8.0 * 16 / 9  # 14.22 units


def frame_size(aspect: str) -> tuple[float, float]:
    """(width, height) of the visible frame in Manim units."""
    return (FRAME_LONG, 8.0) if aspect == "16:9" else (8.0, FRAME_LONG)

Easing = Literal[
    "smooth", "linear", "rush_into", "rush_from", "there_and_back",
    "ease_in_out_cubic", "ease_in_cubic", "ease_out_cubic", "ease_out_back",
]

# effect name -> role. "in" effects bring an object on screen, "out" effects
# remove it, "emphasis" effects act on an object that is already visible, and
# "transform" effects turn the object into another one (params.into), which
# appears through it.
EFFECTS: dict[str, str] = {
    "Write": "in",
    "Create": "in",
    "FadeIn": "in",
    "GrowFromCenter": "in",
    "GrowFromEdge": "in",
    "SpinInFromNothing": "in",
    "SpiralIn": "in",
    "AddTextLetterByLetter": "in",
    "DrawInOrder": "in",  # Maniroc's own: drawn part by part in source order (runtime.DrawInOrder)
    "DrawBorderThenFill": "in",
    "FadeOut": "out",
    "Unwrite": "out",
    "Uncreate": "out",
    "ShrinkToCenter": "out",
    "Indicate": "emphasis",
    "Circumscribe": "emphasis",
    "Flash": "emphasis",
    "Wiggle": "emphasis",
    "FocusOn": "emphasis",
    "ApplyWave": "emphasis",
    "Blink": "emphasis",
    "FadeToColor": "emphasis",
    "ShowPassingFlash": "emphasis",
    "TransformMatchingShapes": "transform",
    "ReplacementTransform": "transform",
    "FadeTransform": "transform",
}
# Effects made for pictures (runtime.picture_state draws them); other objects do not have them.
PICTURE_ONLY: dict[str, str] = {
    "SlideIn": "in",
    "DropIn": "in",
    "BounceIn": "in",
    "ZoomIn": "in",
    "WipeIn": "in",
    "FlipIn": "in",
    "SlowZoom": "emphasis",  # keeps its final size
    "Pulse": "emphasis",
    "Shake": "emphasis",
    "Swing": "emphasis",
    "Float": "emphasis",
    "SlideOut": "out",
    "ZoomOut": "out",
    "WipeOut": "out",
    "SpinOut": "out",
    "FlipOut": "out",
}
EFFECTS |= PICTURE_ONLY
# Every effect a picture can have: the others draw strokes or letters, which it has not.
PICTURE_EFFECTS = {*PICTURE_ONLY, "FadeIn", "GrowFromCenter", "SpinInFromNothing", "Blink", "FadeOut",
                   "ShrinkToCenter"}
EffectName = Literal[tuple(EFFECTS)]  # type: ignore[valid-type]

class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MathObject(Strict):
    id: Id
    type: Literal["math"]
    latex: Annotated[str, Field(min_length=1, max_length=2000)]
    position: tuple[Coord, Coord] = (0.0, 0.0)
    scale: Annotated[float, Field(ge=0.1, le=5.0)] = 1.0
    color: Color = "#ffffff"

    @field_validator("latex")
    @classmethod
    def _latex_allowed(cls, v: str) -> str:
        errors = check_latex(v)
        if errors:
            first = errors[0]
            raise ValueError(f"latex:{first.code}:{first.position}:{first.detail}")
        return v


class TextObject(Strict):
    """A block of LaTeX text with inline $...$ math, wrapped at ``width`` units."""

    id: Id
    type: Literal["text"]
    text: Annotated[str, Field(min_length=1, max_length=2000)]
    width: Annotated[float, Field(ge=1.0, le=14.0)] = 10.0
    align: Literal["left", "center"] = "center"
    position: tuple[Coord, Coord] = (0.0, 0.0)
    scale: Annotated[float, Field(ge=0.1, le=5.0)] = 1.0
    color: Color = "#ffffff"

    @model_validator(mode="before")
    @classmethod
    def _upgrade(cls, data):
        if isinstance(data, dict) and "font" in data:
            data = {k: v for k, v in data.items() if k != "font"}
        return data

    @field_validator("text")
    @classmethod
    def _text_allowed(cls, v: str) -> str:
        errors = check_text(v)
        if errors:
            first = errors[0]
            raise ValueError(f"latex:{first.code}:{first.position}:{first.detail}")
        return v


class FigureObject(Strict):
    """A TikZ picture (pgfplots allowed). ``color`` is the default ink: TikZ draws in it
    unless the figure names its own colours."""

    id: Id
    type: Literal["figure"]
    tikz: Annotated[str, Field(min_length=1, max_length=MAX_FIGURE_LENGTH)]
    position: tuple[Coord, Coord] = (0.0, 0.0)
    scale: Annotated[float, Field(ge=0.1, le=5.0)] = 1.0
    color: Color = "#ffffff"

    @field_validator("tikz")
    @classmethod
    def _tikz_allowed(cls, v: str) -> str:
        errors = check_figure(v)
        if errors:
            first = errors[0]
            raise ValueError(f"latex:{first.code}:{first.position}:{first.detail}")
        return v


class ImageObject(Strict):
    """An uploaded picture. At scale 1 its longest side is runtime.PICTURE_UNITS units."""

    id: Id
    type: Literal["image"]
    asset: AssetId
    name: Annotated[str, Field(max_length=120)] = ""  # the file's, shown in the timeline
    position: tuple[Coord, Coord] = (0.0, 0.0)
    scale: Annotated[float, Field(ge=0.1, le=10.0)] = 1.0  # a tall photo must be able to fill a wide frame
    color: Color = "#ffffff"  # common to all objects; a picture does not use it


SlideObject = Annotated[Union[MathObject, TextObject, FigureObject, ImageObject], Field(discriminator="type")]


class EffectParams(Strict):
    color: Color | None = None
    shift: Literal["none", "up", "down", "left", "right"] = "none"
    scale: Annotated[float, Field(ge=0.2, le=3.0)] | None = None
    into: Id | None = None  # transform effects: the object this one becomes


class TimelineItem(Strict):
    id: Id
    effect: EffectName
    target: Id
    start: Annotated[float, Field(ge=0.0, le=MAX_SLIDE_SECONDS)]
    duration: Annotated[float, Field(ge=0.1, le=60.0)]
    easing: Easing = "smooth"
    params: EffectParams = Field(default_factory=EffectParams)

    @property
    def end(self) -> float:
        return self.start + self.duration

    @property
    def role(self) -> str:
        return EFFECTS[self.effect]


class AudioClip(Strict):
    """Part of an uploaded or recorded audio file, placed on the slide's audio track."""

    id: Id
    asset: AssetId
    start: Annotated[float, Field(ge=0.0, le=MAX_SLIDE_SECONDS)]
    trim: Annotated[float, Field(ge=0.0, le=MAX_AUDIO_SECONDS)] = 0.0  # seconds skipped at the file's start
    duration: Annotated[float, Field(ge=0.1, le=MAX_SLIDE_SECONDS)]
    volume: Annotated[float, Field(ge=0.0, le=2.0)] = 1.0

    @property
    def end(self) -> float:
        return self.start + self.duration


class Slide(Strict):
    id: Id
    title: Annotated[str, Field(max_length=200)] = ""
    notes: Annotated[str, Field(max_length=5000)] = ""  # script to read while recording
    objects: Annotated[list[SlideObject], Field(max_length=50)] = Field(default_factory=list)
    timeline: Annotated[list[TimelineItem], Field(max_length=200)] = Field(default_factory=list)
    audio: Annotated[list[AudioClip], Field(max_length=20)] = Field(default_factory=list)
    duration: Literal["auto"] | Annotated[float, Field(gt=0.0, le=MAX_SLIDE_SECONDS)] = "auto"

    @model_validator(mode="after")
    def _consistent(self) -> "Slide":
        ids = [o.id for o in self.objects] + [a.id for a in self.timeline] + [c.id for c in self.audio]
        if len(ids) != len(set(ids)):
            raise ValueError("slide:duplicate_id")
        object_ids = {o.id for o in self.objects}
        pictures = {o.id for o in self.objects if o.type == "image"}
        by_target: dict[str, list[TimelineItem]] = {}
        for item in self.timeline:
            if item.target not in object_ids:
                raise ValueError(f"timeline:unknown_target:{item.id}")
            if item.end > MAX_SLIDE_SECONDS:
                raise ValueError(f"timeline:too_long:{item.id}")
            if item.effect not in PICTURE_EFFECTS if item.target in pictures else item.effect in PICTURE_ONLY:
                raise ValueError(f"timeline:wrong_effect:{item.id}")
            by_target.setdefault(item.target, []).append(item)
        for target, items in by_target.items():
            items.sort(key=lambda a: a.start)
            for prev, cur in zip(items, items[1:]):
                if cur.start < prev.end - 1e-9:
                    raise ValueError(f"timeline:overlap:{prev.id}:{cur.id}")
            roles = [a.role for a in items]
            # An "in" effect can only be the object's first effect, and nothing
            # may follow an "out" or a "transform" effect.
            if "in" in roles[1:]:
                raise ValueError(f"timeline:enter_not_first:{target}")
            if "out" in roles[:-1] or "transform" in roles[:-1]:
                raise ValueError(f"timeline:after_exit:{target}")
        # A transform brings its "into" object on screen: that object has no entrance of
        # its own, comes from one transform only, and its effects follow the transform.
        into_seen: set[str] = set()
        for item in self.timeline:
            if item.role != "transform":
                if item.params.into is not None:
                    raise ValueError(f"timeline:into_without_transform:{item.id}")
                continue
            into = item.params.into
            if into is None or into not in object_ids or into == item.target or into in into_seen or into in pictures:
                raise ValueError(f"timeline:bad_transform:{item.id}")
            into_seen.add(into)
            for other in by_target.get(into, []):
                if other.role == "in" or other.start < item.end - 1e-9:
                    raise ValueError(f"timeline:before_transform:{other.id}")
        for clip in self.audio:
            if clip.end > MAX_SLIDE_SECONDS:
                raise ValueError(f"audio:too_long:{clip.id}")
        if isinstance(self.duration, float) and self.timeline:
            if self.duration < max(a.end for a in self.timeline) - 1e-9:
                raise ValueError("slide:duration_shorter_than_timeline")
        return self

    def total_seconds(self, fps: int) -> float:
        """Slide length rounded up to a whole number of frames (at least 1 s).

        An automatic length lasts until the last effect or audio clip ends; a fixed
        length cuts audio that runs past it."""
        if self.duration == "auto":
            raw = max([a.end for a in self.timeline] + [c.end for c in self.audio], default=0.0)
            raw = max(raw, 1.0)
        else:
            raw = float(self.duration)
        return math.ceil(raw * fps - 1e-9) / fps


class ProjectSettings(Strict):
    aspect: Aspect = "16:9"
    resolution: Literal["480p", "720p", "1080p"] = "1080p"
    fps: Literal[15, 24, 30, 60] = 30
    background: Color = "#1e1e1e"

    @model_validator(mode="before")
    @classmethod
    def _upgrade(cls, data):
        if isinstance(data, dict) and "language" in data:
            data = {k: v for k, v in data.items() if k != "language"}
        return data


class ProjectDocument(Strict):
    version: Literal[1] = 1
    settings: ProjectSettings = Field(default_factory=ProjectSettings)
    slides: Annotated[list[Slide], Field(max_length=100)] = Field(default_factory=list)

    @model_validator(mode="after")
    def _unique_slides(self) -> "ProjectDocument":
        ids = [s.id for s in self.slides]
        if len(ids) != len(set(ids)):
            raise ValueError("project:duplicate_slide_id")
        return self

    def slide(self, slide_id: str) -> Slide | None:
        return next((s for s in self.slides if s.id == slide_id), None)


def new_document(aspect: str = "16:9") -> ProjectDocument:
    """Starter document: one slide that writes a formula."""
    return ProjectDocument(
        settings=ProjectSettings(aspect=aspect),
        slides=[
            Slide(
                id="s1",
                title="",
                objects=[MathObject(id="o1", type="math", latex=r"e^{i\pi} + 1 = 0")],
                timeline=[TimelineItem(id="a1", effect="Write", target="o1", start=0.0, duration=2.0)],
            )
        ]
    )
