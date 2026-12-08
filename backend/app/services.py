"""Game rules. The API and the simulation both go through this module only.

Every mutating function is one atomic unit: it commits on success and rolls back
on any error. Each takes an explicit `now` so tests/simulation can control time.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from .config import GameConfig, config as default_config
from .models import Block, GuestbookMessage, Notification, Page, Transaction, User, utcnow

HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
USERNAME_RE = re.compile(r"^[A-Za-z0-9_-]{2,32}$")


class GameError(Exception):
    status = 400

    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.message = message
        if status is not None:
            self.status = status


class NotFound(GameError):
    status = 404


class Conflict(GameError):
    status = 409


class Forbidden(GameError):
    status = 403


class InsufficientCredits(GameError):
    status = 402


# ---------------------------------------------------------------- pure rules

def rebuy_price(current_price: int, cfg: GameConfig = default_config) -> int:
    """ceil(current_price * 1.10) with exact integer arithmetic."""
    return -(-current_price * cfg.rebuy_multiplier_pct // 100)


@dataclass(frozen=True)
class Split:
    price: int
    seller_payout: int
    platform_fee: int


def rebuy_split(current_price: int, seller_acquired_free: bool, cfg: GameConfig = default_config) -> Split:
    new_price = rebuy_price(current_price, cfg)
    premium = new_price - current_price
    half = premium // 2
    payout = half if seller_acquired_free else current_price + half
    return Split(price=new_price, seller_payout=payout, platform_fee=new_price - payout)


def quote(block: Block, cfg: GameConfig = default_config) -> Split:
    """What buying this block right now would cost and how it would be split."""
    if block.owner_id is None:
        return Split(price=cfg.base_price, seller_payout=0, platform_fee=cfg.base_price)
    return rebuy_split(block.current_price, block.acquired_free, cfg)


def is_painted(pixels: list | None, cfg: GameConfig = default_config) -> bool:
    return bool(pixels) and any(p.lower() != cfg.neutral_color.lower() for p in pixels)


# ---------------------------------------------------------------- setup / lookup

def seed_blocks(db: Session, cfg: GameConfig = default_config) -> None:
    """Create every block row once (all unowned)."""
    if db.scalar(select(func.count(Block.id))):
        return
    now = utcnow()
    db.execute(
        Block.__table__.insert(),
        [
            dict(bx=x, by=y, owner_id=None, current_price=cfg.base_price, acquired_free=False,
                 was_ever_free_claimed=False, protected_until=None, paint_deadline=None,
                 pixels=None, updated_at=now, version=0)
            for y in range(cfg.grid_size) for x in range(cfg.grid_size)
        ],
    )
    db.commit()


def get_block(db: Session, bx: int, by: int) -> Block:
    block = db.scalar(select(Block).where(Block.bx == bx, Block.by == by))
    if block is None:
        raise NotFound(f"block ({bx}, {by}) does not exist")
    return block


def get_user(db: Session, user_id: int) -> User:
    user = db.get(User, user_id)
    if user is None:
        raise NotFound(f"user {user_id} not found")
    return user


def lock_users(db: Session, *user_ids: int) -> None:
    """Make other requests that lock or update these users wait until we commit. Always locks in id order, so two
    requests can't deadlock. Does nothing on SQLite, which only has one writer at a time."""
    db.execute(select(User.id).where(User.id.in_(user_ids)).order_by(User.id)
               .with_for_update(key_share=True))   # key_share: inserting rows that reference the user stays possible


def get_user_by_name(db: Session, username: str) -> User:
    user = db.scalar(select(User).where(User.username == username))
    if user is None:
        raise NotFound(f"user '{username}' not found")
    return user


# ---------------------------------------------------------------- users

def create_user(db: Session, username: str, credits: int | None = None,
                cfg: GameConfig = default_config, now: datetime | None = None,
                password_hash: str | None = None) -> User:
    if not USERNAME_RE.match(username):
        raise GameError("username must be 2-32 chars: letters, digits, _ or -")
    if db.scalar(select(User.id).where(User.username == username)):
        raise Conflict(f"username '{username}' is taken")
    rank = (db.scalar(select(func.max(User.signup_rank))) or 0) + 1
    user = User(username=username, credits=cfg.starting_credits if credits is None else credits,
                signup_rank=rank, claimed_free_block=False, created_at=now or utcnow(),
                password_hash=password_hash)
    db.add(user)
    db.flush()
    db.add(Page(user_id=user.id, title=f"{username}'s page", bio="", links=[]))
    db.commit()
    return user


def topup(db: Session, user_id: int, amount: int) -> User:
    if amount <= 0:
        raise GameError("amount must be positive")
    get_user(db, user_id)
    db.execute(update(User).where(User.id == user_id).values(credits=User.credits + amount))
    db.commit()
    user = db.get(User, user_id)
    db.refresh(user)
    return user


def set_country(db: Session, actor_id: int, user_id: int, country: str | None) -> User:
    """Users pick (or clear) their own country; it is shown as a flag next to their name."""
    from .countries import COUNTRY_CODES
    if actor_id != user_id:
        raise Forbidden("you can only set your own country")
    user = get_user(db, user_id)
    code = (country or "").strip().upper() or None
    if code is not None and code not in COUNTRY_CODES:
        raise GameError("unknown country code")
    user.country = code
    db.commit()
    return user


def country_map(db: Session) -> dict[int, str | None]:
    return dict(db.execute(select(User.id, User.country)).all())


def free_claim_eligible(user: User, cfg: GameConfig = default_config) -> bool:
    return user.signup_rank <= cfg.free_block_accounts and not user.claimed_free_block


# ---------------------------------------------------------------- buying

def _notify(db: Session, user_id: int, text: str, block_id: int | None, now: datetime) -> None:
    db.add(Notification(user_id=user_id, text=text, block_id=block_id, read=False, created_at=now))


def buy_block(db: Session, buyer_id: int, bx: int, by: int, *, now: datetime | None = None,
              expected_version: int | None = None, cfg: GameConfig = default_config) -> Transaction:
    """Buy an unowned block or rebuy an owned one. Atomic, optimistic-locked."""
    now = now or utcnow()
    try:
        block = get_block(db, bx, by)
        buyer = get_user(db, buyer_id)
        if expected_version is not None and block.version != expected_version:
            raise Conflict("block changed, retry")

        seller_id = block.owner_id
        if seller_id is not None:
            if seller_id == buyer_id:
                raise GameError("you already own this block")
            if block.protected_until and block.protected_until > now:
                raise Forbidden(f"block is protected until {block.protected_until.isoformat()}Z")

        split = quote(block, cfg)
        if buyer.credits < split.price:
            raise InsufficientCredits(f"need {split.price} credits, you have {buyer.credits}")

        if seller_id is not None:
            # Keep the seller's painting and room as a fossil layer (same DB transaction).
            from .rooms import fossilize
            fossilize(db, block, split.price, now)

        res = db.execute(
            update(Block)
            .where(Block.id == block.id, Block.version == block.version)
            .values(owner_id=buyer_id, current_price=split.price, acquired_free=False,
                    protected_until=now + timedelta(seconds=cfg.protection_seconds),
                    paint_deadline=None, pixels=None, updated_at=now, version=Block.version + 1)
            .execution_options(synchronize_session=False)
        )
        if res.rowcount != 1:
            raise Conflict("block changed, retry")

        if seller_id is not None:
            lock_users(db, buyer_id, seller_id)   # two users may be buying from each other right now

        # Debit with a guard so credits can never go negative, even under races.
        res = db.execute(
            update(User).where(User.id == buyer_id, User.credits >= split.price)
            .values(credits=User.credits - split.price).execution_options(synchronize_session=False)
        )
        if res.rowcount != 1:
            raise InsufficientCredits("insufficient credits")

        if seller_id is not None and split.seller_payout:
            db.execute(update(User).where(User.id == seller_id)
                       .values(credits=User.credits + split.seller_payout)
                       .execution_options(synchronize_session=False))

        tx = Transaction(block_id=block.id, buyer_id=buyer_id, seller_id=seller_id, price=split.price,
                         seller_payout=split.seller_payout if seller_id is not None else 0,
                         platform_fee=split.platform_fee, was_free_claim=False, created_at=now)
        db.add(tx)
        if seller_id is not None:
            buyback = rebuy_price(split.price, cfg)
            _notify(db, seller_id,
                    f"Your block ({bx}, {by}) was bought. You earned {split.seller_payout} credits. "
                    f"Buy it back for {buyback} credits.", block.id, now)
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.expire_all()
    return tx


def claim_free(db: Session, user_id: int, bx: int, by: int, *, now: datetime | None = None,
               cfg: GameConfig = default_config) -> Transaction:
    now = now or utcnow()
    try:
        block = get_block(db, bx, by)
        user = get_user(db, user_id)
        if user.signup_rank > cfg.free_block_accounts:
            raise Forbidden(f"free blocks are only for the first {cfg.free_block_accounts} accounts")
        if user.claimed_free_block:
            raise Forbidden("you already claimed your free block")
        if not cfg.in_free_zone(bx, by):
            raise Forbidden("this block is outside the free zone")
        if block.owner_id is not None:
            raise Conflict("block is already owned")
        if block.was_ever_free_claimed:
            raise Forbidden("this block was already claimed for free once; it is paid-only now")

        res = db.execute(
            update(Block)
            .where(Block.id == block.id, Block.version == block.version, Block.owner_id.is_(None),
                   Block.was_ever_free_claimed.is_(False))
            .values(owner_id=user_id, current_price=cfg.base_price, acquired_free=True,
                    was_ever_free_claimed=True,
                    protected_until=now + timedelta(seconds=cfg.protection_seconds),
                    paint_deadline=now + timedelta(seconds=cfg.free_paint_deadline_seconds),
                    pixels=None, updated_at=now, version=Block.version + 1)
            .execution_options(synchronize_session=False)
        )
        if res.rowcount != 1:
            raise Conflict("block changed, retry")
        res = db.execute(update(User).where(User.id == user_id, User.claimed_free_block.is_(False))
                         .values(claimed_free_block=True).execution_options(synchronize_session=False))
        if res.rowcount != 1:
            raise Forbidden("you already claimed your free block")

        tx = Transaction(block_id=block.id, buyer_id=user_id, seller_id=None, price=0, seller_payout=0,
                         platform_fee=0, was_free_claim=True, created_at=now)
        db.add(tx)
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.expire_all()
    return tx


# ---------------------------------------------------------------- painting

def set_pixels(db: Session, user_id: int, bx: int, by: int, pixels: list[str], *,
               now: datetime | None = None, cfg: GameConfig = default_config) -> Block:
    now = now or utcnow()
    if len(pixels) != cfg.pixels_per_block or not all(isinstance(p, str) and HEX_RE.match(p) for p in pixels):
        raise GameError(f"pixels must be {cfg.pixels_per_block} colors like '#a1b2c3'")
    pixels = [p.lower() for p in pixels]
    try:
        block = get_block(db, bx, by)
        if block.owner_id != user_id:
            raise Forbidden("only the owner can paint this block")
        values = dict(pixels=pixels, updated_at=now, version=Block.version + 1)
        if is_painted(pixels, cfg):
            values["paint_deadline"] = None  # painted → free block is kept
        res = db.execute(update(Block)
                         .where(Block.id == block.id, Block.version == block.version, Block.owner_id == user_id)
                         .values(**values).execution_options(synchronize_session=False))
        if res.rowcount != 1:
            raise Conflict("block changed, retry")
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.expire_all()
    return get_block(db, bx, by)


def revert_unpainted_free_blocks(db: Session, *, now: datetime | None = None,
                                 cfg: GameConfig = default_config) -> int:
    """Return expired, still-unpainted free blocks to unowned. Returns how many reverted."""
    now = now or utcnow()
    expired = db.scalars(select(Block).where(Block.acquired_free.is_(True), Block.owner_id.is_not(None),
                                             Block.paint_deadline.is_not(None),
                                             Block.paint_deadline <= now)).all()
    count = 0
    for block in expired:
        try:
            res = db.execute(update(Block)
                             .where(Block.id == block.id, Block.version == block.version)
                             .values(owner_id=None, current_price=cfg.base_price, acquired_free=False,
                                     protected_until=None, paint_deadline=None, pixels=None,
                                     updated_at=now, version=Block.version + 1)
                             .execution_options(synchronize_session=False))
            if res.rowcount == 1:
                _notify(db, block.owner_id,
                        f"Your free block ({block.bx}, {block.by}) was not painted in time and returned "
                        f"to the canvas.", block.id, now)
                count += 1
            db.commit()
        except Exception:
            db.rollback()
            raise
    db.expire_all()
    return count


# ---------------------------------------------------------------- pages & guestbook

def get_page(db: Session, username: str) -> tuple[User, Page]:
    user = get_user_by_name(db, username)
    page = db.get(Page, user.id)
    if page is None:
        page = Page(user_id=user.id, title=f"{username}'s page", bio="", links=[])
        db.add(page)
        db.commit()
    return user, page


def update_page(db: Session, actor_id: int, username: str, title: str, bio: str, links: list[dict]) -> Page:
    user, page = get_page(db, username)
    if user.id != actor_id:
        raise Forbidden("you can only edit your own page")
    clean = []
    for link in links[:20]:
        label, url = str(link.get("label", ""))[:100], str(link.get("url", ""))[:500]
        if not url.startswith(("http://", "https://")):
            raise GameError(f"link url must start with http:// or https:// ({url!r})")
        clean.append({"label": label or url, "url": url})
    page.title, page.bio, page.links = title[:200], bio[:5000], clean
    db.commit()
    return page


def post_guestbook(db: Session, author_id: int, username: str, text: str,
                   now: datetime | None = None) -> GuestbookMessage:
    owner = get_user_by_name(db, username)
    get_user(db, author_id)
    text = text.strip()
    if not text:
        raise GameError("message is empty")
    msg = GuestbookMessage(page_owner_id=owner.id, author_id=author_id, text=text[:1000],
                           created_at=now or utcnow())
    db.add(msg)
    db.commit()
    return msg


# ---------------------------------------------------------------- stats

def stats(db: Session) -> dict:
    owned = db.scalar(select(func.count(Block.id)).where(Block.owner_id.is_not(None))) or 0
    total = db.scalar(select(func.count(Block.id))) or 0
    volume = db.scalar(select(func.coalesce(func.sum(Transaction.price), 0))) or 0
    revenue = db.scalar(select(func.coalesce(func.sum(Transaction.platform_fee), 0))) or 0
    payouts = db.scalar(select(func.coalesce(func.sum(Transaction.seller_payout), 0))) or 0
    n_tx = db.scalar(select(func.count(Transaction.id))) or 0
    n_rebuys = db.scalar(select(func.count(Transaction.id)).where(Transaction.seller_id.is_not(None))) or 0
    n_free = db.scalar(select(func.count(Transaction.id)).where(Transaction.was_free_claim.is_(True))) or 0

    priciest = db.scalars(select(Block).where(Block.owner_id.is_not(None))
                          .order_by(Block.current_price.desc()).limit(1)).first()
    most_rebought = db.execute(
        select(Transaction.block_id, func.count(Transaction.id).label("n"))
        .where(Transaction.seller_id.is_not(None)).group_by(Transaction.block_id)
        .order_by(func.count(Transaction.id).desc()).limit(1)).first()

    def block_info(b: Block | None) -> dict | None:
        if b is None:
            return None
        owner = db.get(User, b.owner_id) if b.owner_id else None
        return {"bx": b.bx, "by": b.by, "price": b.current_price, "owner": owner.username if owner else None}

    mr = None
    if most_rebought:
        info = block_info(db.get(Block, most_rebought.block_id))
        mr = {**info, "rebuys": most_rebought.n}
    return {
        "blocks_total": total, "blocks_owned": owned, "transactions": n_tx, "rebuys": n_rebuys,
        "free_claims": n_free, "total_volume": volume, "platform_revenue": revenue,
        "seller_payouts": payouts, "users": db.scalar(select(func.count(User.id))) or 0,
        "most_expensive_block": block_info(priciest), "most_rebought_block": mr,
    }
