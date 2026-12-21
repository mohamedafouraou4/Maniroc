"""LaTeX check for live validation in the editor, figure previews, and the allowlist for the docs page."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import threading
import uuid
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from ..config import get_settings
from ..deps import current_user
from ..latex import (
    ALLOWED_COMMANDS,
    ALLOWED_ENVIRONMENTS,
    MAX_FIGURE_LENGTH,
    MAX_LENGTH,
    TIKZ_COMMANDS,
    TIKZ_ENVIRONMENTS,
    check_figure,
    check_latex,
)
from ..render.runtime import RUNTIME_VERSION
from ..render.sandbox import SandboxUnavailable, run_sandboxed
from ..schema import Color

router = APIRouter(prefix="/api/latex", tags=["latex"], dependencies=[Depends(current_user)])

RUNTIME_FILE = Path(__file__).resolve().parents[1] / "render" / "runtime.py"
FIGURE_TIMEOUT_S = 40
# Figure previews compile TeX in the web process (in the sandbox): at most two at once.
_compiling = threading.BoundedSemaphore(2)


class CheckIn(BaseModel):
    latex: Annotated[str, Field(max_length=MAX_FIGURE_LENGTH * 2)]
    mode: Literal["math", "text", "figure"] = "math"


@router.post("/check")
def check(body: CheckIn):
    errors = check_figure(body.latex) if body.mode == "figure" else check_latex(body.latex, body.mode)
    return {"errors": [e.as_dict() for e in errors]}


class FigureIn(BaseModel):
    tikz: Annotated[str, Field(max_length=MAX_FIGURE_LENGTH * 2)]
    color: Color = "#ffffff"


def _svg_size(svg: str) -> tuple[float, float]:
    """Width and height of a dvisvgm SVG, in TeX points."""
    head = svg[: svg.find(">", svg.find("<svg")) + 1]
    w = re.search(r"\swidth=['\"]([\d.]+)pt", head)
    h = re.search(r"\sheight=['\"]([\d.]+)pt", head)
    return (float(w.group(1)) if w else 0.0), (float(h.group(1)) if h else 0.0)


@router.post("/figure")
def figure_preview(body: FigureIn):
    """Compile a TikZ figure to SVG for the editor's preview (the render makes the same SVG).

    Returns {errors, svg, width_pt, height_pt}: allowlist errors, or a ``tikz_error`` with
    TeX's message, leave ``svg`` null. Results are cached by source and colour."""
    errors = check_figure(body.tikz)
    if errors:
        return {"errors": [e.as_dict() for e in errors], "svg": None, "width_pt": 0, "height_pt": 0}
    settings = get_settings()
    key = hashlib.sha256(f"{RUNTIME_VERSION}\n{body.color}\n{body.tikz}".encode()).hexdigest()
    cache_dir = settings.cache_dir / "figures"
    cached = cache_dir / f"{key}.json"
    if cached.is_file():
        return json.loads(cached.read_text(encoding="utf-8"))
    if not _compiling.acquire(timeout=FIGURE_TIMEOUT_S):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "figure_busy")
    job_dir = settings.jobs_dir / f"figure-{uuid.uuid4().hex}"
    try:
        job_dir.mkdir(parents=True)
        shutil.copyfile(RUNTIME_FILE, job_dir / "runtime.py")
        (job_dir / "job.json").write_text(json.dumps({"figure": {"tikz": body.tikz, "color": body.color}}),
                                          encoding="utf-8")
        python = str(settings.render_python.absolute())
        rc, out = run_sandboxed(settings, job_dir, [python, "-I", "{work}/runtime.py", "{work}/job.json"],
                                FIGURE_TIMEOUT_S)
        result_file = job_dir / "result.json"
        result = json.loads(result_file.read_text()) if result_file.is_file() else {}
        if rc != 0 or "svg" not in result:
            detail = result.get("error") or ("timeout" if rc == -1 else out.strip()[-400:])
            # Not cached: a timeout may pass next time on a quieter server.
            return {"errors": [{"code": "tikz_error", "position": 0, "detail": detail[:600]}],
                    "svg": None, "width_pt": 0, "height_pt": 0}
        svg_path = (job_dir / result["svg"]).resolve()
        if not svg_path.is_relative_to(job_dir.resolve()) or not svg_path.is_file():
            raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, "figure_failed")
        svg = svg_path.read_text(encoding="utf-8", errors="replace")
        width, height = _svg_size(svg)
        data = {"errors": [], "svg": svg, "width_pt": width, "height_pt": height}
        cache_dir.mkdir(parents=True, exist_ok=True)
        tmp = cache_dir / f".{key}.{uuid.uuid4().hex}.tmp"
        tmp.write_text(json.dumps(data), encoding="utf-8")
        tmp.replace(cached)
        return data
    except SandboxUnavailable:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "sandbox_unavailable") from None
    finally:
        _compiling.release()
        shutil.rmtree(job_dir, ignore_errors=True)


@router.get("/allowlist")
def allowlist():
    return {"commands": sorted(ALLOWED_COMMANDS), "environments": sorted(ALLOWED_ENVIRONMENTS),
            "figure_commands": sorted(TIKZ_COMMANDS), "figure_environments": sorted(TIKZ_ENVIRONMENTS),
            "max_length": MAX_LENGTH, "max_figure_length": MAX_FIGURE_LENGTH}
