"""Room mini-games built from templates.

The owner configures a template; visitors play it. The server is authoritative for everything that
decides a score: guess answers never leave the server, maze runs are replayed
move by move, and all times are measured server-side. That keeps leaderboards honest.

A game lives on the owner's Room (so it disappears when the block changes hands). Every edit bumps
`rev`, which starts a fresh leaderboard.
"""
from __future__ import annotations

import random
import re
import unicodedata
import uuid
from collections import deque
from datetime import datetime, timedelta
from functools import lru_cache

from sqlalchemy import func, select
from sqlalchemy.orm import Session

import chess

from . import chess_bot
from . import services as svc
from .models import Block, GameSession, Room, User, utcnow
from .rooms import current_epoch, current_room, owner_room, room_games

TEMPLATES = ["maze", "guess", "chess", "rps", "ttt", "typing"]
TYPING_LENGTHS = {"short": 160, "medium": 320, "long": 520}
TYPING_MAX_CPS = 25          # well beyond world-record pace: anything faster isn't a human typing
# Original sentences; each run shuffles them into a fresh paragraph so nobody can memorise it.
TYPING_SENTENCES = [
    "Every block on this canvas has a door, and every door hides a room.",
    "The oldest blocks have been rebought so often that their floors look like tree rings.",
    "A good mural tells you who lives here before you read the plaque.",
    "Some owners lock their rooms behind riddles that only patient visitors can solve.",
    "The rain in this room never stops, but nobody seems to mind.",
    "Candles burn on the shelf long after the visitors who lit them have gone home.",
    "She painted the same blue square every morning until the neighbours copied it.",
    "If you listen closely, each block hums its own quiet little song.",
    "The map is drawn in ink, but the colours belong to the people who live on it.",
    "Nobody remembers who built the first room, only that it had a window.",
    "Two neighbours argued for a week about the colour of their shared wall.",
    "The arcade cabinet in the corner still remembers every high score.",
    "He bought the block at dawn and lost it before lunch, smiling the whole time.",
    "A fossil layer is just a story that someone else finished for you.",
    "The fastest typist in the district claims she never looks at the keys.",
    "Seven candles, three visitors and one very confused cat shared the room that night.",
    "Gold frames are earned slowly, one rebuy at a time.",
    "The legendary rooms glint on the map like coins dropped in a river.",
    "Walls remember the pixels that visitors leave behind, even the crooked ones.",
    "Her chess bot was named after her grandfather and played just like him.",
    "Behind the third door on the left, someone keeps a garden of paper flowers.",
    "Quick hands make quick work, but careful hands make fewer mistakes.",
    "The plaque said welcome, but the riddle at the door said otherwise.",
    "Fog rolled across the floor and swallowed the tic-tac-toe table whole.",
    "Every season the canvas changes, and every season someone says it was better before.",
    "A copper lantern hangs from the ceiling, swinging gently for no reason at all.",
    "They met in a room with a starry ceiling and never agreed on anything again.",
    "The memory cards were all fruit, except for one that looked suspiciously like a lemon.",
    "Owners come and go, but the neighbourhood window always shows the same street.",
    "Typing quickly is a skill; typing quickly and correctly is an art.",
    "The bot in the corner throws scissors more often than it admits.",
    "A maze is only hard until you have walked it twice.",
    "Somewhere on the canvas there is a room with nothing in it but a single bell.",
    "The visitors' wall slowly turned into a sunset, one pixel at a time.",
    "On quiet nights you can hear the arcade machine playing to itself.",
    "Her room was so small that the easel had to stand in the hallway.",
    "Rumour says the heart of the canvas beats faster when someone new arrives.",
    "Never trust a block whose price has not changed in a year.",
    "The keepers' list grows longer, but the first name is never forgotten.",
    "Practice every day and your fingers will learn the words before you do.",
]
_rng = random.SystemRandom()
MAX_GAMES = 4
TTT_DIFFICULTIES = ["easy", "medium", "hard"]
TTT_STARTS = ["visitor", "bot", "alternate"]
TTT_LINES = [(0, 1, 2), (3, 4, 5), (6, 7, 8), (0, 3, 6), (1, 4, 7), (2, 5, 8), (0, 4, 8), (2, 4, 6)]
_rng = random.SystemRandom()
RPS_DEFAULT_MOVES = [{"name": "Rock", "icon": "🪨"}, {"name": "Paper", "icon": "📄"}, {"name": "Scissors", "icon": "✂️"}]
MAZE_SIZE = 15
GUESS_SIZE = 16          # 16×16 picture
GUESS_TILE = 4           # revealed in 4×4-pixel tiles → 16 tiles
SESSION_TTL = timedelta(minutes=30)
CHESS_TTL = timedelta(hours=6)
CHESS_MAX_PLIES = 400
MAX_MAZE_MOVES = 2000
MAX_WRONG_GUESSES = 12


# ---------------------------------------------------------------- validation

def _bad(msg: str) -> svc.GameError:
    return svc.GameError(msg)


def normalize_answer(text: str) -> str:
    """Case-, accent- and punctuation-insensitive comparison key."""
    t = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]", "", t)).strip()


def _maze_path_exists(cells: str) -> bool:
    n = MAZE_SIZE
    s, e = cells.index("S"), cells.index("E")
    seen, q = {s}, deque([s])
    while q:
        i = q.popleft()
        if i == e:
            return True
        x, y = i % n, i // n
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nx, ny = x + dx, y + dy
            j = ny * n + nx
            if 0 <= nx < n and 0 <= ny < n and j not in seen and cells[j] != "#":
                seen.add(j)
                q.append(j)
    return False


def clean_config(template: str, config: dict) -> dict:
    if template == "maze":
        cells = config.get("cells")
        if not isinstance(cells, str) or len(cells) != MAZE_SIZE ** 2 or set(cells) - set("#.SE"):
            raise _bad(f"maze needs {MAZE_SIZE}×{MAZE_SIZE} cells made of '#', '.', 'S' and 'E'")
        if cells.count("S") != 1 or cells.count("E") != 1:
            raise _bad("the maze needs exactly one start and one exit")
        if not _maze_path_exists(cells):
            raise _bad("there is no path from the start to the exit")
        return {"cells": cells}
    if template == "guess":
        pixels = config.get("pixels")
        if (not isinstance(pixels, list) or len(pixels) != GUESS_SIZE ** 2
                or not all(isinstance(p, str) and svc.HEX_RE.match(p) for p in pixels)):
            raise _bad(f"the drawing must be {GUESS_SIZE}×{GUESS_SIZE} colors like '#a1b2c3'")
        answer = str(config.get("answer", "")).strip()
        if not 2 <= len(normalize_answer(answer)) <= 30:
            raise _bad("the answer must be 2–30 letters or digits")
        hint = str(config.get("hint", "")).strip()[:80]
        return {"pixels": [p.lower() for p in pixels], "answer": answer[:40], "hint": hint}
    if template == "chess":
        level = config.get("level", 3)
        if not isinstance(level, int) or isinstance(level, bool) or level not in chess_bot.LEVELS:
            raise _bad("bot level must be 1–10")
        try:
            fen = chess_bot.validate_fen(config.get("fen"))
        except ValueError as exc:
            raise _bad(str(exc)) from exc
        bot_name = str(config.get("bot_name", "")).strip()[:24] or "The Bot"
        return {"level": level, "fen": fen, "bot_name": bot_name}
    if template == "rps":
        moves = config.get("moves") or RPS_DEFAULT_MOVES
        if not isinstance(moves, list) or len(moves) != 3:
            raise _bad("there must be exactly three moves")
        clean_moves = []
        for m, default in zip(moves, RPS_DEFAULT_MOVES):
            name = str((m or {}).get("name", "")).strip()[:16] or default["name"]
            icon = str((m or {}).get("icon", "")).strip()[:8] or default["icon"]
            clean_moves.append({"name": name, "icon": icon})
        if len({m["name"].lower() for m in clean_moves}) != 3:
            raise _bad("the three moves need different names")
        taunt = str(config.get("taunt", "")).strip()[:120]
        return {"moves": clean_moves, "taunt": taunt}
    if template == "ttt":
        difficulty = config.get("difficulty", "medium")
        if difficulty not in TTT_DIFFICULTIES:
            raise _bad("difficulty must be easy, medium or hard")
        starts = config.get("starts", "alternate")
        if starts not in TTT_STARTS:
            raise _bad("who starts must be visitor, bot or alternate")
        marks = config.get("marks") or {}
        visitor = str(marks.get("visitor", "")).strip()[:8] or "❌"
        bot = str(marks.get("bot", "")).strip()[:8] or "⭕"
        if visitor == bot:
            raise _bad("the two marks must be different")
        return {"difficulty": difficulty, "starts": starts, "marks": {"visitor": visitor, "bot": bot}}
    if template == "typing":
        length = config.get("length", "medium")
        if length not in TYPING_LENGTHS:
            raise _bad("length must be short, medium or long")
        return {"length": length}
    raise _bad(f"template must be one of {', '.join(TEMPLATES)}")


def make_paragraph(target: int) -> str:
    """Shuffle the sentence pool into a fresh paragraph of at least `target` characters."""
    pool = TYPING_SENTENCES[:]
    _rng.shuffle(pool)
    out: list[str] = []
    while len(" ".join(out)) < target:
        out.append(pool[len(out) % len(pool)])
    return " ".join(out)


def _default_title(template: str, clean: dict) -> str:
    return {"maze": "Escape my maze", "guess": "Guess my drawing",
            "chess": f"Beat {clean.get('bot_name', 'the bot')}", "rps": "Rock, paper, scissors",
            "ttt": "Tic-tac-toe", "typing": "Speed typing"}[template]


# ---------------------------------------------------------------- owner

def set_game(db: Session, user_id: int, bx: int, by: int, game_id: str | None, template: str, title: str,
             config: dict, now: datetime | None = None) -> dict:
    """Create a game (game_id=None) or replace one. Every edit bumps `rev`, which starts a fresh leaderboard."""
    now = now or utcnow()
    block = svc.get_block(db, bx, by)
    if block.owner_id != user_id:
        raise svc.Forbidden("only the owner can set up games in this room")
    clean = clean_config(template, config or {})
    title = (title or "").strip()[:60] or _default_title(template, clean)
    room = owner_room(db, block, user_id, now)
    games = room_games(room)
    if game_id is None:
        if len(games) >= MAX_GAMES:
            raise _bad(f"a room can have at most {MAX_GAMES} games")
        game = {"id": uuid.uuid4().hex[:8], "template": template, "title": title, "config": clean, "rev": 1}
        games.append(game)
    else:
        idx = next((i for i, g in enumerate(games) if g["id"] == game_id), None)
        if idx is None:
            raise svc.NotFound("that game isn't in this room")
        game = {"id": game_id, "template": template, "title": title, "config": clean, "rev": games[idx]["rev"] + 1}
        games[idx] = game
    room.games, room.game, room.updated_at = games, None, now
    db.commit()
    return game


def remove_game(db: Session, user_id: int, bx: int, by: int, game_id: str) -> None:
    block = svc.get_block(db, bx, by)
    if block.owner_id != user_id:
        raise svc.Forbidden("only the owner can remove this room's games")
    room = current_room(db, block)
    games = room_games(room)
    if room and any(g["id"] == game_id for g in games):
        room.games, room.game = [g for g in games if g["id"] != game_id], None
        db.commit()


# ---------------------------------------------------------------- read model

def _game_for(db: Session, bx: int, by: int, game_id: str) -> tuple[Block, Room, dict]:
    block = svc.get_block(db, bx, by)
    room = current_room(db, block)
    game = next((g for g in room_games(room) if g["id"] == game_id), None)
    if not room or game is None:
        raise svc.NotFound("that game isn't in this room")
    return block, room, game


def public_config(game: dict) -> dict:
    """What a visitor's browser may see. Never includes answers or card positions."""
    cfg = game["config"]
    if game["template"] == "maze":
        return {"size": MAZE_SIZE, "cells": cfg["cells"]}
    if game["template"] == "guess":
        mask = "".join("_" if c.isalnum() else c for c in cfg["answer"])
        return {"size": GUESS_SIZE, "tile": GUESS_TILE, "hint": cfg["hint"], "mask": mask}
    if game["template"] == "chess":
        board = chess.Board(cfg["fen"])
        return {"bot_name": cfg["bot_name"], "level": cfg["level"], "fen": cfg["fen"],
                "player": "white" if board.turn else "black", "standard": cfg["fen"] == chess.STARTING_FEN,
                "engine": chess_bot.engine_name()}
    if game["template"] == "typing":   # the paragraph is generated per run, never in advance
        return {"length": cfg["length"], "chars": TYPING_LENGTHS[cfg["length"]]}
    return dict(cfg)   # rps, ttt: nothing secret, both bots play live server-side


def _same_game(game_id: str):
    return GameSession.game_id == game_id


def leaderboard(db: Session, block: Block, epoch: int, game_id: str, rev: int, limit: int = 10) -> list[dict]:
    names = dict(db.execute(select(User.id, User.username)).all())
    countries = svc.country_map(db)
    rows = db.scalars(select(GameSession).where(
        GameSession.block_id == block.id, GameSession.epoch == epoch, _same_game(game_id), GameSession.rev == rev,
        GameSession.score.is_not(None), GameSession.user_id != block.owner_id)
        .order_by(GameSession.score.desc(), GameSession.finished_at)).all()
    best, seen = [], set()
    for s in rows:
        if s.user_id in seen:
            continue
        seen.add(s.user_id)
        best.append({"user": names.get(s.user_id), "country": countries.get(s.user_id), "score": s.score, "display": (s.result or {}).get("display"),
                     "at": s.finished_at.isoformat() + "Z" if s.finished_at else None})
        if len(best) >= limit:
            break
    return best


def game_view(db: Session, bx: int, by: int, game_id: str, viewer_id: int | None) -> dict:
    from .riddles import require_access
    require_access(db, bx, by, viewer_id)
    block, room, game = _game_for(db, bx, by, game_id)
    same = (GameSession.block_id == block.id, GameSession.epoch == room.epoch, _same_game(game_id),
            GameSession.rev == game["rev"])
    plays = db.scalar(select(func.count(GameSession.id)).where(*same)) or 0
    players = db.scalar(select(func.count(func.distinct(GameSession.user_id))).where(*same)) or 0
    board = leaderboard(db, block, room.epoch, game_id, game["rev"])
    mine = None
    if viewer_id is not None:
        s = db.scalars(select(GameSession).where(
            *same,
            GameSession.user_id == viewer_id, GameSession.score.is_not(None))
            .order_by(GameSession.score.desc()).limit(1)).first()
        if s:
            mine = {"score": s.score, "display": (s.result or {}).get("display")}
    is_owner = viewer_id is not None and viewer_id == block.owner_id
    return {
        "id": game["id"], "template": game["template"], "title": game["title"], "rev": game["rev"],
        "public": public_config(game), "plays": plays, "players": players,
        "leaderboard": board, "my_best": mine, "is_owner": is_owner,
        "config": game["config"] if is_owner else None,   # the owner's editor needs the full config
    }


# ---------------------------------------------------------------- play

def start(db: Session, user_id: int, bx: int, by: int, game_id: str, now: datetime | None = None) -> dict:
    from .riddles import require_access
    now = now or utcnow()
    svc.get_user(db, user_id)
    require_access(db, bx, by, user_id)
    block, room, game = _game_for(db, bx, by, game_id)
    state: dict = {}
    if game["template"] == "guess":
        state = {"revealed": [], "wrong": 0}
    elif game["template"] == "chess":
        state = {"moves": [], "player": chess.Board(game["config"]["fen"]).turn}
    elif game["template"] == "rps":
        state = {"rounds": [], "streak": 0}
    elif game["template"] == "typing":
        state = {"passage": make_paragraph(TYPING_LENGTHS[game["config"]["length"]]), "begin": None}
    elif game["template"] == "ttt":
        state = {"board": " " * 9, "game": 0, "wins": 0, "draws": 0}
        state = _ttt_new_game(game["config"], state)
    s = GameSession(id=uuid.uuid4().hex, block_id=block.id, epoch=room.epoch, rev=game["rev"], user_id=user_id,
                    template=game["template"], game_id=game_id, state=state, started_at=now)
    db.add(s)
    db.commit()
    return {"session": s.id, "template": s.template, "practice": user_id == block.owner_id}


def _finish(db: Session, s: GameSession, score: int | None, result: dict, now: datetime) -> dict:
    """Close a session; notify the owner and the dethroned record holder when a record falls."""
    block = db.get(Block, s.block_id)
    is_owner = s.user_id == block.owner_id
    record = None
    if score is not None and not is_owner:
        board = leaderboard(db, block, s.epoch, s.game_id, s.rev, limit=1)
        prev = board[0] if board else None
        if prev is None or score > prev["score"]:
            record = True
            room = db.get(Room, block.id)
            game = next((g for g in room_games(room) if g["id"] == s.game_id), None)
            title = game["title"] if game else "the room game"
            me = db.get(User, s.user_id).username
            svc._notify(db, block.owner_id, f"{me} set a new record in your game “{title}” at ({block.bx}, {block.by}): "
                        f"{result.get('display')}.", block.id, now)
            if prev and prev["user"] != me:
                prev_user = db.scalar(select(User).where(User.username == prev["user"]))
                if prev_user:
                    svc._notify(db, prev_user.id, f"{me} beat your record in “{title}” at ({block.bx}, {block.by}) "
                                f"with {result.get('display')}. Win it back?", block.id, now)
    s.finished_at, s.score, s.result = now, (None if is_owner else score), result
    db.commit()
    return {"finished": True, "score": s.score, "display": result.get("display"), "record": bool(record),
            "practice": is_owner, **{k: v for k, v in result.items() if k != "display"}}


def act(db: Session, user_id: int, session_id: str, action: dict, now: datetime | None = None) -> dict:
    now = now or utcnow()
    s = db.get(GameSession, session_id, with_for_update=True)   # one action at a time (ignored by SQLite)
    if s is None or s.user_id != user_id:
        raise svc.NotFound("game session not found")
    if s.finished_at is not None:
        raise svc.Conflict("this game is already over; start a new one")
    if now - s.started_at > (CHESS_TTL if s.template == "chess" else SESSION_TTL):
        raise svc.Conflict("this game expired; start a new one")
    room = db.get(Room, s.block_id)
    epoch = current_epoch(db, s.block_id)
    game = next((g for g in room_games(room) if g["id"] == s.game_id), None)
    if (not room or game is None or not epoch or epoch.id != s.epoch or room.epoch != s.epoch
            or game["rev"] != s.rev):
        raise svc.Conflict("the owner changed this game; start a new one")
    cfg = game["config"]
    kind = action.get("type")
    state = dict(s.state or {})
    elapsed_ms = int((now - s.started_at).total_seconds() * 1000)

    if s.template == "maze":
        if kind != "finish":
            raise _bad("maze actions: finish")
        moves = str(action.get("moves", ""))
        if len(moves) > MAX_MAZE_MOVES or set(moves) - set("UDLR"):
            raise _bad("moves must be a string of U, D, L and R")
        n, cells = MAZE_SIZE, cfg["cells"]
        pos = cells.index("S")
        for m in moves:
            x, y = pos % n, pos // n
            nx, ny = x + {"L": -1, "R": 1}.get(m, 0), y + {"U": -1, "D": 1}.get(m, 0)
            if 0 <= nx < n and 0 <= ny < n and cells[ny * n + nx] != "#":
                pos = ny * n + nx
        if cells[pos] != "E":
            raise _bad("those moves don't reach the exit")
        secs = elapsed_ms / 1000
        return _finish(db, s, max(1, 10_000_000 - elapsed_ms), {"display": f"{secs:.1f} s", "moves": len(moves)}, now)

    if s.template == "guess":
        size, tile = GUESS_SIZE, GUESS_TILE
        per_row = size // tile
        if kind == "reveal":
            t = action.get("tile")
            if not isinstance(t, int) or not 0 <= t < per_row * per_row:
                raise _bad("tile out of range")
            if t not in state["revealed"]:
                state["revealed"] = state["revealed"] + [t]
                s.state = state
                db.commit()
            tx, ty = (t % per_row) * tile, (t // per_row) * tile
            colors = [cfg["pixels"][(ty + j) * size + tx + i] for j in range(tile) for i in range(tile)]
            return {"tile": t, "colors": colors, "revealed": len(state["revealed"]), "points": _guess_points(state)}
        if kind == "guess":
            if normalize_answer(str(action.get("text", ""))) == normalize_answer(cfg["answer"]):
                pts = _guess_points(state)
                return _finish(db, s, pts, {"display": f"{pts} pts", "answer": cfg["answer"], "pixels": cfg["pixels"],
                                            "revealed": len(state["revealed"])}, now)
            state["wrong"] = state["wrong"] + 1
            s.state = state
            if state["wrong"] >= MAX_WRONG_GUESSES:
                return _finish(db, s, None, {"display": "out of guesses", "answer": cfg["answer"],
                                             "pixels": cfg["pixels"]}, now)
            db.commit()
            return {"correct": False, "wrong": state["wrong"], "points": _guess_points(state),
                    "guesses_left": MAX_WRONG_GUESSES - state["wrong"]}
        if kind == "give_up":
            return _finish(db, s, None, {"display": "gave up", "answer": cfg["answer"], "pixels": cfg["pixels"]}, now)
        raise _bad("guess actions: reveal, guess, give_up")

    if s.template == "chess":
        return _chess_action(db, s, cfg, state, kind, action, now)

    if s.template == "rps":
        if kind != "throw":
            raise _bad("rock-paper-scissors actions: throw")
        mine = action.get("move")
        if mine not in (0, 1, 2) or isinstance(mine, bool):
            raise _bad("move must be 0, 1 or 2")
        bot = rps_bot_move()
        outcome = rps_outcome(mine, bot)
        streak = state["streak"] + (1 if outcome == "win" else 0)
        state = {**state, "rounds": state["rounds"] + [[mine, bot]], "streak": streak}
        s.state = state
        info = {"you": mine, "bot": bot, "outcome": outcome, "streak": streak}
        if outcome == "loss":   # the run ends at the first loss; ties don't count either way
            res = _finish(db, s, streak or None, {"display": f"Streak of {streak}"}, now)
            return {**info, **res}
        db.commit()
        return info

    if s.template == "typing":
        passage = state["passage"]
        if kind == "state":
            return {"passage": passage}
        if kind == "begin":   # first keystroke: the clock starts now, on the server
            if state["begin"] is None:
                s.state = {**state, "begin": now.isoformat()}
                db.commit()
            return {"ok": True}
        if kind != "finish":
            raise _bad("typing actions: state, begin, finish")
        if state["begin"] is None:
            raise _bad("start typing first")
        if str(action.get("typed", "")) != passage:
            raise _bad("the typed text doesn't match the paragraph")
        mistakes = action.get("mistakes", 0)
        mistakes = mistakes if isinstance(mistakes, int) and not isinstance(mistakes, bool) and mistakes >= 0 else 0
        secs = max(0.5, (now - datetime.fromisoformat(state["begin"])).total_seconds())
        cps = len(passage) / secs
        if cps > TYPING_MAX_CPS:
            raise _bad("that's faster than any human can type")
        accuracy = len(passage) / (len(passage) + mistakes)
        return _finish(db, s, int(cps * 100), {"display": f"{cps:.2f} chars/s", "accuracy": round(accuracy * 100),
                                               "seconds": round(secs, 1), "chars": len(passage)}, now)

    if s.template == "ttt":
        if kind == "state":
            return {"board": state["board"], "wins": state["wins"], "draws": state["draws"]}
        if kind != "move":
            raise _bad("tic-tac-toe actions: state, move")
        cell = action.get("cell")
        board = state["board"]
        if not isinstance(cell, int) or isinstance(cell, bool) or not 0 <= cell < 9 or board[cell] != " ":
            raise _bad("pick an empty square")
        board = board[:cell] + "V" + board[cell + 1:]
        bot_cell = None
        result = ttt_result(board)
        if result is None:
            bot_cell = ttt_bot_move(board, cfg["difficulty"])
            board = board[:bot_cell] + "B" + board[bot_cell + 1:]
            result = ttt_result(board)
        info = {"cell": cell, "bot_cell": bot_cell, "board": board, "result": result}
        state = {**state, "board": board}
        if result == "loss":
            s.state = state
            score = state["wins"] * 3 + state["draws"]
            display = f"{state['wins']} {'win' if state['wins'] == 1 else 'wins'}, {state['draws']} {'draw' if state['draws'] == 1 else 'draws'}"
            return {**info, **_finish(db, s, score or None, {"display": display}, now)}
        if result in ("win", "draw"):
            state["wins" if result == "win" else "draws"] += 1
            state = _ttt_new_game(cfg, state)   # the run continues with a fresh board
            info["next_board"] = state["board"]
        s.state = state
        db.commit()
        return {**info, "wins": state["wins"], "draws": state["draws"]}

    raise _bad("unknown game")


def _chess_board(cfg: dict, state: dict) -> chess.Board:
    board = chess.Board(cfg["fen"])
    for uci in state["moves"]:
        board.push_uci(uci)
    return board


def _chess_finish(db: Session, s: GameSession, board: chess.Board, player: bool, outcome: str, now: datetime) -> dict:
    full = (len(s.state["moves"]) + 1) // 2   # the visitor's moves
    if outcome == "won":
        score, display = 1_000_000 - full * 1_000, f"Won in {full} moves"
    elif outcome == "draw":
        score, display = 10_000 - full, f"Draw in {full} moves"
    else:
        score, display = None, ("Resigned" if outcome == "resigned" else f"Lost in {full} moves")
    return _finish(db, s, score, {"display": display, "outcome": outcome, **chess_bot.snapshot(board, player)}, now)


def _chess_action(db: Session, s: GameSession, cfg: dict, state: dict, kind: str, action: dict, now: datetime) -> dict:
    player = state["player"]
    board = _chess_board(cfg, state)
    if kind == "state":
        return {**chess_bot.snapshot(board, player), "history": _san_history(cfg, state)}
    if kind == "resign":
        return _chess_finish(db, s, board, player, "resigned", now)
    if kind != "move":
        raise _bad("chess actions: state, move, resign")
    if board.turn != player:
        raise svc.Conflict("it's not your turn")
    try:
        move = chess.Move.from_uci(str(action.get("uci", "")))
    except ValueError as exc:
        raise _bad("moves look like 'e2e4' (or 'e7e8q' to promote)") from exc
    if move not in board.legal_moves:
        raise _bad("that move isn't legal")
    played = [move.uci()]
    board.push(move)
    if not board.is_game_over(claim_draw=True) and len(board.move_stack) < CHESS_MAX_PLIES:
        reply = chess_bot.bot_move(board, cfg["level"])
        board.push(reply)
        played.append(reply.uci())
    state = {**state, "moves": state["moves"] + played}
    s.state = state
    snap = chess_bot.snapshot(board, player)
    if snap["status"] or len(board.move_stack) >= CHESS_MAX_PLIES:
        res = _chess_finish(db, s, board, player, snap["status"] or "draw", now)
        return {**res, "bot_move": played[1] if len(played) > 1 else None, "history": _san_history(cfg, state)}
    db.commit()
    return {**snap, "bot_move": played[1] if len(played) > 1 else None, "history": _san_history(cfg, state)}


def _san_history(cfg: dict, state: dict) -> list[str]:
    board = chess.Board(cfg["fen"])
    out = []
    for uci in state["moves"]:
        m = chess.Move.from_uci(uci)
        out.append(board.san(m))
        board.push(m)
    return out


def _guess_points(state: dict) -> int:
    return max(5, 100 - 5 * len(state["revealed"]) - 8 * state["wrong"])


# ---------------------------------------------------------------- rock-paper-scissors

def rps_outcome(mine: int, bot: int) -> str:
    """0 beats 2, 1 beats 0, 2 beats 1 (rock < paper < scissors < rock)."""
    if mine == bot:
        return "tie"
    return "win" if (mine - bot) % 3 == 1 else "loss"


def rps_bot_move() -> int:
    """Purely random. The leaderboard is about how long a winning streak lasts."""
    return _rng.randrange(3)


# ---------------------------------------------------------------- tic-tac-toe
# Board: 9 chars, " " empty, "V" visitor, "B" bot.

def ttt_result(board: str) -> str | None:
    for a, b, c in TTT_LINES:
        if board[a] != " " and board[a] == board[b] == board[c]:
            return "win" if board[a] == "V" else "loss"
    return "draw" if " " not in board else None


@lru_cache(maxsize=None)
def _minimax(board: str, bot_turn: bool) -> int:
    """Perfect play, from the bot's point of view. Faster wins and slower losses score better,
    so the bot still blocks a threat even when the visitor could force a win."""
    r = ttt_result(board)
    if r is not None:
        empties = board.count(" ")
        return {"loss": 1 + empties, "win": -1 - empties, "draw": 0}[r]
    scores = [_minimax(board[:i] + ("B" if bot_turn else "V") + board[i + 1:], not bot_turn)
              for i, c in enumerate(board) if c == " "]
    return max(scores) if bot_turn else min(scores)


def ttt_bot_move(board: str, difficulty: str) -> int:
    empty = [i for i, c in enumerate(board) if c == " "]
    if difficulty == "easy":
        return _rng.choice(empty)
    if difficulty == "medium":
        for mark in ("B", "V"):   # win if possible, otherwise block
            for i in empty:
                if ttt_result(board[:i] + mark + board[i + 1:]) in ("loss", "win"):
                    return i
        return _rng.choice(empty)
    scores = {i: _minimax(board[:i] + "B" + board[i + 1:], False) for i in empty}
    best = max(scores.values())
    return _rng.choice([i for i, v in scores.items() if v == best])


def _ttt_new_game(cfg: dict, state: dict) -> dict:
    n = state["game"] + 1
    bot_first = cfg["starts"] == "bot" or (cfg["starts"] == "alternate" and n % 2 == 0)
    board = " " * 9
    if bot_first:
        i = ttt_bot_move(board, cfg["difficulty"])
        board = board[:i] + "B" + board[i + 1:]
    return {**state, "board": board, "game": n}
