"""FastAPI application: API routes, security headers, and the built frontend."""

from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .api import admin, assets, auth, convert, latex, projects, renders
from .config import get_settings
from .convert import drop_old_records, tidy_records
from .db import init_db
from .deps import csrf_guard

CLEAN_UP_S = 6 * 3600

CSP = "; ".join([
    "default-src 'self'",
    "script-src 'self'",
    # KaTeX and Spectrum set inline style attributes.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
])


async def _clean_up_regularly():
    """Old conversion records go even when nobody converts anything."""
    while True:
        await asyncio.sleep(CLEAN_UP_S)
        try:
            await asyncio.to_thread(drop_old_records)
        except Exception:
            logging.getLogger("maniroc").exception("clean-up failed")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    tidy_records()
    task = asyncio.create_task(_clean_up_regularly())
    yield
    task.cancel()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(title="Maniroc", version=__version__, lifespan=lifespan,
                  dependencies=[Depends(csrf_guard)],
                  docs_url="/api/docs", redoc_url=None, openapi_url="/api/openapi.json")

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        h = response.headers
        h.setdefault("Content-Security-Policy", CSP)
        h.setdefault("X-Content-Type-Options", "nosniff")
        h.setdefault("Referrer-Policy", "same-origin")
        h.setdefault("X-Frame-Options", "DENY")
        h.setdefault("Permissions-Policy", "camera=(), geolocation=(), microphone=(self)")
        if request.url.path.startswith("/api/"):
            h.setdefault("Cache-Control", "no-store")
        return response

    for r in (auth.router, admin.router, projects.router, renders.router, assets.router, latex.router,
              convert.router):
        app.include_router(r)

    @app.get("/api/health")
    def health():
        return {"ok": True, "version": __version__}

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
    def api_not_found(rest: str):
        return JSONResponse({"detail": "not_found"}, status_code=404)

    dist = settings.frontend_dist
    if (dist / "index.html").is_file():
        if (dist / "assets").is_dir():
            app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str):
            # Real files from the build (favicon, docs images), else the app shell.
            candidate = (dist / path).resolve()
            if path and candidate.is_file() and candidate.is_relative_to(dist.resolve()):
                return FileResponse(candidate)
            return FileResponse(dist / "index.html", headers={"Cache-Control": "no-cache"})

    return app


app = create_app()
