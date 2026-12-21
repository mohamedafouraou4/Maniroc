"""Import a course written in the Maniroc LaTeX format into a project document.

The format (documented for tutors in frontend/public/guide/format-latex.md):

    \\title{Les sommes de Riemann}        project title (optional)
    \\format{16:9}                         or 9:16 / reel (optional)
    \\section{Introduction}                a title slide
    \\begin{slide}{Définition}             a slide with a title; \\begin{frame}{..} works too
      Text paragraphs with inline $math$.
      \\[ display math \\]                  also $$..$$, equation, align, gather (starred too)
      \\begin{itemize} \\item .. \\end{itemize}   one line per item; enumerate too
      \\begin{definition} .. \\end{definition}  theorem-like blocks get a bold label
      \\begin{center} .. \\end{center}      centred content
      \\pause  \\wait{2}                     pause before the next element (1 s, or seconds)
      \\effect{Write}                       entrance effect of the next element
      \\emphasize{Circumscribe}             emphasis on the previous element
      \\note{..}                            notes for the narration (shown while recording)
      \\begin{tikzpicture} .. \\end{tikzpicture}   a TikZ figure (pgfplots axis allowed)
      \\begin{figure} .. \\caption{..} \\end{figure}  its figures, then the caption as text
    \\end{slide}

Nothing here is executed or passed to TeX as is: each paragraph and formula
becomes a document object, checked by the same allowlist as in the editor.
Elements appear one after another, laid out top to bottom; a slide that would
overflow continues on a new slide.
"""

from __future__ import annotations

import bisect
import math
import re
from dataclasses import dataclass, field

from pydantic import ValidationError

from .latex import check_figure, check_latex, check_text
from .schema import (
    EFFECTS,
    FigureObject,
    MathObject,
    ProjectDocument,
    ProjectSettings,
    Slide,
    TextObject,
    TimelineItem,
    frame_size,
)

MAX_SOURCE = 300_000
MAX_SLIDES = 100
MAX_OBJECTS = 50

ENTER = sorted(k for k, r in EFFECTS.items() if r == "in")
EMPHASIS = sorted(k for k, r in EFFECTS.items() if r == "emphasis")

MATH_ENVS = {
    "equation": None, "equation*": None, "displaymath": None,
    "align": "aligned", "align*": "aligned", "eqnarray": "aligned", "eqnarray*": "aligned",
    "gather": "gathered", "gather*": "gathered", "multline": "gathered", "multline*": "gathered",
}
LIST_ENVS = {"itemize", "enumerate"}
THEOREM_ENVS = {
    "definition": "Définition", "theorem": "Théorème", "theoreme": "Théorème",
    "proposition": "Proposition", "lemma": "Lemme", "lemme": "Lemme",
    "corollary": "Corollaire", "corollaire": "Corollaire", "example": "Exemple",
    "exemple": "Exemple", "remark": "Remarque", "remarque": "Remarque",
    "proof": "Démonstration", "preuve": "Démonstration", "demonstration": "Démonstration",
    "property": "Propriété", "propriete": "Propriété", "exercise": "Exercice", "exercice": "Exercice",
    "method": "Méthode", "methode": "Méthode", "notation": "Notation",
}
# Layout commands with no meaning in a video: dropped. Those taking an argument skip it.
FLOAT_ENVS = {"figure", "figure*"}
IGNORED = {"centering", "noindent", "medskip", "bigskip", "smallskip", "vfill", "hfill",
           "newpage", "clearpage", "maketitle", "indent", "raggedright", "item"}
IGNORED_WITH_ARG = {"vspace", "hspace", "label", "vspace*", "hspace*"}
FIGURE_MAX_HEIGHT = 5.0  # units: an imported figure is scaled down to fit this tall
FIGURE_MIN_ROOM = 2.5  # units: less room left on a slide moves the figure to the next one
FIGURE_MIN_SCALE = 0.3
MATH_STRIP = re.compile(r"\\(?:label|tag)\*?\s*\{[^{}]*\}|\\nonumber\b|\\notag\b")

# Layout (Manim units). Text at scale 1 is 10 pt: 0.6 units per line, about 0.24 per character.
LINE_H = 0.6
CHAR_W = 0.24
GAP = 0.35
MARGIN = 0.6
TITLE_SCALE = 1.25
HOLD = 1.5  # seconds the finished slide stays on screen


@dataclass
class ImportIssue:
    code: str
    line: int
    detail: str = ""

    def as_dict(self) -> dict:
        return {"code": self.code, "line": self.line, "detail": self.detail}


class ImportFailed(Exception):
    def __init__(self, issues: list[ImportIssue]):
        super().__init__(f"{len(issues)} problem(s)")
        self.issues = issues


@dataclass
class Block:
    kind: str  # "text" | "math" | "figure"
    content: str
    pos: int
    align: str = "left"
    effect: str | None = None
    wait: float = 0.0
    emphasis: list[str] = field(default_factory=list)
    caption: bool = False  # a figure's caption: kept on the same slide as the figure


@dataclass
class SlideSpec:
    title: str
    pos: int
    blocks: list[Block] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    title_only: bool = False


class _Source:
    def __init__(self, text: str):
        self.text = text
        self.newlines = [i for i, c in enumerate(text) if c == "\n"]

    def line(self, pos: int) -> int:
        return bisect.bisect_right(self.newlines, pos - 1) + 1


def _strip_comments(src: str) -> str:
    """Blank out % comments, keeping every offset (so line numbers stay right)."""
    out = []
    for line in src.split("\n"):
        i = 0
        while True:
            j = line.find("%", i)
            if j == -1:
                break
            backslashes = len(line[:j]) - len(line[:j].rstrip("\\"))
            if backslashes % 2 == 0:
                line = line[:j] + " " * (len(line) - j)
                break
            i = j + 1
        out.append(line)
    return "\n".join(out)


def _read_group(s: str, i: int, end: int, open_ch: str = "{", close_ch: str = "}") -> tuple[str, int, int] | None:
    """Read a balanced {...} starting at s[i] (after optional spaces). Returns (content, start, after)."""
    while i < end and s[i] in " \t\n":
        i += 1
    if i >= end or s[i] != open_ch:
        return None
    depth = 0
    j = i
    while j < end:
        c = s[j]
        if c == "\\":
            j += 2
            continue
        if c == open_ch:
            depth += 1
        elif c == close_ch:
            depth -= 1
            if depth == 0:
                return s[i + 1 : j], i + 1, j + 1
        j += 1
    return None


def _find_end(s: str, env: str, i: int, end: int) -> tuple[int, int] | None:
    """Find the \\end{env} matching a \\begin{env} whose body starts at i. Returns (body_end, after)."""
    pat = re.compile(r"\\(begin|end)\s*\{" + re.escape(env) + r"\}")
    depth = 1
    for m in pat.finditer(s, i, end):
        depth += 1 if m.group(1) == "begin" else -1
        if depth == 0:
            return m.start(), m.end()
    return None


def _clean_text(t: str) -> str:
    t = t.replace("\\(", "$").replace("\\)", "$")
    t = re.sub(r"\\(?:centering|noindent|medskip|bigskip|smallskip|par)\b", " ", t)
    t = re.sub(r"[ \t\r\n]+", " ", t)
    return t.strip()


def _clean_math(t: str, env: str | None = None) -> str:
    t = MATH_STRIP.sub("", t).strip()
    wrapper = MATH_ENVS.get(env) if env else None
    if wrapper:
        t = f"\\begin{{{wrapper}}}{t}\\end{{{wrapper}}}"
    return re.sub(r"\s+", " ", t).strip()


class _Parser:
    def __init__(self, src: str):
        self.src = _Source(src)
        self.s = src
        self.issues: list[ImportIssue] = []

    def issue(self, code: str, pos: int, detail: str = "") -> None:
        self.issues.append(ImportIssue(code, self.src.line(pos), detail))

    # ---- slide bodies ---------------------------------------------------------

    def parse_body(self, i: int, end: int, slide: SlideSpec, align: str = "left") -> list[Block]:
        s = self.s
        blocks: list[Block] = []
        para: list[str] = []
        para_pos: int | None = None  # where the paragraph's first visible character is
        pending_effect: str | None = None
        pending_wait = 0.0

        def flush():
            nonlocal para, para_pos, pending_effect, pending_wait
            text = _clean_text("".join(para))
            if text:
                blocks.append(Block("text", text, para_pos if para_pos is not None else i, align,
                                    pending_effect, pending_wait))
                pending_effect, pending_wait = None, 0.0
            para, para_pos = [], None

        def add(block: Block):
            nonlocal pending_effect, pending_wait
            flush()
            block.effect, block.wait = pending_effect, pending_wait
            pending_effect, pending_wait = None, 0.0
            blocks.append(block)

        while i < end:
            c = s[i]
            if c == "\n":
                j = i + 1
                while j < end and s[j] in " \t\r":
                    j += 1
                if j < end and s[j] == "\n":  # blank line: paragraph break
                    flush()
                    i = j
                    continue
                para.append(" ")
                i += 1
                continue
            if s.startswith("\\[", i):
                close = s.find("\\]", i + 2, end)
                if close == -1:
                    self.issue("unclosed", i, "\\[")
                    return blocks
                flush()
                add(Block("math", _clean_math(s[i + 2 : close]), i, "center"))
                i = close + 2
                continue
            if s.startswith("$$", i):
                close = s.find("$$", i + 2, end)
                if close == -1:
                    self.issue("unclosed", i, "$$")
                    return blocks
                add(Block("math", _clean_math(s[i + 2 : close]), i, "center"))
                i = close + 2
                continue
            if c == "\\":
                m = re.compile(r"\\([A-Za-z]+\*?)").match(s, i)
                if m is None:  # control symbol: part of the text (\\, \%, \$ ...)
                    if para_pos is None:
                        para_pos = i
                    para.append(s[i : i + 2])
                    i += 2
                    continue
                name, after = m.group(1), m.end()
                if name == "begin":
                    g = _read_group(s, after, end)
                    if g is None:
                        self.issue("environment_name_missing", i, "\\begin")
                        i = after
                        continue
                    env, _, body_start = g
                    found = _find_end(s, env, body_start, end)
                    if found is None:
                        self.issue("unclosed", i, f"\\begin{{{env}}}")
                        return blocks
                    body_end, after_env = found
                    if env in MATH_ENVS:
                        add(Block("math", _clean_math(s[body_start:body_end], env), i, "center"))
                    elif env == "tikzpicture":
                        add(Block("figure", s[i:after_env].strip(), i, "center"))
                    elif env in FLOAT_ENVS:
                        # A float: its figures and caption, centred; placement options are dropped.
                        flush()
                        start_inner = body_start
                        opt = _read_group(s, body_start, body_end, "[", "]")
                        if opt is not None and s[body_start:opt[1] - 1].strip() == "":
                            start_inner = opt[2]
                        inner = self.parse_body(start_inner, body_end, slide, "center")
                        self._attach_pending(inner, pending_effect, pending_wait)
                        pending_effect, pending_wait = None, 0.0
                        blocks += inner
                    elif env in LIST_ENVS:
                        flush()
                        for k, (item, pos) in enumerate(self.items(body_start, body_end), start=1):
                            mark = f"{k}." if env == "enumerate" else "$\\bullet$"
                            inner = self.parse_body(pos, pos + len(item), slide, align)
                            for n, b in enumerate(inner):
                                if n == 0 and b.kind == "text":
                                    b.content = f"{mark} {b.content}"
                                if n == 0:
                                    b.effect = b.effect or pending_effect
                                    b.wait += pending_wait
                                    pending_effect, pending_wait = None, 0.0
                                blocks.append(b)
                    elif env == "center":
                        flush()
                        inner = self.parse_body(body_start, body_end, slide, "center")
                        self._attach_pending(inner, pending_effect, pending_wait)
                        pending_effect, pending_wait = None, 0.0
                        blocks += inner
                    elif env.lower() in THEOREM_ENVS:
                        flush()
                        label = THEOREM_ENVS[env.lower()]
                        opt = _read_group(s, body_start, body_end, "[", "]")
                        start_inner = body_start
                        if opt is not None:
                            label += f" ({_clean_text(opt[0])})"
                            start_inner = opt[2]
                        inner = self.parse_body(start_inner, body_end, slide, align)
                        heading = f"\\textbf{{{label}.}}"
                        if inner and inner[0].kind == "text":
                            inner[0].content = f"{heading} {inner[0].content}"
                        else:
                            inner.insert(0, Block("text", heading, i, align))
                        self._attach_pending(inner, pending_effect, pending_wait)
                        pending_effect, pending_wait = None, 0.0
                        blocks += inner
                    else:
                        self.issue("unsupported_environment", i, env)
                    i = after_env
                    continue
                if name in ("pause",):
                    flush()
                    pending_wait += 1.0
                    i = after
                    continue
                if name in ("wait", "effect", "emphasize", "note", "frametitle", "caption"):
                    g = _read_group(s, after, end)
                    if g is None:
                        self.issue("argument_missing", i, "\\" + name)
                        i = after
                        continue
                    arg, _, after_arg = g
                    arg_clean = arg.strip()
                    if name == "wait":
                        flush()
                        try:
                            seconds = float(arg_clean.replace(",", "."))
                            if not 0 <= seconds <= 60:
                                raise ValueError
                            pending_wait += seconds
                        except ValueError:
                            self.issue("bad_wait", i, arg_clean)
                    elif name == "effect":
                        flush()
                        if arg_clean in ENTER:
                            pending_effect = arg_clean
                        else:
                            self.issue("unknown_effect", i, arg_clean)
                    elif name == "emphasize":
                        flush()
                        if arg_clean not in EMPHASIS:
                            self.issue("unknown_emphasis", i, arg_clean)
                        elif not blocks:
                            self.issue("emphasize_without_element", i, arg_clean)
                        else:
                            blocks[-1].emphasis.append(arg_clean)
                    elif name == "note":
                        slide.notes.append(re.sub(r"\s+", " ", arg).strip())
                    elif name == "frametitle":
                        slide.title = _clean_text(arg)
                    elif name == "caption":
                        add(Block("text", f"\\textit{{{_clean_text(arg)}}}", i, "center", caption=True))
                    i = after_arg
                    continue
                if name == "par":
                    flush()
                    i = after
                    continue
                if name in IGNORED:
                    i = after
                    continue
                if name in IGNORED_WITH_ARG:
                    g = _read_group(s, after, end)
                    i = g[2] if g else after
                    continue
            # Ordinary text (unknown commands are caught later by the text check).
            if para_pos is None and not c.isspace():
                para_pos = i
            para.append(c)
            i += 1
        flush()  # a trailing \effect or \pause has nothing left to apply to
        return blocks

    @staticmethod
    def _attach_pending(blocks: list[Block], effect: str | None, wait: float) -> None:
        if blocks:
            blocks[0].effect = blocks[0].effect or effect
            blocks[0].wait += wait

    def items(self, i: int, end: int) -> list[tuple[str, int]]:
        """Split a list body at top-level \\item. Returns (text, absolute start) pairs."""
        s = self.s
        starts = []
        depth = 0
        j = i
        while j < end:
            c = s[j]
            if c == "\\":
                if re.compile(r"\\item\b").match(s, j) and depth == 0:
                    starts.append(j + 5)
                    j += 5
                    continue
                m = re.compile(r"\\(begin|end)\s*\{").match(s, j)
                if m:
                    depth += 1 if m.group(1) == "begin" else -1
                j += 2
                continue
            j += 1
        out = []
        for k, st in enumerate(starts):
            stop = starts[k + 1] - 5 if k + 1 < len(starts) else end
            if s.startswith("[", st):  # \item[label]
                g = _read_group(s, st, stop, "[", "]")
                if g:
                    st = g[2]
            out.append((s[st:stop], st))
        return out

    # ---- top level -------------------------------------------------------------

    def parse(self) -> tuple[str | None, str | None, list[SlideSpec]]:
        s = self.s
        title = None
        aspect = None
        slides: list[SlideSpec] = []
        top = re.compile(r"\\(title|format|section\*?|begin\s*\{(?:slide|frame)\})")
        i = 0
        while True:
            m = top.search(s, i)
            if m is None:
                break
            word = m.group(1)
            if word == "title":
                g = _read_group(s, m.end(), len(s))
                if g:
                    title = re.sub(r"\\[A-Za-z]+|[{}]", "", g[0]).strip()[:200] or None
                    i = g[2]
                else:
                    i = m.end()
            elif word == "format":
                g = _read_group(s, m.end(), len(s))
                value = g[0].strip().lower() if g else ""
                if value in ("16:9", "paysage", "landscape"):
                    aspect = "16:9"
                elif value in ("9:16", "reel", "reels", "portrait", "vertical"):
                    aspect = "9:16"
                else:
                    self.issue("bad_format", m.start(), value)
                i = g[2] if g else m.end()
            elif word.startswith("section"):
                g = _read_group(s, m.end(), len(s))
                if g:
                    spec = SlideSpec(_clean_text(g[0]), m.start(), title_only=True)
                    slides.append(spec)
                    i = g[2]
                else:
                    i = m.end()
            else:  # \begin{slide} or \begin{frame}
                env = "slide" if "slide" in word else "frame"
                found = _find_end(s, env, m.end(), len(s))
                if found is None:
                    self.issue("unclosed", m.start(), f"\\begin{{{env}}}")
                    break
                body_end, after = found
                body_start = m.end()
                opt = _read_group(s, body_start, body_end, "[", "]")  # beamer options
                if opt is not None:
                    body_start = opt[2]
                g = _read_group(s, body_start, body_end)
                slide_title = ""
                if g is not None and s[body_start:g[1] - 1].strip() == "":
                    slide_title = _clean_text(g[0])
                    body_start = g[2]
                spec = SlideSpec(slide_title, m.start())
                spec.blocks = self.parse_body(body_start, body_end, spec)
                slides.append(spec)
                i = after
        return title, aspect, slides


# ---- layout and timeline ----------------------------------------------------------


def _text_height(text: str, width: float, scale: float) -> float:
    chars_per_line = max(8, int(width / (CHAR_W * scale)))
    lines = 0
    for part in re.split(r"\\\\", text):
        # Inline math is narrower than its source; commands take no room.
        visible = re.sub(r"\\[A-Za-z]+", "", part)
        visible = re.sub(r"\$([^$]*)\$", lambda mm: "x" * max(1, len(mm.group(1)) // 2), visible)
        visible = visible.replace("{", "").replace("}", "")
        lines += max(1, math.ceil(len(visible) / chars_per_line))
    return lines * LINE_H * scale


def _math_height(latex: str, scale: float) -> float:
    rows = latex.count("\\\\") + 1
    tall = re.search(r"\\(d?frac|sum|prod|int|iint|oint|lim|binom|dbinom|underbrace|overbrace)", latex)
    per_row = 1.15 if tall else 0.75
    return rows * per_row * scale


def _figure_height(tikz: str) -> float:
    """Rough height of a TikZ figure at scale 1, in units, from its y coordinates (cm).
    Good enough to lay out a slide; the tutor resizes it in the editor if needed."""
    if re.search(r"\\begin\s*\{axis\}", tikz):
        height_cm = 5.7  # pgfplots' default axis height (207 pt)
        m = re.search(r"\bheight\s*=\s*([\d.]+)\s*cm", tikz)
        if m:
            height_cm = float(m.group(1))
        return height_cm * 1.417 + 0.6
    ys = [float(y) for y in re.findall(r"\(\s*-?[\d.]+\s*,\s*(-?[\d.]+)\s*\)", tikz) if y not in ("", ".", "-")]
    span = (max(ys) - min(ys)) if ys else 2.0
    scale = re.search(r"\\begin\s*\{tikzpicture\}\s*\[[^\]]*?\bscale\s*=\s*([\d.]+)", tikz)
    if scale:
        span *= float(scale.group(1))
    return max(1.0, span) * 1.417 + 0.6  # 1 cm = 28.45 pt = 1.417 units; plus labels


def _frame_key(tikz: str) -> str | None:
    """A figure's \\useasboundingbox, spaces removed: figures sharing one are steps of one drawing."""
    m = re.search(r"\\useasboundingbox([^;]*);", tikz)
    return re.sub(r"\s+", "", m.group(1)) if m else None


def _write_duration(latex: str) -> float:
    return round(min(3.0, max(1.0, 0.8 + len(latex) / 30)), 1)


def _build_slides(specs: list[SlideSpec], aspect: str, parser: _Parser) -> list[Slide]:
    width, height = frame_size(aspect)
    content_w = round(width - 2 * MARGIN - 0.4, 2)
    top = height / 2 - MARGIN
    bottom = -height / 2 + MARGIN
    out: list[Slide] = []

    for spec in specs:
        if spec.title_only:
            pieces = [("title", spec)]
        else:
            pieces = [("body", spec)]
        for kind, sp in pieces:
            blocks = list(sp.blocks)
            part = 0
            while True:
                objects: list = []
                timeline: list[TimelineItem] = []
                ids = {"o": 0, "a": 0}

                def oid(prefix: str) -> str:
                    ids[prefix] += 1
                    return f"{prefix}{ids[prefix]}"

                t = 0.0
                y = top
                if kind == "title":
                    o = oid("o")
                    if _title_object(parser, sp, objects, o, f"\\textbf{{{sp.title}}}", content_w, 1.8, 0.3):
                        timeline.append(TimelineItem(id=oid("a"), effect="Write", target=o, start=0.0, duration=1.5))
                    t = 1.5
                    blocks = []
                elif sp.title:
                    o = oid("o")
                    title = sp.title + (" (suite)" if part else "")
                    h = _text_height(title, content_w, TITLE_SCALE)
                    if _title_object(parser, sp, objects, o, f"\\textbf{{{title}}}", content_w, TITLE_SCALE,
                                     round(y - h / 2, 2)):
                        timeline.append(TimelineItem(id=oid("a"), effect="FadeIn", target=o, start=0.0, duration=0.8))
                    y -= h + GAP * 1.6
                    t = 1.0
                placed = 0
                # The last figure placed on this slide: the next figures with the same
                # \useasboundingbox are later steps of it, drawn on top at the same place.
                last_fig: tuple[str, float, float] | None = None  # (frame key, centre y, scale)
                while blocks and len(objects) < MAX_OBJECTS - 1:
                    b = blocks[0]
                    fig_scale = 1.0
                    key = _frame_key(b.content) if b.kind == "figure" else None
                    step = last_fig is not None and key is not None and key == last_fig[0]
                    if b.kind == "math":
                        h = _math_height(b.content, 1.0)
                    elif step:
                        h = 0.0  # on top of the previous step
                        fig_scale = last_fig[2]
                    elif b.kind == "figure":
                        # Shrink the figure into the room left (keeping its caption with it),
                        # unless too little is left: then it starts the next slide.
                        natural = _figure_height(b.content)
                        # The caption comes after the drawing's other steps.
                        rest = iter(blocks[1:])
                        nxt = next(rest, None)
                        while nxt is not None and nxt.kind == "figure" and key and _frame_key(nxt.content) == key:
                            nxt = next(rest, None)
                        reserve = (_text_height(nxt.content, content_w, 1.0) + GAP
                                   if nxt is not None and nxt.caption else 0.0)
                        room = y - bottom - reserve
                        # Too little room, even at the smallest scale (with its caption): next slide.
                        if placed and (room < FIGURE_MIN_ROOM or natural * FIGURE_MIN_SCALE > room):
                            break
                        # Rounded down: rounding up could take the caption's room.
                        fig_scale = max(FIGURE_MIN_SCALE,
                                        math.floor(min(1.0, FIGURE_MAX_HEIGHT / natural, room / natural) * 100) / 100)
                        h = natural * fig_scale
                    else:
                        h = _text_height(b.content, content_w, 1.0)
                    if placed and y - h < bottom:
                        break  # continue on a new slide
                    blocks.pop(0)
                    placed += 1
                    o = oid("o")
                    cy = last_fig[1] if step else round(max(bottom + h / 2, y - h / 2), 2)
                    try:
                        if b.kind == "math":
                            errs = check_latex(b.content)
                            if errs:
                                raise _BlockError(errs[0].code, errs[0].detail)
                            objects.append(MathObject(id=o, type="math", latex=b.content, position=(0.0, cy)))
                        elif b.kind == "figure":
                            errs = check_figure(b.content)
                            if errs:
                                raise _BlockError(errs[0].code, errs[0].detail)
                            objects.append(FigureObject(id=o, type="figure", tikz=b.content, scale=fig_scale,
                                                        position=(0.0, cy)))
                            last_fig = (key, cy, fig_scale) if key else None
                        else:
                            errs = check_text(b.content)
                            if errs:
                                raise _BlockError(errs[0].code, errs[0].detail)
                            if len(b.content) > 2000:
                                raise _BlockError("text_too_long", "2000")
                            x = 0.0
                            objects.append(TextObject(id=o, type="text", text=b.content, width=content_w,
                                                      align=b.align, position=(x, cy)))
                    except _BlockError as e:
                        parser.issue(e.code, b.pos, e.detail)
                        continue
                    except ValidationError as e:
                        parser.issue("invalid_element", b.pos, str(e.errors()[0]["msg"])[:200])
                        continue
                    if b.kind != "figure":
                        last_fig = None
                    if not step:
                        y -= h + GAP
                    t += b.wait
                    # Figures are drawn in the order of their code, like on a board.
                    default = {"math": "Write", "figure": "DrawInOrder"}.get(b.kind, "FadeIn")
                    effect = b.effect or default
                    easing = "linear" if effect == "DrawInOrder" else "smooth"
                    if effect == "DrawInOrder":
                        dur = 4.0
                    elif b.kind == "figure":
                        dur = 2.0 if effect in ("Write", "Create", "DrawBorderThenFill") else 1.0
                    elif effect == "Write" and b.kind == "math":
                        dur = _write_duration(b.content)
                    else:
                        dur = 1.0
                    params = {"shift": "up"} if effect == "FadeIn" else {}
                    timeline.append(TimelineItem(id=oid("a"), effect=effect, target=o, start=round(t, 2),
                                                 duration=dur, easing=easing, params=params))
                    t += dur
                    for emph in b.emphasis:
                        t += 0.2
                        timeline.append(TimelineItem(id=oid("a"), effect=emph, target=o, start=round(t, 2),
                                                     duration=1.0))
                        t += 1.0
                    t += 0.3
                slide_id = f"s{len(out) + 1}"
                notes = "\n\n".join(sp.notes) if part == 0 else ""
                out.append(Slide(id=slide_id, title=(sp.title + (" (suite)" if part else ""))[:200],
                                 notes=notes[:5000], objects=objects, timeline=timeline,
                                 duration=round(max(2.0, t + HOLD), 1)))
                part += 1
                if not blocks or kind == "title":
                    break
                if len(out) > MAX_SLIDES:
                    break
    return out


def _title_object(parser: _Parser, spec: SlideSpec, objects: list, oid: str, text: str, width: float,
                  scale: float, y: float) -> bool:
    errs = check_text(text)
    if errs:
        parser.issue(errs[0].code, spec.pos, errs[0].detail)
        return False
    objects.append(TextObject(id=oid, type="text", text=text, width=width, align="center", scale=scale,
                              position=(0.0, y)))
    return True


class _BlockError(Exception):
    def __init__(self, code: str, detail: str):
        super().__init__(code)
        self.code, self.detail = code, detail


def import_latex(src: str, aspect: str | None = None) -> tuple[str | None, ProjectDocument]:
    """Parse ``src``. Returns (title found in the file, document). Raises ImportFailed."""
    if len(src) > MAX_SOURCE:
        raise ImportFailed([ImportIssue("source_too_long", 1, str(MAX_SOURCE))])
    src = src.replace("\r\n", "\n").replace("\r", "\n")
    parser = _Parser(_strip_comments(src))
    title, file_aspect, specs = parser.parse()
    if not specs and not parser.issues:
        raise ImportFailed([ImportIssue("no_slides", 1)])
    chosen = aspect or file_aspect or "16:9"
    slides = _build_slides(specs, chosen, parser)
    if len(slides) > MAX_SLIDES:
        parser.issues.append(ImportIssue("too_many_slides", 1, str(MAX_SLIDES)))
    if parser.issues:
        parser.issues.sort(key=lambda x: x.line)
        raise ImportFailed(parser.issues[:100])
    doc = ProjectDocument(settings=ProjectSettings(aspect=chosen), slides=slides)
    return title, doc
