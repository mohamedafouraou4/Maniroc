from pathlib import Path

import pytest

from maniroc.importer import ImportFailed, import_latex
from maniroc.schema import frame_size


EXAMPLE = Path(__file__).resolve().parents[2] / "frontend" / "public" / "guide" / "exemple.tex"


def test_example_file_imports():
    title, doc = import_latex(EXAMPLE.read_text(encoding="utf-8"))
    assert title == "Les sommes de Riemann"
    assert doc.settings.aspect == "16:9"
    assert [s.title for s in doc.slides] == ["Les sommes de Riemann", "L'idée", "Définition", "Théorème"]
    idee = doc.slides[1]
    assert idee.notes.startswith("Rappeler")
    kinds = [o.type for o in idee.objects]
    assert kinds == ["text", "text", "text", "math"]
    effects = [a.effect for a in idee.timeline]
    assert effects[-1] == "Circumscribe"  # \emphasize after the formula
    # \pause adds a second before the next element.
    starts = [a.start for a in idee.timeline]
    assert starts == sorted(starts)
    # Everything fits in the frame.
    w, h = frame_size("16:9")
    for s in doc.slides:
        for o in s.objects:
            assert -h / 2 <= o.position[1] <= h / 2


def test_reel_format_and_overflow_continues_on_new_slide():
    body = "\n\n".join(f"Paragraphe numéro {k} avec $x_{k}$ et un peu de texte autour." for k in range(30))
    src = f"\\format{{reel}}\n\\begin{{slide}}{{Long}}\n{body}\n\\end{{slide}}"
    _, doc = import_latex(src)
    assert doc.settings.aspect == "9:16"
    assert len(doc.slides) > 1
    assert doc.slides[1].title == "Long (suite)"
    # The format chosen at import wins over the file's.
    _, doc = import_latex(src, "16:9")
    assert doc.settings.aspect == "16:9"


def test_lists_theorems_and_beamer_frames():
    src = r"""
\begin{frame}{Liste}
\begin{enumerate}
  \item premier
  \item second $x$
\end{enumerate}
\begin{theorem}[Pythagore]
$a^2 + b^2 = c^2$ dans un triangle rectangle.
\end{theorem}
\end{frame}"""
    _, doc = import_latex(src)
    texts = [o.text for o in doc.slides[0].objects if o.type == "text"]
    assert "1. premier" in texts
    assert "2. second $x$" in texts
    assert any(t.startswith(r"\textbf{Théorème (Pythagore).}") for t in texts)


def test_errors_carry_line_numbers():
    src = "\\begin{slide}{Test}\nTexte avec \\og guillemets\\fg{}.\n\n\\[ \\frac{1}{0 \\]\n\\effect{Teleport}\n" \
          "\\begin{tikzpicture}\\end{tikzpicture}\n\\end{slide}"
    with pytest.raises(ImportFailed) as e:
        import_latex(src)
    found = [(i.code, i.line) for i in e.value.issues]
    assert found == [("forbidden_command", 2), ("unbalanced_braces", 4), ("unknown_effect", 5),
                     ("unsupported_environment", 6)]


def test_comments_are_ignored_and_empty_file_fails():
    _, doc = import_latex("% \\begin{slide}{Caché}\n\\begin{slide}{Vu}\nTexte 50\\% % commentaire\n\\end{slide}")
    assert [s.title for s in doc.slides] == ["Vu"]
    assert doc.slides[0].objects[1].text == r"Texte 50\%"
    with pytest.raises(ImportFailed):
        import_latex("\\documentclass{article}")


def test_import_endpoint(make_user, login):
    make_user("t@x.ma")
    c = login("t@x.ma")
    r = c.post("/api/projects/import", json={"latex": EXAMPLE.read_text(encoding="utf-8"), "aspect": "9:16"})
    assert r.status_code == 201, r.text
    p = r.json()
    assert p["title"] == "Les sommes de Riemann"
    assert p["document"]["settings"]["aspect"] == "9:16"
    r = c.post("/api/projects/import", json={"latex": "\\begin{slide}{X}\n\\input{secret}\n\\end{slide}"})
    assert r.status_code == 422
    assert r.json()["detail"]["code"] == "import_failed"
    assert r.json()["detail"]["issues"][0] == {"code": "forbidden_command", "line": 2, "detail": "\\input"}


def test_text_check_endpoint_and_create_with_format(make_user, login):
    make_user("t@x.ma")
    c = login("t@x.ma")
    r = c.post("/api/latex/check", json={"latex": "Soit $f$", "mode": "text"})
    assert r.json() == {"errors": []}
    r = c.post("/api/projects", json={"title": "Reel", "aspect": "9:16"})
    assert r.json()["document"]["settings"]["aspect"] == "9:16"


def test_export_requires_owner(make_user, login):
    make_user("a@x.ma")
    make_user("b@x.ma")
    a, b = login("a@x.ma"), login("b@x.ma")
    pid = a.post("/api/projects", json={"title": "P"}).json()["id"]
    a.put(f"/api/projects/{pid}", json={"revision": 1, "visibility": "team"})
    assert b.post(f"/api/projects/{pid}/exports", json={}).status_code == 403
    r = a.post(f"/api/projects/{pid}/exports", json={"resolution": "720p"})
    assert r.status_code == 202
    job = r.json()
    assert job["kind"] == "export" and job["status"] == "queued" and job["quality"] == "720p"
    # A second export supersedes the first.
    a.post(f"/api/projects/{pid}/exports", json={})
    assert a.get(f"/api/renders/{job['id']}").json()["status"] == "cancelled"
    latest = a.get(f"/api/projects/{pid}/exports/latest").json()
    assert latest["kind"] == "export" and latest["status"] == "queued" and latest["id"] != job["id"]
    assert b.get(f"/api/projects/{pid}/exports/latest").status_code == 200  # shared with the team
    assert a.post("/api/projects", json={"title": "Q"}).json()["aspect"] == "16:9"


def test_latest_export_none_and_list_aspect(make_user, login):
    make_user("c@x.ma")
    c = login("c@x.ma")
    pid = c.post("/api/projects", json={"title": "Reel", "aspect": "9:16"}).json()["id"]
    assert c.get(f"/api/projects/{pid}/exports/latest").json() is None
    assert [p["aspect"] for p in c.get("/api/projects?scope=mine").json()] == ["9:16"]
