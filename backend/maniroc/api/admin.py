"""Admin: invite tutors, list and manage accounts, make password reset links."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..convert import KEEP_RECORDS_DAYS
from ..db import get_db
from ..deps import require_admin
from ..models import AuthSession, ConversionRecord, Invite, PasswordReset, User, utcnow
from ..security import new_token, token_hash

router = APIRouter(prefix="/api/admin", tags=["admin"])

RESET_LINK_HOURS = 48


class InviteIn(BaseModel):
    email: Annotated[str, Field(max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")] | None = None
    role: Literal["tutor", "admin"] = "tutor"
    days: Annotated[int, Field(ge=1, le=60)] = 7


class InviteOut(BaseModel):
    id: int
    email: str | None
    role: str
    created_at: datetime
    expires_at: datetime
    used: bool
    token: str | None = None  # only returned once, when the invite is created


class AdminUserOut(BaseModel):
    id: int
    email: str
    display_name: str
    role: str
    is_active: bool
    created_at: datetime
    is_main_admin: bool


class ResetLinkOut(BaseModel):
    token: str
    expires_at: datetime


class ConversionOut(BaseModel):
    id: str
    user_name: str
    user_email: str
    file_name: str
    instructions: str
    status: str
    error: str | None
    models: list[str]
    tokens: int
    created_at: datetime


class ConversionsOut(BaseModel):
    items: list[ConversionOut]
    more: bool


class UserPatch(BaseModel):
    is_active: bool | None = None
    role: Literal["tutor", "admin"] | None = None


def is_main_admin(user: User) -> bool:
    return user.email == get_settings().main_admin_email


def _user_out(u: User) -> AdminUserOut:
    return AdminUserOut(id=u.id, email=u.email, display_name=u.display_name, role=u.role,
                        is_active=u.is_active, created_at=u.created_at, is_main_admin=is_main_admin(u))


def _invite_out(inv: Invite, token: str | None = None) -> InviteOut:
    return InviteOut(id=inv.id, email=inv.email, role=inv.role, created_at=inv.created_at,
                     expires_at=inv.expires_at, used=inv.used_at is not None, token=token)


@router.post("/invites", response_model=InviteOut, status_code=status.HTTP_201_CREATED)
def create_invite(body: InviteIn, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    token = new_token()
    inv = Invite(token_hash=token_hash(token), email=body.email.strip().lower() if body.email else None,
                 role=body.role, created_by=admin.id, expires_at=utcnow() + timedelta(days=body.days))
    db.add(inv)
    db.commit()
    return _invite_out(inv, token)


@router.get("/invites", response_model=list[InviteOut])
def list_invites(_: User = Depends(require_admin), db: Session = Depends(get_db)):
    return [_invite_out(i) for i in db.scalars(select(Invite).order_by(Invite.created_at.desc()))]


@router.delete("/invites/{invite_id}", status_code=status.HTTP_204_NO_CONTENT)
def revoke_invite(invite_id: int, _: User = Depends(require_admin), db: Session = Depends(get_db)):
    db.execute(delete(Invite).where(Invite.id == invite_id, Invite.used_at.is_(None)))
    db.commit()


@router.get("/users", response_model=list[AdminUserOut])
def list_users(_: User = Depends(require_admin), db: Session = Depends(get_db)):
    return [_user_out(u) for u in db.scalars(select(User).order_by(User.created_at))]


def _get_user(db: Session, user_id: int) -> User:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "user_not_found")
    return user


@router.patch("/users/{user_id}", response_model=AdminUserOut)
def update_user(user_id: int, body: UserPatch, admin: User = Depends(require_admin),
                db: Session = Depends(get_db)):
    user = _get_user(db, user_id)
    lowers = body.is_active is False or body.role == "tutor"
    if user.id == admin.id and lowers:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "cannot_demote_self")
    if is_main_admin(user) and lowers:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "main_admin_protected")
    if body.is_active is not None:
        user.is_active = body.is_active
        if not body.is_active:
            db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
    if body.role is not None:
        user.role = body.role
    db.commit()
    return _user_out(user)


@router.get("/conversions", response_model=ConversionsOut)
def list_conversions(limit: Annotated[int, Query(ge=1, le=10**6)] = 50, _: User = Depends(require_admin),
                     db: Session = Depends(get_db)):
    """The latest PDF conversions, newest first."""
    rows = db.execute(
        select(ConversionRecord, User).join(User, User.id == ConversionRecord.user_id)
        .where(ConversionRecord.created_at >= utcnow() - timedelta(days=KEEP_RECORDS_DAYS))
        .order_by(ConversionRecord.created_at.desc(), ConversionRecord.id).limit(limit + 1)).all()
    return ConversionsOut(more=len(rows) > limit, items=[
        ConversionOut(id=c.id, user_name=u.display_name, user_email=u.email, file_name=c.file_name,
                      instructions=c.instructions, status=c.status, error=c.error,
                      models=c.models.split(",") if c.models else [], tokens=c.tokens,
                      created_at=c.created_at.replace(tzinfo=timezone.utc))  # SQLite forgets it
        for c, u in rows[:limit]])


def make_reset_link(db: Session, user: User, created_by: User) -> tuple[str, PasswordReset]:
    """A new one-time reset token for ``user``; older unused links for that user stop working."""
    db.execute(delete(PasswordReset).where(PasswordReset.user_id == user.id, PasswordReset.used_at.is_(None)))
    token = new_token()
    reset = PasswordReset(token_hash=token_hash(token), user_id=user.id, created_by=created_by.id,
                          expires_at=utcnow() + timedelta(hours=RESET_LINK_HOURS))
    db.add(reset)
    db.commit()
    return token, reset


@router.post("/users/{user_id}/reset-link", response_model=ResetLinkOut, status_code=status.HTTP_201_CREATED)
def create_reset_link(user_id: int, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    user = _get_user(db, user_id)
    if not user.is_active:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "user_inactive")
    # A reset link opens the account to whoever holds it: only the main admin makes one for itself.
    if is_main_admin(user) and admin.id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "main_admin_protected")
    token, reset = make_reset_link(db, user, admin)
    return ResetLinkOut(token=token, expires_at=reset.expires_at)
