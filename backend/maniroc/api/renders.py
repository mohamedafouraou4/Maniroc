"""Render requests, status and video download."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import update
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..deps import current_user, get_owned_project, get_viewable_project
from ..models import Project, RenderJob, User, utcnow
from ..render.jobs import (ACTIVE, active_jobs_for_user, build_payload, cached_video, enqueue,
                           enqueue_export, export_file, export_payload)
from ..schema import ProjectDocument

router = APIRouter(tags=["renders"])


class RenderIn(BaseModel):
    slide_id: Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,32}$")]
    quality: Literal["draft", "final"] = "draft"


class ExportIn(BaseModel):
    resolution: Literal["720p", "1080p"] = "1080p"


class RenderOut(BaseModel):
    id: str
    project_id: str
    kind: str
    slide_id: str
    quality: str
    progress: float
    status: str
    error: str | None
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    video_url: str | None
    queue_position: int | None = None


def _out(job: RenderJob, db: Session) -> RenderOut:
    position = None
    if job.status == "queued":
        position = db.query(RenderJob).filter(RenderJob.status == "queued",
                                              RenderJob.created_at < job.created_at).count()
    return RenderOut(id=job.id, project_id=job.project_id, kind=job.kind, slide_id=job.slide_id,
                     quality=job.quality, progress=job.progress, status=job.status, error=job.error, created_at=job.created_at,
                     started_at=job.started_at, finished_at=job.finished_at,
                     video_url=f"/api/renders/{job.id}/video" if job.status == "done" else None,
                     queue_position=position)


def _job_for_viewer(job_id: str, db: Session, user: User) -> RenderJob:
    job = db.get(RenderJob, job_id)
    if job is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "render_not_found")
    get_viewable_project(job.project_id, db, user)  # 404 if the project is not visible
    return job


@router.post("/api/projects/{project_id}/renders", response_model=RenderOut,
             status_code=status.HTTP_202_ACCEPTED)
def request_render(project_id: str, body: RenderIn, user: User = Depends(current_user),
                   db: Session = Depends(get_db)):
    project: Project = get_owned_project(project_id, db, user)
    doc = ProjectDocument.model_validate_json(project.document)
    slide = doc.slide(body.slide_id)
    if slide is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "slide_not_found")
    if active_jobs_for_user(db, user.id) >= get_settings().max_active_jobs_per_user:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too_many_renders")
    job = enqueue(db, project_id=project.id, slide_id=slide.id, user_id=user.id,
                  quality=body.quality, payload=build_payload(doc, slide, body.quality))
    return _out(job, db)


@router.post("/api/projects/{project_id}/exports", response_model=RenderOut,
             status_code=status.HTTP_202_ACCEPTED)
def request_export(project_id: str, body: ExportIn, user: User = Depends(current_user),
                   db: Session = Depends(get_db)):
    """Whole project, final quality, with audio, as one MP4 to download."""
    project: Project = get_owned_project(project_id, db, user)
    doc = ProjectDocument.model_validate_json(project.document)
    if not doc.slides:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "no_slides")
    if active_jobs_for_user(db, user.id) >= get_settings().max_active_jobs_per_user:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too_many_renders")
    job = enqueue_export(db, project_id=project.id, user_id=user.id,
                         payload=export_payload(doc, project.title, body.resolution))
    return _out(job, db)


@router.get("/api/projects/{project_id}/exports/latest", response_model=RenderOut | None)
def latest_export(project_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """The project's most recent export (to download it again after a reload), or null."""
    get_viewable_project(project_id, db, user)
    job = (db.query(RenderJob).filter(RenderJob.project_id == project_id, RenderJob.kind == "export")
           .order_by(RenderJob.created_at.desc()).first())
    return _out(job, db) if job else None


@router.get("/api/renders/{job_id}", response_model=RenderOut)
def render_status(job_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return _out(_job_for_viewer(job_id, db, user), db)


@router.post("/api/renders/{job_id}/cancel", response_model=RenderOut)
def cancel_render(job_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = _job_for_viewer(job_id, db, user)
    if job.user_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "owner_only")
    if job.status in ACTIVE:
        db.execute(update(RenderJob).where(RenderJob.id == job.id, RenderJob.status == "queued")
                   .values(status="cancelled", finished_at=utcnow()))
        db.execute(update(RenderJob).where(RenderJob.id == job.id, RenderJob.status == "running")
                   .values(cancel_requested=True))
        db.commit()
        db.refresh(job)
    return _out(job, db)


@router.get("/api/renders/{job_id}/video")
def render_video(job_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = _job_for_viewer(job_id, db, user)
    if job.status != "done":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "video_not_available")
    if job.kind == "export":
        path = export_file(job.id)
        if path is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "video_not_available")
        project = db.get(Project, job.project_id)
        name = _safe_filename(project.title if project else "video")
        # filename= is an ASCII fallback; filename*= carries the real (UTF-8) name.
        return FileResponse(path, media_type="video/mp4", filename=f"{name}.mp4",
                            headers={"Cache-Control": "private, max-age=86400"})
    path = cached_video(job.cache_key)
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "video_not_available")
    return FileResponse(path, media_type="video/mp4", headers={"Cache-Control": "private, max-age=86400"})


def _safe_filename(title: str) -> str:
    keep = "".join(c if c.isalnum() or c in " -_" else "_" for c in title).strip()
    return keep[:80] or "video"
