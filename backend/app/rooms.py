"""Block rooms: the space behind each block.

Three layers make a room:
  * genome  – fixed by coordinates (app/genome.py)
  * decor   – what the current owner configures (Room), valid only for the current ownership "epoch"
  * strata  – fossils left by every previous owner when the block was bought from them (Stratum)

An epoch is the id of the block's latest acquisition transaction, so a buy-back starts a fresh epoch
(old decor never resurrects) and visitor marks belong to one ownership only.
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from . import services as svc
from .config import GameConfig, config as default_config
from .genome import MODES, genome
from .models import Block, Room, RoomMark, Stratum, Transaction, User, utcnow

STYLES = ["gallery", "shrine", "studio", "aquarium", "observatory", "terminal", "shop"]
INSTRUMENTS = ["piano", "chiptune", "bells", "synth", "pluck", "organ"]
BEATS = ["none", "soft", "boom-bap", "trap", "four-on-floor"]
MUSIC_STEPS = 16
MUSIC_ROWS = 8  # pattern[step] is a bitmask over 8 scale degrees (bit 0 = lowest)
DEFAULT_MODULES = {"candles": True, "visitor_wall": True}


def current_epoch(db: Session, block_id: int) -> Transaction | None:
    return db.scalars(select(Transaction).where(Transaction.block_id == block_id)
                      .order_by(Transaction.id.desc()).limit(1)).first()


def current_room(db: Session, block: Block, epoch: Transaction | None = None) -> Room | None:
    if block.owner_id is None:
        return None
    epoch = epoch or current_epoch(db, block.id)
    room = db.get(Room, block.id)
    if room and epoch and room.epoch == epoch.id and room.owner_id == block.owner_id:
        return room
    return None


def fossilize(db: Session, block: Block, sold_for: int, now: datetime) -> None:
    """Called inside buy_block (same DB transaction) before the block changes hands."""
    if block.owner_id is None:
        return
    epoch = current_epoch(db, block.id)
    room = current_room(db, block, epoch)
    owner = db.get(User, block.owner_id)
    layer = (db.scalar(select(func.count(Stratum.id)).where(Stratum.block_id == block.id)) or 0) + 1
    candles = 0
    if epoch:
        candles = db.scalar(select(func.count(RoomMark.id)).where(
            RoomMark.block_id == block.id, RoomMark.epoch == epoch.id, RoomMark.kind == "candle")) or 0
    db.add(Stratum(
        block_id=block.id, layer=layer, owner_id=block.owner_id, owner_name=owner.username if owner else "?",
        pixels=block.pixels, mural=room.mural if room else None,
        plaque_title=room.plaque_title if room else "", style=room.style if room else None,
        music=room.music if room else None,
        held_since=epoch.created_at if epoch else now, held_until=now,
        bought_for=epoch.price if epoch else 0, sold_for=sold_for, candles=candles,
    ))


def music_allowed(block: Block, cfg: GameConfig = default_config) -> bool:
    """The music box is a perk of legendary rooms (fixed by coordinates)."""
    return bool(cfg.music_all_rooms) or genome(block.bx, block.by, cfg.grid_size)["rarity"] == "legendary"


def rings(db: Session, block_id: int) -> int:
    return db.scalar(select(func.count(Stratum.id)).where(Stratum.block_id == block_id)) or 0


# ---------------------------------------------------------------- owner: decorate

def _clean_colors(colors: list | None, n: int, what: str) -> list[str] | None:
    if colors is None:
        return None
    if len(colors) != n or not all(isinstance(c, str) and svc.HEX_RE.match(c) for c in colors):
        raise svc.GameError(f"{what} must be {n} colors like '#a1b2c3'")
    return [c.lower() for c in colors]


def clean_music(music: dict | None) -> dict | None:
    """Validate a music-box song. None means "use the block's genome song"."""
    if music is None:
        return None

    def num(key: str, lo: int, hi: int) -> int:
        v = music.get(key)
        if not isinstance(v, (int, float)) or isinstance(v, bool) or not lo <= v <= hi:
            raise svc.GameError(f"music.{key} must be a number between {lo} and {hi}")
        return int(v)

    def choice(key: str, options: list[str]) -> str:
        v = music.get(key)
        if v not in options:
            raise svc.GameError(f"music.{key} must be one of {', '.join(options)}")
        return v

    pattern = music.get("pattern")
    if (not isinstance(pattern, list) or len(pattern) != MUSIC_STEPS
            or not all(isinstance(p, int) and not isinstance(p, bool) and 0 <= p < 2 ** MUSIC_ROWS for p in pattern)):
        raise svc.GameError(f"music.pattern must be {MUSIC_STEPS} integers between 0 and {2 ** MUSIC_ROWS - 1}")
    return {
        "root": num("root", 0, 11),
        "mode": choice("mode", list(MODES)),
        "tempo": num("tempo", 50, 180),
        "instrument": choice("instrument", INSTRUMENTS),
        "beat": choice("beat", BEATS),
        "swing": num("swing", 0, 60),
        "drone": bool(music.get("drone", True)),
        "pattern": pattern,
    }


def update_room(db: Session, user_id: int, bx: int, by: int, *, style: str, plaque_title: str, plaque_text: str,
                links: list[dict], mural: list[str] | None, modules: dict, music: dict | None = None,
                now: datetime | None = None, cfg: GameConfig = default_config) -> Room:
    now = now or utcnow()
    block = svc.get_block(db, bx, by)
    if block.owner_id != user_id:
        raise svc.Forbidden("only the owner can decorate this room")
    if style not in STYLES:
        raise svc.GameError(f"style must be one of {', '.join(STYLES)}")
    clean_links = []
    for link in links[:5]:
        url = str(link.get("url", ""))[:500]
        if not url.startswith(("http://", "https://")):
            raise svc.GameError(f"link url must start with http:// or https:// ({url!r})")
        clean_links.append({"label": str(link.get("label", ""))[:60] or url, "url": url})
    mural = _clean_colors(mural, cfg.mural_size ** 2, "mural")
    mods = {k: bool(modules.get(k, v)) for k, v in DEFAULT_MODULES.items()}
    music = clean_music(music)
    if music is not None and not music_allowed(block, cfg):
        raise svc.Forbidden("the music box is only available in legendary rooms")

    room = owner_room(db, block, user_id, now)
    room.style, room.plaque_title, room.plaque_text = style, plaque_title.strip()[:80], plaque_text.strip()[:600]
    room.links, room.mural, room.modules, room.music, room.updated_at = clean_links, mural, mods, music, now
    db.commit()
    return room


def room_games(room: Room | None) -> list[dict]:
    """The room's games. Rooms saved before multi-game support had a single `game`."""
    if room is None:
        return []
    from .games import TEMPLATES   # games saved with a template that was since removed are hidden
    if room.games is not None:
        return [g for g in room.games if g.get("template") in TEMPLATES]
    return [{**room.game, "id": "g1"}] if room.game and room.game.get("template") in TEMPLATES else []


def _game_look(game: dict) -> dict:
    """Non-secret details the 3D prop in the room uses to look like this particular game."""
    cfg = game.get("config") or {}
    if game["template"] == "rps":
        return {"icons": [m["icon"] for m in cfg.get("moves", [])]}
    if game["template"] == "ttt":
        return {"marks": cfg.get("marks")}
    return {}


def owner_room(db: Session, block: Block, user_id: int, now: datetime) -> Room:
    """The owner's Room row for the current ownership epoch. A row left over from a previous owner
    (or a previous ownership by the same person) is reset to defaults, so nothing carries over."""
    epoch = current_epoch(db, block.id)
    room = db.get(Room, block.id)
    if room is None:
        room = Room(block_id=block.id)
        db.add(room)
    if room.epoch != epoch.id or room.owner_id != user_id:
        room.epoch, room.owner_id = epoch.id, user_id
        room.style, room.plaque_title, room.plaque_text, room.links = "gallery", "", "", []
        room.mural, room.modules, room.music, room.game, room.games, room.riddle = None, dict(DEFAULT_MODULES), None, None, None, None
        room.updated_at = now
    return room


# ---------------------------------------------------------------- visitors: marks

def _room_for_marks(db: Session, bx: int, by: int, module: str, user_id: int | None = None) -> tuple[Block, Transaction]:
    from .riddles import require_access
    require_access(db, bx, by, user_id)
    block = svc.get_block(db, bx, by)
    if block.owner_id is None:
        raise svc.GameError("nobody lives here yet")
    epoch = current_epoch(db, block.id)
    room = current_room(db, block, epoch)
    mods = room.modules if room else DEFAULT_MODULES
    if not mods.get(module, True):
        raise svc.Forbidden("the owner turned this off")
    return block, epoch


def light_candle(db: Session, user_id: int, bx: int, by: int, now: datetime | None = None) -> int:
    svc.get_user(db, user_id)
    block, epoch = _room_for_marks(db, bx, by, "candles", user_id)
    svc.lock_users(db, user_id)   # a double click must not insert two marks
    exists = db.scalar(select(RoomMark.id).where(RoomMark.block_id == block.id, RoomMark.epoch == epoch.id,
                                                 RoomMark.user_id == user_id, RoomMark.kind == "candle"))
    if exists:
        raise svc.Conflict("you already lit a candle here")
    db.add(RoomMark(block_id=block.id, epoch=epoch.id, user_id=user_id, kind="candle", created_at=now or utcnow()))
    db.commit()
    return db.scalar(select(func.count(RoomMark.id)).where(
        RoomMark.block_id == block.id, RoomMark.epoch == epoch.id, RoomMark.kind == "candle")) or 0


def place_pixel(db: Session, user_id: int, bx: int, by: int, x: int, y: int, color: str,
                now: datetime | None = None, cfg: GameConfig = default_config) -> None:
    """Each visitor owns one pixel on the visitor wall per ownership; placing again moves it."""
    svc.get_user(db, user_id)
    if not (0 <= x < cfg.visitor_wall_w and 0 <= y < cfg.visitor_wall_h):
        raise svc.GameError("pixel is outside the visitor wall")
    if not svc.HEX_RE.match(color or ""):
        raise svc.GameError("color must look like '#a1b2c3'")
    block, epoch = _room_for_marks(db, bx, by, "visitor_wall", user_id)
    svc.lock_users(db, user_id)   # a double click must not insert two marks
    db.execute(delete(RoomMark).where(RoomMark.block_id == block.id, RoomMark.epoch == epoch.id,
                                      RoomMark.user_id == user_id, RoomMark.kind == "pixel"))
    db.add(RoomMark(block_id=block.id, epoch=epoch.id, user_id=user_id, kind="pixel", x=x, y=y,
                    color=color.lower(), created_at=now or utcnow()))
    db.commit()


# ---------------------------------------------------------------- read model

def iso(dt: datetime | None) -> str | None:
    return dt.isoformat() + "Z" if dt else None


def _room_view_raw(db: Session, bx: int, by: int, viewer_id: int | None, cfg: GameConfig = default_config) -> dict:
    block = svc.get_block(db, bx, by)
    epoch = current_epoch(db, block.id) if block.owner_id else None
    room = current_room(db, block, epoch)
    owner = db.get(User, block.owner_id) if block.owner_id else None
    names = dict(db.execute(select(User.id, User.username)).all())

    candles, wall, my = [], [], {"candle": False, "pixel": None}
    if epoch:
        for m in db.scalars(select(RoomMark).where(RoomMark.block_id == block.id, RoomMark.epoch == epoch.id)
                            .order_by(RoomMark.created_at)):
            if m.kind == "candle":
                candles.append(names.get(m.user_id))
                if m.user_id == viewer_id:
                    my["candle"] = True
            else:
                wall.append({"x": m.x, "y": m.y, "color": m.color, "by": names.get(m.user_id)})
                if m.user_id == viewer_id:
                    my["pixel"] = {"x": m.x, "y": m.y}

    strata = db.scalars(select(Stratum).where(Stratum.block_id == block.id).order_by(Stratum.layer.desc())).all()
    countries = svc.country_map(db)
    n_rings = len(strata)
    return {
        "bx": block.bx, "by": block.by,
        "genome": genome(block.bx, block.by, cfg.grid_size),
        "rings": n_rings,
        "music_unlocked": music_allowed(block, cfg),
        "owner": owner.username if owner else None,
        "owner_country": owner.country if owner else None,
        "is_owner": viewer_id is not None and viewer_id == block.owner_id,
        "price": block.current_price if owner else None,
        "rebuy_price": svc.quote(block, cfg).price,
        "protected_until": iso(block.protected_until),
        "owned_since": iso(epoch.created_at) if epoch and owner else None,
        "door": block.pixels or ([cfg.neutral_color] * cfg.pixels_per_block if owner else
                                 [cfg.unowned_color] * cfg.pixels_per_block),
        "decor": {
            "style": room.style if room else "gallery",
            "plaque_title": room.plaque_title if room else "",
            "plaque_text": room.plaque_text if room else "",
            "links": room.links if room else [],
            "mural": room.mural if room else None,
            "modules": room.modules if room else DEFAULT_MODULES,
            # The music box is a perk: a song only counts while the room is unlocked.
            "music": room.music if room and music_allowed(block, cfg) else None,
            "customized": room is not None,
        },
        "games": [{"id": g["id"], "template": g["template"], "title": g["title"], "look": _game_look(g)}
                  for g in room_games(room)],
        "candles": {"count": len(candles), "names": candles[-30:]},
        "visitor_wall": {"w": cfg.visitor_wall_w, "h": cfg.visitor_wall_h, "pixels": wall},
        "mine": my,
        "strata": [{
            "layer": s.layer, "owner": s.owner_name, "country": countries.get(s.owner_id), "pixels": s.pixels, "mural": s.mural,
            "plaque_title": s.plaque_title, "style": s.style, "held_since": iso(s.held_since),
            "held_until": iso(s.held_until), "bought_for": s.bought_for, "sold_for": s.sold_for,
            "candles": s.candles, "music": s.music,
        } for s in strata],
        "mural_size": cfg.mural_size,
        "grid_size": cfg.grid_size,
        "block_size": cfg.block_size,
        "canvas_size": cfg.canvas_size,
        "styles": STYLES,
        "music_options": {"modes": list(MODES), "instruments": INSTRUMENTS, "beats": BEATS,
                          "steps": MUSIC_STEPS, "rows": MUSIC_ROWS},
    }


def room_view(db: Session, bx: int, by: int, viewer_id: int | None, cfg: GameConfig = default_config) -> dict:
    """The room as this viewer may see it. A room locked behind a riddle sends nothing private
    (mural, plaque, links, music, game, visitor marks) until the viewer has solved it."""
    from .riddles import riddle_view

    view = _room_view_raw(db, bx, by, viewer_id, cfg)
    block = svc.get_block(db, bx, by)
    r = riddle_view(db, block, current_room(db, block), viewer_id)
    view["riddle"] = r
    view["locked"] = bool(r and r["mode"] == "gate" and not r["solved"])
    if view["locked"]:
        view["decor"] = {**view["decor"], "plaque_title": "", "plaque_text": "", "links": [], "mural": None,
                         "music": None}
        view["visitor_wall"] = {**view["visitor_wall"], "pixels": []}
        view["candles"] = {"count": 0, "names": []}
        view["games"] = []
        view["mine"] = {"candle": False, "pixel": None}
    return view
