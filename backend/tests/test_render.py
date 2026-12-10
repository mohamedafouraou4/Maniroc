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
