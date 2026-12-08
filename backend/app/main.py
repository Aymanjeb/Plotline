from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Annotated

from fastapi import Cookie, Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, BeforeValidator, Field
from sqlalchemy import select
from sqlalchemy.exc import DataError
from sqlalchemy.orm import Session
from starlette.applications import Starlette
from starlette.routing import Mount

from . import auth, chess_bot
from . import games as games_svc
from . import riddles as riddle_svc
from . import rooms as room_svc
from . import services as svc
from .config import STATIC_DIR, config
from .db import SessionLocal, init_db
from .frontend import Frontend
from .genome import genome, notable_blocks
from .models import Block, GuestbookMessage, Notification, Transaction, User
from .render import CanvasRenderer

log = logging.getLogger("pixel_canvas")
renderer = CanvasRenderer(config)


def iso(dt: datetime | None) -> str | None:
    return dt.isoformat() + "Z" if dt else None


async def _revert_loop():
    while True:
        await asyncio.sleep(config.revert_job_interval_seconds)
        try:
            def job():
                with SessionLocal() as db:
                    return svc.revert_unpainted_free_blocks(db)
            n = await asyncio.to_thread(job)
            if n:
                log.info("reverted %d unpainted free blocks", n)
        except Exception:  # keep the loop alive
            log.exception("revert job failed")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    with SessionLocal() as db:
        svc.seed_blocks(db)
    task = asyncio.create_task(_revert_loop())
    yield
    task.cancel()
    chess_bot.close_engine()


app = FastAPI(title="Plotline", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.exception_handler(svc.GameError)
async def game_error_handler(_req: Request, exc: svc.GameError):
    return JSONResponse(status_code=exc.status, content={"detail": exc.message})


@app.exception_handler(DataError)
async def data_error_handler(_req: Request, exc: DataError):
    """Postgres refuses values SQLite accepts: integers over 32 bits, NUL characters, text longer than its column."""
    log.warning("the database refused a value: %s", exc.orig)
    return JSONResponse(status_code=400, content={"detail": "a value is too large or has invalid characters"})


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# Dev 'auth': the frontend's user switcher sends X-User-Id. Public mode drops it before it is even parsed.
DevUserId = Annotated[int | None, BeforeValidator(lambda v: None if config.public else v), Header()]


def session_user(pc_session: str | None = Cookie(default=None), db: Session = Depends(get_db)) -> int | None:
    """Who the session cookie belongs to. Always None outside public mode."""
    return auth.session_user_id(db, pc_session) if config.public else None


def optional_user(x_user_id: DevUserId = None, session_id: int | None = Depends(session_user)) -> int | None:
    return session_id if config.public else x_user_id


def acting_user(user_id: int | None = Depends(optional_user)) -> int:
    if user_id is None:
        raise HTTPException(401, "log in first" if config.public else "pick a user first (X-User-Id header missing)")
    return user_id


def path_user(user_id: int, session_id: int | None = Depends(session_user)) -> int:
    """The {user_id} in the path. In public mode it must be the logged-in user; dev mode trusts it."""
    if config.public:
        if session_id is None:
            raise HTTPException(401, "log in first")
        if session_id != user_id:
            raise HTTPException(403, "you can only do this for your own account")
    return user_id


def dev_only() -> None:
    if config.public:
        raise HTTPException(403, "not available in public mode")


def public_only() -> None:
    if not config.public:
        raise HTTPException(404, "accounts are only available in public mode (PC_PUBLIC=1)")


# ---------------------------------------------------------------- serializers

def user_out(u: User) -> dict:
    return {"id": u.id, "username": u.username, "credits": u.credits, "country": u.country, "created_at": iso(u.created_at),
            "signup_rank": u.signup_rank, "claimed_free_block": u.claimed_free_block,
            "free_claim_eligible": svc.free_claim_eligible(u, config)}


def block_out(db: Session, b: Block) -> dict:
    owner = db.get(User, b.owner_id) if b.owner_id else None
    q = svc.quote(b, config)
    return {
        "bx": b.bx, "by": b.by, "owner": owner.username if owner else None, "owner_id": b.owner_id,
        "owner_country": owner.country if owner else None,
        "current_price": b.current_price if owner else None,
        "price_to_buy": q.price, "seller_payout": q.seller_payout if owner else 0,
        "protected_until": iso(b.protected_until), "acquired_free": b.acquired_free,
        "was_ever_free_claimed": b.was_ever_free_claimed, "paint_deadline": iso(b.paint_deadline),
        "in_free_zone": config.in_free_zone(b.bx, b.by),
        "free_claimable": b.owner_id is None and not b.was_ever_free_claimed and config.in_free_zone(b.bx, b.by),
        "pixels": b.pixels or [config.neutral_color] * config.pixels_per_block,
        "version": b.version,
        "genome": genome(b.bx, b.by, config.grid_size),
    }


def tx_out(db: Session, t: Transaction, names: dict[int, str]) -> dict:
    b = db.get(Block, t.block_id)
    return {"id": t.id, "bx": b.bx, "by": b.by, "buyer": names.get(t.buyer_id),
            "seller": names.get(t.seller_id) if t.seller_id else None, "price": t.price,
            "seller_payout": t.seller_payout, "platform_fee": t.platform_fee,
            "was_free_claim": t.was_free_claim, "created_at": iso(t.created_at)}


# ---------------------------------------------------------------- canvas & blocks

@app.get("/config")
def get_config():
    return {
        "public": bool(config.public),
        "canvas_size": config.canvas_size, "block_size": config.block_size, "grid_size": config.grid_size,
        "base_price": config.base_price, "protection_seconds": config.protection_seconds,
        "free_paint_deadline_seconds": config.free_paint_deadline_seconds,
        "free_block_accounts": config.free_block_accounts, "dev_topup_amount": config.dev_topup_amount,
        "free_zone": {"x0": config.free_zone_x0, "x1": config.free_zone_x1,
                      "y0": config.free_zone_y0, "y1": config.free_zone_y1},
        "neutral_color": config.neutral_color, "unowned_color": config.unowned_color,
    }


@app.get("/canvas.png")
def canvas_png(request: Request, db: Session = Depends(get_db)):
    png, etag = renderer.refresh(db)
    headers = {"ETag": etag, "Cache-Control": "no-cache"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return Response(content=png, media_type="image/png", headers=headers)


@app.get("/blocks")
def list_owned_blocks(db: Session = Depends(get_db)):
    """Compact overlay data for hover tooltips: every owned or once-free-claimed block."""
    names = dict(db.execute(select(User.id, User.username)).all())
    countries = svc.country_map(db)
    rows = db.scalars(select(Block).where((Block.owner_id.is_not(None)) | (Block.was_ever_free_claimed.is_(True))))
    out = []
    for b in rows:
        q = svc.quote(b, config)
        out.append({"bx": b.bx, "by": b.by, "owner": names.get(b.owner_id), "country": countries.get(b.owner_id),
                    "price": b.current_price,
                    "rebuy": q.price, "protected_until": iso(b.protected_until), "free": b.acquired_free,
                    "ever_free": b.was_ever_free_claimed, "deadline": iso(b.paint_deadline)})
    return out


@app.get("/blocks/{bx}/{by}")
def get_block(bx: int, by: int, db: Session = Depends(get_db)):
    return block_out(db, svc.get_block(db, bx, by))


class BuyIn(BaseModel):
    expected_version: int | None = None


@app.post("/blocks/{bx}/{by}/buy")
def buy(bx: int, by: int, body: BuyIn | None = None, user_id: int = Depends(acting_user),
        db: Session = Depends(get_db)):
    tx = svc.buy_block(db, user_id, bx, by, expected_version=body.expected_version if body else None)
    return {"transaction_id": tx.id, "price": tx.price, "block": block_out(db, svc.get_block(db, bx, by)),
            "user": user_out(svc.get_user(db, user_id))}


@app.post("/blocks/{bx}/{by}/claim-free")
def claim_free(bx: int, by: int, user_id: int = Depends(acting_user), db: Session = Depends(get_db)):
    svc.claim_free(db, user_id, bx, by)
    return {"block": block_out(db, svc.get_block(db, bx, by)), "user": user_out(svc.get_user(db, user_id))}


class PixelsIn(BaseModel):
    pixels: list[str]


@app.put("/blocks/{bx}/{by}/pixels")
def put_pixels(bx: int, by: int, body: PixelsIn, user_id: int = Depends(acting_user),
               db: Session = Depends(get_db)):
    return block_out(db, svc.set_pixels(db, user_id, bx, by, body.pixels))


# ---------------------------------------------------------------- pages

class LinkIn(BaseModel):
    label: str = ""
    url: str


class PageIn(BaseModel):
    title: str = ""
    bio: str = ""
    links: list[LinkIn] = Field(default_factory=list)


def page_out(db: Session, username: str) -> dict:
    user, page = svc.get_page(db, username)
    blocks = db.scalars(select(Block).where(Block.owner_id == user.id).order_by(Block.by, Block.bx)).all()
    return {"username": user.username, "user_id": user.id, "country": user.country, "title": page.title, "bio": page.bio,
            "links": page.links or [],
            "blocks": [{"bx": b.bx, "by": b.by, "price": b.current_price} for b in blocks]}


@app.get("/pages/{username}")
def get_page(username: str, db: Session = Depends(get_db)):
    return page_out(db, username)


@app.put("/pages/{username}")
def put_page(username: str, body: PageIn, user_id: int = Depends(acting_user), db: Session = Depends(get_db)):
    svc.update_page(db, user_id, username, body.title, body.bio, [l.model_dump() for l in body.links])
    return page_out(db, username)


class GuestbookIn(BaseModel):
    text: str


@app.get("/pages/{username}/guestbook")
def get_guestbook(username: str, db: Session = Depends(get_db)):
    owner = svc.get_user_by_name(db, username)
    names = dict(db.execute(select(User.id, User.username)).all())
    msgs = db.scalars(select(GuestbookMessage).where(GuestbookMessage.page_owner_id == owner.id)
                      .order_by(GuestbookMessage.created_at.desc()).limit(200)).all()
    return [{"id": m.id, "author": names.get(m.author_id), "text": m.text, "created_at": iso(m.created_at)}
            for m in msgs]


@app.post("/pages/{username}/guestbook")
def post_guestbook(username: str, body: GuestbookIn, user_id: int = Depends(acting_user),
                   db: Session = Depends(get_db)):
    m = svc.post_guestbook(db, user_id, username, body.text)
    return {"id": m.id, "text": m.text, "created_at": iso(m.created_at)}


# ---------------------------------------------------------------- accounts (public mode)

class CredentialsIn(BaseModel):
    # Defaults, because a "field required" error would echo the whole body, password included.
    username: str = ""
    password: str = ""


def _log_in_browser(db: Session, response: Response, user: User) -> dict:
    response.set_cookie("pc_session", auth.start_session(db, user.id), httponly=True, secure=True, samesite="lax",
                        max_age=int(auth.SESSION_TTL.total_seconds()))
    return user_out(user)


@app.post("/auth/signup", status_code=201, dependencies=[Depends(public_only)])
def sign_up(body: CredentialsIn, response: Response, db: Session = Depends(get_db)):
    return _log_in_browser(db, response, auth.sign_up(db, body.username.strip(), body.password))


@app.post("/auth/login", dependencies=[Depends(public_only)])
def log_in(body: CredentialsIn, response: Response, db: Session = Depends(get_db)):
    return _log_in_browser(db, response, auth.log_in(db, body.username.strip(), body.password))


@app.post("/auth/logout", dependencies=[Depends(public_only)])
def log_out(response: Response, pc_session: str | None = Cookie(default=None), db: Session = Depends(get_db)):
    auth.end_session(db, pc_session)
    response.delete_cookie("pc_session", httponly=True, secure=True, samesite="lax")
    return {"ok": True}


@app.get("/auth/me", dependencies=[Depends(public_only)])
def get_me(user_id: int = Depends(acting_user), db: Session = Depends(get_db)):
    return user_out(svc.get_user(db, user_id))


# ---------------------------------------------------------------- users & notifications

class UserIn(BaseModel):
    username: str


class TopupIn(BaseModel):
    amount: int | None = None


@app.get("/users")
def list_users(db: Session = Depends(get_db)):
    return [user_out(u) for u in db.scalars(select(User).order_by(User.signup_rank))]


@app.post("/users", status_code=201, dependencies=[Depends(dev_only)])
def create_user(body: UserIn, db: Session = Depends(get_db)):
    return user_out(svc.create_user(db, body.username.strip()))


@app.post("/users/{user_id}/topup", dependencies=[Depends(dev_only)])
def topup(user_id: int, body: TopupIn | None = None, db: Session = Depends(get_db)):
    amount = body.amount if body and body.amount else config.dev_topup_amount
    return user_out(svc.topup(db, user_id, amount))


class CountryIn(BaseModel):
    country: str | None = None


@app.put("/users/{user_id}/country")
def put_country(user_id: int, body: CountryIn, actor: int = Depends(acting_user), db: Session = Depends(get_db)):
    return user_out(svc.set_country(db, actor, user_id, body.country))


@app.get("/users/{user_id}/notifications")
def notifications(user_id: int = Depends(path_user), db: Session = Depends(get_db)):
    svc.get_user(db, user_id)
    rows = db.scalars(select(Notification).where(Notification.user_id == user_id)
                      .order_by(Notification.created_at.desc(), Notification.id.desc()).limit(100)).all()
    out = []
    for n in rows:
        b = db.get(Block, n.block_id) if n.block_id else None
        out.append({"id": n.id, "text": n.text, "read": n.read, "created_at": iso(n.created_at),
                    "block": {"bx": b.bx, "by": b.by} if b else None})
    return out


@app.post("/users/{user_id}/notifications/read")
def mark_read(user_id: int = Depends(path_user), db: Session = Depends(get_db)):
    for n in db.scalars(select(Notification).where(Notification.user_id == user_id, Notification.read.is_(False))):
        n.read = True
    db.commit()
    return {"ok": True}


# ---------------------------------------------------------------- stats & feed

@app.get("/sim/status")
def sim_status():
    """Live simulation progress (only when the server was started by `make sim-live`, via PC_SIM_STATUS)."""
    import json
    import os
    path = os.environ.get("PC_SIM_STATUS")
    if not path or not os.path.exists(path):
        return {"available": False, "running": False}
    try:
        with open(path) as f:
            return {"available": True, **json.load(f)}
    except (OSError, ValueError):
        return {"available": True, "running": True}


@app.get("/stats")
def get_stats(db: Session = Depends(get_db)):
    return svc.stats(db)


@app.get("/feed")
def feed(db: Session = Depends(get_db)):
    names = dict(db.execute(select(User.id, User.username)).all())
    rows = db.scalars(select(Transaction).order_by(Transaction.id.desc()).limit(50)).all()
    return [tx_out(db, t, names) for t in rows]


# ---------------------------------------------------------------- block rooms

@app.get("/genome/notable")
def notable():
    """Rare and legendary blocks: fixed by coordinates, so people can hunt for them."""
    return notable_blocks(config.grid_size)


@app.get("/blocks/{bx}/{by}/room")
def get_room(bx: int, by: int, viewer: int | None = Depends(optional_user), db: Session = Depends(get_db)):
    return room_svc.room_view(db, bx, by, viewer)


class RoomIn(BaseModel):
    style: str = "gallery"
    plaque_title: str = ""
    plaque_text: str = ""
    links: list[LinkIn] = Field(default_factory=list)
    mural: list[str] | None = None
    modules: dict[str, bool] = Field(default_factory=dict)
    music: dict | None = None


@app.put("/blocks/{bx}/{by}/room")
def put_room(bx: int, by: int, body: RoomIn, user_id: int = Depends(acting_user), db: Session = Depends(get_db)):
    room_svc.update_room(db, user_id, bx, by, style=body.style, plaque_title=body.plaque_title,
                         plaque_text=body.plaque_text, links=[l.model_dump() for l in body.links],
                         mural=body.mural, modules=body.modules, music=body.music)
    return room_svc.room_view(db, bx, by, user_id)


@app.post("/blocks/{bx}/{by}/room/candle")
def light_candle(bx: int, by: int, user_id: int = Depends(acting_user), db: Session = Depends(get_db)):
    room_svc.light_candle(db, user_id, bx, by)
    return room_svc.room_view(db, bx, by, user_id)


class MarkIn(BaseModel):
    x: int
    y: int
    color: str


@app.post("/blocks/{bx}/{by}/room/pixel")
def place_pixel(bx: int, by: int, body: MarkIn, user_id: int = Depends(acting_user), db: Session = Depends(get_db)):
    room_svc.place_pixel(db, user_id, bx, by, body.x, body.y, body.color)
    return room_svc.room_view(db, bx, by, user_id)


# ---------------------------------------------------------------- room games

class GameIn(BaseModel):
    template: str
    title: str = ""
    config: dict = Field(default_factory=dict)


@app.post("/blocks/{bx}/{by}/games", status_code=201)
def create_game(bx: int, by: int, body: GameIn, user_id: int = Depends(acting_user), db: Session = Depends(get_db)):
    g = games_svc.set_game(db, user_id, bx, by, None, body.template, body.title, body.config)
    return games_svc.game_view(db, bx, by, g["id"], user_id)


@app.get("/blocks/{bx}/{by}/games/{game_id}")
def get_game(bx: int, by: int, game_id: str, viewer: int | None = Depends(optional_user), db: Session = Depends(get_db)):
    return games_svc.game_view(db, bx, by, game_id, viewer)


@app.put("/blocks/{bx}/{by}/games/{game_id}")
def put_game(bx: int, by: int, game_id: str, body: GameIn, user_id: int = Depends(acting_user),
             db: Session = Depends(get_db)):
    games_svc.set_game(db, user_id, bx, by, game_id, body.template, body.title, body.config)
    return games_svc.game_view(db, bx, by, game_id, user_id)


@app.delete("/blocks/{bx}/{by}/games/{game_id}")
def delete_game(bx: int, by: int, game_id: str, user_id: int = Depends(acting_user), db: Session = Depends(get_db)):
    games_svc.remove_game(db, user_id, bx, by, game_id)
    return {"ok": True}


@app.post("/blocks/{bx}/{by}/games/{game_id}/start")
def start_game(bx: int, by: int, game_id: str, user_id: int = Depends(acting_user), db: Session = Depends(get_db)):
    return games_svc.start(db, user_id, bx, by, game_id)


class ActionIn(BaseModel):
    action: dict


@app.post("/games/sessions/{session_id}")
def game_action(session_id: str, body: ActionIn, user_id: int = Depends(acting_user), db: Session = Depends(get_db)):
    return games_svc.act(db, user_id, session_id, body.action)


# ---------------------------------------------------------------- room riddles

class RiddleIn(BaseModel):
    question: str
    answer: str
    hint: str = ""
    secret: str = ""
    mode: str = "secret"


class SolveIn(BaseModel):
    answer: str


@app.put("/blocks/{bx}/{by}/riddle")
def put_riddle(bx: int, by: int, body: RiddleIn, user_id: int = Depends(acting_user), db: Session = Depends(get_db)):
    riddle_svc.set_riddle(db, user_id, bx, by, body.question, body.answer, body.hint, body.secret, body.mode)
    return room_svc.room_view(db, bx, by, user_id)


@app.delete("/blocks/{bx}/{by}/riddle")
def delete_riddle(bx: int, by: int, user_id: int = Depends(acting_user), db: Session = Depends(get_db)):
    riddle_svc.remove_riddle(db, user_id, bx, by)
    return room_svc.room_view(db, bx, by, user_id)


@app.post("/blocks/{bx}/{by}/riddle/solve")
def solve_riddle(bx: int, by: int, body: SolveIn, user_id: int = Depends(acting_user), db: Session = Depends(get_db)):
    result = riddle_svc.attempt(db, user_id, bx, by, body.answer)
    return {**result, "room": room_svc.room_view(db, bx, by, user_id)}


# ---------------------------------------------------------------- single server (production)

if STATIC_DIR:
    # Keep this last: it wraps the finished API. Mounted apps don't get lifespan events, so the outer app runs it.
    app = Starlette(routes=[Mount("/api", app), Mount("/", Frontend(directory=STATIC_DIR))], lifespan=lifespan)
