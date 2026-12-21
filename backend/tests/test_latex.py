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


# ---- TikZ figures ------------------------------------------------------------------

from maniroc.latex import check_figure  # noqa: E402

GOOD_FIGURE = r"""\begin{tikzpicture}[scale=1.2] % axes
  \draw[->] (-2,0) -- (2,0) node[right] {$x$};
  \foreach \x in {-1,0,1} \draw (\x,0.1) -- (\x,-0.1) node[below] {\small $\x$};
  \draw[thick, red, domain=-1.4:1.4, smooth] plot (\x, {\x*\x});
  \tikzset{every node/.style={font=\footnotesize}}
  \begin{scope}[shift={(1,1)}] \fill[blue!40] (0,0) circle (0.1); \end{scope}
  \node[align=center] at (0,2) {Courbe de \\ $f(x)=x^2$, 50\%};
\end{tikzpicture}"""


def test_figure_accepts_tikz_and_pgfplots():
    assert check_figure(GOOD_FIGURE) == []
    axis = (r"\begin{tikzpicture}\begin{axis}[axis lines=middle, xlabel=$x$, domain=-2:2]"
            r"\addplot[samples=50, blue] {x^2 - 1}; \addlegendentry{$f$}\end{axis}\end{tikzpicture}")
    assert check_figure(axis) == []
    assert check_figure(r"\begin{tikzpicture}\node {$\begin{pmatrix}1\\2\end{pmatrix}$};\end{tikzpicture}") == []


@pytest.mark.parametrize("src, code", [
    (r"\begin{tikzpicture}\node {\input{/etc/passwd}};\end{tikzpicture}", "forbidden_command"),
    (r"\begin{tikzpicture}\node {$\input x$};\end{tikzpicture}", "forbidden_command"),
    (r"\begin{tikzpicture}\node {50\% \input};\end{tikzpicture}", "forbidden_command"),
    (r"\begin{tikzpicture}\def\foo{x}\end{tikzpicture}", "forbidden_command"),
    (r"\begin{tikzpicture}\usetikzlibrary{external}\end{tikzpicture}", "forbidden_command"),
    (r"\begin{tikzpicture}\draw (0,0) \pgfextra{\relax};\end{tikzpicture}", "forbidden_command"),
    (r"\begin{tikzpicture}\tikzset{a/.code={\draw (0,0);}}\end{tikzpicture}", "figure_forbidden_key"),
    (r"\begin{tikzpicture}\tikzset{a/.store in=\b}\end{tikzpicture}", "figure_forbidden_key"),
    (r"\begin{tikzpicture}\tikzset{a/.style={#1}}\end{tikzpicture}", "forbidden_char"),
    (r"\begin{tikzpicture}\begin{axis}\addplot table {job.json};\end{axis}\end{tikzpicture}", "figure_file_input"),
    (r"\begin{tikzpicture}\begin{axis}\addplot+[blue] table [x=a] {d.dat};\end{axis}\end{tikzpicture}",
     "figure_file_input"),
    (r"\begin{tikzpicture}\draw plot file {d.dat};\end{tikzpicture}", "figure_file_input"),
    (r"\begin{tikzpicture}\begin{axis}\addplot[blue] [mark=none] table {d.dat};\end{axis}\end{tikzpicture}",
     "figure_file_input"),
    (r"\begin{tikzpicture}\begin{axis}\addplot[label={[x]y}] table {d.dat};\end{axis}\end{tikzpicture}",
     "figure_file_input"),
    (r"\begin{tikzpicture}\begin{axis}\addplot table\x;\end{axis}\end{tikzpicture}", "figure_file_input"),
    (r"\begin{tikzpicture}\draw plot function {x};\end{tikzpicture}", "figure_file_input"),
    (r"\begin{tikzpicture}\begin{axis}\addplot gnuplot {x};\end{axis}\end{tikzpicture}", "figure_file_input"),
    (r"\begin{tikzpicture}\begin{axis}\addplot graphics {i.png};\end{axis}\end{tikzpicture}", "figure_file_input"),
    (r"\begin{tikzpicture}\end{tikzpicture}\begin{tikzpicture}\end{tikzpicture}", "figure_one_picture"),
    (r"\begin{tikzpicture}\begin{tikzpicture}\end{tikzpicture}\end{tikzpicture}", "figure_one_picture"),
    (r"\draw (0,0) -- (1,1);", "figure_not_tikzpicture"),
    (r"\begin{tikzpicture}\draw (0,0)--(1,1);", "unbalanced_environment"),
    (r"\begin{tikzpicture}\begin{tabular}{c}x\end{tabular}\end{tikzpicture}", "unknown_environment"),
    ("\\begin{tikzpicture}\\node {^^5cinput};\\end{tikzpicture}", "char_code_escape"),
])
def test_figure_rejects(src, code):
    assert code in [e.code for e in check_figure(src)]


def test_figure_comments_are_skipped_like_tex():
    src = "\\begin{tikzpicture}% \\input{x}\n\\draw (0,0)--(1,0);\\end{tikzpicture}\n% fin"
    assert check_figure(src) == []


def test_figure_length_limit():
    body = "\\draw (0,0)--(1,1);" * 400
    assert check_figure("\\begin{tikzpicture}" + body + "\\end{tikzpicture}")[0].code == "too_long"


def test_figure_may_start_with_a_comment_and_exec_is_refused():
    assert check_figure("% La parabole\n\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}") == []
    for key in ("/.exec", "/.is if"):
        src = "\\begin{tikzpicture}[a" + key + "=x]\\draw (0,0) -- (1,1);\\end{tikzpicture}"
        assert [e.code for e in check_figure(src)] == ["figure_forbidden_key"], key


def test_figure_line_break_before_comment():
    # \\% is a line break then a comment: the comment may hold anything, and what follows still counts.
    assert check_figure("\\begin{tikzpicture}\\node[align=center] {a\\\\% \\addplot table {x}\n b};\\end{tikzpicture}") == []
    assert check_figure("\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}% fin") == []
    # ...but the line break itself, after the picture, is content after it.
    assert "figure_one_picture" in [e.code for e in check_figure(
        "\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}\\\\% fin")]
    # \% is a percent sign, not a comment.
    assert "figure_file_input" in [e.code for e in check_figure(
        "\\begin{tikzpicture}\\node {50\\%}; \\draw plot file {d};\\end{tikzpicture}")]


@pytest.mark.parametrize("src, mode", [
    (r"Un \textcolor[HTML]{FC6255}{mot} en rouge", "text"),
    (r"\textcolor{red}{Attention} : $\textcolor[HTML]{58c4dd}{x^2}$", "text"),
    (r"a + \textcolor[HTML]{F7D96F}{\frac{1}{2}}", "math"),
    (r"\textcolor { blue } {x}", "math"),
])
def test_textcolor_allowed(src, mode):
    assert check_latex(src, mode) == []


@pytest.mark.parametrize("src, mode", [
    (r"\textcolor{red!50}{x}", "math"),  # mixes: not understood by the preview
    (r"\textcolor[rgb]{1,0,0}{x}", "math"),
    (r"\textcolor{notacolor}{x}", "text"),
    (r"\textcolor{\input{/etc/passwd}}{x}", "text"),
    (r"\textcolor[HTML]{FC6255}", "text"),  # nothing to colour
    (r"\textcolor[HTML]{FC62}{x}", "math"),
])
def test_textcolor_refused(src, mode):
    assert "bad_color" in [e.code for e in check_latex(src, mode)]
