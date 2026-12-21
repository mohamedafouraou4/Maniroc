import shutil

import pytest
from fastapi.testclient import TestClient

from conftest import CSRF


def test_health_and_security_headers(app):
    r = TestClient(app).get("/api/health")
    assert r.json()["ok"] is True
    assert "default-src 'self'" in r.headers["content-security-policy"]
    assert r.headers["x-frame-options"] == "DENY"


def test_login_logout_and_me(make_user, login, app):
    make_user("a@x.ma")
    c = login("a@x.ma")
    assert c.get("/api/auth/me").json()["email"] == "a@x.ma"
    assert c.post("/api/auth/logout").status_code == 204
    assert c.get("/api/auth/me").status_code == 401


def test_wrong_password_and_throttle(make_user, app):
    make_user("b@x.ma")
    c = TestClient(app)
    for _ in range(10):
        r = c.post("/api/auth/login", json={"email": "b@x.ma", "password": "nope"}, headers=CSRF)
        assert r.status_code == 401
    r = c.post("/api/auth/login", json={"email": "b@x.ma", "password": "correct horse battery"},
               headers=CSRF)
    assert r.status_code == 429


def test_csrf_header_required(make_user, app):
    make_user("c@x.ma")
    c = TestClient(app)
    r = c.post("/api/auth/login", json={"email": "c@x.ma", "password": "correct horse battery"})
    assert r.status_code == 403 and r.json()["detail"] == "csrf"


def test_invite_register_flow(make_user, login, app):
    make_user("admin@x.ma", role="admin")
    admin = login("admin@x.ma")
    inv = admin.post("/api/admin/invites", json={"email": "new@x.ma"}).json()
    token = inv["token"]
    anon = TestClient(app)
    assert anon.get(f"/api/auth/invite/{token}").json() == {"email": "new@x.ma"}
    body = {"token": token, "email": "other@x.ma", "display_name": "N", "password": "longpassword1"}
    assert anon.post("/api/auth/register", json=body, headers=CSRF).json()["detail"] == "invite_email_mismatch"
    body["email"] = "new@x.ma"
    r = anon.post("/api/auth/register", json=body, headers=CSRF)
    assert r.status_code == 201 and r.json()["role"] == "tutor"
    # Invite is single-use.
    r = TestClient(app).post("/api/auth/register", json={**body, "email": "x@x.ma"}, headers=CSRF)
    assert r.status_code == 404
    # Token is never listed again.
    assert all(i["token"] is None for i in admin.get("/api/admin/invites").json())


def test_tutor_cannot_use_admin_routes(make_user, login):
    make_user("t@x.ma")
    assert login("t@x.ma").post("/api/admin/invites", json={}).status_code == 403


def test_deactivated_user_loses_session(make_user, login):
    make_user("admin@x.ma", role="admin")
    t = make_user("t@x.ma")
    tutor = login("t@x.ma")
    admin = login("admin@x.ma")
    assert admin.patch(f"/api/admin/users/{t.id}", json={"is_active": False}).status_code == 200
    assert tutor.get("/api/auth/me").status_code == 401


def test_project_crud_and_visibility(make_user, login):
    make_user("a@x.ma")
    make_user("b@x.ma")
    a, b = login("a@x.ma"), login("b@x.ma")
    p = a.post("/api/projects", json={"title": "Limites"}).json()
    pid = p["id"]
    assert p["document"]["slides"][0]["objects"][0]["type"] == "math"

    # Private: invisible to b, same answer as a missing project.
    assert b.get(f"/api/projects/{pid}").status_code == 404
    assert b.get("/api/projects").json() == []

    p = a.put(f"/api/projects/{pid}", json={"revision": p["revision"], "visibility": "team"}).json()
    assert b.get(f"/api/projects/{pid}").status_code == 200
    assert [x["id"] for x in b.get("/api/projects?scope=team").json()] == [pid]
    # Viewers cannot edit, delete or render.
    assert b.put(f"/api/projects/{pid}", json={"revision": p["revision"], "title": "x"}).status_code == 403
    assert b.delete(f"/api/projects/{pid}").status_code == 403
    assert b.post(f"/api/projects/{pid}/renders", json={"slide_id": "s1"}).status_code == 403

    # Stale revision is rejected.
    r = a.put(f"/api/projects/{pid}", json={"revision": 1, "title": "x"})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "stale_revision"

    # Invalid document is rejected with details.
    doc = p["document"]
    doc["slides"][0]["objects"][0]["latex"] = r"\input{/etc/passwd}"
    r = a.put(f"/api/projects/{pid}", json={"revision": p["revision"], "document": doc})
    assert r.status_code == 422 and r.json()["detail"]["code"] == "invalid_document"
    assert r.json()["detail"]["errors"][0]["msg"].startswith("latex:forbidden_command")

    assert a.delete(f"/api/projects/{pid}").status_code == 204
    assert a.get(f"/api/projects/{pid}").status_code == 404


def test_latex_check_endpoint(make_user, login):
    make_user("a@x.ma")
    a = login("a@x.ma")
    assert a.post("/api/latex/check", json={"latex": r"\frac12"}).json() == {"errors": []}
    errs = a.post("/api/latex/check", json={"latex": r"\input{x}"}).json()["errors"]
    assert errs[0]["code"] == "forbidden_command"
    assert "frac" in a.get("/api/latex/allowlist").json()["commands"]


def test_render_queue_supersede_cache_and_access(make_user, login, settings):
    make_user("a@x.ma")
    make_user("b@x.ma")
    a, b = login("a@x.ma"), login("b@x.ma")
    pid = a.post("/api/projects", json={"title": "P"}).json()["id"]

    j1 = a.post(f"/api/projects/{pid}/renders", json={"slide_id": "s1"}).json()
    assert j1["status"] == "queued" and j1["video_url"] is None
    j2 = a.post(f"/api/projects/{pid}/renders", json={"slide_id": "s1"}).json()
    assert a.get(f"/api/renders/{j1['id']}").json()["status"] == "cancelled"
    assert a.get(f"/api/renders/{j2['id']}/video").status_code == 404
    assert a.post(f"/api/projects/{pid}/renders", json={"slide_id": "nope"}).status_code == 404

    # Private project: b cannot see the job.
    assert b.get(f"/api/renders/{j2['id']}").status_code == 404

    # Simulate the worker finishing: the cached file makes later identical requests instant.
    from maniroc.db import get_sessionmaker
    from maniroc.models import RenderJob

    with get_sessionmaker()() as s:
        job = s.get(RenderJob, j2["id"])
        settings.cache_dir.mkdir(parents=True, exist_ok=True)
        (settings.cache_dir / f"{job.cache_key}.mp4").write_bytes(b"fake mp4")
        job.status = "done"
        s.commit()
    assert a.get(f"/api/renders/{j2['id']}/video").content == b"fake mp4"
    j3 = a.post(f"/api/projects/{pid}/renders", json={"slide_id": "s1"}).json()
    assert j3["status"] == "done" and j3["video_url"]


def test_active_render_limit(make_user, login, monkeypatch):
    monkeypatch.setenv("MANIROC_MAX_ACTIVE_JOBS", "1")
    from maniroc import config

    config.get_settings.cache_clear()
    make_user("a@x.ma")
    a = login("a@x.ma")
    p1 = a.post("/api/projects", json={"title": "1"}).json()["id"]
    p2 = a.post("/api/projects", json={"title": "2"}).json()["id"]
    assert a.post(f"/api/projects/{p1}/renders", json={"slide_id": "s1"}).status_code == 202
    assert a.post(f"/api/projects/{p2}/renders", json={"slide_id": "s1"}).status_code == 429


def test_unknown_api_route_is_json_404(app):
    r = TestClient(app).get("/api/nope")
    assert r.status_code == 404 and r.json() == {"detail": "not_found"}


MAIN = "mohamed.afouraou4@gmail.com"


def test_main_admin_is_protected(make_user, login, app):
    main = make_user(MAIN, role="admin")
    make_user("other@x.ma", role="admin")
    other = login("other@x.ma")
    users = {u["email"]: u for u in other.get("/api/admin/users").json()}
    assert users[MAIN]["is_main_admin"] is True and users["other@x.ma"]["is_main_admin"] is False
    for patch in ({"role": "tutor"}, {"is_active": False}):
        r = other.patch(f"/api/admin/users/{main.id}", json=patch)
        assert r.status_code == 403 and r.json()["detail"] == "main_admin_protected"
    # Nor can another admin take the account over with a reset link.
    assert other.post(f"/api/admin/users/{main.id}/reset-link").status_code == 403
    # Nobody can sign up as the main admin with an invitation.
    token = other.post("/api/admin/invites", json={}).json()["token"]
    body = {"token": token, "email": MAIN, "display_name": "X", "password": "longpassword1"}
    r = TestClient(app).post("/api/auth/register", json=body, headers=CSRF)
    assert r.status_code == 403 and r.json()["detail"] == "email_reserved"


def test_admin_can_promote_and_invite_admins(make_user, login, app):
    make_user("admin@x.ma", role="admin")
    t = make_user("t@x.ma")
    admin = login("admin@x.ma")
    assert admin.patch(f"/api/admin/users/{t.id}", json={"role": "admin"}).json()["role"] == "admin"
    token = admin.post("/api/admin/invites", json={"role": "admin"}).json()["token"]
    body = {"token": token, "email": "n@x.ma", "display_name": "N", "password": "longpassword1"}
    assert TestClient(app).post("/api/auth/register", json=body, headers=CSRF).json()["role"] == "admin"


def test_password_reset_link(make_user, login, app):
    make_user("admin@x.ma", role="admin")
    t = make_user("t@x.ma")
    old_session = login("t@x.ma")
    admin = login("admin@x.ma")
    first = admin.post(f"/api/admin/users/{t.id}/reset-link").json()["token"]
    token = admin.post(f"/api/admin/users/{t.id}/reset-link").json()["token"]
    anon = TestClient(app)
    # A newer link replaces the older one.
    assert anon.get(f"/api/auth/reset/{first}").status_code == 404
    assert anon.get(f"/api/auth/reset/{token}").json() == {"email": "t@x.ma"}
    short = anon.post("/api/auth/reset", json={"token": token, "password": "short"}, headers=CSRF)
    assert short.status_code == 422
    r = anon.post("/api/auth/reset", json={"token": token, "password": "new password 123"}, headers=CSRF)
    assert r.status_code == 200 and r.json()["email"] == "t@x.ma"
    # Signed in with the new password, old sessions gone, link single-use.
    anon.headers.update(CSRF)
    assert anon.get("/api/auth/me").status_code == 200
    assert old_session.get("/api/auth/me").status_code == 401
    login("t@x.ma", "new password 123")
    again = TestClient(app).post("/api/auth/reset", json={"token": token, "password": "another pass 1"},
                                 headers=CSRF)
    assert again.status_code == 404


def test_reset_link_rules(make_user, login, app):
    make_user("admin@x.ma", role="admin")
    t = make_user("t@x.ma")
    admin = login("admin@x.ma")
    tutor = login("t@x.ma")
    assert tutor.post(f"/api/admin/users/{t.id}/reset-link").status_code == 403
    token = admin.post(f"/api/admin/users/{t.id}/reset-link").json()["token"]
    admin.patch(f"/api/admin/users/{t.id}", json={"is_active": False})
    # A deactivated account cannot use a link, nor get a new one.
    assert TestClient(app).get(f"/api/auth/reset/{token}").status_code == 404
    r = admin.post(f"/api/admin/users/{t.id}/reset-link")
    assert r.status_code == 400 and r.json()["detail"] == "user_inactive"


def test_cli_main_admin_and_reset_link(settings, capsys, monkeypatch):
    from maniroc import cli

    monkeypatch.setattr(cli.getpass, "getpass", lambda _prompt: "a long password")
    assert cli.main(["create-admin", "--name", "Main"]) == 0
    assert cli.main(["reset-link"]) == 0
    link = capsys.readouterr().out.strip().splitlines()[-1]
    assert link.startswith("http://localhost:8000/#/reset/")
    assert cli.main(["create-admin", "--name", "Main"]) == 1  # already an admin


TIKZ = r"\begin{tikzpicture}\draw[->] (0,0) -- (1,0) node[right] {$x$};\end{tikzpicture}"


def test_figure_object_saved_and_checked(make_user, login):
    make_user("a@x.ma")
    a = login("a@x.ma")
    p = a.post("/api/projects", json={"title": "Figures"}).json()
    doc = p["document"]
    doc["slides"][0]["objects"].append({"id": "f1", "type": "figure", "tikz": TIKZ, "position": [1, 1],
                                        "scale": 1.5, "color": "#ffcc00"})
    r = a.put(f"/api/projects/{p['id']}", json={"revision": p["revision"], "document": doc})
    assert r.status_code == 200, r.text
    fig = r.json()["document"]["slides"][0]["objects"][-1]
    assert fig["type"] == "figure" and fig["tikz"] == TIKZ
    doc["slides"][0]["objects"][-1]["tikz"] = r"\begin{tikzpicture}\node {\input{/etc/passwd}};\end{tikzpicture}"
    r = a.put(f"/api/projects/{p['id']}", json={"revision": r.json()["revision"], "document": doc})
    assert r.status_code == 422
    check = a.post("/api/latex/check", json={"latex": TIKZ, "mode": "figure"}).json()
    assert check == {"errors": []}


def test_figure_preview_rejects_unsafe_without_compiling(make_user, login):
    make_user("a@x.ma")
    a = login("a@x.ma")
    r = a.post("/api/latex/figure", json={"tikz": r"\begin{tikzpicture}\def\x{1}\end{tikzpicture}"}).json()
    assert r["svg"] is None and r["errors"][0]["code"] == "forbidden_command"
    assert a.post("/api/latex/figure", json={"tikz": TIKZ, "color": "red"}).status_code == 422


@pytest.mark.skipif(not all(shutil.which(b) for b in ("latex", "dvisvgm", "bwrap")), reason="needs latex, dvisvgm, bwrap")
def test_figure_preview_compiles_in_sandbox(make_user, login, settings):
    make_user("a@x.ma")
    a = login("a@x.ma")
    r = a.post("/api/latex/figure", json={"tikz": TIKZ, "color": "#ffcc00"}).json()
    assert r["errors"] == [] and r["svg"].lstrip().startswith("<?xml")
    assert 30 < r["width_pt"] < 60 and r["height_pt"] > 3
    assert "#fc0" in r["svg"] or "#ffcc00" in r["svg"].lower()  # the default ink
    # Cached: the second call does not compile again.
    assert list((settings.cache_dir / "figures").glob("*.json"))
    assert a.post("/api/latex/figure", json={"tikz": TIKZ, "color": "#ffcc00"}).json() == r
    # A TeX error comes back as a message, not a server error.
    bad = a.post("/api/latex/figure", json={"tikz": r"\begin{tikzpicture}\draw[nonsense] (0,0);\end{tikzpicture}"}).json()
    assert bad["svg"] is None and bad["errors"][0]["code"] == "tikz_error" and "nonsense" in bad["errors"][0]["detail"]
    assert not any(p.name.startswith("figure-") for p in settings.jobs_dir.iterdir())
