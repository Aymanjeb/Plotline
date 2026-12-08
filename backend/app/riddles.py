"""Room riddles: the owner asks a question; visitors who answer correctly get in.

mode "secret": the room is open; solving reveals the owner's hidden message (the secret chamber).
mode "gate":   the room's private content stays hidden until the visitor solves the riddle.

The answer never leaves the server (except to the owner), and wrong answers are rate-limited.
"""
from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import services as svc
from .games import normalize_answer
from .models import Block, RiddleAttempt, Room, User, utcnow
from .rooms import current_room, owner_room

MODES = ["secret", "gate"]


def answer_key(text: str) -> str:
    """Forgiving comparison: case, accents, punctuation and a leading article don't matter."""
    t = normalize_answer(text)
    for article in ("the ", "an ", "a "):
        if t.startswith(article) and len(t) > len(article):
            return t[len(article):]
    return t
WRONG_LIMIT = 6                     # wrong answers allowed per user per window
WRONG_WINDOW = timedelta(minutes=10)


def set_riddle(db: Session, user_id: int, bx: int, by: int, question: str, answer: str, hint: str, secret: str,
               mode: str, now: datetime | None = None) -> dict:
    now = now or utcnow()
    block = svc.get_block(db, bx, by)
    if block.owner_id != user_id:
        raise svc.Forbidden("only the owner can set this room's riddle")
    question, answer = question.strip(), answer.strip()
    if not 5 <= len(question) <= 300:
        raise svc.GameError("the riddle must be 5–300 characters")
    if not 1 <= len(normalize_answer(answer)) <= 40:
        raise svc.GameError("the answer must contain 1–40 letters or digits")
    if mode not in MODES:
        raise svc.GameError(f"mode must be one of {', '.join(MODES)}")
    secret = secret.strip()[:600]
    if mode == "secret" and not secret:
        raise svc.GameError("write the secret message that solvers will see")
    room = owner_room(db, block, user_id, now)
    rev = (room.riddle or {}).get("rev", 0) + 1
    room.riddle = {"question": question, "answer": answer[:60], "hint": hint.strip()[:120], "secret": secret,
                   "mode": mode, "rev": rev}
    room.updated_at = now
    db.commit()
    return room.riddle


def remove_riddle(db: Session, user_id: int, bx: int, by: int) -> None:
    block = svc.get_block(db, bx, by)
    if block.owner_id != user_id:
        raise svc.Forbidden("only the owner can remove this room's riddle")
    room = current_room(db, block)
    if room and room.riddle:
        room.riddle = None
        db.commit()


def _solved(db: Session, block: Block, room: Room, user_id: int | None) -> bool:
    if user_id is None:
        return False
    if user_id == block.owner_id:
        return True
    return db.scalar(select(RiddleAttempt.id).where(
        RiddleAttempt.block_id == block.id, RiddleAttempt.epoch == room.epoch,
        RiddleAttempt.rev == room.riddle["rev"], RiddleAttempt.user_id == user_id,
        RiddleAttempt.correct.is_(True)).limit(1)) is not None


def riddle_view(db: Session, block: Block, room: Room | None, viewer_id: int | None) -> dict | None:
    if not room or not room.riddle:
        return None
    r = room.riddle
    solved = _solved(db, block, room, viewer_id)
    is_owner = viewer_id is not None and viewer_id == block.owner_id
    solvers = db.scalar(select(func.count(func.distinct(RiddleAttempt.user_id))).where(
        RiddleAttempt.block_id == block.id, RiddleAttempt.epoch == room.epoch, RiddleAttempt.rev == r["rev"],
        RiddleAttempt.correct.is_(True))) or 0
    return {
        "question": r["question"], "hint": r["hint"], "mode": r["mode"], "solvers": solvers, "solved": solved,
        "secret": r["secret"] if solved else None,
        "answer": r["answer"] if is_owner else None,
    }


def require_access(db: Session, bx: int, by: int, user_id: int | None) -> None:
    """Raise unless this viewer may see the room's private content."""
    block = svc.get_block(db, bx, by)
    room = current_room(db, block)
    if room and room.riddle and room.riddle["mode"] == "gate" and not _solved(db, block, room, user_id):
        raise svc.Forbidden("solve the riddle at the door to enter this room")


def attempt(db: Session, user_id: int, bx: int, by: int, answer: str, now: datetime | None = None) -> dict:
    now = now or utcnow()
    user = svc.get_user(db, user_id)
    svc.lock_users(db, user_id)   # one guess at a time, or parallel guesses would get past WRONG_LIMIT
    block = svc.get_block(db, bx, by)
    room = current_room(db, block)
    if not room or not room.riddle:
        raise svc.NotFound("this room has no riddle")
    if user_id == block.owner_id:
        raise svc.GameError("this is your own riddle")
    if _solved(db, block, room, user_id):
        return {"correct": True, "already": True}
    r = room.riddle
    recent_wrong = db.scalar(select(func.count(RiddleAttempt.id)).where(
        RiddleAttempt.block_id == block.id, RiddleAttempt.epoch == room.epoch, RiddleAttempt.rev == r["rev"],
        RiddleAttempt.user_id == user_id, RiddleAttempt.correct.is_(False),
        RiddleAttempt.created_at > now - WRONG_WINDOW)) or 0
    if recent_wrong >= WRONG_LIMIT:
        raise svc.GameError(f"too many wrong answers; try again in {int(WRONG_WINDOW.total_seconds() // 60)} minutes",
                            status=429)
    correct = answer_key(answer) == answer_key(r["answer"])
    db.add(RiddleAttempt(block_id=block.id, epoch=room.epoch, rev=r["rev"], user_id=user_id, correct=correct,
                         created_at=now))
    if correct:
        svc._notify(db, block.owner_id, f"{user.username} solved your riddle at ({block.bx}, {block.by}).",
                    block.id, now)
    db.commit()
    return {"correct": correct, "already": False,
            "tries_left": None if correct else max(0, WRONG_LIMIT - recent_wrong - 1)}
