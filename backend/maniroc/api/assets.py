"""Audio and picture assets: upload (or browser recording), list, serve, delete.

Uploads are decoded only inside the sandbox: ffmpeg turns any audio (or the
audio track of a video) into stereo 48 kHz AAC, which is what the editor plays
and what exports mix. Pictures become WebP (render/picture.py). The original file is
never kept.
"""

from __future__ import annotations

import json
import shutil
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..deps import current_user, get_owned_project, get_viewable_project
from ..models import Asset, User, new_id
from ..render import media
from ..render.sandbox import SandboxUnavailable, run_sandboxed
from ..schema import MAX_AUDIO_SECONDS, ProjectDocument

router = APIRouter(tags=["assets"])

MAX_ASSETS_PER_PROJECT = 200
TRANSCODE_TIMEOUT_S = 300
PICTURE_TIMEOUT_S = 60
PICTURE_FILE = Path(media.__file__).with_name("picture.py")


class AssetOut(BaseModel):
    id: str
    project_id: str
    name: str
    kind: str
    duration: float
    width: int
    height: int
    size: int
    created_at: datetime
    url: str


def _out(a: Asset) -> AssetOut:
    return AssetOut(id=a.id, project_id=a.project_id, name=a.name, kind=a.kind, duration=a.duration,
                    width=a.width, height=a.height, size=a.size, created_at=a.created_at,
                    url=f"/api/assets/{a.id}/{'image' if a.kind == 'image' else 'audio'}")


def _asset_for_viewer(asset_id: str, db: Session, user: User) -> Asset:
    asset = db.get(Asset, asset_id)
    if asset is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "asset_not_found")
    get_viewable_project(asset.project_id, db, user)  # 404 if the project is not visible
    return asset


def _normalise_audio(job_dir: Path) -> dict:
    """Transcode job_dir/input to job_dir/out.m4a in the sandbox; return its asset fields."""
    settings = get_settings()
    try:
        rc, out = run_sandboxed(settings, job_dir,
                                media.transcode_audio("{work}/input", "{work}/out.m4a", MAX_AUDIO_SECONDS),
                                TRANSCODE_TIMEOUT_S)
        if rc != 0 or not (job_dir / "out.m4a").is_file():
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "audio_unreadable")
        rc, out = run_sandboxed(settings, job_dir, media.probe_duration("{work}/out.m4a"), 60)
    except SandboxUnavailable:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "sandbox_unavailable") from None
    try:
        duration = float(out.strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "audio_unreadable") from None
    if rc != 0 or duration < 0.1:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "audio_empty")
    return {"kind": "audio", "duration": round(duration, 3)}


def _normalise_picture(job_dir: Path) -> dict:
    """Turn job_dir/input into job_dir/out.webp in the sandbox; return its asset fields."""
    settings = get_settings()
    shutil.copyfile(PICTURE_FILE, job_dir / "picture.py")
    try:
        rc, _ = run_sandboxed(settings, job_dir,
                              [str(settings.render_python.absolute()), "-I", "{work}/picture.py"], PICTURE_TIMEOUT_S)
    except SandboxUnavailable:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "sandbox_unavailable") from None
    if rc != 0 or not (job_dir / "out.webp").is_file():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "image_unreadable")
    size = json.loads((job_dir / "result.json").read_text())
    return {"kind": "image", "duration": 0.0, "width": int(size["width"]), "height": int(size["height"])}


@router.post("/api/projects/{project_id}/assets", response_model=AssetOut, status_code=status.HTTP_201_CREATED)
async def upload_asset(project_id: str, request: Request,
                       name: Annotated[str, Query(min_length=1, max_length=120)] = "audio",
                       user: User = Depends(current_user), db: Session = Depends(get_db)):
    """The request body is the raw file (any audio or video type ffmpeg can read)."""
    return await _store(project_id, request, name, "audio", _normalise_audio, user, db)


@router.post("/api/projects/{project_id}/images", response_model=AssetOut, status_code=status.HTTP_201_CREATED)
async def upload_image(project_id: str, request: Request,
                       name: Annotated[str, Query(min_length=1, max_length=120)] = "image",
                       user: User = Depends(current_user), db: Session = Depends(get_db)):
    """The request body is the raw picture (JPEG, PNG, WebP, GIF... whatever Pillow can read)."""
    return await _store(project_id, request, name, "image", _normalise_picture, user, db)


async def _store(project_id: str, request: Request, name: str, fallback: str,
                 normalise: Callable[[Path], dict], user: User, db: Session) -> AssetOut:
    project = get_owned_project(project_id, db, user)
    settings = get_settings()
    count = db.scalar(select(func.count()).select_from(Asset).where(Asset.project_id == project.id))
    if count >= MAX_ASSETS_PER_PROJECT:
        raise HTTPException(status.HTTP_409_CONFLICT, "too_many_assets")
    limit = settings.max_upload_mb * 1024 * 1024
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "file_too_large")

    asset_id = new_id()
    job_dir = settings.jobs_dir / f"upload-{asset_id}"
    job_dir.mkdir(parents=True)
    try:
        size = 0
        with open(job_dir / "input", "wb") as f:
            async for chunk in request.stream():
                size += len(chunk)
                if size > limit:
                    raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "file_too_large")
                f.write(chunk)
        if size == 0:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"{fallback}_empty")
        fields = await run_in_threadpool(normalise, job_dir)
        settings.assets_dir.mkdir(parents=True, exist_ok=True)
        clean_name = "".join(c for c in name if c.isprintable()).strip()[:120] or fallback
        asset = Asset(id=asset_id, project_id=project.id, owner_id=user.id, name=clean_name, **fields)
        target = settings.assets_dir / asset.file_name
        shutil.move(job_dir / f"out{target.suffix}", target)
        asset.size = target.stat().st_size
        db.add(asset)
        db.commit()
        return _out(asset)
    finally:
        shutil.rmtree(job_dir, ignore_errors=True)


@router.get("/api/projects/{project_id}/assets", response_model=list[AssetOut])
def list_assets(project_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    project = get_viewable_project(project_id, db, user)
    rows = db.scalars(select(Asset).where(Asset.project_id == project.id).order_by(Asset.created_at.desc()))
    return [_out(a) for a in rows]


@router.get("/api/assets/{asset_id}/audio")
def asset_audio(asset_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    asset = _asset_for_viewer(asset_id, db, user)
    return _file(asset, "audio", "audio/mp4")


@router.get("/api/assets/{asset_id}/image")
def asset_image(asset_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return _file(_asset_for_viewer(asset_id, db, user), "image", "image/webp")


def _file(asset: Asset, kind: str, media_type: str) -> FileResponse:
    path = get_settings().assets_dir / asset.file_name
    if asset.kind != kind or not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "asset_not_found")
    return FileResponse(path, media_type=media_type, headers={"Cache-Control": "private, max-age=86400"})


@router.delete("/api/assets/{asset_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_asset(asset_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    asset = _asset_for_viewer(asset_id, db, user)
    project = get_owned_project(asset.project_id, db, user)
    doc = ProjectDocument.model_validate_json(project.document)
    used = {c.asset for s in doc.slides for c in s.audio} | {
        o.asset for s in doc.slides for o in s.objects if o.type == "image"}
    if asset.id in used:
        raise HTTPException(status.HTTP_409_CONFLICT, "asset_in_use")
    path = get_settings().assets_dir / asset.file_name
    db.delete(asset)
    db.commit()
    path.unlink(missing_ok=True)
