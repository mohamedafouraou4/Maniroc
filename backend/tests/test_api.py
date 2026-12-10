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
