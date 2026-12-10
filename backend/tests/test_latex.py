import pytest

from maniroc.latex import check_latex

ALLOWED = [
    r"e^{i\pi} + 1 = 0",
    r"\lim_{x \to 0} \frac{\sin x}{x} = 1",
    r"\int_0^1 x^2 \, dx = \frac{1}{3}",
    r"\sum_{n=1}^{\infty} \frac{1}{n^2} = \frac{\pi^2}{6}",
    r"\begin{pmatrix} a & b \\ c & d \end{pmatrix}",
    r"f(x) = \begin{cases} x & x \geq 0 \\ -x & x < 0 \end{cases}",
    r"\left( \frac{a}{b} \right)^2 \neq \mathbb{R}",
    r"\forall \varepsilon > 0, \exists \delta > 0 : |x - a| < \delta \implies |f(x) - L| < \varepsilon",
    r"\text{si } x \in \mathbb{N}",
    r"\begin {aligned} a &= b \\ &= c \end {aligned}",
    r"\{ x \mid x^2 < 4 \} \quad 50\%",
]


@pytest.mark.parametrize("src", ALLOWED)
def test_allowed(src):
    assert check_latex(src) == []


REJECTED = [
    (r"\input{/etc/passwd}", "forbidden_command"),
    (r"\include{x}", "forbidden_command"),
    (r"\def\x{1}", "forbidden_command"),
    (r"\let\a\b", "forbidden_command"),
    (r"\csname input\endcsname", "forbidden_command"),
    (r"\catcode`\@=13", "forbidden_command"),
    (r"\immediate\write18{ls}", "forbidden_command"),
    (r"\openin1=x", "forbidden_command"),
    (r"\read1 to\x", "forbidden_command"),
    (r"\expandafter\x", "forbidden_command"),
    (r"\string\x", "forbidden_command"),
    (r"\jobname", "forbidden_command"),
    (r"\makeatletter", "forbidden_command"),
    (r"\@input{x}", "forbidden_command"),
    (r"^^5cinput{x}", "char_code_escape"),
    (r"x % comment", "forbidden_char"),
    (r"#1", "forbidden_char"),
    (r"$x$", "forbidden_char"),
    (r"\begin{verbatim}x\end{verbatim}", "unknown_environment"),
    (r"\begin{filecontents}{a}x\end{filecontents}", "unknown_environment"),
    (r"\frac{1}{2", "unbalanced_braces"),
    (r"x}", "unbalanced_braces"),
    (r"\begin{pmatrix} a", "unbalanced_environment"),
    (r"\begin{pmatrix} a \end{bmatrix}", "unbalanced_environment"),
    (r"\left( x", "unbalanced_left_right"),
    ("x = س", "non_ascii"),
    ("\\", "trailing_backslash"),
    ("", "empty"),
    ("x" * 2001, "too_long"),
    ("{" * 50 + "}" * 50, "too_deep"),
]


@pytest.mark.parametrize("src,code", REJECTED)
def test_rejected(src, code):
    codes = [e.code for e in check_latex(src)]
    assert code in codes, codes


def test_error_has_position():
    (err,) = check_latex(r"a + \input{x}")
    assert err.position == 4 and err.detail == r"\input"


TEXT_ALLOWED = [
    r"Soit $f$ une fonction définie sur $[a,b]$.",
    r"\textbf{Théorème.} Si $f$ est continue, alors $\int_a^b f = F(b) - F(a)$.",
    "L’aire « sous » la courbe… 10\\% de $x^2$ \\\\ à la ligne",
    r"$\begin{cases} 1 & x > 0 \\ 0 & \text{sinon} \end{cases}$",
]

TEXT_REJECTED = [
    (r"x^2 sans dollars", "needs_math"),
    (r"\frac{1}{2} sans dollars", "needs_math"),
    (r"a < b", "needs_math"),
    (r"$x", "unbalanced_math"),
    (r"$$x$$", "display_math_in_text"),
    (r"\input{/etc/passwd}", "forbidden_command"),
    (r"$\input{x}$", "forbidden_command"),
    (r"$\left( x$ \right)", "unbalanced_math"),
    (r"{$x}$", "unbalanced_math"),
    ("مرحبا", "non_ascii"),
]


@pytest.mark.parametrize("src", TEXT_ALLOWED)
def test_text_allowed(src):
    assert check_latex(src, "text") == []


@pytest.mark.parametrize("src,code", TEXT_REJECTED)
def test_text_rejected(src, code):
    assert code in {e.code for e in check_latex(src, "text")}


def test_math_mode_still_forbids_dollar():
    assert {e.code for e in check_latex("x$", "math")} == {"forbidden_char"}
