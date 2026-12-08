"""Accounts for public mode (PC_PUBLIC=1): passwords and login sessions.

Passwords are stored as scrypt hashes with a per-user salt. A session is a random token that only the
browser's cookie holds; the database keeps its SHA-256, so a leaked table can't be used to log in.
"""
from __future__ import annotations

import hashlib
import hmac
import secrets
import threading
from datetime import datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import services as svc
from .models import LoginSession, User, utcnow

SESSION_TTL = timedelta(days=30)
PASSWORD_MIN, PASSWORD_MAX = 8, 128
_scrypt_slots = threading.BoundedSemaphore(4)   # each hash needs 16 MB, and the free host has 512 MB


# ---------------------------------------------------------------- passwords

def _scrypt(password: str, salt: bytes) -> bytes:
    with _scrypt_slots:
        return hashlib.scrypt(password.encode(), salt=salt, n=2 ** 14, r=8, p=5, dklen=32)


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    return f"{salt.hex()}${_scrypt(password, salt).hex()}"


def check_password(password: str, stored: str) -> bool:
    salt, expected = stored.split("$")
    return hmac.compare_digest(_scrypt(password, bytes.fromhex(salt)), bytes.fromhex(expected))


# ---------------------------------------------------------------- accounts

def sign_up(db: Session, username: str, password: str) -> User:
    if not PASSWORD_MIN <= len(password) <= PASSWORD_MAX:
        raise svc.GameError(f"password must be {PASSWORD_MIN}-{PASSWORD_MAX} characters")
    password_hash = hash_password(password)
    try:
        return svc.create_user(db, username, password_hash=password_hash)
    except IntegrityError as exc:   # two sign-ups at once took the same username or signup rank
        db.rollback()
        raise svc.Conflict("someone else signed up at the same moment, retry") from exc


def log_in(db: Session, username: str, password: str) -> User:
    user = db.scalar(select(User).where(User.username == username))
    db.commit()   # give the connection back while hashing
    # Users created by the dev switcher have no password, so nobody can log in as them.
    if user is None or not user.password_hash or not check_password(password, user.password_hash):
        raise svc.GameError("wrong username or password", status=401)
    return user


# ---------------------------------------------------------------- sessions

def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def start_session(db: Session, user_id: int, now: datetime | None = None) -> str:
    """Returns the token for the cookie. Also clears out everyone's expired sessions."""
    now = now or utcnow()
    token = secrets.token_urlsafe(32)
    db.execute(delete(LoginSession).where(LoginSession.expires_at <= now))
    db.add(LoginSession(token_hash=_token_hash(token), user_id=user_id, expires_at=now + SESSION_TTL))
    db.commit()
    return token


def session_user_id(db: Session, token: str | None, now: datetime | None = None) -> int | None:
    if not token:
        return None
    return db.scalar(select(LoginSession.user_id).where(LoginSession.token_hash == _token_hash(token),
                                                        LoginSession.expires_at > (now or utcnow())))


def end_session(db: Session, token: str | None) -> None:
    if token:
        db.execute(delete(LoginSession).where(LoginSession.token_hash == _token_hash(token)))
        db.commit()
