"""PDF lesson to Maniroc LaTeX: start a conversion, follow it, drop it. See maniroc/convert.py."""

from __future__ import annotations

import asyncio
from typing import Annotated
from urllib.parse import unquote

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from fastapi.concurrency import run_in_threadpool

from ..config import get_settings
from ..convert import MAX_PDF_BYTES, ConvertError, Job, conversions
from ..deps import current_user
from ..models import User
from ..schema import Aspect

router = APIRouter(prefix="/api/conversions", tags=["conversions"])

MAX_INSTRUCTIONS = 500
UPLOAD_TIMEOUT_S = 300


def _out(job: Job) -> dict:
    return {"id": job.id, "status": job.status, "stage": job.stage, "error": job.error,
            **(job.result or {"latex": None, "issues": [], "figures": 0, "unchecked": 0})}


@router.get("")
def info(user: User = Depends(current_user)):
    s = get_settings()
    return {"enabled": s.ai_enabled, "service": s.ai_name, "daily_limit": s.ai_daily_limit,
            "remaining": conversions.remaining(s, user.id)}


@router.post("", status_code=status.HTTP_202_ACCEPTED)
async def start(request: Request, aspect: Aspect = "16:9",
                x_instructions: Annotated[str, Header(max_length=6000)] = "",
                x_file_name: Annotated[str, Header(max_length=3000)] = "",
                user: User = Depends(current_user)):
    """The request body is the raw PDF. It is kept in memory only while it is converted.

    X-Instructions (the tutor's wish) and X-File-Name are percent-encoded UTF-8: not in the address,
    which servers log. Admins see both."""
    settings = get_settings()
    if not settings.ai_enabled:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "ai_not_configured")
    instructions = unquote(x_instructions)
    if len(instructions) > MAX_INSTRUCTIONS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "instructions_too_long")
    try:
        # Database work stays off the event loop. The framework lets a started call finish, so a place is
        # never taken without being given back.
        job = await run_in_threadpool(conversions.reserve, settings, user.id, unquote(x_file_name), instructions)
    except ConvertError as e:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, e.code) from None
    try:
        pdf = await asyncio.wait_for(_receive(request), UPLOAD_TIMEOUT_S)
        await run_in_threadpool(conversions.run, settings, job, pdf, aspect, instructions)
    except TimeoutError:
        await run_in_threadpool(conversions.release, job)
        raise HTTPException(status.HTTP_408_REQUEST_TIMEOUT, "upload_too_slow") from None
    except BaseException:  # refused, or the browser went away
        await run_in_threadpool(conversions.release, job)
        raise
    return _out(job)


async def _receive(request: Request) -> bytes:
    pdf = bytearray()
    async for chunk in request.stream():
        if len(pdf) + len(chunk) > MAX_PDF_BYTES:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "file_too_large")
        pdf += chunk
    if b"%PDF-" not in pdf[:1024]:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "not_a_pdf")
    return bytes(pdf)


@router.get("/{job_id}")
def follow(job_id: str, user: User = Depends(current_user)):
    job = conversions.get(job_id, user.id)
    if job is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "conversion_lost")
    return _out(job)


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
def drop(user: User = Depends(current_user)):
    """Stop the tutor's conversion. No id: it may be cancelled before the browser has received one."""
    conversions.cancel_all(user.id)
