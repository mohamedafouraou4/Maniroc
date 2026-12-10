"""LaTeX allowlist check.

Two modes: ``math`` (the content of a formula, as in MathTex) and ``text``
(a paragraph of text with inline ``$...$`` math, as in Tex). User LaTeX is
tokenised the way TeX reads it (control words, control symbols,
characters) and every command and environment must be on the allowlist below.
Anything that can define macros, change category codes, read or write files,
or build command names indirectly is never allowed. This is one layer of
defence; renders also run in an OS sandbox (see maniroc.render.sandbox).

Errors carry a stable ``code`` that the interface translates, plus details.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

MAX_LENGTH = 2000
MAX_DEPTH = 40

# Non-ASCII characters French text needs. The render template maps each of them
# (utf8 input encoding, plus « » defined in the preamble).
FRENCH_CHARS = frozenset(
    "àâäçéèêëîïôöùûüÿœæÀÂÄÇÉÈÊËÎÏÔÖÙÛÜŸŒÆ"
    "\u2019\u2018\u201c\u201d\u00ab\u00bb\u2026\u2013\u2014\u00a0\u00b0"
)

GREEK = """
alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa
varkappa lambda mu nu xi omicron pi varpi rho varrho sigma varsigma tau upsilon
phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi
Omega varGamma varDelta varTheta varLambda varXi varPi varSigma varUpsilon
varPhi varPsi varOmega digamma
"""

OPERATORS = """
frac dfrac tfrac cfrac sqrt binom dbinom tbinom sum prod coprod int iint iiint
oint bigcup bigcap bigoplus bigotimes bigsqcup bigvee bigwedge lim limsup
liminf sup inf max min log ln lg exp sin cos tan cot sec csc arcsin arccos
arctan sinh cosh tanh coth det dim ker gcd deg arg hom Pr mod bmod pmod pod
operatorname limits nolimits
"""

RELATIONS_ARROWS = """
leq le geq ge neq ne leqslant geqslant approx equiv sim simeq cong propto ll gg
subset subseteq subsetneq supset supseteq supsetneq in notin ni cup cap
setminus sqcup emptyset varnothing forall exists nexists neg lnot land lor
wedge vee implies impliedby iff to gets mapsto longmapsto rightarrow leftarrow
Rightarrow Leftarrow Leftrightarrow leftrightarrow longrightarrow
longleftarrow Longrightarrow Longleftarrow longleftrightarrow
Longleftrightarrow uparrow downarrow Uparrow Downarrow updownarrow nearrow
searrow swarrow nwarrow hookrightarrow hookleftarrow rightharpoonup
rightleftharpoons xrightarrow xleftarrow mid nmid parallel nparallel perp
prec succ preceq succeq vdash dashv models asymp doteq triangleq lesssim
gtrsim
"""

SYMBOLS = """
infty partial nabla cdot cdots ldots dots dotsc dotsb dotsm vdots ddots times
div pm mp circ bullet star ast oplus ominus otimes oslash odot angle
measuredangle triangle square blacksquare Box diamond lozenge prime backprime
hbar ell Re Im aleph beth wp complement top bot dagger ddagger S P colon
therefore because natural sharp flat clubsuit diamondsuit heartsuit
spadesuit checkmark surd smallsetminus
"""

ACCENTS_FONTS = """
hat widehat check tilde widetilde bar overline underline vec overrightarrow
overleftarrow overleftrightarrow dot ddot dddot acute grave breve mathring
overbrace underbrace overset underset stackrel mathbb mathbf mathrm mathcal
mathit mathsf mathtt mathscr mathfrak boldsymbol text textbf textit textrm
textsf texttt emph
"""

DELIMITERS_SPACING = """
left right middle big Big bigg Bigg bigl bigr Bigl Bigr biggl biggr Biggl
Biggr langle rangle lfloor rfloor lceil rceil lvert rvert lVert rVert vert
Vert backslash quad qquad enspace thinspace medspace thickspace negthinspace
hspace vspace displaystyle textstyle scriptstyle scriptscriptstyle not
boxed phantom hphantom vphantom smash cancel
"""

STRUCTURE = "begin end"

ALLOWED_COMMANDS: frozenset[str] = frozenset(
    " ".join([GREEK, OPERATORS, RELATIONS_ARROWS, SYMBOLS, ACCENTS_FONTS,
              DELIMITERS_SPACING, STRUCTURE]).split()
) - {"cancel"}  # needs a package we do not load

# Control symbols: backslash followed by one non-letter.
ALLOWED_SYMBOLS: frozenset[str] = frozenset(
    [",", ";", ":", "!", " ", "{", "}", "|", "\\", "_", "%", "&", "#", "$"]
)

ALLOWED_ENVIRONMENTS: frozenset[str] = frozenset(
    "matrix pmatrix bmatrix Bmatrix vmatrix Vmatrix smallmatrix cases aligned "
    "gathered array subarray".split()
)

# Characters that change TeX's reading state: macro parameters, comments,
# math shift, and ^^ character-code escapes (checked separately). In text
# mode ``$`` opens and closes inline math instead.
FORBIDDEN_CHARS = {"#": "macro_parameter", "%": "comment", "$": "math_shift"}

# Text mode, outside $...$: formatting commands only.
TEXT_COMMANDS: frozenset[str] = frozenset("textbf textit emph underline textrm textsf texttt textsc".split())
TEXT_SYMBOLS: frozenset[str] = frozenset(["\\", " ", ",", "{", "}", "%", "&", "#", "_", "$"])
# Characters that are math in text mode, or print wrongly there (OT1: < > | become other glyphs).
TEXT_NEEDS_MATH = frozenset("^_&<>|")


@dataclass(frozen=True)
class LatexError:
    code: str
    position: int
    detail: str = ""

    def as_dict(self) -> dict:
        return asdict(self)


def _read_group_name(src: str, i: int) -> tuple[str | None, int]:
    """Read ``{name}`` after \\begin or \\end, skipping spaces. Returns (name, next index)."""
    n = len(src)
    while i < n and src[i] == " ":
        i += 1
    if i >= n or src[i] != "{":
        return None, i
    j = src.find("}", i + 1)
    if j == -1:
        return None, i
    return src[i + 1 : j], j + 1


def check_latex(src: str, mode: str = "math") -> list[LatexError]:
    """Return a list of problems; an empty list means the LaTeX may be rendered.

    ``mode`` is ``"math"`` for a formula or ``"text"`` for text with inline math.
    """
    errors: list[LatexError] = []
    if not src.strip():
        return [LatexError("empty", 0)]
    if len(src) > MAX_LENGTH:
        return [LatexError("too_long", MAX_LENGTH, str(MAX_LENGTH))]

    text_mode = mode == "text"
    in_math = not text_mode  # in text mode, True between $ and $
    math_open = 0  # position of the $ that opened inline math
    depth = 0
    math_depth = 0  # brace depth when inline math opened: braces may not cross $
    env_stack: list[tuple[str, int]] = []
    left_right = 0
    i, n = 0, len(src)
    while i < n:
        ch = src[i]
        code = ord(ch)
        if (code > 126 and ch not in FRENCH_CHARS) or (code < 32 and ch not in "\n\t"):
            errors.append(LatexError("non_ascii", i, ch))
            i += 1
            continue
        if ch == "^" and i + 1 < n and src[i + 1] == "^":
            errors.append(LatexError("char_code_escape", i, "^^"))
            i += 2
            continue
        if text_mode and ch == "$":
            if i + 1 < n and src[i + 1] == "$":
                errors.append(LatexError("display_math_in_text", i, "$$"))
                i += 2
                continue
            if in_math:
                if depth != math_depth or env_stack or left_right:
                    errors.append(LatexError("unbalanced_math", i, "$"))
                    del env_stack[:]
                    depth, left_right = math_depth, 0
            else:
                math_open, math_depth = i, depth
            in_math = not in_math
            i += 1
            continue
        if ch in FORBIDDEN_CHARS:
            errors.append(LatexError("forbidden_char", i, ch))
            i += 1
            continue
        if not in_math and ch in TEXT_NEEDS_MATH:
            errors.append(LatexError("needs_math", i, ch))
            i += 1
            continue
        if ch == "{":
            depth += 1
            if depth > MAX_DEPTH:
                return errors + [LatexError("too_deep", i, str(MAX_DEPTH))]
            i += 1
            continue
        if ch == "}":
            depth -= 1
            if depth < 0:
                errors.append(LatexError("unbalanced_braces", i, "}"))
                depth = 0
            i += 1
            continue
        if ch != "\\":
            i += 1
            continue

        # Control sequence.
        if i + 1 >= n:
            errors.append(LatexError("trailing_backslash", i))
            break
        nxt = src[i + 1]
        if nxt.isascii() and nxt.isalpha():
            j = i + 1
            while j < n and src[j].isascii() and src[j].isalpha():
                j += 1
            name = src[i + 1 : j]
            if not in_math:
                if name not in TEXT_COMMANDS:
                    code = "needs_math" if name in ALLOWED_COMMANDS else "forbidden_command"
                    errors.append(LatexError(code, i, "\\" + name))
                i = j
                continue
            if name not in ALLOWED_COMMANDS:
                errors.append(LatexError("forbidden_command", i, "\\" + name))
                i = j
                continue
            if name in ("begin", "end"):
                env, k = _read_group_name(src, j)
                if env is None:
                    errors.append(LatexError("environment_name_missing", i, "\\" + name))
                    i = j
                    continue
                if env not in ALLOWED_ENVIRONMENTS:
                    errors.append(LatexError("unknown_environment", i, env))
                elif name == "begin":
                    env_stack.append((env, i))
                elif not env_stack or env_stack[-1][0] != env:
                    errors.append(LatexError("unbalanced_environment", i, env))
                else:
                    env_stack.pop()
                i = k
                continue
            if name == "left":
                left_right += 1
            elif name == "right":
                left_right -= 1
                if left_right < 0:
                    errors.append(LatexError("unbalanced_left_right", i, "\\right"))
                    left_right = 0
            i = j
            continue
        allowed = ALLOWED_SYMBOLS if in_math else TEXT_SYMBOLS
        if nxt not in allowed:
            errors.append(LatexError("forbidden_command", i, "\\" + nxt))
        i += 2

    if text_mode and in_math:
        errors.append(LatexError("unbalanced_math", math_open, "$"))
    if depth > 0:
        errors.append(LatexError("unbalanced_braces", n, "{"))
    for env, pos in env_stack:
        errors.append(LatexError("unbalanced_environment", pos, env))
    if left_right > 0:
        errors.append(LatexError("unbalanced_left_right", n, "\\left"))
    return errors


def check_text(src: str) -> list[LatexError]:
    """Check a paragraph of LaTeX text with inline $...$ math."""
    return check_latex(src, mode="text")
