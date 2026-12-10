"""Shared request dependencies: current user, CSRF guard, project access."""

from __future__ import annotations

from datetime import timezone

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from .db import get_db
from .models import AuthSession, Project, User, utcnow
from .security import token_hash

SESSION_COOKIE = "maniroc_session"
CSRF_HEADER = "X-Maniroc"
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def csrf_guard(request: Request) -> None:
    """State-changing requests must carry a custom header.

    Browsers cannot add custom headers to cross-site requests without a CORS
    preflight, and this app grants no CORS, so a forged form or link from
    another site is rejected. Sessions also use SameSite=Lax cookies.
    """
    if request.method not in SAFE_METHODS and request.headers.get(CSRF_HEADER) != "1":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "csrf")


def _aware(dt):
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def current_user_optional(request: Request, db: Session = Depends(get_db)) -> User | None:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        return None
    sess = db.scalar(select(AuthSession).where(AuthSession.token_hash == token_hash(token)))
    if sess is None or _aware(sess.expires_at) <= utcnow():
        return None
    user = db.get(User, sess.user_id)
    if user is None or not user.is_active:
        return None
    return user


def current_user(user: User | None = Depends(current_user_optional)) -> User:
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not_authenticated")
    return user


def require_admin(user: User = Depends(current_user)) -> User:
    if user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "admin_only")
    return user


def can_view(project: Project, user: User) -> bool:
    return project.owner_id == user.id or project.visibility in ("team", "team_copy")


def get_viewable_project(project_id: str, db: Session, user: User) -> Project:
    project = db.get(Project, project_id)
    # Same answer for "missing" and "not allowed", so private project ids cannot be probed.
    if project is None or not can_view(project, user):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "project_not_found")
    return project


def get_owned_project(project_id: str, db: Session, user: User) -> Project:
    project = get_viewable_project(project_id, db, user)
    if project.owner_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "owner_only")
    return project
