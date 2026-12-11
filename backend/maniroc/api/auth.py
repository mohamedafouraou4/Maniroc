"""Sign in, sign out, invite-only registration, password reset links, profile."""

from __future__ import annotations

from datetime import timedelta, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..deps import SESSION_COOKIE, current_user
from ..models import AuthSession, Invite, PasswordReset, User, utcnow
from ..security import (
    MIN_PASSWORD_LENGTH,
    email_throttle,
    hash_password,
    ip_throttle,
    needs_rehash,
    new_token,
    token_hash,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])

Email = Annotated[str, Field(min_length=3, max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")]
Password = Annotated[str, Field(min_length=MIN_PASSWORD_LENGTH, max_length=256)]
Locale = Literal["ary", "fr"]


class UserOut(BaseModel):
    id: int
    email: str
    display_name: str
    role: str
    locale: str

    @classmethod
    def of(cls, u: User) -> "UserOut":
        return cls(id=u.id, email=u.email, display_name=u.display_name, role=u.role, locale=u.locale)


class LoginIn(BaseModel):
    email: Email
    password: Annotated[str, Field(min_length=1, max_length=256)]


class RegisterIn(BaseModel):
    token: Annotated[str, Field(min_length=10, max_length=100)]
    email: Email
    display_name: Annotated[str, Field(min_length=1, max_length=80)]
    password: Password
    locale: Locale = "fr"


class ProfileIn(BaseModel):
    display_name: Annotated[str, Field(min_length=1, max_length=80)] | None = None
    locale: Locale | None = None


class ResetIn(BaseModel):
    token: Annotated[str, Field(min_length=10, max_length=100)]
    password: Password


class PasswordIn(BaseModel):
    current_password: Annotated[str, Field(min_length=1, max_length=256)]
    new_password: Password


def _aware(dt):
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _start_session(db: Session, response: Response, user: User) -> None:
    settings = get_settings()
    token = new_token()
    db.add(AuthSession(token_hash=token_hash(token), user_id=user.id,
                       expires_at=utcnow() + timedelta(days=settings.session_days)))
    db.commit()
    response.set_cookie(
        SESSION_COOKIE, token, max_age=settings.session_days * 86400, httponly=True,
        secure=settings.secure_cookies, samesite="lax", path="/",
    )


def _valid_invite(db: Session, token: str) -> Invite:
    invite = db.scalar(select(Invite).where(Invite.token_hash == token_hash(token)))
    if invite is None or invite.used_at is not None or _aware(invite.expires_at) <= utcnow():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "invite_invalid")
    return invite


@router.post("/login", response_model=UserOut)
def login(body: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    email = body.email.strip().lower()
    client = request.client.host if request.client else "?"
    if email_throttle.blocked(email) or ip_throttle.blocked(client):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too_many_attempts")
    user = db.scalar(select(User).where(User.email == email))
    ok = verify_password(user.password_hash if user else None, body.password)
    if not ok or user is None or not user.is_active:
        email_throttle.fail(email)
        ip_throttle.fail(client)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid_credentials")
    email_throttle.reset(email)
    if needs_rehash(user.password_hash):
        user.password_hash = hash_password(body.password)
    # Drop this user's expired sessions while we are here.
    db.execute(delete(AuthSession).where(AuthSession.user_id == user.id,
                                         AuthSession.expires_at <= utcnow()))
    _start_session(db, response, user)
    return UserOut.of(user)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        db.execute(delete(AuthSession).where(AuthSession.token_hash == token_hash(token)))
        db.commit()
    response.delete_cookie(SESSION_COOKIE, path="/")


@router.get("/me", response_model=UserOut)
def me(user: User = Depends(current_user)):
    return UserOut.of(user)


@router.patch("/me", response_model=UserOut)
def update_me(body: ProfileIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if body.display_name is not None:
        user.display_name = body.display_name.strip()
    if body.locale is not None:
        user.locale = body.locale
    db.add(user)
    db.commit()
    return UserOut.of(user)


@router.post("/password", status_code=status.HTTP_204_NO_CONTENT)
def change_password(body: PasswordIn, request: Request, response: Response,
                    user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not verify_password(user.password_hash, body.current_password):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "wrong_password")
    user.password_hash = hash_password(body.new_password)
    # Sign out every other session; keep this one.
    keep = token_hash(request.cookies.get(SESSION_COOKIE, ""))
    db.execute(delete(AuthSession).where(AuthSession.user_id == user.id, AuthSession.token_hash != keep))
    db.commit()


class InviteInfo(BaseModel):
    email: str | None


@router.get("/invite/{token}", response_model=InviteInfo)
def invite_info(token: str, db: Session = Depends(get_db)):
    return InviteInfo(email=_valid_invite(db, token).email)


@router.post("/register", response_model=UserOut, status_code=status.HTTP_201_CREATED)
def register(body: RegisterIn, response: Response, db: Session = Depends(get_db)):
    invite = _valid_invite(db, body.token)
    email = body.email.strip().lower()
    if invite.email and invite.email != email:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "invite_email_mismatch")
    # Sign-up does not prove who owns an email: the main admin account is made on the server only.
    if email == get_settings().main_admin_email:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "email_reserved")
    if db.scalar(select(User).where(User.email == email)):
        raise HTTPException(status.HTTP_409_CONFLICT, "email_taken")
    user = User(email=email, display_name=body.display_name.strip(),
                password_hash=hash_password(body.password), role=invite.role, locale=body.locale)
    db.add(user)
    db.flush()
    invite.used_at, invite.used_by = utcnow(), user.id
    db.commit()
    _start_session(db, response, user)
    return UserOut.of(user)


def _valid_reset(db: Session, token: str) -> tuple[PasswordReset, User]:
    reset = db.scalar(select(PasswordReset).where(PasswordReset.token_hash == token_hash(token)))
    user = db.get(User, reset.user_id) if reset else None
    if (reset is None or user is None or not user.is_active or reset.used_at is not None
            or _aware(reset.expires_at) <= utcnow()):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "reset_invalid")
    return reset, user


class ResetInfo(BaseModel):
    email: str


@router.get("/reset/{token}", response_model=ResetInfo)
def reset_info(token: str, db: Session = Depends(get_db)):
    return ResetInfo(email=_valid_reset(db, token)[1].email)


@router.post("/reset", response_model=UserOut)
def reset_password(body: ResetIn, response: Response, db: Session = Depends(get_db)):
    reset, user = _valid_reset(db, body.token)
    user.password_hash = hash_password(body.password)
    reset.used_at = utcnow()
    # Whoever knew the old password is signed out everywhere.
    db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
    db.commit()
    email_throttle.reset(user.email)
    _start_session(db, response, user)
    return UserOut.of(user)
