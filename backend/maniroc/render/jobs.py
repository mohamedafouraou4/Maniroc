"""Creating render jobs: render settings, cache keys, superseding old drafts."""

from __future__ import annotations

import hashlib
import json
from importlib import metadata

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import RenderJob, utcnow
from ..schema import EFFECTS, PICTURE_ONLY, ProjectDocument, Slide, frame_size
from .runtime import RUNTIME_VERSION

# Landscape pixel sizes; 9:16 swaps width and height.
RESOLUTIONS = {"480p": (854, 480), "720p": (1280, 720), "1080p": (1920, 1080)}
DRAFT = {"resolution": "480p", "fps": 15}
ACTIVE = ("queued", "running")
# What the render needs from a slide: audio, notes and title do not change the frames.
SLIDE_RENDER_FIELDS = {"id", "objects", "timeline"}


def _manim_version() -> str:
    try:
        return metadata.version("manim")
    except metadata.PackageNotFoundError:  # pragma: no cover
        return "unknown"


def pixel_size(resolution: str, aspect: str) -> tuple[int, int]:
    w, h = RESOLUTIONS[resolution]
    return (w, h) if aspect == "16:9" else (h, w)


def build_payload(doc: ProjectDocument, slide: Slide, quality: str,
                  resolution: str | None = None) -> dict:
    """job.json for the render runtime. ``resolution`` overrides the project's for final renders."""
    aspect = doc.settings.aspect
    if quality == "draft":
        resolution, fps = DRAFT["resolution"], DRAFT["fps"]
    else:
        resolution, fps = resolution or doc.settings.resolution, doc.settings.fps
    width, height = pixel_size(resolution, aspect)
    frame_w, frame_h = frame_size(aspect)
    return {
        "slide": slide.model_dump(mode="json", include=SLIDE_RENDER_FIELDS),
        "width": width,
        "height": height,
        "frame_width": frame_w,
        "frame_height": frame_h,
        "fps": fps,
        "background": doc.settings.background,
        "total": slide.total_seconds(fps),
        "enter_effects": sorted(k for k, role in EFFECTS.items() if role == "in" and k not in PICTURE_ONLY),
    }


def export_payload(doc: ProjectDocument, title: str, resolution: str) -> dict:
    return {"document": doc.model_dump(mode="json"), "title": title, "resolution": resolution}


def cache_key(payload: dict) -> str:
    """Same slide + same render settings + same toolchain -> same video."""
    blob = json.dumps({"payload": payload, "runtime": RUNTIME_VERSION, "manim": _manim_version()},
                      sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(blob.encode()).hexdigest()


def cached_video(key: str):
    path = get_settings().cache_dir / f"{key}.mp4"
    return path if path.is_file() else None


def active_jobs_for_user(db: Session, user_id: int) -> int:
    return len(db.scalars(select(RenderJob.id).where(RenderJob.user_id == user_id,
                                                     RenderJob.status.in_(ACTIVE))).all())


def enqueue(db: Session, *, project_id: str, slide_id: str, user_id: int, quality: str,
            payload: dict) -> RenderJob:
    """Create a job. A cached result makes it done at once; otherwise older
    unfinished jobs for the same slide and quality are superseded."""
    key = cache_key(payload)
    job = RenderJob(project_id=project_id, slide_id=slide_id, user_id=user_id, quality=quality,
                    cache_key=key, payload=json.dumps(payload))
    same_slide = (RenderJob.project_id == project_id, RenderJob.kind == "slide",
                  RenderJob.slide_id == slide_id, RenderJob.quality == quality)
    if cached_video(key):
        job.status, job.started_at, job.finished_at = "done", utcnow(), utcnow()
    db.execute(update(RenderJob).where(*same_slide, RenderJob.status == "queued")
               .values(status="cancelled", finished_at=utcnow()))
    # Running ones are stopped by the worker, which polls this flag.
    db.execute(update(RenderJob).where(*same_slide, RenderJob.status == "running")
               .values(cancel_requested=True))
    db.add(job)
    db.commit()
    return job


def enqueue_export(db: Session, *, project_id: str, user_id: int, payload: dict) -> RenderJob:
    """Create an export job, superseding unfinished exports of the same project."""
    job = RenderJob(project_id=project_id, kind="export", slide_id="", user_id=user_id,
                    quality=payload["resolution"], cache_key="", payload=json.dumps(payload))
    same = (RenderJob.project_id == project_id, RenderJob.kind == "export")
    db.execute(update(RenderJob).where(*same, RenderJob.status == "queued")
               .values(status="cancelled", finished_at=utcnow()))
    db.execute(update(RenderJob).where(*same, RenderJob.status == "running")
               .values(cancel_requested=True))
    db.add(job)
    db.commit()
    return job


def export_file(job_id: str):
    path = get_settings().exports_dir / f"{job_id}.mp4"
    return path if path.is_file() else None
