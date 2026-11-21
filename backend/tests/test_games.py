from collections import Counter
from datetime import timedelta

import pytest
from sqlalchemy import select

from app import games, riddles, rooms
from app import services as svc
from app.models import GameSession, Notification
from tests.test_services import CFG, PAID, T0, Session, db, mk  # noqa: F401  (fixtures)

LATER = T0 + timedelta(seconds=CFG.protection_seconds)

# 15×15: open floor, start top-left, exit bottom-right, one wall segment
MAZE = list("." * 225)
MAZE[0], MAZE[224] = "S", "E"
for y in range(0, 14):
    MAZE[y * 15 + 7] = "#"  # vertical wall in column 7, open only at the bottom row
MAZE = "".join(MAZE)
PIXELS = ["#112233"] * 256


@pytest.fixture
def owned(db):
    a, b, c = mk(db, "alice"), mk(db, "bob"), mk(db, "carol")
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    return a, b, c


def add(db, uid, template, cfg=None, title=""):
    return games.set_game(db, uid, *PAID, None, template, title, cfg or {})["id"]


def view(db, gid, uid):
    return games.game_view(db, *PAID, gid, uid)


def begin(db, uid, gid):
    return games.start(db, uid, *PAID, gid, now=T0)["session"]


def play_maze(db, uid, gid, seconds):
    sid = begin(db, uid, gid)
    moves = "D" * 14 + "R" * 14  # down column 0, then right along the open bottom row
    return games.act(db, uid, sid, {"type": "finish", "moves": moves}, now=T0 + timedelta(seconds=seconds))


# ---------------------------------------------------------------- validation & ownership

def test_only_owner_sets_games_and_configs_are_validated(db, owned):
    a, b, _ = owned
    with pytest.raises(svc.Forbidden):
        games.set_game(db, b.id, *PAID, None, "maze", "", {"cells": MAZE})
    blocked = MAZE.replace(".", "#")  # S and E walled off
    for template, cfg in [("maze", {"cells": blocked}), ("maze", {"cells": "S" * 225}), ("guess", {"pixels": PIXELS, "answer": "x"}),
                          ("memory", {}), ("checkers", {}),
                          ("rps", {"moves": [{"name": "A"}, {"name": "a"}, {"name": "B"}]}),
                          ("ttt", {"difficulty": "impossible"}), ("ttt", {"marks": {"visitor": "X", "bot": "X"}})]:
        with pytest.raises(svc.GameError):
            games.set_game(db, a.id, *PAID, None, template, "", cfg)
    g = games.set_game(db, a.id, *PAID, None, "maze", "", {"cells": MAZE})
    assert g["title"] == "Escape my maze" and g["rev"] == 1


def test_public_view_never_leaks_secrets(db, owned):
    a, b, _ = owned
    gid = add(db, a.id, "guess", {"pixels": PIXELS, "answer": "Blue Whale", "hint": "big"})
    v = view(db, gid, b.id)
    assert v["config"] is None and v["public"]["mask"] == "____ _____" and "Blue" not in str(v)
    assert view(db, gid, a.id)["config"]["answer"] == "Blue Whale"  # owner sees it


# ---------------------------------------------------------------- several games per room

def test_rooms_hold_up_to_four_games_with_separate_leaderboards(db, owned):
    a, b, c = owned
    m1 = add(db, a.id, "maze", {"cells": MAZE}, "Easy maze")
    m2 = add(db, a.id, "maze", {"cells": MAZE}, "Same maze, other board")
    add(db, a.id, "typing")
    add(db, a.id, "rps")
    with pytest.raises(svc.GameError, match="at most 4"):
        add(db, a.id, "chess")
    assert [g["title"] for g in rooms.room_view(db, *PAID, b.id, CFG)["games"]][:2] == ["Easy maze", "Same maze, other board"]
    play_maze(db, b.id, m1, 9)
    play_maze(db, c.id, m2, 5)
    assert [e["user"] for e in view(db, m1, b.id)["leaderboard"]] == ["bob"]
    assert [e["user"] for e in view(db, m2, b.id)["leaderboard"]] == ["carol"]
    # editing one game resets only that game's leaderboard
    games.set_game(db, a.id, *PAID, m1, "maze", "Easy maze v2", {"cells": MAZE})
    assert view(db, m1, b.id)["leaderboard"] == [] and len(view(db, m2, b.id)["leaderboard"]) == 1
    games.remove_game(db, a.id, *PAID, m2)
    with pytest.raises(svc.NotFound):
        view(db, m2, b.id)
    assert len(rooms.room_view(db, *PAID, b.id, CFG)["games"]) == 3


# ---------------------------------------------------------------- templates

def test_maze_is_replayed_and_timed_by_the_server(db, owned):
    a, b, _ = owned
    gid = add(db, a.id, "maze", {"cells": MAZE})
    sid = begin(db, b.id, gid)
    with pytest.raises(svc.GameError, match="don't reach the exit"):
        games.act(db, b.id, sid, {"type": "finish", "moves": "R" * 14 + "D" * 14}, now=T0)  # walks into the wall
    r = play_maze(db, b.id, gid, 12.5)
    assert r["finished"] and r["display"] == "12.5 s"


def test_guess_reveal_scoring_and_answer_normalisation(db, owned):
    a, b, _ = owned
    gid = add(db, a.id, "guess", {"pixels": PIXELS, "answer": "Crème Brûlée"})
    sid = begin(db, b.id, gid)
    r = games.act(db, b.id, sid, {"type": "reveal", "tile": 5}, now=T0)
    assert r["colors"] == ["#112233"] * 16 and r["points"] == 95
    assert games.act(db, b.id, sid, {"type": "guess", "text": "pudding"}, now=T0)["points"] == 87
    r = games.act(db, b.id, sid, {"type": "guess", "text": "  creme   BRULEE! "}, now=T0)
    assert r["finished"] and r["score"] == 87 and r["answer"] == "Crème Brûlée"


# ---------------------------------------------------------------- rock-paper-scissors

@pytest.mark.parametrize("mine,bot,expected", [(0, 0, "tie"), (1, 0, "win"), (2, 1, "win"), (0, 2, "win"),
                                               (0, 1, "loss"), (1, 2, "loss"), (2, 0, "loss")])
def test_rps_outcomes(mine, bot, expected):
    assert games.rps_outcome(mine, bot) == expected


def test_rps_bot_is_random():
    counts = Counter(games.rps_bot_move() for _ in range(900))
    assert set(counts) == {0, 1, 2} and min(counts.values()) > 200


def test_rps_streak_ends_at_first_loss_and_ranks_by_length(db, owned, monkeypatch):
    a, b, c = owned
    gid = add(db, a.id, "rps", {"moves": [{"name": "Fire", "icon": "🔥"}, {"name": "Water", "icon": "💧"},
                                          {"name": "Grass", "icon": "🌿"}], "taunt": "Try me"})
    assert view(db, gid, b.id)["public"]["moves"][0]["name"] == "Fire"
    monkeypatch.setattr(games, "rps_bot_move", lambda: 0)   # bot always throws move 0
    sid = begin(db, b.id, gid)
    for move, outcome in [(1, "win"), (0, "tie"), (1, "win"), (1, "win")]:
        r = games.act(db, b.id, sid, {"type": "throw", "move": move}, now=T0)
        assert r["outcome"] == outcome and not r.get("finished")
    assert r["streak"] == 3
    r = games.act(db, b.id, sid, {"type": "throw", "move": 2}, now=T0)   # 2 loses to 0
    assert r["finished"] and r["display"] == "Streak of 3" and r["record"]
    sid = begin(db, c.id, gid)
    r = games.act(db, c.id, sid, {"type": "throw", "move": 2}, now=T0)   # loses straight away
    assert r["finished"] and r["score"] is None
    assert [(e["user"], e["display"]) for e in view(db, gid, b.id)["leaderboard"]] == [("bob", "Streak of 3")]


# ---------------------------------------------------------------- tic-tac-toe

def test_ttt_results_and_bots():
    assert games.ttt_result("VVV" + " " * 6) == "win"
    assert games.ttt_result("B  B  B  ") == "loss"
    assert games.ttt_result("VBVVBBBVV") == "draw"
    assert games.ttt_result("V        ") is None
    assert games.ttt_bot_move("BB VV    ", "medium") == 2          # takes the win
    assert games.ttt_bot_move("VV B     ", "medium") == 2          # blocks
    assert games.ttt_bot_move("VV B     ", "hard") == 2


def test_ttt_hard_bot_never_loses():
    import itertools
    rng = __import__("random").Random(1)
    for _ in range(40):  # random visitors vs the perfect bot, visitor starting
        board = " " * 9
        for _turn in itertools.count():
            empty = [i for i, c in enumerate(board) if c == " "]
            board = board[: (i := rng.choice(empty))] + "V" + board[i + 1:]
            if games.ttt_result(board):
                break
            j = games.ttt_bot_move(board, "hard")
            board = board[:j] + "B" + board[j + 1:]
            if games.ttt_result(board):
                break
        assert games.ttt_result(board) != "win"


def test_ttt_validation_and_a_scoreless_loss(db, owned, monkeypatch):
    a, b, _ = owned
    gid = add(db, a.id, "ttt", {"difficulty": "easy", "starts": "visitor", "marks": {"visitor": "🐱", "bot": "🐶"}})
    assert view(db, gid, b.id)["public"]["marks"] == {"visitor": "🐱", "bot": "🐶"}
    monkeypatch.setattr(games, "ttt_bot_move", lambda board, d: board.index(" "))  # lowest empty square
    sid = begin(db, b.id, gid)
    assert games.act(db, b.id, sid, {"type": "state"}, now=T0)["board"] == " " * 9
    with pytest.raises(svc.GameError):
        games.act(db, b.id, sid, {"type": "move", "cell": 9}, now=T0)
    games.act(db, b.id, sid, {"type": "move", "cell": 4}, now=T0)   # bot answers 0
    with pytest.raises(svc.GameError):
        games.act(db, b.id, sid, {"type": "move", "cell": 0}, now=T0)   # occupied
    games.act(db, b.id, sid, {"type": "move", "cell": 8}, now=T0)   # bot answers 1
    r = games.act(db, b.id, sid, {"type": "move", "cell": 5}, now=T0)   # bot answers 2: top row, bot wins
    assert r["result"] == "loss" and r["finished"] and r["score"] is None   # no wins or draws: not ranked


def test_ttt_win_continues_the_run(db, owned, monkeypatch):
    a, b, _ = owned
    gid = add(db, a.id, "ttt", {"difficulty": "easy", "starts": "visitor"})
    monkeypatch.setattr(games, "ttt_bot_move", lambda board, d: board.rindex(" "))  # highest empty square
    sid = begin(db, b.id, gid)
    for cell in (0, 1):
        games.act(db, b.id, sid, {"type": "move", "cell": cell}, now=T0)
    r = games.act(db, b.id, sid, {"type": "move", "cell": 2}, now=T0)       # V V V on the top row
    assert r["result"] == "win" and r["wins"] == 1 and r["next_board"] == " " * 9 and not r.get("finished")
    for cell in (0, 1):
        games.act(db, b.id, sid, {"type": "move", "cell": cell}, now=T0)   # bot fills 8, 7
    r = games.act(db, b.id, sid, {"type": "move", "cell": 3}, now=T0)       # bot plays 6 → B B B bottom row
    assert r["result"] == "loss" and r["finished"] and r["display"] == "1 win, 0 draws" and r["score"] == 3


# ---------------------------------------------------------------- speed typing

def test_typing_paragraphs_are_random_and_long():
    a, b = games.make_paragraph(520), games.make_paragraph(520)
    assert len(a) >= 520 and a != b
    assert all(sentence in games.TYPING_SENTENCES for sentence in a.replace(". ", ".|").split("|"))


def test_typing_scores_chars_per_second_timed_by_the_server(db, owned):
    a, b, c = owned
    with pytest.raises(svc.GameError):
        add(db, a.id, "typing", {"length": "endless"})
    gid = add(db, a.id, "typing", {"length": "short"})
    v = view(db, gid, b.id)
    assert v["title"] == "Speed typing" and "passage" not in str(v["public"])
    sid = begin(db, b.id, gid)
    passage = games.act(db, b.id, sid, {"type": "state"}, now=T0)["passage"]
    assert len(passage) >= 160 and passage != games.act(db, c.id, begin(db, c.id, gid), {"type": "state"}, now=T0)["passage"]
    with pytest.raises(svc.GameError, match="start typing"):
        games.act(db, b.id, sid, {"type": "finish", "typed": passage}, now=T0)
    games.act(db, b.id, sid, {"type": "begin"}, now=T0)
    games.act(db, b.id, sid, {"type": "begin"}, now=T0 + timedelta(seconds=5))   # ignored: clock already running
    with pytest.raises(svc.GameError, match="doesn't match"):
        games.act(db, b.id, sid, {"type": "finish", "typed": passage[:-1]}, now=T0 + timedelta(seconds=40))
    with pytest.raises(svc.GameError, match="faster than any human"):
        games.act(db, b.id, sid, {"type": "finish", "typed": passage}, now=T0 + timedelta(seconds=1))
    secs = len(passage) / 5          # exactly 5 characters per second
    r = games.act(db, b.id, sid, {"type": "finish", "typed": passage, "mistakes": len(passage) // 9},
                  now=T0 + timedelta(seconds=secs))
    assert r["finished"] and r["display"] == "5.00 chars/s" and r["score"] == 500 and r["accuracy"] == 90


# ---------------------------------------------------------------- leaderboards & records

def test_leaderboard_records_and_notifications(db, owned):
    a, b, c = owned
    gid = add(db, a.id, "maze", {"cells": MAZE}, "Speedrun")
    assert play_maze(db, b.id, gid, 20)["record"]
    assert not play_maze(db, c.id, gid, 30)["record"]
    assert play_maze(db, c.id, gid, 10)["record"]          # carol takes the record from bob
    board = view(db, gid, b.id)["leaderboard"]
    assert [(e["user"], e["display"]) for e in board] == [("carol", "10.0 s"), ("bob", "20.0 s")]  # best per user
    texts = [n.text for n in db.scalars(select(Notification).where(Notification.user_id == b.id))]
    assert any("beat your record" in t and "carol" in t and "Speedrun" in t for t in texts)
    assert sum("set a new record" in n.text for n in db.scalars(select(Notification).where(Notification.user_id == a.id))) == 2


def test_owner_practice_is_not_ranked(db, owned):
    a, b, _ = owned
    gid = add(db, a.id, "maze", {"cells": MAZE})
    r = play_maze(db, a.id, gid, 1)
    assert r["practice"] and r["score"] is None
    play_maze(db, b.id, gid, 9)
    assert len(view(db, gid, b.id)["leaderboard"]) == 1


def test_games_disappear_when_the_block_changes_hands(db, owned):
    a, b, _ = owned
    gid = add(db, a.id, "maze", {"cells": MAZE})
    sid = begin(db, b.id, gid)
    svc.buy_block(db, b.id, *PAID, now=LATER, cfg=CFG)
    assert rooms.room_view(db, *PAID, b.id, CFG)["games"] == []
    with pytest.raises(svc.NotFound):
        view(db, gid, b.id)
    with pytest.raises(svc.Conflict):
        games.act(db, b.id, sid, {"type": "finish", "moves": ""}, now=LATER)


# ---------------------------------------------------------------- riddles

def test_secret_riddle_reveals_message_only_to_solvers(db, owned):
    a, b, c = owned
    riddles.set_riddle(db, a.id, *PAID, "What has keys but no locks?", "A piano", "music", "Meet me at (3, 4).", "secret")
    v = rooms.room_view(db, *PAID, b.id, CFG)
    assert not v["locked"] and v["riddle"]["secret"] is None and v["riddle"]["answer"] is None
    assert not riddles.attempt(db, b.id, *PAID, "keyboard", now=T0)["correct"]
    assert riddles.attempt(db, b.id, *PAID, "piano", now=T0)["correct"]
    assert rooms.room_view(db, *PAID, b.id, CFG)["riddle"]["secret"] == "Meet me at (3, 4)."
    assert rooms.room_view(db, *PAID, c.id, CFG)["riddle"]["secret"] is None
    assert rooms.room_view(db, *PAID, a.id, CFG)["riddle"]["answer"] == "A piano"
    assert any("solved your riddle" in n.text for n in db.scalars(select(Notification).where(Notification.user_id == a.id)))


def test_gate_riddle_hides_the_room_until_solved(db, owned):
    a, b, _ = owned
    rooms.update_room(db, a.id, *PAID, style="shrine", plaque_title="Private", plaque_text="", links=[],
                      mural=["#ffffff"] * CFG.mural_size ** 2, modules={}, cfg=CFG)
    gid = add(db, a.id, "maze", {"cells": MAZE})
    riddles.set_riddle(db, a.id, *PAID, "Say the word", "open", "", "", "gate")
    v = rooms.room_view(db, *PAID, b.id, CFG)
    assert v["locked"] and v["decor"]["mural"] is None and v["decor"]["plaque_title"] == "" and v["games"] == []
    for blocked in (lambda: begin(db, b.id, gid), lambda: rooms.light_candle(db, b.id, *PAID, now=T0)):
        with pytest.raises(svc.Forbidden):
            blocked()
    riddles.attempt(db, b.id, *PAID, "OPEN", now=T0)
    v = rooms.room_view(db, *PAID, b.id, CFG)
    assert not v["locked"] and v["decor"]["plaque_title"] == "Private" and v["games"][0]["template"] == "maze"
    assert begin(db, b.id, gid)


def test_riddle_rate_limit(db, owned):
    a, b, _ = owned
    riddles.set_riddle(db, a.id, *PAID, "Guess my number", "42", "", "secret!", "secret")
    for i in range(riddles.WRONG_LIMIT):
        riddles.attempt(db, b.id, *PAID, str(i), now=T0)
    with pytest.raises(svc.GameError, match="too many wrong answers"):
        riddles.attempt(db, b.id, *PAID, "42", now=T0 + timedelta(minutes=1))
    assert riddles.attempt(db, b.id, *PAID, "42", now=T0 + timedelta(minutes=11))["correct"]


# ---------------------------------------------------------------- chess

BACK_RANK = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1"   # Rd8# is mate in one


def test_chess_config_validation(db, owned):
    a, _, _ = owned
    # bad level, garbage FEN, no kings, already checkmated
    for bad in ({"level": 0}, {"level": 11}, {"fen": "not a fen"}, {"fen": "8/8/8/8/8/8/8/8 w - - 0 1"},
                {"fen": "3R2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 1 1"}):
        with pytest.raises(svc.GameError):
            games.set_game(db, a.id, *PAID, None, "chess", "", bad)
    g = games.set_game(db, a.id, *PAID, None, "chess", "", {"bot_name": "Dave's Bot", "level": 2})
    assert g["title"] == "Beat Dave's Bot"


def test_chess_rejects_illegal_moves_and_the_bot_replies(db, owned):
    a, b, _ = owned
    gid = add(db, a.id, "chess", {"level": 1})
    sid = begin(db, b.id, gid)
    st = games.act(db, b.id, sid, {"type": "state"}, now=T0)
    assert st["player"] == "white" and "e2e4" in st["legal"] and len(st["legal"]) == 20
    with pytest.raises(svc.GameError, match="isn't legal"):
        games.act(db, b.id, sid, {"type": "move", "uci": "e2e5"}, now=T0)
    r = games.act(db, b.id, sid, {"type": "move", "uci": "e2e4"}, now=T0)
    assert r["bot_move"] and r["turn"] == "white" and len(r["history"]) == 2 and r["history"][0] == "e4"


def test_chess_win_is_scored_and_resign_is_not(db, owned):
    a, b, c = owned
    gid = add(db, a.id, "chess", {"fen": BACK_RANK, "level": 10}, "Back rank")
    sid = begin(db, b.id, gid)
    r = games.act(db, b.id, sid, {"type": "move", "uci": "d1d8"}, now=T0)
    assert r["finished"] and r["outcome"] == "won" and r["display"] == "Won in 1 moves" and r["record"]
    sid = begin(db, c.id, gid)
    r = games.act(db, c.id, sid, {"type": "resign"}, now=T0)
    assert r["finished"] and r["score"] is None
    assert [e["user"] for e in view(db, gid, c.id)["leaderboard"]] == ["bob"]


def test_builtin_bot_fallback_takes_mate(monkeypatch):
    import chess

    from app import chess_bot
    monkeypatch.setattr(chess_bot, "stockfish_path", lambda: None)
    monkeypatch.setattr(chess_bot, "_engine", None)
    board = chess.Board("3r2k1/8/8/8/8/8/5PPP/6K1 b - - 0 1")  # black mates with Rd1#
    assert chess_bot.bot_move(board, 10).uci() == "d8d1"


def test_games_with_a_removed_template_are_hidden(db, owned):
    """Memory was removed as a template; rooms that still store one simply don't show it."""
    a, b, _ = owned
    gid = add(db, a.id, "maze", {"cells": MAZE})
    from app.models import Room
    room = db.get(Room, svc.get_block(db, *PAID).id)
    room.games = room.games + [{"id": "old", "template": "memory", "title": "Old pairs", "config": {}, "rev": 1}]
    db.commit()
    assert [g["id"] for g in rooms.room_view(db, *PAID, b.id, CFG)["games"]] == [gid]
    with pytest.raises(svc.NotFound):
        view(db, "old", b.id)
