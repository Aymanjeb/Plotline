from datetime import datetime, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from app import services as svc
from app.config import GameConfig
from app.db import init_db, make_engine
from app.models import Block, Notification, Transaction, User

T0 = datetime(2026, 1, 1, 12, 0, 0)
CFG = GameConfig(protection_seconds=120, free_paint_deadline_seconds=3600, free_block_accounts=3)
WHITE = [CFG.neutral_color] * CFG.pixels_per_block
RED = ["#ff0000"] + [CFG.neutral_color] * (CFG.pixels_per_block - 1)
FREE = (5, 90)   # inside the bottom-20-rows free zone
PAID = (50, 50)  # center, outside free zone


@pytest.fixture
def Session(tmp_path):
    engine = make_engine(f"sqlite:///{tmp_path / 'test.db'}")
    init_db(engine)
    S = sessionmaker(bind=engine, expire_on_commit=False)
    with S() as db:
        svc.seed_blocks(db, CFG)
    return S


@pytest.fixture
def db(Session):
    with Session() as s:
        yield s


def mk(db, name, credits=10_000):
    return svc.create_user(db, name, credits=credits, cfg=CFG)


def credits(db, uid):
    db.expire_all()
    return db.get(User, uid).credits


# ---------------------------------------------------------------- pricing

@pytest.mark.parametrize("price,expected", [(100, 110), (110, 121), (121, 134), (101, 112), (1, 2), (1000, 1100)])
def test_rebuy_price_rounds_up(price, expected):
    assert svc.rebuy_price(price, CFG) == expected


def test_payout_split_paid_seller():
    s = svc.rebuy_split(121, seller_acquired_free=False, cfg=CFG)  # new 134, premium 13
    assert (s.price, s.seller_payout, s.platform_fee) == (134, 121 + 6, 134 - 127)


def test_payout_split_free_seller():
    s = svc.rebuy_split(100, seller_acquired_free=True, cfg=CFG)  # new 110, premium 10
    assert (s.price, s.seller_payout, s.platform_fee) == (110, 5, 105)


def test_buy_unowned_all_to_platform(db):
    a = mk(db, "alice", 500)
    tx = svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    assert (tx.price, tx.seller_payout, tx.platform_fee, tx.seller_id) == (100, 0, 100, None)
    assert credits(db, a.id) == 400
    b = svc.get_block(db, *PAID)
    assert b.owner_id == a.id and b.current_price == 100 and not b.acquired_free


def test_rebuy_pays_seller_and_notifies(db):
    a, b = mk(db, "alice", 100), mk(db, "bob", 1000)
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    svc.set_pixels(db, a.id, *PAID, RED, now=T0, cfg=CFG)
    tx = svc.buy_block(db, b.id, *PAID, now=T0 + timedelta(seconds=121), cfg=CFG)
    assert (tx.price, tx.seller_payout, tx.platform_fee) == (110, 105, 5)
    assert credits(db, a.id) == 105 and credits(db, b.id) == 890
    blk = svc.get_block(db, *PAID)
    assert blk.owner_id == b.id and blk.current_price == 110 and blk.pixels is None  # reset to neutral
    note = db.scalars(select(Notification).where(Notification.user_id == a.id)).one()
    assert "earned 105 credits" in note.text and "Buy it back for 121 credits" in note.text


# ---------------------------------------------------------------- protection

def test_protection_window(db):
    a, b = mk(db, "alice"), mk(db, "bob")
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    with pytest.raises(svc.Forbidden):
        svc.buy_block(db, b.id, *PAID, now=T0 + timedelta(seconds=119), cfg=CFG)
    svc.buy_block(db, b.id, *PAID, now=T0 + timedelta(seconds=120), cfg=CFG)  # boundary: allowed
    # new owner is protected again
    with pytest.raises(svc.Forbidden):
        svc.buy_block(db, a.id, *PAID, now=T0 + timedelta(seconds=200), cfg=CFG)


def test_cannot_rebuy_own_block(db):
    a = mk(db, "alice")
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    with pytest.raises(svc.GameError):
        svc.buy_block(db, a.id, *PAID, now=T0 + timedelta(days=5), cfg=CFG)


# ---------------------------------------------------------------- free blocks

def test_free_claim_eligibility_by_signup_rank(db):
    users = [mk(db, f"u{i}") for i in range(4)]  # only first 3 eligible
    assert [svc.free_claim_eligible(u, CFG) for u in users] == [True, True, True, False]
    with pytest.raises(svc.Forbidden, match="first 3"):
        svc.claim_free(db, users[3].id, *FREE, now=T0, cfg=CFG)


def test_free_claim_must_be_in_free_zone(db):
    a = mk(db, "alice")
    with pytest.raises(svc.Forbidden, match="free zone"):
        svc.claim_free(db, a.id, *PAID, now=T0, cfg=CFG)
    assert CFG.in_free_zone(0, 80) and CFG.in_free_zone(99, 99) and not CFG.in_free_zone(0, 79)


def test_free_claim_sets_fields(db):
    a = mk(db, "alice", 0)
    tx = svc.claim_free(db, a.id, *FREE, now=T0, cfg=CFG)
    assert tx.was_free_claim and tx.price == 0
    b = svc.get_block(db, *FREE)
    assert b.owner_id == a.id and b.current_price == 100 and b.acquired_free and b.was_ever_free_claimed
    assert b.paint_deadline == T0 + timedelta(seconds=3600)
    assert credits(db, a.id) == 0


def test_user_cannot_claim_two_free_blocks(db):
    a = mk(db, "alice")
    svc.claim_free(db, a.id, 1, 90, now=T0, cfg=CFG)
    with pytest.raises(svc.Forbidden, match="already claimed"):
        svc.claim_free(db, a.id, 2, 90, now=T0, cfg=CFG)


def test_block_cannot_be_free_claimed_twice_even_after_revert(db):
    a, b = mk(db, "alice"), mk(db, "bob")
    svc.claim_free(db, a.id, *FREE, now=T0, cfg=CFG)
    assert svc.revert_unpainted_free_blocks(db, now=T0 + timedelta(seconds=3601), cfg=CFG) == 1
    blk = svc.get_block(db, *FREE)
    assert blk.owner_id is None and blk.was_ever_free_claimed
    with pytest.raises(svc.Forbidden, match="paid-only"):
        svc.claim_free(db, b.id, *FREE, now=T0 + timedelta(hours=2), cfg=CFG)
    # it can still be bought normally
    svc.buy_block(db, b.id, *FREE, now=T0 + timedelta(hours=2), cfg=CFG)
    # and alice still cannot claim another free block
    with pytest.raises(svc.Forbidden):
        svc.claim_free(db, a.id, 3, 90, now=T0 + timedelta(hours=2), cfg=CFG)


def test_free_block_reversion_only_when_unpainted_and_expired(db):
    a, b, c = mk(db, "alice"), mk(db, "bob"), mk(db, "carol")
    svc.claim_free(db, a.id, 1, 90, now=T0, cfg=CFG)
    svc.claim_free(db, b.id, 2, 90, now=T0, cfg=CFG)
    svc.claim_free(db, c.id, 3, 90, now=T0, cfg=CFG)
    svc.set_pixels(db, b.id, 2, 90, RED, now=T0 + timedelta(minutes=5), cfg=CFG)     # painted → kept
    svc.set_pixels(db, c.id, 3, 90, WHITE, now=T0 + timedelta(minutes=5), cfg=CFG)   # unchanged → not painted
    assert svc.revert_unpainted_free_blocks(db, now=T0 + timedelta(seconds=3599), cfg=CFG) == 0
    assert svc.revert_unpainted_free_blocks(db, now=T0 + timedelta(seconds=3600), cfg=CFG) == 2
    assert svc.get_block(db, 1, 90).owner_id is None
    assert svc.get_block(db, 2, 90).owner_id == b.id
    assert svc.get_block(db, 3, 90).owner_id is None
    assert svc.get_block(db, 1, 90).current_price == 100


def test_rebuy_of_free_block_seller_gets_half_premium_only(db):
    a, b = mk(db, "alice", 0), mk(db, "bob", 1000)
    svc.claim_free(db, a.id, *FREE, now=T0, cfg=CFG)
    svc.set_pixels(db, a.id, *FREE, RED, now=T0, cfg=CFG)
    tx = svc.buy_block(db, b.id, *FREE, now=T0 + timedelta(seconds=121), cfg=CFG)
    assert (tx.price, tx.seller_payout, tx.platform_fee) == (110, 5, 105)
    assert credits(db, a.id) == 5
    blk = svc.get_block(db, *FREE)
    assert not blk.acquired_free and blk.was_ever_free_claimed and blk.paint_deadline is None


# ---------------------------------------------------------------- concurrency & balances

def test_concurrent_buys_one_wins_one_conflicts(Session):
    with Session() as setup:
        a, b = mk(setup, "alice"), mk(setup, "bob")
    s1, s2 = Session(), Session()
    try:
        # Both sessions read the block at the same version...
        stale = s2.scalar(select(Block).where(Block.bx == PAID[0], Block.by == PAID[1]))
        assert stale.version == 0
        # ...s1 commits a purchase first...
        svc.buy_block(s1, a.id, *PAID, now=T0, cfg=CFG)
        # ...s2 still holds the stale row in its identity map, so its versioned UPDATE matches 0 rows.
        with pytest.raises(svc.Conflict, match="block changed, retry"):
            svc.buy_block(s2, b.id, *PAID, now=T0, cfg=CFG)
    finally:
        s1.close(), s2.close()
    with Session() as db:
        assert svc.get_block(db, *PAID).owner_id == a.id
        assert credits(db, b.id) == 10_000  # loser was not charged
        assert db.scalar(select(Transaction.id).where(Transaction.buyer_id == b.id)) is None


def test_expected_version_mismatch_conflicts(db):
    a, b = mk(db, "alice"), mk(db, "bob")
    v = svc.get_block(db, *PAID).version
    svc.buy_block(db, a.id, *PAID, now=T0, expected_version=v, cfg=CFG)
    with pytest.raises(svc.Conflict):
        svc.buy_block(db, b.id, *PAID, now=T0 + timedelta(days=1), expected_version=v, cfg=CFG)


def test_no_negative_balances(db):
    a = mk(db, "alice", 99)
    with pytest.raises(svc.InsufficientCredits):
        svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    assert credits(db, a.id) == 99
    assert svc.get_block(db, *PAID).owner_id is None  # rolled back, block untouched
    svc.topup(db, a.id, 1)
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    assert credits(db, a.id) == 0
    with pytest.raises(svc.InsufficientCredits):
        svc.buy_block(db, a.id, 0, 0, now=T0, cfg=CFG)
    assert all(u.credits >= 0 for u in db.scalars(select(User)))


def test_only_owner_can_paint(db):
    a, b = mk(db, "alice"), mk(db, "bob")
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    with pytest.raises(svc.Forbidden):
        svc.set_pixels(db, b.id, *PAID, RED, now=T0, cfg=CFG)
    with pytest.raises(svc.GameError):
        svc.set_pixels(db, a.id, *PAID, ["red"] * 100, now=T0, cfg=CFG)


def test_stats_revenue(db):
    a, b = mk(db, "alice"), mk(db, "bob")
    svc.buy_block(db, a.id, *PAID, now=T0, cfg=CFG)
    svc.buy_block(db, b.id, *PAID, now=T0 + timedelta(seconds=120), cfg=CFG)
    s = svc.stats(db)
    assert s["total_volume"] == 210 and s["platform_revenue"] == 105 and s["rebuys"] == 1
    assert s["most_rebought_block"]["rebuys"] == 1 and s["most_expensive_block"]["price"] == 110


def test_users_set_their_own_country(db):
    a, b = mk(db, "alice"), mk(db, "bob")
    assert svc.set_country(db, a.id, a.id, "fr").country == "FR"       # normalised
    with pytest.raises(svc.Forbidden):
        svc.set_country(db, b.id, a.id, "DE")                          # not someone else's
    with pytest.raises(svc.GameError):
        svc.set_country(db, a.id, a.id, "XX")                          # not a real code
    assert svc.set_country(db, a.id, a.id, None).country is None        # cleared
