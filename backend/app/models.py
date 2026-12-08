from datetime import datetime, timezone

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)  # naive UTC everywhere


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    credits: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    signup_rank: Mapped[int] = mapped_column(Integer, unique=True)
    claimed_free_block: Mapped[bool] = mapped_column(Boolean, default=False)
    country: Mapped[str | None] = mapped_column(String(2), nullable=True)  # ISO 3166-1 alpha-2, chosen by the user
    password_hash: Mapped[str | None] = mapped_column(String(128), nullable=True)  # "salt$scrypt"; None → can't log in


class LoginSession(Base):
    """A logged-in browser (public mode). Only a hash of the cookie's token is stored."""
    __tablename__ = "login_sessions"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    expires_at: Mapped[datetime] = mapped_column(DateTime)


class Block(Base):
    __tablename__ = "blocks"
    __table_args__ = (UniqueConstraint("bx", "by", name="uq_block_coords"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    bx: Mapped[int] = mapped_column(Integer)
    by: Mapped[int] = mapped_column(Integer)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    current_price: Mapped[int] = mapped_column(Integer)
    acquired_free: Mapped[bool] = mapped_column(Boolean, default=False)
    was_ever_free_claimed: Mapped[bool] = mapped_column(Boolean, default=False)
    protected_until: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    paint_deadline: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    pixels: Mapped[list | None] = mapped_column(JSON, nullable=True)  # 100 hex colors or None
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    version: Mapped[int] = mapped_column(Integer, default=0)


class Page(Base):
    __tablename__ = "pages"
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    title: Mapped[str] = mapped_column(String(200), default="")
    bio: Mapped[str] = mapped_column(Text, default="")
    links: Mapped[list] = mapped_column(JSON, default=list)


class GuestbookMessage(Base):
    __tablename__ = "guestbook_messages"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    page_owner_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    author_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    text: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class Transaction(Base):
    __tablename__ = "transactions"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    block_id: Mapped[int] = mapped_column(ForeignKey("blocks.id"), index=True)
    buyer_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    seller_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    price: Mapped[int] = mapped_column(Integer)
    seller_payout: Mapped[int] = mapped_column(Integer, default=0)
    platform_fee: Mapped[int] = mapped_column(Integer, default=0)
    was_free_claim: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)


class Notification(Base):
    __tablename__ = "notifications"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    text: Mapped[str] = mapped_column(Text)
    block_id: Mapped[int | None] = mapped_column(ForeignKey("blocks.id"), nullable=True)
    read: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


# ---------------------------------------------------------------- block rooms

class Room(Base):
    """The owner's decor for a block. Valid only while `epoch` == id of the block's latest acquisition
    transaction; once the block changes hands the room is treated as empty (the old one is fossilized)."""
    __tablename__ = "rooms"
    block_id: Mapped[int] = mapped_column(ForeignKey("blocks.id"), primary_key=True)
    epoch: Mapped[int] = mapped_column(Integer)
    owner_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    style: Mapped[str] = mapped_column(String(32), default="gallery")
    plaque_title: Mapped[str] = mapped_column(String(80), default="")
    plaque_text: Mapped[str] = mapped_column(Text, default="")
    links: Mapped[list] = mapped_column(JSON, default=list)
    mural: Mapped[list | None] = mapped_column(JSON, nullable=True)  # mural_size^2 hex colors
    modules: Mapped[dict] = mapped_column(JSON, default=dict)        # {"candles": bool, "visitor_wall": bool}
    music: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # music box song; None → genome's song
    game: Mapped[dict | None] = mapped_column(JSON, nullable=True)   # legacy single game (read-only; see `games`)
    games: Mapped[list | None] = mapped_column(JSON, nullable=True)  # up to 4 × {id, template, title, config, rev}
    riddle: Mapped[dict | None] = mapped_column(JSON, nullable=True) # {question, answer, hint, secret, mode, rev}
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class Stratum(Base):
    """A fossil layer: what a previous owner left behind when the block was bought from them."""
    __tablename__ = "strata"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    block_id: Mapped[int] = mapped_column(ForeignKey("blocks.id"), index=True)
    layer: Mapped[int] = mapped_column(Integer)
    owner_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    owner_name: Mapped[str] = mapped_column(String(64))
    pixels: Mapped[list | None] = mapped_column(JSON, nullable=True)
    mural: Mapped[list | None] = mapped_column(JSON, nullable=True)
    plaque_title: Mapped[str] = mapped_column(String(80), default="")
    style: Mapped[str | None] = mapped_column(String(32), nullable=True)
    held_since: Mapped[datetime] = mapped_column(DateTime)
    held_until: Mapped[datetime] = mapped_column(DateTime)
    bought_for: Mapped[int] = mapped_column(Integer)
    sold_for: Mapped[int] = mapped_column(Integer)
    candles: Mapped[int] = mapped_column(Integer, default=0)
    music: Mapped[dict | None] = mapped_column(JSON, nullable=True)


class RoomMark(Base):
    """A visitor's mark inside a room: a lit candle or one pixel on the visitor wall."""
    __tablename__ = "room_marks"
    __table_args__ = (UniqueConstraint("block_id", "epoch", "user_id", "kind", name="uq_mark_once"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    block_id: Mapped[int] = mapped_column(ForeignKey("blocks.id"), index=True)
    epoch: Mapped[int] = mapped_column(Integer)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    kind: Mapped[str] = mapped_column(String(16))  # "candle" | "pixel"
    x: Mapped[int | None] = mapped_column(Integer, nullable=True)
    y: Mapped[int | None] = mapped_column(Integer, nullable=True)
    color: Mapped[str | None] = mapped_column(String(7), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class GameSession(Base):
    """One visitor's play of a room game. All game state lives here, server-side, so scores can be trusted."""
    __tablename__ = "game_sessions"
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    block_id: Mapped[int] = mapped_column(ForeignKey("blocks.id"), index=True)
    epoch: Mapped[int] = mapped_column(Integer)
    rev: Mapped[int] = mapped_column(Integer)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    template: Mapped[str] = mapped_column(String(16))
    game_id: Mapped[str | None] = mapped_column(String(16), nullable=True, index=True)
    state: Mapped[dict] = mapped_column(JSON, default=dict)
    started_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    score: Mapped[int | None] = mapped_column(Integer, nullable=True)       # higher is better
    result: Mapped[dict | None] = mapped_column(JSON, nullable=True)        # what to display ("12.4 s", ...)


class RiddleAttempt(Base):
    """Every answer a visitor submits to a room riddle (used for solves and to rate-limit guessing)."""
    __tablename__ = "riddle_attempts"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    block_id: Mapped[int] = mapped_column(ForeignKey("blocks.id"), index=True)
    epoch: Mapped[int] = mapped_column(Integer)
    rev: Mapped[int] = mapped_column(Integer)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    correct: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
