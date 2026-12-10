"""Admin: invite tutors, list and deactivate accounts."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import require_admin
from ..models import AuthSession, Invite, User, utcnow
from ..security import new_token, token_hash

router = APIRouter(prefix="/api/admin", tags=["admin"])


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


class UserPatch(BaseModel):
    is_active: bool | None = None
    role: Literal["tutor", "admin"] | None = None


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
    return [AdminUserOut(id=u.id, email=u.email, display_name=u.display_name, role=u.role,
                         is_active=u.is_active, created_at=u.created_at)
            for u in db.scalars(select(User).order_by(User.created_at))]


@router.patch("/users/{user_id}", response_model=AdminUserOut)
def update_user(user_id: int, body: UserPatch, admin: User = Depends(require_admin),
                db: Session = Depends(get_db)):
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "user_not_found")
    if user.id == admin.id and (body.is_active is False or body.role == "tutor"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "cannot_demote_self")
    if body.is_active is not None:
        user.is_active = body.is_active
        if not body.is_active:
            db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
    if body.role is not None:
        user.role = body.role
    db.commit()
    return AdminUserOut(id=user.id, email=user.email, display_name=user.display_name, role=user.role,
                        is_active=user.is_active, created_at=user.created_at)
