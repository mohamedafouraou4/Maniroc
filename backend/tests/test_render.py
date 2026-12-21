"""Real renders through the worker and the bubblewrap sandbox (slow).

Skipped unless Manim, LaTeX's dvisvgm, bubblewrap and ffprobe are installed.
"""

import importlib.util
import json
import shutil
import subprocess

import pytest

from maniroc.db import get_sessionmaker
from maniroc.models import Project, RenderJob, User
from maniroc.render import worker
from maniroc.render.jobs import build_payload, cache_key
from maniroc.schema import ProjectDocument

pytestmark = [
    pytest.mark.render,
    pytest.mark.skipif(
        importlib.util.find_spec("manim") is None
        or not all(shutil.which(b) for b in ("dvisvgm", "latex", "bwrap", "ffprobe")),
        reason="needs manim, latex, dvisvgm, bwrap and ffprobe",
    ),
]


def _doc(objects, timeline, **settings):
    return ProjectDocument.model_validate(
        {"settings": settings, "slides": [{"id": "s1", "objects": objects, "timeline": timeline}]})


def _run(doc: ProjectDocument):
    with get_sessionmaker()() as s:
        u = User(email="r@x.ma", display_name="r", password_hash="x")
        s.add(u)
        s.flush()
        p = Project(owner_id=u.id, title="t", document=doc.model_dump_json())
        s.add(p)
        s.flush()
        payload = build_payload(doc, doc.slides[0], "draft")
        job = RenderJob(project_id=p.id, slide_id="s1", user_id=u.id, quality="draft",
                        cache_key=cache_key(payload), payload=json.dumps(payload))
        s.add(job)
        s.commit()
        assert worker.work_once(s)
        s.refresh(job)
        return job, payload


def _probe(path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height:format=duration", "-of", "json", str(path)],
        capture_output=True, text=True, check=True).stdout
    data = json.loads(out)
    return data["streams"][0]["width"], data["streams"][0]["height"], float(data["format"]["duration"])


def test_formula_with_overlapping_effects(settings):
    doc = _doc(
        [{"id": "o1", "type": "math", "latex": r"\int_0^1 x^2\,dx = \frac{1}{3}", "position": [0, 1]},
         {"id": "o2", "type": "math", "latex": r"\begin{pmatrix} a & b \\ c & d \end{pmatrix}",
          "position": [0, -1.5], "color": "#ffcc00"}],
        [{"id": "a1", "effect": "Write", "target": "o1", "start": 0, "duration": 1.5},
         {"id": "a2", "effect": "FadeIn", "target": "o2", "start": 0.5, "duration": 1.0,
          "params": {"shift": "up"}},
         {"id": "a3", "effect": "Circumscribe", "target": "o1", "start": 1.6, "duration": 0.8},
         {"id": "a4", "effect": "FadeOut", "target": "o2", "start": 2.0, "duration": 0.5}],
    )
    job, payload = _run(doc)
    assert job.status == "done", job.error
    video = settings.cache_dir / f"{job.cache_key}.mp4"
    width, height, duration = _probe(video)
    assert (width, height) == (854, 480)
    assert duration == pytest.approx(payload["total"], abs=0.1)
    # Job folder is cleaned up.
    assert not (settings.jobs_dir / job.id).exists()


def test_french_latex_text(settings):
    doc = _doc([{"id": "o1", "type": "text", "align": "left", "width": 9,
                 "text": r"\textbf{Théorème.} Soit $f$ continue sur $[a,b]$ ; « l’aire » vaut $\int_a^b f$."}],
               [{"id": "a1", "effect": "FadeIn", "target": "o1", "start": 0, "duration": 1}])
    job, _ = _run(doc)
    assert job.status == "done", job.error


def test_vertical_reel_format(settings):
    doc = _doc([{"id": "o1", "type": "math", "latex": r"x^2", "position": [0, 6]}],
               [{"id": "a1", "effect": "Write", "target": "o1", "start": 0, "duration": 1}], aspect="9:16")
    job, _ = _run(doc)
    assert job.status == "done", job.error
    width, height, _ = _probe(settings.cache_dir / f"{job.cache_key}.mp4")
    assert (width, height) == (480, 854)


def _wav(seconds: float) -> bytes:
    import io
    import math
    import struct
    import wave

    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(22050)
        w.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / 22050)))
                               for i in range(int(22050 * seconds))))
    return buf.getvalue()


def test_audio_upload_and_export(settings, make_user, login):
    make_user("e@x.ma")
    c = login("e@x.ma")
    pid = c.post("/api/projects", json={"title": "Export é"}).json()["id"]
    r = c.post(f"/api/projects/{pid}/assets?name=voix.wav", content=_wav(1.5),
               headers={"Content-Type": "audio/wav"})
    assert r.status_code == 201, r.text
    asset = r.json()
    assert asset["duration"] == pytest.approx(1.5, abs=0.05)
    assert c.get(asset["url"]).status_code == 200
    # Garbage is refused, and nothing is kept.
    r = c.post(f"/api/projects/{pid}/assets?name=x.mp3", content=b"not audio at all" * 100)
    assert r.status_code == 422
    assert len(c.get(f"/api/projects/{pid}/assets").json()) == 1

    project = c.get(f"/api/projects/{pid}").json()
    doc = project["document"]
    doc["slides"][0]["audio"] = [{"id": "c1", "asset": asset["id"], "start": 0.5, "trim": 0.2, "duration": 1.0}]
    doc["slides"].append({"id": "s2", "objects": [{"id": "o1", "type": "text", "text": "Fin"}],
                          "timeline": [{"id": "a1", "effect": "FadeIn", "target": "o1", "start": 0, "duration": 1}]})
    r = c.put(f"/api/projects/{pid}", json={"revision": project["revision"], "document": doc})
    assert r.status_code == 200, r.text
    # An asset in use cannot be deleted.
    assert c.delete(f"/api/assets/{asset['id']}").status_code == 409

    job = c.post(f"/api/projects/{pid}/exports", json={"resolution": "720p"}).json()
    with get_sessionmaker()() as s:
        assert worker.work_once(s)
    job = c.get(f"/api/renders/{job['id']}").json()
    assert job["status"] == "done", job["error"]
    assert job["progress"] == 1.0
    r = c.get(job["video_url"])
    assert r.status_code == 200
    assert "attachment" in r.headers["content-disposition"]
    out = settings.exports_dir / f"{job['id']}.mp4"
    width, height, duration = _probe(out)
    assert (width, height) == (1280, 720)
    assert duration == pytest.approx(2.0 + 1.0, abs=0.15)  # starter slide (2 s) + "Fin" (1 s)
    streams = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0",
                              str(out)], capture_output=True, text=True, check=True).stdout.split()
    assert sorted(streams) == ["audio", "video"]


def test_tex_error_is_reported(settings):
    # Passes the allowlist but is invalid TeX (array needs a column specification).
    doc = _doc([{"id": "o1", "type": "math", "latex": r"\begin{array} x \end{array}"}], [])
    job, _ = _run(doc)
    assert job.status == "failed"
    assert job.error


FIGURE = r"""\begin{tikzpicture}
  \draw[->] (-2,0) -- (2,0) node[right] {$x$};
  \draw[->] (0,-1) -- (0,2.2) node[above] {$y$};
  \draw[thick, red, domain=-1.4:1.4, smooth] plot (\x, {\x*\x});
  \fill[blue!50] (1,1) circle (0.08) node[right] {$A(1,1)$};
\end{tikzpicture}"""


def _last_frame_pixels(video, tmp_path):
    png = tmp_path / "last.png"
    subprocess.run(["ffmpeg", "-v", "error", "-sseof", "-0.2", "-i", str(video), "-frames:v", "1", "-y", str(png)],
                   check=True)
    from PIL import Image

    return Image.open(png).convert("RGB")


def test_tikz_figure_render(settings, tmp_path):
    doc = _doc([{"id": "o1", "type": "figure", "tikz": FIGURE, "position": [0, 0], "scale": 1}],
               [{"id": "a1", "effect": "Write", "target": "o1", "start": 0, "duration": 1.5}],
               background="#1e1e1e")
    job, payload = _run(doc)
    assert job.status == "done", job.error
    img = _last_frame_pixels(settings.cache_dir / f"{job.cache_key}.mp4", tmp_path)
    colors = img.getcolors(maxcolors=1 << 20)
    # The default ink (white), the red curve and the blue point are all drawn.
    assert any(r > 200 and g > 200 and b > 200 for _, (r, g, b) in colors)
    assert any(r > 180 and g < 80 and b < 80 for _, (r, g, b) in colors)
    assert any(b > 180 and r < 170 and r > 80 for _, (r, g, b) in colors)


def test_pgfplots_figure_render(settings):
    if subprocess.run(["kpsewhich", "pgfplots.sty"], capture_output=True).returncode != 0:
        pytest.skip("pgfplots is not installed (texlive-pgfplots)")
    tikz = r"""\begin{tikzpicture}\begin{axis}[axis lines=middle, xlabel=$x$, ylabel=$y$, width=7cm]
\addplot[domain=-2:2, samples=40, thick, orange] {x^2 - 1};
\end{axis}\end{tikzpicture}"""
    doc = _doc([{"id": "o1", "type": "figure", "tikz": tikz, "scale": 0.8}],
               [{"id": "a1", "effect": "Create", "target": "o1", "start": 0, "duration": 1}])
    job, _ = _run(doc)
    assert job.status == "done", job.error


def test_figure_tex_error_is_reported(settings):
    doc = _doc([{"id": "o1", "type": "figure", "tikz": r"\begin{tikzpicture}\draw[nonsense] (0,0);\end{tikzpicture}"}],
               [])
    job, _ = _run(doc)
    assert job.status == "failed"
    assert "nonsense" in job.error


def test_figure_fill_opacity_is_kept(settings, tmp_path):
    # A transparent fill blends with the slide's background in the video, as in the editor's preview.
    tikz = r"\begin{tikzpicture}\fill[cyan, fill opacity=0.3] (0,0) rectangle (4,4);\end{tikzpicture}"
    doc = _doc([{"id": "o1", "type": "figure", "tikz": tikz, "position": [0, 0], "scale": 1}],
               [{"id": "a1", "effect": "FadeIn", "target": "o1", "start": 0, "duration": 0.5}],
               background="#1e1e1e")
    job, _ = _run(doc)
    assert job.status == "done", job.error
    img = _last_frame_pixels(settings.cache_dir / f"{job.cache_key}.mp4", tmp_path)
    r, g, b = img.getpixel((img.width // 2, img.height // 2))
    # 30 % cyan over #1e1e1e is about (21, 97, 97); opaque cyan would be (0, 255, 255).
    assert r < 50 and 70 < g < 130 and 70 < b < 130, (r, g, b)


def test_textcolor_parts_keep_their_colour(settings, tmp_path):
    # The object's colour (white) for the plain parts, \textcolor's for the coloured ones.
    objects = [
        {"id": "o1", "type": "math", "latex": r"a + \textcolor[HTML]{FC6255}{b}", "position": [0, 1.5], "scale": 2},
        {"id": "o2", "type": "text", "text": r"Un \textcolor{cyan}{mot}", "position": [0, -1.5], "scale": 2},
    ]
    job, _ = _run(_doc(objects, [], background="#000000"))
    assert job.status == "done", job.error
    colors = _last_frame_pixels(settings.cache_dir / f"{job.cache_key}.mp4", tmp_path).getcolors(maxcolors=1 << 20)
    assert any(r > 200 and g > 200 and b > 200 for _, (r, g, b) in colors)  # white
    assert any(r > 200 and 60 < g < 130 and b < 120 for _, (r, g, b) in colors)  # FC6255
    assert any(r < 60 and g > 200 and b > 200 for _, (r, g, b) in colors)  # cyan


NEW_ENTRANCES = ["GrowFromEdge", "SpinInFromNothing", "SpiralIn", "AddTextLetterByLetter"]
NEW_EMPHASIS = ["Blink", "FadeToColor", "ShowPassingFlash"]


@pytest.mark.parametrize("effect", NEW_ENTRANCES + NEW_EMPHASIS)
def test_new_effects_render(settings, effect):
    objects = [{"id": "o1", "type": "math", "latex": r"\frac{a}{b} = c"},
               {"id": "o2", "type": "text", "text": r"Un texte \textbf{gras}", "position": [0, -2]}]
    if effect in NEW_ENTRANCES:
        timeline = [{"id": "a1", "effect": effect, "target": "o1", "start": 0, "duration": 1},
                    {"id": "a2", "effect": effect, "target": "o2", "start": 0.5, "duration": 1,
                     "params": {"shift": "left"}}]
    else:
        timeline = [{"id": "a1", "effect": effect, "target": "o1", "start": 0.2, "duration": 1,
                     "params": {"color": "#FC6255"}}]
    job, _ = _run(_doc(objects, timeline))
    assert job.status == "done", job.error


@pytest.mark.parametrize("effect", ["TransformMatchingShapes", "ReplacementTransform", "FadeTransform"])
def test_transform_render(settings, tmp_path, effect):
    # a^2 + b^2 = c^2 is written, then becomes the yellow c^2 = a^2 + b^2 lower down,
    # which is then emphasised: the second formula must be on screen at the end, the first gone.
    objects = [{"id": "o1", "type": "math", "latex": "a^2 + b^2 = c^2", "position": [0, 2], "scale": 1.5},
               {"id": "o2", "type": "math", "latex": "c^2 = a^2 + b^2", "position": [0, -2], "scale": 1.5,
                "color": "#F7D96F"}]
    timeline = [{"id": "a1", "effect": "Write", "target": "o1", "start": 0, "duration": 1},
                {"id": "a2", "effect": effect, "target": "o1", "start": 1.2, "duration": 1.2,
                 "params": {"into": "o2"}},
                {"id": "a3", "effect": "Indicate", "target": "o2", "start": 2.6, "duration": 0.8}]
    job, _ = _run(_doc(objects, timeline, background="#000000"))
    assert job.status == "done", job.error
    img = _last_frame_pixels(settings.cache_dir / f"{job.cache_key}.mp4", tmp_path)
    w, h = img.size
    top = img.crop((0, 0, w, h // 2)).getcolors(maxcolors=1 << 20)
    bottom = img.crop((0, h // 2, w, h)).getcolors(maxcolors=1 << 20)
    assert not any(r > 120 or g > 120 or b > 120 for _, (r, g, b) in top)  # the first formula is gone
    assert any(r > 200 and g > 180 and b < 150 for _, (r, g, b) in bottom)  # the yellow one is there


def _frame_at(video, t, tmp_path):
    png = tmp_path / f"at{t}.png"
    subprocess.run(["ffmpeg", "-v", "error", "-ss", str(t), "-i", str(video), "-frames:v", "1", "-y", str(png)], check=True)
    from PIL import Image

    return Image.open(png).convert("RGB")


def test_draw_in_order_follows_the_code(settings, tmp_path):
    # A red line, then a blue one: a quarter of the way in, only red is (partly) drawn.
    tikz = r"""\begin{tikzpicture}
  \draw[red, line width=3pt] (0,2) -- (6,2);
  \draw[blue, line width=3pt] (0,0) -- (6,0);
\end{tikzpicture}"""
    objects = [{"id": "o1", "type": "figure", "tikz": tikz, "position": [0, 0], "scale": 1}]
    timeline = [{"id": "a1", "effect": "DrawInOrder", "target": "o1", "start": 0, "duration": 4, "easing": "linear"}]
    job, _ = _run(_doc(objects, timeline, background="#000000"))
    assert job.status == "done", job.error
    video = settings.cache_dir / f"{job.cache_key}.mp4"

    def has(img, color):
        cols = img.getcolors(maxcolors=1 << 20)
        if color == "red":
            return sum(n for n, (r, g, b) in cols if r > 150 and g < 80 and b < 80)
        return sum(n for n, (r, g, b) in cols if b > 150 and r < 80 and g < 80)

    early, end = _frame_at(video, 1.0, tmp_path), _last_frame_pixels(video, tmp_path)
    assert 0 < has(early, "red") < has(end, "red") * 0.8  # red is being drawn
    assert has(early, "blue") == 0  # blue has not started
    assert has(end, "blue") > 0


def test_figure_steps_line_up(settings, tmp_path):
    # Two steps sharing a frame, placed at the same position: the red line (step 1) is at
    # y = 0 and the blue one (step 2) at y = 2 cm, so they must be 2 cm apart on screen,
    # although each step alone would be centred differently.
    frame = r"\useasboundingbox (-2,-1) rectangle (2,3);"
    steps = [rf"\begin{{tikzpicture}}{frame}\draw[red, line width=2pt] (-2,0) -- (2,0);\end{{tikzpicture}}",
             rf"\begin{{tikzpicture}}{frame}\draw[blue, line width=2pt] (-2,2) -- (2,2);\end{{tikzpicture}}"]
    objects = [{"id": f"o{k}", "type": "figure", "tikz": t, "position": [0, 0], "scale": 1}
               for k, t in enumerate(steps, 1)]
    job, payload = _run(_doc(objects, [], background="#000000"))
    assert job.status == "done", job.error
    img = _last_frame_pixels(settings.cache_dir / f"{job.cache_key}.mp4", tmp_path)

    def row(test):
        ys = [y for y in range(img.height) for x in (img.width // 2,) if test(img.getpixel((x, y)))]
        return sum(ys) / len(ys)

    red = row(lambda p: p[0] > 150 and p[1] < 80 and p[2] < 80)
    blue = row(lambda p: p[2] > 150 and p[0] < 80 and p[1] < 80)
    px_per_unit = img.height / 8.0
    expected = 2 * 28.4527 * 0.04981 * px_per_unit  # 2 cm in pixels
    assert abs((red - blue) - expected) < 3, (red, blue, expected)
    # The frame's centre (y = 1 cm) is at the object's position, the middle of the screen.
    assert abs((red + blue) / 2 - img.height / 2) < 3, (red, blue)
