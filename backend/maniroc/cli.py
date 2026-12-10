"""Admin command line:  python -m maniroc.cli <command>

  create-admin --email E --name N   create the first admin (asks for a password)
  invite [--email E] [--days 7]     print a sign-up link for a tutor
"""

from __future__ import annotations

import argparse
import getpass
import sys
from datetime import timedelta

from sqlalchemy import select

from .db import get_sessionmaker, init_db
from .models import Invite, User, utcnow
from .security import MIN_PASSWORD_LENGTH, hash_password, new_token, token_hash


def create_admin(email: str, name: str) -> int:
    email = email.strip().lower()
    with get_sessionmaker()() as db:
        if db.scalar(select(User).where(User.email == email)):
            print(f"A user with email {email} already exists.", file=sys.stderr)
            return 1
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


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="maniroc")
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("create-admin")
    a.add_argument("--email", required=True)
    a.add_argument("--name", required=True)
    i = sub.add_parser("invite")
    i.add_argument("--email")
    i.add_argument("--days", type=int, default=7)
    i.add_argument("--base-url", default="http://localhost:8000")
    sub.add_parser("init-db")
    args = p.parse_args(argv)
    init_db()
    if args.cmd == "create-admin":
        return create_admin(args.email, args.name)
    if args.cmd == "invite":
        return invite(args.email, args.days, args.base_url)
    print("Database ready.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
