"""Render worker: takes queued jobs from the database and renders them in the sandbox.

Run one worker per spare CPU core:  python -m maniroc.render.worker
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import shutil
import signal
import subprocess
import time
from datetime import timedelta, timezone
from pathlib import Path

from sqlalchemy import select, update

from ..config import get_settings
from ..db import get_sessionmaker, init_db
from ..models import Asset, RenderJob, utcnow
from ..schema import ProjectDocument
from . import media
from .jobs import build_payload, cache_key, cached_video
from .sandbox import SandboxUnavailable, build_command, limit_resources

log = logging.getLogger("maniroc.worker")
RUNTIME_FILE = Path(__file__).with_name("runtime.py")
POLL_S = 0.5
CANCEL_CHECK_S = 1.0
KILL_GRACE_S = 5.0
MAX_ERROR = 4000


def claim_next(db) -> RenderJob | None:
    """Atomically move the oldest queued job to running."""
    candidates = db.scalars(select(RenderJob.id).where(RenderJob.status == "queued")
                            .order_by(RenderJob.created_at).limit(5)).all()
    for job_id in candidates:
        res = db.execute(update(RenderJob)
                         .where(RenderJob.id == job_id, RenderJob.status == "queued")
                         .values(status="running", started_at=utcnow()))
        db.commit()
        if res.rowcount == 1:
            return db.get(RenderJob, job_id)
    return None


def requeue_stale(db, older_than_s: int) -> int:
    """Jobs left 'running' by a worker that died are queued again."""
    cutoff = utcnow() - timedelta(seconds=older_than_s)
    def started(j: RenderJob):
        if j.started_at is None:  # should not happen; treat as stale
            return cutoff - timedelta(seconds=1)
        return j.started_at if j.started_at.tzinfo else j.started_at.replace(tzinfo=timezone.utc)

    # An export renders every slide in turn, so it may run far longer than one render.
    export_cutoff = utcnow() - timedelta(seconds=older_than_s * 20)
    stale = [j for j in db.scalars(select(RenderJob).where(RenderJob.status == "running")).all()
             if started(j) < (export_cutoff if j.kind == "export" else cutoff)]
    for j in stale:
        j.status, j.started_at = "queued", None
    db.commit()
    return len(stale)


def _summarise_error(stderr: str) -> str:
    """Keep the useful part of a Manim/LaTeX failure."""
    lines = [ln for ln in stderr.splitlines() if ln.strip()]
    tex = [ln for ln in lines if ln.startswith("!") or "LaTeX Error" in ln]
    tail = "\n".join(lines[-25:])
    text = ("\n".join(tex[:5]) + "\n---\n" + tail) if tex else tail
    return text[-MAX_ERROR:]


def _kill(proc: subprocess.Popen) -> None:
    try:
        os.killpg(proc.pid, signal.SIGTERM)
        proc.wait(KILL_GRACE_S)
    except (ProcessLookupError, subprocess.TimeoutExpired):
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.wait()


class Cancelled(Exception):
    pass


class Failed(Exception):
    pass


def _cancel_requested(job_id: str) -> bool:
    with get_sessionmaker()() as db:
        return bool(db.scalar(select(RenderJob.cancel_requested).where(RenderJob.id == job_id)))


def _supervise(job_id: str, job_dir: Path, command: list[str] | None, timeout_s: int) -> str:
    """Run one sandboxed process for a job, watching for cancel and timeout.

    Returns its output. Raises Failed (non-zero exit, timeout) or Cancelled."""
    settings = get_settings()
    try:
        argv, env = build_command(settings, job_dir, command)
    except SandboxUnavailable as e:
        raise Failed(str(e)) from e
    proc: subprocess.Popen | None = None
    log_path = job_dir / "process.log"
    try:
        with open(log_path, "w+b") as logf:
            proc = subprocess.Popen(
                argv, env=env if env is not None else {}, cwd=job_dir, stdin=subprocess.DEVNULL,
                stdout=logf, stderr=subprocess.STDOUT, start_new_session=True,
                preexec_fn=limit_resources(settings.render_cpu_s, settings.render_memory_mb))
            deadline = time.monotonic() + timeout_s
            next_check = time.monotonic() + CANCEL_CHECK_S
            while proc.poll() is None:
                time.sleep(0.2)
                now = time.monotonic()
                if now > deadline:
                    _kill(proc)
                    raise Failed(f"render_timeout: over {timeout_s}s")
                if now >= next_check:
                    next_check = now + CANCEL_CHECK_S
                    if _cancel_requested(job_id):
                        _kill(proc)
                        raise Cancelled()
        output = log_path.read_text(encoding="utf-8", errors="replace")
        if proc.returncode != 0:
            raise Failed(_summarise_error(output) or f"exit code {proc.returncode}")
        return output
    finally:
        # Never leave a process running unwatched, whatever interrupted us.
        if proc is not None and proc.poll() is None:
            _kill(proc)


def _copy_pictures(project_id: str, payload_json: str, work_dir: Path) -> None:
    """Put the slide's pictures where the sandbox can read them: only files of this project."""
    objects = json.loads(payload_json)["slide"]["objects"]
    wanted = {o["asset"]: o["name"] for o in objects if o["type"] == "image"}
    if not wanted:
        return
    with get_sessionmaker()() as db:
        assets = {a.id: a for a in db.scalars(select(Asset).where(
            Asset.project_id == project_id, Asset.kind == "image", Asset.id.in_(wanted)))}
    folder = work_dir / "pictures"
    folder.mkdir(exist_ok=True)
    for asset_id, name in wanted.items():
        asset = assets.get(asset_id)
        source = get_settings().assets_dir / asset.file_name if asset else None
        if source is None or not source.is_file():
            raise Failed(f"image_missing: {name or asset_id}")
        shutil.copyfile(source, folder / f"{asset_id}.webp")


def _render_slide(job_id: str, project_id: str, work_dir: Path, payload_json: str, key: str) -> Path:
    """Render one slide in ``work_dir`` and store it in the cache. Returns the cached file."""
    settings = get_settings()
    work_dir.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(RUNTIME_FILE, work_dir / "runtime.py")
    (work_dir / "job.json").write_text(payload_json, encoding="utf-8")
    _copy_pictures(project_id, payload_json, work_dir)
    _supervise(job_id, work_dir, None, settings.render_timeout_s)
    result = json.loads((work_dir / "result.json").read_text())
    video = (work_dir / result["video"]).resolve()
    if not video.is_relative_to(work_dir.resolve()) or not video.is_file():
        raise Failed("render produced no video")
    settings.cache_dir.mkdir(parents=True, exist_ok=True)
    tmp = settings.cache_dir / f".{key}.{job_id}.tmp"
    shutil.copyfile(video, tmp)
    target = settings.cache_dir / f"{key}.mp4"
    os.replace(tmp, target)
    return target


def _set_progress(job_id: str, value: float) -> None:
    with get_sessionmaker()() as db:
        db.execute(update(RenderJob).where(RenderJob.id == job_id).values(progress=round(value, 3)))
        db.commit()


def _export(job: RenderJob, job_dir: Path) -> None:
    """Whole project -> one MP4: render missing slides, mix each slide's audio, join."""
    settings = get_settings()
    payload = json.loads(job.payload)
    doc = ProjectDocument.model_validate(payload["document"])
    resolution = payload["resolution"]
    with get_sessionmaker()() as db:
        assets = {a.id: a for a in db.scalars(select(Asset).where(Asset.project_id == job.project_id))}
    steps = len(doc.slides) * 2 + 1
    segments: list[str] = []
    audio_dir = job_dir / "audio"
    audio_dir.mkdir()
    for i, slide in enumerate(doc.slides):
        slide_payload = build_payload(doc, slide, "final", resolution=resolution)
        key = cache_key(slide_payload)
        video = cached_video(key) or _render_slide(job.id, job.project_id, job_dir / f"render{i}",
                                                   json.dumps(slide_payload), key)
        _set_progress(job.id, (2 * i + 1) / steps)
        shutil.copyfile(video, job_dir / f"slide{i}.mp4")
        total = slide_payload["total"]
        clips = []
        for clip in slide.audio:
            asset = assets.get(clip.asset)
            source = settings.assets_dir / f"{clip.asset}.m4a"
            if asset is None or not source.is_file() or clip.start >= total:
                log.warning("export %s: skipping audio clip %s (missing or after the end)", job.id, clip.id)
                continue
            local = audio_dir / f"{clip.asset}.m4a"
            if not local.exists():
                shutil.copyfile(source, local)
            clips.append((clip, f"{{work}}/audio/{clip.asset}.m4a"))
        _supervise(job.id, job_dir,
                   media.mux_slide(f"{{work}}/slide{i}.mp4", clips, total, f"{{work}}/seg{i}.mp4"),
                   settings.render_timeout_s)
        segments.append(f"seg{i}.mp4")
        _set_progress(job.id, (2 * i + 2) / steps)
    (job_dir / "list.txt").write_text("".join(f"file '{s}'\n" for s in segments))
    _supervise(job.id, job_dir, media.concat("{work}/list.txt", "{work}/export.mp4"), settings.render_timeout_s)
    out = job_dir / "export.mp4"
    if not out.is_file():
        raise Failed("export produced no video")
    settings.exports_dir.mkdir(parents=True, exist_ok=True)
    os.replace(out, settings.exports_dir / f"{job.id}.mp4")
    _set_progress(job.id, 1.0)


def run_job(job: RenderJob) -> tuple[str, str | None]:
    """Run one job. Returns (status, error)."""
    settings = get_settings()
    job_dir = settings.jobs_dir / job.id
    shutil.rmtree(job_dir, ignore_errors=True)
    job_dir.mkdir(parents=True)
    try:
        if job.kind == "export":
            _export(job, job_dir)
        else:
            _render_slide(job.id, job.project_id, job_dir, job.payload, job.cache_key)
        return "done", None
    except Cancelled:
        return "cancelled", None
    except Failed as e:
        return "failed", str(e)[-MAX_ERROR:]
    finally:
        shutil.rmtree(job_dir, ignore_errors=True)


def work_once(db) -> bool:
    job = claim_next(db)
    if job is None:
        return False
    log.info("%s %s (project %s, slide %s, %s)", job.kind, job.id, job.project_id, job.slide_id or "-",
             job.quality)
    t0 = time.monotonic()
    try:
        status, error = run_job(job)
    except Exception as e:  # keep the worker alive whatever happens to one job
        log.exception("job %s crashed", job.id)
        status, error = "failed", f"internal_error: {type(e).__name__}"
    db.execute(update(RenderJob).where(RenderJob.id == job.id)
               .values(status=status, error=error, finished_at=utcnow()))
    db.commit()
    log.info("render %s -> %s in %.1fs", job.id, status, time.monotonic() - t0)
    return True


def main() -> None:
    parser = argparse.ArgumentParser(description="Maniroc render worker")
    parser.add_argument("--once", action="store_true", help="process the queue once, then exit")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
    settings = get_settings()
    init_db()
    Session = get_sessionmaker()
    with Session() as db:
        n = requeue_stale(db, settings.render_timeout_s + 60)
        if n:
            log.warning("requeued %d stale job(s)", n)
    stop = False

    def _stop(*_):
        nonlocal stop
        stop = True

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    log.info("worker ready (sandbox: %s)", "bwrap" if shutil.which("bwrap") else "NONE")
    while not stop:
        with Session() as db:
            did = work_once(db)
        if args.once and not did:
            break
        if not did:
            time.sleep(POLL_S)


if __name__ == "__main__":
    main()
