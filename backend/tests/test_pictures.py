"""Pictures: upload, document rules, motion, drawing, and one real render."""

import io
import shutil

import numpy as np
import pytest
from manim.utils import rate_functions as rf
from PIL import Image
from pydantic import ValidationError

from maniroc import schema
from maniroc.db import get_sessionmaker
from maniroc.models import Asset, RenderJob
from maniroc.render import runtime, worker

EASINGS = {n: getattr(rf, n) for n in ("smooth", "linear", "there_and_back", "ease_out_back")}
FRAME = (14.222, 8.0)
needs_sandbox = pytest.mark.skipif(not shutil.which("bwrap"), reason="needs bwrap")


def picture(size=(400, 200), color=(255, 0, 0), fmt="PNG", **save) -> bytes:
    buf = io.BytesIO()
    Image.new("RGBA" if len(color) == 4 else "RGB", size, color).save(buf, fmt, **save)
    return buf.getvalue()


def image_object(id="p1", asset="a" * 32, **kw):
    return {"id": id, "type": "image", "asset": asset, "name": "photo.jpg", **kw}


def item(id, effect, target="p1", start=0.0, duration=1.0, **kw):
    return {"id": id, "effect": effect, "target": target, "start": start, "duration": duration, **kw}


def slide(objects, timeline):
    return schema.Slide.model_validate({"id": "s1", "objects": objects, "timeline": timeline})


# ---- document rules


def test_effects_are_for_the_right_objects():
    math = {"id": "o1", "type": "math", "latex": "x"}
    slide([image_object()], [item("a", "SlideIn"), item("b", "SlowZoom", start=1), item("c", "WipeOut", start=2)])
    for timeline in ([item("a", "Write")], [item("a", "SlideIn", target="o1")], [item("a", "Indicate")],
                     [item("a", "FadeTransform", params={"into": "o1"})]):
        with pytest.raises(ValidationError, match="wrong_effect"):
            slide([image_object(), math], timeline)
    with pytest.raises(ValidationError, match="bad_transform"):
        slide([image_object(), math], [item("a", "FadeTransform", target="o1", params={"into": "p1"})])


def test_runtime_knows_every_picture_effect():
    enter = {e for e in schema.PICTURE_EFFECTS if schema.EFFECTS[e] == "in"}
    leave = {e for e in schema.PICTURE_EFFECTS if schema.EFFECTS[e] == "out"}
    assert (runtime.PICTURE_ENTER, runtime.PICTURE_EXIT) == (enter, leave)
    for name in schema.PICTURE_EFFECTS:
        a = {**item("a", name, start=1.0, duration=2.0), "easing": "linear", "params": {}}
        state = lambda t: runtime.picture_state([a], (1, -1), 1.0, FRAME, t, EASINGS)  # noqa: B023, E731
        assert (state(0.5) is None) == (name in enter)
        assert (state(3.5) is None) == (name in leave)
        assert state(1.7) != runtime.picture_state([], (1, -1), 1.0, FRAME, 1.7, EASINGS)


def test_slides_start_and_end_outside_the_frame():
    for name, t in (("SlideIn", 0.0), ("SlideOut", 1 - 1e-9)):
        for direction, axis in (("up", 1), ("down", 1), ("left", 0), ("right", 0)):
            a = {**item("a", name), "easing": "linear", "params": {"shift": direction}}
            s = runtime.picture_state([a], (3, -2), 2.0, FRAME, t, EASINGS)
            place = (3 + s["dx"], -2 + s["dy"])[axis]
            assert abs(place) == pytest.approx(FRAME[axis] / 2 + 4, abs=1e-3)


def test_slow_zoom_keeps_its_size():
    items = [{**item("a", "SlowZoom"), "easing": "smooth", "params": {"scale": 1.5}},
             {**item("b", "Pulse", start=2), "easing": "smooth", "params": {}}]
    assert runtime.picture_state(items, (0, 0), 1, FRAME, 1.5, EASINGS)["scale"] == 1.5
    assert runtime.picture_state(items, (0, 0), 1, FRAME, 2.5, EASINGS)["scale"] == pytest.approx(1.5 * 1.15)

    zoomed = [{**item("a", "SlowZoom"), "easing": "smooth", "params": {"scale": 3.0}},
              {**item("b", "SlideOut", start=1), "easing": "linear", "params": {"shift": "right"}}]
    assert runtime.picture_state(zoomed, (0, 0), 1, FRAME, 2 - 1e-9, EASINGS)["dx"] == pytest.approx(FRAME[0] / 2 + 6)
    assert runtime.largest_scale(zoomed) == pytest.approx(3 * 1.8)


# ---- drawing


def draw(tmp_path, state=None, size=(100, 50), centre=(100, 60), source=(400, 200)):
    path = tmp_path / "p.webp"
    im = Image.new("RGB", source, (255, 0, 0))
    im.paste((0, 0, 255), (0, 0, source[0] // 2, source[1]))  # blue on the left, red on the right
    im.save(path, lossless=True)
    pixels = np.zeros((120, 200, 4), np.uint8)
    pixels[..., 3] = 255
    full = {"opacity": 1.0, "rotate": 0.0, "flip": 1.0, "reveal": 1.0, "cut": "right", **(state or {})}
    runtime.draw_picture(pixels, runtime.picture_levels(path, 1000), centre, size, full)
    return pixels[..., :3].astype(int)


def test_drawing(tmp_path):
    out = draw(tmp_path)
    assert (out[60, 60] == (0, 0, 255)).all() and (out[60, 140] == (255, 0, 0)).all()
    assert not out[60, 45].any() and not out[30, 100].any()
    assert out.sum() / 255 == pytest.approx(100 * 50, rel=0.02)
    # Half a pixel to the right: the edge is shared between two pixels, not moved by one.
    assert 100 < draw(tmp_path, centre=(100.5, 60))[60, 50, 2] < 155
    flipped = draw(tmp_path, {"flip": -1.0})
    assert (flipped[60, 60] == (255, 0, 0)).all()
    turned = draw(tmp_path, {"rotate": 90.0})  # clockwise: the left side goes up
    assert (turned[20, 100] == (0, 0, 255)).all() and (turned[100, 100] == (255, 0, 0)).all()
    cut = draw(tmp_path, {"reveal": 0.25, "cut": "right"})
    assert cut[60, 60, 2] == 255 and not cut[60, 80:].any()
    assert draw(tmp_path, {"opacity": 0.5})[60, 60, 2] == pytest.approx(128, abs=2)
    draw(tmp_path, centre=(-500, -500))  # outside: nothing, no error
    draw(tmp_path, {"flip": 0.0})


# ---- upload


@needs_sandbox
def test_upload(settings, make_user, login):
    make_user("a@x.ma")
    make_user("b@x.ma")
    c = login("a@x.ma")
    project = c.post("/api/projects", json={"title": "P"}).json()
    url = f"/api/projects/{project['id']}/images"

    exif = Image.Exif()
    exif[0x0112] = 6  # a phone held upright: stored lying down
    exif[0x010E] = "secret place"
    r = c.post(url + "?name=photo.jpg", content=picture((4000, 2000), fmt="JPEG", exif=exif))
    assert r.status_code == 201, r.text
    a = r.json()
    assert (a["kind"], a["width"], a["height"], a["name"], a["duration"]) == ("image", 1280, 2560, "photo.jpg", 0)
    r = c.get(a["url"])
    assert r.headers["content-type"] == "image/webp" and b"secret" not in r.content
    assert Image.open(io.BytesIO(r.content)).size == (1280, 2560)
    assert c.get(f"/api/assets/{a['id']}/audio").status_code == 404
    assert login("b@x.ma").get(a["url"]).status_code == 404

    seen = c.post(url, content=picture((20, 20), (0, 255, 0, 0))).json()
    assert Image.open(io.BytesIO(c.get(seen["url"]).content)).mode == "RGBA"  # transparency is kept
    for mode, fmt in (("P", "GIF"), ("CMYK", "JPEG"), ("I;16", "PNG"), ("1", "PNG"), ("LA", "PNG")):
        buf = io.BytesIO()
        Image.new(mode, (30, 20)).save(buf, fmt)
        assert c.post(url, content=buf.getvalue()).status_code == 201, mode
    buf = io.BytesIO()
    Image.new("I;16", (30, 20), 255).save(buf, "PNG")  # nearly black in 16 bits
    dark = c.post(url, content=buf.getvalue()).json()
    assert max(Image.open(io.BytesIO(c.get(dark["url"]).content)).convert("RGB").getpixel((5, 5))) < 6
    for bad in (b"not a picture" * 50, picture()[:60], b"<svg xmlns='http://www.w3.org/2000/svg'/>"):
        r = c.post(url, content=bad)
        assert r.status_code == 422 and r.json()["detail"] == "image_unreadable"
    assert c.post(url, content=b"").json()["detail"] == "image_empty"
    assert len(c.get(f"/api/projects/{project['id']}/assets").json()) == 8

    # In use: it stays. Not any more: the file goes. With the project: everything goes.
    doc = project["document"]
    doc["slides"][0]["objects"].append(image_object(asset=a["id"]))
    r = c.put(f"/api/projects/{project['id']}", json={"revision": project["revision"], "document": doc})
    assert r.status_code == 200, r.text
    assert c.delete(f"/api/assets/{a['id']}").status_code == 409
    assert c.delete(f"/api/assets/{seen['id']}").status_code == 204
    assert not (settings.assets_dir / f"{seen['id']}.webp").exists()
    c.delete(f"/api/projects/{project['id']}")
    assert list(settings.assets_dir.iterdir()) == []


def test_older_database_gets_the_new_columns(settings):
    from sqlalchemy import text

    from maniroc import db

    with db.get_engine().begin() as conn:
        conn.execute(text("DROP TABLE assets"))
        conn.execute(text("CREATE TABLE assets (id VARCHAR(32) PRIMARY KEY, project_id VARCHAR(32), owner_id INTEGER, "
                          "name VARCHAR(120), duration FLOAT, size INTEGER, created_at DATETIME)"))
        conn.execute(text("INSERT INTO assets VALUES ('x', 'p', 1, 'voix', 2.0, 10, '2026-01-01')"))
    db.init_db()
    with get_sessionmaker()() as s:
        a = s.get(Asset, "x")
        assert (a.kind, a.width, a.file_name) == ("audio", 0, "x.m4a")


# ---- a real render


@pytest.mark.render
@pytest.mark.skipif(not all(shutil.which(b) for b in ("dvisvgm", "latex", "bwrap", "ffmpeg")), reason="needs the render tools")
def test_render_order_and_ownership(settings, make_user, login, tmp_path):
    """A red picture arrives over a figure that was there first and under one that comes before it in time."""
    import subprocess

    make_user("a@x.ma")
    c = login("a@x.ma")
    project = c.post("/api/projects", json={"title": "P"}).json()
    pid = project["id"]
    red = c.post(f"/api/projects/{pid}/images", content=picture((400, 400))).json()["id"]
    square = lambda id, color: {"id": id, "type": "figure", "color": "#ffffff", "scale": 1.5,  # noqa: E731
                                "tikz": rf"\begin{{tikzpicture}}\fill[{color}] (0,0) rectangle (1,1);\end{{tikzpicture}}"}
    doc = project["document"]
    doc["slides"][0] |= {"duration": 2.5, "objects": [
        square("under", "blue") | {"position": [-1, 0]}, image_object(asset=red), square("over", "green") | {"position": [1.5, 0]}],
        "timeline": [item("a1", "FadeIn", "over", 0.0, 0.5), item("a2", "SlideIn", "p1", 1.0, 0.5),
                     item("a3", "ShrinkToCenter", "p1", 2.0, 0.4)]}
    r = c.put(f"/api/projects/{pid}", json={"revision": project["revision"], "document": doc})
    assert r.status_code == 200, r.text

    def render(project_id):
        job = c.post(f"/api/projects/{project_id}/renders", json={"slide_id": "s1", "quality": "draft"}).json()
        with get_sessionmaker()() as s:
            worker.work_once(s)
            return s.get(RenderJob, job["id"])

    job = render(pid)
    assert job.status == "done", job.error
    video = settings.cache_dir / f"{job.cache_key}.mp4"

    def frame(t):
        raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(t), "-i", str(video), "-frames:v", "1", "-f", "rawvideo",
                              "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
        return np.frombuffer(raw, np.uint8).reshape(480, 854, 3).astype(int)

    def color(t, x):  # at x units from the centre, a little above it
        r, g, b = frame(t)[200, int(427 + x * 60)]
        return "red" if r > 150 > max(g, b) else "green" if g > 150 > max(r, b) else "blue" if b > 150 > max(r, g) else "none"

    assert (color(0.8, -1), color(0.8, 1.5)) == ("blue", "green")
    assert (color(1.8, -1), color(1.8, 0), color(1.8, 1.5)) == ("red", "red", "green")
    assert (color(2.45, -1), color(2.45, 1.5)) == ("blue", "green")

    # Another project cannot use this picture by its id.
    other = c.post("/api/projects", json={"title": "Q"}).json()
    doc["slides"][0]["duration"] = 2.6  # not the video already made
    c.put(f"/api/projects/{other['id']}", json={"revision": other["revision"], "document": doc})
    job = render(other["id"])
    assert job.status == "failed" and "image_missing" in job.error
