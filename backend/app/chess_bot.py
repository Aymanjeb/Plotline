"""Chess against a bot, for the "chess" room-game template.

python-chess enforces the rules; Stockfish plays the bot side. One shared engine process is reused
(behind a lock, since FastAPI runs sync endpoints in a thread pool) and restarted if it dies. If no
Stockfish binary is found, a small built-in bot (one-ply material search) plays instead.

Set PC_STOCKFISH to the binary path to override auto-detection.
"""
from __future__ import annotations

import os
import random
import shutil
import threading

import chess
import chess.engine

LEVELS = range(1, 11)          # what owners pick: 1 = beginner … 10 = full strength
_lock = threading.Lock()
_engine: chess.engine.SimpleEngine | None = None
_rng = random.SystemRandom()


def stockfish_path() -> str | None:
    p = os.environ.get("PC_STOCKFISH") or shutil.which("stockfish")
    if p:
        return p
    return "/usr/games/stockfish" if os.path.exists("/usr/games/stockfish") else None


def engine_name() -> str:
    return "stockfish" if stockfish_path() else "builtin"


def _get_engine() -> chess.engine.SimpleEngine | None:
    global _engine
    if _engine is None:
        path = stockfish_path()
        if not path:
            return None
        _engine = chess.engine.SimpleEngine.popen_uci(path)
    return _engine


def close_engine() -> None:
    """Shut Stockfish down. Call on app shutdown: a live engine thread can keep Python from exiting."""
    global _engine
    with _lock:
        if _engine is not None:
            try:
                _engine.quit()
            except Exception:  # noqa: BLE001 - already dead is fine
                pass
            _engine = None


# Runs before Python joins remaining threads at interpreter exit (plain atexit would run too late).
if hasattr(threading, "_register_atexit"):
    threading._register_atexit(close_engine)


def _random_chance(level: int) -> float:
    """Low levels sometimes play a random legal move so beginners can win."""
    return max(0.0, (6 - level) * 0.08)   # level 1: 40%, level 5: 8%, level 6+: never


def bot_move(board: chess.Board, level: int) -> chess.Move:
    legal = list(board.legal_moves)
    if _rng.random() < _random_chance(level):
        return _rng.choice(legal)
    global _engine
    with _lock:
        try:
            eng = _get_engine()
            if eng is not None:
                eng.configure({"Skill Level": round((level - 1) * 20 / 9)})
                limit = chess.engine.Limit(depth=min(2 * level, 18), time=0.05 + 0.04 * level)
                result = eng.play(board, limit)
                if result.move in legal:
                    return result.move
        except (chess.engine.EngineError, chess.engine.EngineTerminatedError, OSError):
            try:
                if _engine:
                    _engine.quit()
            except Exception:  # noqa: BLE001 - best effort cleanup
                pass
            _engine = None
    return _builtin_move(board)


PIECE_VALUE = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 0}


def _material(board: chess.Board, color: bool) -> int:
    return sum(PIECE_VALUE[p.piece_type] * (1 if p.color == color else -1) for p in board.piece_map().values())


def _builtin_move(board: chess.Board) -> chess.Move:
    """Fallback bot: take mate if available, else the move that leaves the best material balance."""
    me = board.turn
    best, best_score = [], -10_000
    for m in board.legal_moves:
        board.push(m)
        if board.is_checkmate():
            board.pop()
            return m
        score = _material(board, me) - (2 if board.is_stalemate() else 0)
        board.pop()
        if score > best_score:
            best, best_score = [m], score
        elif score == best_score:
            best.append(m)
    return _rng.choice(best)


def validate_fen(fen: str | None) -> str:
    if not fen:
        return chess.STARTING_FEN
    try:
        board = chess.Board(fen.strip())
    except ValueError as exc:
        raise ValueError(f"that position isn't valid FEN ({exc})") from exc
    if not board.is_valid():
        raise ValueError("that position is illegal (check kings, pawns on the back rank, side to move)")
    if board.is_game_over():
        raise ValueError("that position is already finished; the visitor needs a move to play")
    return board.fen()


def snapshot(board: chess.Board, player: bool) -> dict:
    """What the client needs to draw the board and offer legal moves."""
    status = None
    if board.is_checkmate():
        status = "won" if board.turn != player else "lost"
    elif board.is_game_over(claim_draw=True):
        status = "draw"
    return {
        "fen": board.fen(),
        "turn": "white" if board.turn else "black",
        "player": "white" if player else "black",
        "legal": [m.uci() for m in board.legal_moves] if board.turn == player and status is None else [],
        "check": board.is_check(),
        "status": status,
        "last": board.peek().uci() if board.move_stack else None,
    }
