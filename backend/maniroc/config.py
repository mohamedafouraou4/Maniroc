"""Settings, read once from environment variables (all prefixed MANIROC_)."""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
PROJECT_DIR = BACKEND_DIR.parent
DEFAULT_ADMIN_EMAIL = "mohamed.afouraou4@gmail.com"


def _bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    return default if raw is None else int(raw)


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    database_url: str
    # Cookies get the Secure flag; turn off only for local http development.
    secure_cookies: bool
    session_days: int
    # Renders run under bubblewrap. Running without it is for local development only.
    allow_unsandboxed: bool
    render_python: Path
    render_timeout_s: int
    render_cpu_s: int
    render_memory_mb: int
    max_active_jobs_per_user: int
    max_upload_mb: int
    frontend_dist: Path
    # The main admin: always admin, and other admins cannot demote or deactivate it.
    main_admin_email: str

    @property
    def jobs_dir(self) -> Path:
        return self.data_dir / "jobs"

    @property
    def cache_dir(self) -> Path:
        return self.data_dir / "media" / "cache"

    @property
    def assets_dir(self) -> Path:
        return self.data_dir / "media" / "assets"

    @property
    def exports_dir(self) -> Path:
        return self.data_dir / "media" / "exports"


@lru_cache
def get_settings() -> Settings:
    data_dir = Path(os.environ.get("MANIROC_DATA_DIR", BACKEND_DIR / "data")).resolve()
    return Settings(
        data_dir=data_dir,
        database_url=os.environ.get("MANIROC_DATABASE_URL", f"sqlite:///{data_dir / 'maniroc.db'}"),
        secure_cookies=_bool("MANIROC_SECURE_COOKIES", True),
        session_days=_int("MANIROC_SESSION_DAYS", 14),
        allow_unsandboxed=_bool("MANIROC_ALLOW_UNSANDBOXED", False),
        render_python=Path(os.environ.get("MANIROC_RENDER_PYTHON", sys.executable)),
        render_timeout_s=_int("MANIROC_RENDER_TIMEOUT", 180),
        render_cpu_s=_int("MANIROC_RENDER_CPU", 240),
        render_memory_mb=_int("MANIROC_RENDER_MEMORY_MB", 3072),
        max_active_jobs_per_user=_int("MANIROC_MAX_ACTIVE_JOBS", 4),
        max_upload_mb=_int("MANIROC_MAX_UPLOAD_MB", 50),
        frontend_dist=Path(os.environ.get("MANIROC_FRONTEND_DIST", PROJECT_DIR / "frontend" / "dist")),
        main_admin_email=os.environ.get("MANIROC_ADMIN_EMAIL", DEFAULT_ADMIN_EMAIL).strip().lower(),
    )
