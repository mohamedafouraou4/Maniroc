"""Admin command line:  python -m maniroc.cli <command>

  create-admin --name N [--email E]   create an admin (asks for a password); the email
                                      defaults to the main admin (MANIROC_ADMIN_EMAIL)
  invite [--email E] [--days 7]       print a sign-up link for a tutor
  reset-link [--email E]              print a password reset link (default: the main admin)
"""

from __future__ import annotations

import argparse
import getpass
import sys
from datetime import timedelta

from sqlalchemy import select

from .config import get_settings
from .db import get_sessionmaker, init_db
from .models import Invite, User, utcnow
from .security import MIN_PASSWORD_LENGTH, hash_password, new_token, token_hash


def create_admin(email: str | None, name: str) -> int:
    email = (email or get_settings().main_admin_email).strip().lower()
    with get_sessionmaker()() as db:
        existing = db.scalar(select(User).where(User.email == email))
        if existing is not None:
            if existing.role == "admin" and existing.is_active:
                print(f"{email} is already an admin.", file=sys.stderr)
                return 1
            existing.role, existing.is_active = "admin", True
            db.commit()
            print(f"{email} already had an account: it is now an active admin (password unchanged).")
            return 0
        while True:
            pw = getpass.getpass(f"Password (at least {MIN_PASSWORD_LENGTH} characters): ")
            if len(pw) < MIN_PASSWORD_LENGTH:
                print("Too short.", file=sys.stderr)
                continue
            if getpass.getpass("Repeat password: ") != pw:
                print("Passwords differ.", file=sys.stderr)
                continue
            break
        db.add(User(email=email, display_name=name.strip(), password_hash=hash_password(pw), role="admin"))
        db.commit()
    print(f"Admin {email} created.")
    return 0


def invite(email: str | None, days: int, base_url: str) -> int:
    with get_sessionmaker()() as db:
        admin = db.scalar(select(User).where(User.role == "admin", User.is_active.is_(True)))
        if admin is None:
            print("Create an admin first (create-admin).", file=sys.stderr)
            return 1
        token = new_token()
        db.add(Invite(token_hash=token_hash(token), email=email.strip().lower() if email else None,
                      created_by=admin.id, expires_at=utcnow() + timedelta(days=days)))
        db.commit()
    print(f"{base_url.rstrip('/')}/#/register/{token}")
    return 0


def reset_link(email: str | None, base_url: str) -> int:
    from .api.admin import make_reset_link

    email = (email or get_settings().main_admin_email).strip().lower()
    with get_sessionmaker()() as db:
        user = db.scalar(select(User).where(User.email == email))
        if user is None or not user.is_active:
            print(f"No active account with email {email}.", file=sys.stderr)
            return 1
        token, _ = make_reset_link(db, user, user)
    print(f"{base_url.rstrip('/')}/#/reset/{token}")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="maniroc")
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("create-admin")
    a.add_argument("--email")
    a.add_argument("--name", required=True)
    i = sub.add_parser("invite")
    i.add_argument("--email")
    i.add_argument("--days", type=int, default=7)
    i.add_argument("--base-url", default="http://localhost:8000")
    r = sub.add_parser("reset-link")
    r.add_argument("--email")
    r.add_argument("--base-url", default="http://localhost:8000")
    sub.add_parser("init-db")
    args = p.parse_args(argv)
    init_db()
    if args.cmd == "create-admin":
        return create_admin(args.email, args.name)
    if args.cmd == "invite":
        return invite(args.email, args.days, args.base_url)
    if args.cmd == "reset-link":
        return reset_link(args.email, args.base_url)
    print("Database ready.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
