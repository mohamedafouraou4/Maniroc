"""PDF conversion, against a local stand-in for the AI service."""

import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote

import pytest

from maniroc import config, convert

PDF = b"%PDF-1.4\n%fake\n"
GOOD = "\\title{Cours}\n\\begin{slide}{Un}\nSoit $x$.\n\n\\[ x^2 \\]\n\\end{slide}\n"
BAD = "\\title{Cours}\n\\begin{slide}{Un}\n\\includegraphics{x}\n\\end{slide}\n"


def answer(text, reason="STOP"):
    return 200, {"candidates": [{"content": {"parts": [{"text": "réflexion", "thought": True}, {"text": text}]},
                                 "finishReason": reason}]}


def fenced(latex):
    return answer(f"Voici :\n```latex\n{latex}```\n")


@pytest.fixture()
def service(monkeypatch, settings):
    """A server that gives the queued answers in order and records what it was asked."""
    state = type("S", (), {"answers": [], "asked": [], "gate": None})()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            state.asked.append((self.path, self.headers.get("x-goog-api-key"), body))
            if state.gate:
                state.gate.wait(10)
            code, data = state.answers.pop(0)
            raw = json.dumps(data).encode()
            self.send_response(code)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("MANIROC_AI_URL", f"http://127.0.0.1:{server.server_port}/v1/")
    monkeypatch.setenv("MANIROC_AI_KEY", "k3y")
    monkeypatch.setenv("MANIROC_AI_MODELS", "one, two")
    monkeypatch.setenv("MANIROC_AI_NAME", "Service X")
    monkeypatch.setenv("MANIROC_AI_DAILY_LIMIT", "2")
    monkeypatch.setattr(convert, "RETRY_PAUSE_S", 0)
    monkeypatch.setattr(convert, "conversions", convert.Conversions())
    import maniroc.api.convert as api
    monkeypatch.setattr(api, "conversions", convert.conversions)
    config.get_settings.cache_clear()
    yield state
    server.shutdown()
    server.server_close()


@pytest.fixture()
def tutor(make_user, login):
    make_user("a@x.ma")
    return login("a@x.ma")


def until(condition):
    for _ in range(300):
        if condition():
            return
        time.sleep(0.02)
    raise AssertionError("timed out")


def finish(client, job_id):
    for _ in range(200):
        r = client.get(f"/api/conversions/{job_id}").json()
        if r["status"] != "running":
            return r
        time.sleep(0.02)
    raise AssertionError("still running")


def run(client, wish="", **params):
    r = client.post("/api/conversions", content=PDF, params=params, headers={"X-Instructions": quote(wish)})
    assert r.status_code == 202, r.text
    return finish(client, r.json()["id"])


def test_converts_and_imports(service, tutor):
    service.answers = [fenced(GOOD)]
    r = run(tutor, aspect="9:16", wish="Seulement la partie 2, théorème")
    assert r["status"] == "done" and r["latex"] == GOOD and r["issues"] == [] and r["figures"] == 0
    path, key, body = service.asked[0]
    assert path == "/v1/models/one:generateContent" and key == "k3y"
    system = body["systemInstruction"]["parts"][0]["text"]
    assert "Format obligatoire" in system and "Description complète du format" in system
    pdf, text = body["contents"][0]["parts"]
    assert pdf["inlineData"]["mimeType"] == "application/pdf"
    assert "\\format{reel}" in text["text"] and "Seulement la partie 2, théorème" in text["text"]
    assert tutor.post("/api/projects/import", json={"latex": r["latex"]}).status_code == 201


def test_sends_import_errors_back(service, tutor):
    service.answers = [fenced(BAD), fenced(GOOD)]
    r = run(tutor)
    assert r["latex"] == GOOD and r["issues"] == []
    turns = service.asked[1][2]["contents"]
    assert [t["role"] for t in turns] == ["user", "model", "user"]
    assert "ligne 3" in turns[2]["parts"][0]["text"] and "includegraphics" in turns[2]["parts"][0]["text"]


def test_uncorrected_text_is_returned_with_its_issues(service, tutor):
    service.answers = [fenced(BAD)] * 3
    r = run(tutor)
    assert r["status"] == "done" and r["latex"] == BAD and r["issues"][0]["line"] == 3
    assert len(service.asked) == 3


def test_failed_correction_keeps_the_first_text(service, tutor):
    service.answers = [fenced(BAD), answer("", "MAX_TOKENS")]
    r = run(tutor)
    assert r["status"] == "done" and r["latex"] == BAD


FIGURES = "\\begin{slide}{F}\n\\begin{tikzpicture}\n\\draw (0,0) -- (%d,1);\n\\end{tikzpicture}\n\\end{slide}\n"


def test_figures_are_compiled_and_sent_back(service, tutor, monkeypatch):
    import maniroc.api.latex as latex_api
    from fastapi import HTTPException

    def preview(body):
        if "(3,1)" in body.tikz:
            raise HTTPException(503, "sandbox_unavailable")
        bad = "(1,1)" in body.tikz
        return {"errors": [{"detail": "! Erreur TeX"}] if bad else []}

    monkeypatch.setattr(latex_api, "figure_preview", preview)
    service.answers = [fenced(FIGURES % 1 + FIGURES % 2), fenced(FIGURES % 2)]
    r = run(tutor)
    asked = service.asked[1][2]["contents"][2]["parts"][0]["text"]
    assert "! Erreur TeX" in asked and "(1,1)" in asked and "(2,1)" not in asked
    assert r["figures"] == 0 and r["unchecked"] == 0 and "(2,1)" in r["latex"]
    # What could not be tried is said, not passed off as good.
    service.answers = [fenced(FIGURES % 2 + FIGURES % 3 + FIGURES % 4)]
    r = run(tutor)
    assert r["figures"] == 0 and r["unchecked"] == 2


def test_malformed_correction_keeps_the_first_text(service, tutor):
    service.answers = [fenced(BAD)] + [(200, {"candidates": [None]})] * 4
    r = run(tutor)
    assert r["status"] == "done" and r["latex"] == BAD


def test_places_are_limited_and_given_back(service, make_user):
    for i in range(4):
        make_user(f"{i}@x.ma")
    s = config.get_settings()
    c = convert.conversions
    first, second = c.reserve(s, 1), c.reserve(s, 1)
    assert not first.cancel.is_set() and not second.cancel.is_set()
    c.reserve(s, 2), c.reserve(s, 3)
    with pytest.raises(convert.ConvertError, match="conversions_busy"):
        c.reserve(s, 4)
    c.release(first)
    c.reserve(s, 4)
    assert c.remaining(s, 1) == 1


def test_refused_upload_leaves_the_conversion_before(service, tutor):
    service.answers = [fenced(GOOD), fenced(GOOD)]
    done = tutor.post("/api/conversions", content=PDF).json()["id"]
    finish(tutor, done)
    assert tutor.post("/api/conversions", content=b"PK").status_code == 422
    assert tutor.get(f"/api/conversions/{done}").json()["latex"] == GOOD
    run(tutor)
    assert tutor.get(f"/api/conversions/{done}").status_code == 404


def test_cancelled_while_the_pdf_arrives(service, make_user):
    make_user("a@x.ma")
    s, c = config.get_settings(), convert.conversions
    job = c.reserve(s, 1)
    c.cancel_all(1)
    c.run(s, job, PDF, "16:9", "")
    until(lambda: job.ended)
    assert service.asked == [] and job.result is None


@pytest.mark.parametrize("text", [
    "```LaTeX\nA\nB\n```\nVoilà, un long commentaire final.\n", "Bonjour\r\n```latex\r\nA\r\nB\r\n```\r\n", "A\nB", "```\nA\nB",
])
def test_extract_latex(text):
    assert convert.extract_latex(text) == "A\nB\n"


def test_service_address_must_be_encrypted(service, monkeypatch):
    for url, ok in (("http://ai.example/v1", False), ("https://ai.example/v1", True)):
        monkeypatch.setenv("MANIROC_AI_URL", url)
        config.get_settings.cache_clear()
        assert config.get_settings().ai_enabled is ok


def test_next_model_when_busy_then_gives_up(service, tutor):
    service.answers = [(429, {}), fenced(GOOD)]
    assert run(tutor)["status"] == "done"
    assert [a[0].split("/")[-1] for a in service.asked] == ["one:generateContent", "two:generateContent"]
    service.answers = [(429, {}), (503, {}), (404, {}), (500, {})]
    assert run(tutor)["error"] == "ai_busy"
    # Not counted against the tutor.
    assert tutor.get("/api/conversions").json()["remaining"] == 1


@pytest.mark.parametrize("reply, code", [
    ((403, {}), "ai_misconfigured"),
    ((400, {"error": {"message": "API key not valid"}}), "ai_misconfigured"),
    ((400, {"error": {"message": "The document has no pages."}}), "pdf_unreadable"),
    (answer("x", "MAX_TOKENS"), "pdf_too_long"),
    (answer("x", "SAFETY"), "ai_declined"),
    ((200, {"promptFeedback": {"blockReason": "OTHER"}}), "ai_declined"),
])
def test_errors(service, tutor, reply, code):
    service.answers = [reply]
    r = run(tutor)
    assert r["status"] == "failed" and r["error"] == code and r["latex"] is None


def test_daily_limit_and_privacy(service, tutor, make_user, login):
    service.answers = [fenced(GOOD)] * 2
    first = tutor.post("/api/conversions", content=PDF).json()["id"]
    finish(tutor, first)
    make_user("b@x.ma")
    assert login("b@x.ma").get(f"/api/conversions/{first}").status_code == 404
    run(tutor)
    r = tutor.post("/api/conversions", content=PDF)
    assert r.status_code == 429 and r.json()["detail"] == "conversion_limit"


def test_cancel(service, tutor):
    service.gate = threading.Event()
    service.answers = [fenced(BAD), fenced(GOOD)]
    job = tutor.post("/api/conversions", content=PDF).json()["id"]
    until(lambda: service.asked)
    assert tutor.delete("/api/conversions").status_code == 204
    assert tutor.get(f"/api/conversions/{job}").status_code == 404
    held = convert.conversions._jobs[job]
    service.gate.set()
    until(lambda: held.ended)
    assert held.result is None
    assert len(service.asked) == 1  # no correction asked after the cancellation


def test_refuses_other_files(service, tutor, monkeypatch):
    assert tutor.post("/api/conversions", content=b"PK\x03\x04").json()["detail"] == "not_a_pdf"
    import maniroc.api.convert as api
    monkeypatch.setattr(api, "MAX_PDF_BYTES", 10)
    assert tutor.post("/api/conversions", content=PDF).status_code == 413
    assert service.asked == []
    assert tutor.get("/api/conversions").json()["remaining"] == 2


def test_off_without_a_key(tutor, app, monkeypatch):
    from fastapi.testclient import TestClient

    info = tutor.get("/api/conversions").json()
    assert info["enabled"] is False
    assert tutor.post("/api/conversions", content=PDF).json()["detail"] == "ai_not_configured"
    assert TestClient(app).get("/api/conversions").status_code == 401


def test_cancelled_upload_does_not_replace_the_next(service, make_user):
    make_user("a@x.ma")
    service.answers = [fenced(GOOD)]
    s, c = config.get_settings(), convert.conversions
    first, second = c.reserve(s, 1), c.reserve(s, 1)
    c.run(s, second, PDF, "16:9", "")
    c.run(s, first, PDF, "16:9", "")
    until(lambda: first.ended and second.ended)
    assert first.result is None and second.result["latex"] == GOOD


def test_admin_sees_what_was_asked(service, tutor, make_user, login):
    make_user("boss@x.ma", role="admin")
    boss = login("boss@x.ma")
    listed = lambda **p: boss.get("/api/admin/conversions", params=p).json()  # noqa: E731
    assert tutor.get("/api/admin/conversions").status_code == 403
    assert listed() == {"items": [], "more": False}
    code, data = fenced(BAD)
    service.answers = [(code, {**data, "usageMetadata": {"totalTokenCount": 100}}), (503, {}),
                       (code, {**fenced(GOOD)[1], "usageMetadata": {"totalTokenCount": 20}})]
    r = tutor.post("/api/conversions", content=PDF, headers={
        "X-Instructions": quote("Partie 2, théorème"), "X-File-Name": quote("Leçon été.pdf")})
    finish(tutor, r.json()["id"])
    [c] = listed()["items"]
    assert (c["user_email"], c["file_name"], c["instructions"]) == ("a@x.ma", "Leçon été.pdf", "Partie 2, théorème")
    assert (c["status"], c["error"], c["models"], c["tokens"]) == ("done", None, ["one", "two"], 120)
    assert "latex" not in c and c["created_at"].endswith("Z")
    # Refused files leave no trace; a failure says why.
    assert tutor.post("/api/conversions", content=b"PK").status_code == 422
    service.answers = [answer("", "SAFETY")]
    assert run(tutor)["status"] == "failed"
    r = listed(limit=1)
    assert r["more"] is True and [(c["status"], c["error"]) for c in r["items"]] == [("failed", "ai_declined")]
    assert len(listed()["items"]) == 2


def test_cancelled_conversion_is_listed_at_once(service, tutor, make_user, login):
    make_user("boss@x.ma", role="admin")
    boss = login("boss@x.ma")
    status = lambda: boss.get("/api/admin/conversions").json()["items"][0]["status"]  # noqa: E731
    service.answers, service.gate = [fenced(GOOD)], threading.Event()
    job_id = tutor.post("/api/conversions", content=PDF).json()["id"]
    job = convert.conversions._jobs[job_id]
    until(lambda: service.asked)
    assert status() == "running"
    tutor.delete("/api/conversions")
    assert status() == "cancelled"
    service.gate.set()
    until(lambda: job.ended)
    assert status() == "cancelled"
    # Nor does a failure that comes late change it, or give the conversion back.
    service.gate, service.answers = threading.Event(), [(403, {})]
    job_id = tutor.post("/api/conversions", content=PDF).json()["id"]
    job = convert.conversions._jobs[job_id]
    until(lambda: len(service.asked) == 2)
    tutor.delete("/api/conversions")
    service.gate.set()
    until(lambda: job.ended)
    assert status() == "cancelled" and tutor.get("/api/conversions").json()["remaining"] == 0


def test_old_records_go_while_the_server_runs(app, make_user, monkeypatch):
    from datetime import timedelta

    from fastapi.testclient import TestClient

    from maniroc import db, main
    from maniroc.models import ConversionRecord, utcnow

    make_user("a@x.ma")
    monkeypatch.setattr(main, "CLEAN_UP_S", 0.05)
    with TestClient(app), db.get_sessionmaker()() as s:
        s.add(ConversionRecord(id="old", user_id=1, file_name="", instructions="", status="done",
                               created_at=utcnow() - timedelta(days=91)))
        s.commit()
        until(lambda: s.query(ConversionRecord).count() == 0)


def test_daily_limit_and_records_across_a_restart(service, tutor, monkeypatch):
    from datetime import timedelta

    from maniroc import db
    from maniroc.models import ConversionRecord, utcnow

    service.answers = [fenced(GOOD)]
    run(tutor)
    with db.get_sessionmaker()() as s:
        for name, days, status in (("lost", 0, "running"), ("yesterday", 2, "done"), ("old", 91, "done")):
            s.add(ConversionRecord(id=name, user_id=1, file_name=name, instructions="", status=status,
                                   created_at=utcnow() - timedelta(days=days)))
        s.commit()
    convert.tidy_records()
    with db.get_sessionmaker()() as s:
        assert s.get(ConversionRecord, "old") is None and s.get(ConversionRecord, "yesterday")
        assert s.get(ConversionRecord, "lost").error == "conversion_lost"
    # One of two used: neither the interrupted one nor the one of two days ago counts.
    assert convert.Conversions().remaining(config.get_settings(), 1) == 1


def test_a_failing_record_does_not_lose_the_lesson(service, tutor, monkeypatch):
    service.answers = [fenced(GOOD)]
    real = convert.update
    monkeypatch.setattr(convert, "update", lambda *a: (_ for _ in ()).throw(RuntimeError("disk full")))
    assert run(tutor)["latex"] == GOOD
    monkeypatch.setattr(convert, "update", real)
