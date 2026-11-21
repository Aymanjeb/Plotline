from collections import Counter
from dataclasses import replace
from datetime import timedelta

import pytest

from app import rooms
from app import services as svc
from app.genome import genome, notable_blocks
from tests.test_services import CFG, PAID, RED, T0, Session, db, mk  # noqa: F401  (fixtures)

MURAL = ["#123456"] * CFG.mural_size ** 2
LATER = T0 + timedelta(seconds=CFG.protection_seconds)


def decorate(db, uid, title="Hello", style="shrine", mural=MURAL, modules=None):
    return rooms.update_room(db, uid, *PAID, style=style, plaque_title=title, plaque_text="welcome",
                             links=[{"label": "site", "url": "https://example.com"}], mural=mural,
                             modules=modules or {}, cfg=CFG)


# ---------------------------------------------------------------- genome

def test_genome_is_deterministic_and_varied():
    assert genome(12, 34) == genome(12, 34)
    names = {genome(x, 0)["name"] for x in range(100)}
    assert len(names) > 80


def test_landmarks_are_legendary():
    assert genome(49, 49)["trait"] == "heart" and genome(50, 50)["rarity"] == "legendary"
    for c in [(0, 0), (99, 0), (0, 99), (99, 99)]:
        assert genome(*c)["trait"] == "cornerstone"


def test_rarity_distribution_is_sane():
    counts = Counter(genome(x, y)["rarity"] for x in range(100) for y in range(100))
    assert 7000 < counts["common"] < 9300
    assert 0 < counts["legendary"] < 60
    assert all(n["rarity"] in ("rare", "legendary") for n in notable_blocks())


# ---------------------------------------------------------------- decor & strata

def test_only_owner_can_decorate(db):
    a, b = mk(db, "alice"), mk(db, "bob")
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    with pytest.raises(svc.Forbidden):
        decorate(db, b.id)
    with pytest.raises(svc.GameError):
        decorate(db, a.id, style="castle")
    with pytest.raises(svc.GameError):
        decorate(db, a.id, mural=["#fff"] * 10)
    decorate(db, a.id)
    v = rooms.room_view(db, *PAID, a.id, CFG)
    assert v["is_owner"] and v["decor"]["customized"] and v["decor"]["style"] == "shrine"
    assert v["decor"]["mural"] == MURAL and v["rings"] == 0


def test_rebuy_fossilizes_previous_room_and_resets_decor(db):
    a, b = mk(db, "alice"), mk(db, "bob")
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    svc.set_pixels(db, a.id, *PAID, RED, now=T0, cfg=CFG)
    decorate(db, a.id, title="Alice's shrine")
    rooms.light_candle(db, b.id, *PAID, now=T0)
    svc.buy_block(db, b.id, *PAID, now=LATER, cfg=CFG)

    v = rooms.room_view(db, *PAID, b.id, CFG)
    assert v["owner"] == "bob" and not v["decor"]["customized"] and v["decor"]["mural"] is None
    assert v["candles"]["count"] == 0  # marks belong to the previous ownership
    assert v["rings"] == 1
    (s,) = v["strata"]
    assert s["owner"] == "alice" and s["pixels"] == RED and s["mural"] == MURAL
    assert s["plaque_title"] == "Alice's shrine" and s["bought_for"] == 100 and s["sold_for"] == 110
    assert s["candles"] == 1


def test_buyback_starts_fresh_epoch(db):
    a, b = mk(db, "alice"), mk(db, "bob")
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    decorate(db, a.id, title="v1")
    svc.buy_block(db, b.id, *PAID, now=LATER, cfg=CFG)
    svc.buy_block(db, a.id, *PAID, now=LATER + timedelta(seconds=CFG.protection_seconds), cfg=CFG)
    v = rooms.room_view(db, *PAID, a.id, CFG)
    assert v["owner"] == "alice" and not v["decor"]["customized"]  # old decor does not resurrect
    assert [s["owner"] for s in v["strata"]] == ["bob", "alice"]  # newest layer first
    assert v["rings"] == 2


# ---------------------------------------------------------------- visitor marks

def test_candle_once_per_ownership(db):
    a, b = mk(db, "alice"), mk(db, "bob")
    with pytest.raises(svc.GameError):
        rooms.light_candle(db, b.id, *PAID, now=T0)  # unowned
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    assert rooms.light_candle(db, b.id, *PAID, now=T0) == 1
    with pytest.raises(svc.Conflict):
        rooms.light_candle(db, b.id, *PAID, now=T0)
    assert rooms.room_view(db, *PAID, b.id, CFG)["mine"]["candle"]


def test_visitor_pixel_moves_and_validates(db):
    a, b = mk(db, "alice"), mk(db, "bob")
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    rooms.place_pixel(db, b.id, *PAID, 1, 1, "#FF0000", cfg=CFG)
    rooms.place_pixel(db, b.id, *PAID, 3, 2, "#00ff00", cfg=CFG)
    wall = rooms.room_view(db, *PAID, b.id, CFG)["visitor_wall"]["pixels"]
    assert wall == [{"x": 3, "y": 2, "color": "#00ff00", "by": "bob"}]
    with pytest.raises(svc.GameError):
        rooms.place_pixel(db, b.id, *PAID, CFG.visitor_wall_w, 0, "#00ff00", cfg=CFG)
    with pytest.raises(svc.GameError):
        rooms.place_pixel(db, b.id, *PAID, 0, 0, "green", cfg=CFG)


def test_owner_can_disable_modules(db):
    a, b = mk(db, "alice"), mk(db, "bob")
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    decorate(db, a.id, modules={"candles": False, "visitor_wall": True})
    with pytest.raises(svc.Forbidden):
        rooms.light_candle(db, b.id, *PAID, now=T0)
    rooms.place_pixel(db, b.id, *PAID, 0, 0, "#abcdef", cfg=CFG)


# ---------------------------------------------------------------- music box

SONG = {"root": 9, "mode": "minor pentatonic", "tempo": 88, "instrument": "chiptune", "beat": "boom-bap",
        "swing": 30, "drone": False, "pattern": [1, 0, 4, 0, 16, 0, 4, 0, 1, 0, 8, 0, 32, 0, 128, 0]}


def test_music_validation():
    assert rooms.clean_music(None) is None
    assert rooms.clean_music(SONG) == SONG
    for bad in ({"tempo": 400}, {"mode": "jazz"}, {"instrument": "kazoo"}, {"beat": "polka"},
                {"pattern": [0] * 15}, {"pattern": [256] + [0] * 15}, {"root": 12}, {"tempo": True}):
        with pytest.raises(svc.GameError):
            rooms.clean_music({**SONG, **bad})


def set_song(db, uid, song=SONG, cfg=CFG):
    return rooms.update_room(db, uid, *PAID, style="gallery", plaque_title="", plaque_text="", links=[],
                             mural=None, modules={}, music=song, cfg=cfg)


def test_music_box_is_only_for_legendary_rooms(db):
    a = mk(db, "alice")
    common = next((x, 3) for x in range(100) if genome(x, 3)["rarity"] == "common")
    assert genome(*PAID)["rarity"] == "legendary"           # (50, 50) is part of the Heart
    svc.buy_block(db, a.id, *common, now=T0, cfg=CFG)
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    assert not rooms.room_view(db, *common, a.id, CFG)["music_unlocked"]
    with pytest.raises(svc.Forbidden, match="only available in legendary rooms"):
        rooms.update_room(db, a.id, *common, style="gallery", plaque_title="", plaque_text="", links=[],
                          mural=None, modules={}, music=SONG, cfg=CFG)
    rooms.update_room(db, a.id, *common, style="gallery", plaque_title="ok", plaque_text="", links=[],
                      mural=None, modules={}, music=None, cfg=CFG)          # other decor still saves
    assert rooms.room_view(db, *PAID, a.id, CFG)["music_unlocked"]
    set_song(db, a.id)
    assert rooms.room_view(db, *PAID, a.id, CFG)["decor"]["music"] == SONG
    open_cfg = replace(CFG, music_all_rooms=1)                              # dev switch
    assert rooms.room_view(db, *common, a.id, open_cfg)["music_unlocked"]


def test_music_saved_and_fossilized(db):
    a, b = mk(db, "alice"), mk(db, "bob")
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    set_song(db, a.id)
    assert rooms.room_view(db, *PAID, a.id, CFG)["decor"]["music"] == SONG
    svc.buy_block(db, b.id, *PAID, now=LATER, cfg=CFG)
    v = rooms.room_view(db, *PAID, b.id, CFG)
    assert v["decor"]["music"] is None          # new owner starts with the genome song
    assert v["strata"][0]["music"] == SONG      # alice's song lives on in her fossil


def test_country_flags_reach_the_room_and_strata(db):
    a, b = mk(db, "alice"), mk(db, "bob")
    svc.set_country(db, a.id, a.id, "MA")
    svc.set_country(db, b.id, b.id, "FR")
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    assert rooms.room_view(db, *PAID, b.id, CFG)["owner_country"] == "MA"
    svc.buy_block(db, b.id, *PAID, now=LATER, cfg=CFG)
    v = rooms.room_view(db, *PAID, b.id, CFG)
    assert v["owner_country"] == "FR" and v["strata"][0]["country"] == "MA"
