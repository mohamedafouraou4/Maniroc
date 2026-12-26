from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from maniroc import config, db

CSRF = {"X-Maniroc": "1"}


def _clear_caches() -> None:
    config.get_settings.cache_clear()
    db.get_engine.cache_clear()
    db.get_sessionmaker.cache_clear()


@pytest.fixture(autouse=True)
def _reset_throttles():
    from maniroc.security import email_throttle, ip_throttle

    for t in (email_throttle, ip_throttle):
        t._fails.clear()
    yield


@pytest.fixture()
def settings(tmp_path, monkeypatch):
    monkeypatch.setenv("MANIROC_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("MANIROC_SECURE_COOKIES", "0")
    monkeypatch.setenv("MANIROC_FRONTEND_DIST", str(tmp_path / "no-frontend"))
    monkeypatch.delenv("MANIROC_AI_KEY", raising=False)
    _clear_caches()
    db.init_db()
    yield config.get_settings()
    db.get_engine().dispose()
    _clear_caches()


@pytest.fixture()
def app(settings):
    from maniroc.main import create_app

    return create_app()


@pytest.fixture()
def make_user(settings):
    from maniroc.models import User
    from maniroc.security import hash_password

    def _make(email: str, role: str = "tutor", password: str = "correct horse battery") -> User:
        with db.get_sessionmaker()() as s:
            u = User(email=email, display_name=email.split("@")[0], role=role,
                     password_hash=hash_password(password))
            s.add(u)
            s.commit()
            return u

    return _make


@pytest.fixture()
def login(app):
    def _login(email: str, password: str = "correct horse battery") -> TestClient:
        c = TestClient(app)
        r = c.post("/api/auth/login", json={"email": email, "password": password}, headers=CSRF)
        assert r.status_code == 200, r.text
        c.headers.update(CSRF)
        return c

    return _login
