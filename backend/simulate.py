"""Bot simulation against the real service layer.

    python simulate.py --bots 200 --rounds 300 --out sim_output

Each round advances simulated time by --round-minutes. Every bot acts at most once per round.
Nothing here re-implements game rules: all actions go through app.services.
"""
from __future__ import annotations

import argparse
import json
import math
import random
import statistics
import time
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import services as svc
from app.config import GameConfig
from app.countries import COUNTRY_CODES
from app.db import init_db, make_engine
from app.models import Block, Transaction, User
from app.render import render_canvas, render_price_heatmap

FLAG_COLORS = ["#c1272d", "#ffffff", "#006233"]  # three horizontal bands


@dataclass
class Bot:
    id: int
    name: str
    activity: float           # chance to do anything this round
    aggression: float         # preference for rebuys over unowned blocks
    buyback_prob: float       # chance to try buying back a lost block
    flag_member: bool         # paints the shared flag pattern when inside the flag zone
    color: str
    lost: set = field(default_factory=set)  # (bx, by) blocks taken from this bot


def parse() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--bots", type=int, default=200)
    p.add_argument("--rounds", type=int, default=300)
    p.add_argument("--round-minutes", type=int, default=60, help="simulated time per round")
    p.add_argument("--round-delay", type=float, default=0.0,
                   help="real seconds to pause after each round, so you can watch it live in the web app")
    p.add_argument("--status-file", default="", help="write live progress JSON here (read by the web app's banner)")
    p.add_argument("--start-now", action="store_true",
                   help="start simulated time at the current time instead of 2026-01-01 (nicer when watching live)")
    p.add_argument("--min-credits", type=int, default=500)
    p.add_argument("--max-credits", type=int, default=20_000)
    p.add_argument("--activity", type=float, default=0.35, help="mean chance a bot acts per round")
    p.add_argument("--buyback-prob", type=float, default=0.4, help="mean chance to buy back a lost block")
    p.add_argument("--free-claim-prob", type=float, default=0.3, help="chance an eligible bot claims a free block")
    p.add_argument("--free-paint-prob", type=float, default=0.7, help="chance a bot ever paints its free block")
    p.add_argument("--flag-share", type=float, default=0.2, help="share of bots coordinating on the flag")
    p.add_argument("--protection-hours", type=float, default=24)
    p.add_argument("--free-deadline-hours", type=float, default=48)
    p.add_argument("--free-accounts", type=int, default=500)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--db", default="", help="sqlite file to keep (default: in-memory)")
    p.add_argument("--out", default="sim_output")
    return p.parse_args()


def make_session(db_path: str):
    if db_path:
        engine = make_engine(f"sqlite:///{db_path}")
    else:
        engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    init_db(engine)
    return sessionmaker(bind=engine, expire_on_commit=False)


def main() -> None:
    a = parse()
    rng = random.Random(a.seed)
    cfg = GameConfig(protection_seconds=int(a.protection_hours * 3600),
                     free_paint_deadline_seconds=int(a.free_deadline_hours * 3600),
                     free_block_accounts=a.free_accounts)
    g = cfg.grid_size
    center = (g - 1) / 2
    # Flag zone: a 30x15 rectangle above the center (outside the free zone).
    flag = dict(x0=35, x1=64, y0=20, y1=34)

    def in_flag(bx, by):
        return flag["x0"] <= bx <= flag["x1"] and flag["y0"] <= by <= flag["y1"]

    def flag_pixels(by):
        band = (by - flag["y0"]) * 3 // (flag["y1"] - flag["y0"] + 1)
        return [FLAG_COLORS[band]] * cfg.pixels_per_block

    def random_pixels(base):
        # A base color with some noise so blocks are visibly "painted".
        return [base if rng.random() < 0.7 else "#%06x" % rng.randrange(0x1000000) for _ in range(cfg.pixels_per_block)]

    Session = make_session(a.db)
    db = Session()
    svc.seed_blocks(db, cfg)
    t0 = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0) if a.start_now else datetime(2026, 1, 1)
    now = t0
    countries = sorted(COUNTRY_CODES)

    bots: list[Bot] = []
    start_credits: dict[int, int] = {}
    for i in range(a.bots):
        c = rng.randint(a.min_credits, a.max_credits)
        u = svc.create_user(db, f"bot{i:04d}", credits=c, cfg=cfg, now=now)
        if rng.random() < 0.85:   # most bots pick a country, so flags show up on the map
            svc.set_country(db, u.id, u.id, rng.choice(countries))
        start_credits[u.id] = c
        bots.append(Bot(id=u.id, name=u.username,
                        activity=min(1.0, max(0.02, rng.gauss(a.activity, a.activity / 3))),
                        aggression=rng.random(),
                        buyback_prob=min(1.0, max(0.0, rng.gauss(a.buyback_prob, 0.2))),
                        flag_member=rng.random() < a.flag_share,
                        color="#%06x" % rng.randrange(0x1000000)))
    by_id = {b.id: b for b in bots}
    will_paint_free = {b.id: rng.random() < a.free_paint_prob for b in bots}

    # Centrality weight: 1 at the edge → ~6 at the center.
    def centrality(bx, by):
        d = math.hypot(bx - center, by - center) / math.hypot(center, center)
        return 1 + 5 * (1 - d) ** 2

    def paint(bot: Bot, bx: int, by: int):
        px = flag_pixels(by) if (bot.flag_member and in_flag(bx, by)) else random_pixels(bot.color)
        svc.set_pixels(db, bot.id, bx, by, px, now=now, cfg=cfg)

    errors = Counter()
    actions = Counter()
    started = time.time()

    for rnd in range(a.rounds):
        # Snapshot of the board for decision-making (decisions only; rules are enforced by services).
        rows = db.execute(select(Block.bx, Block.by, Block.owner_id, Block.current_price, Block.protected_until,
                                 Block.acquired_free, Block.was_ever_free_claimed, Block.paint_deadline)).all()
        owned_by: dict[int, list] = defaultdict(list)
        rebuyable, unowned, free_ok, pending_free = [], [], [], []
        for r in rows:
            if r.owner_id is None:
                unowned.append(r)
                if cfg.in_free_zone(r.bx, r.by) and not r.was_ever_free_claimed:
                    free_ok.append(r)
            else:
                owned_by[r.owner_id].append(r)
                if not r.protected_until or r.protected_until <= now:
                    rebuyable.append(r)
                if r.acquired_free and r.paint_deadline:
                    pending_free.append(r)
        owner_at = {(r.bx, r.by): r.owner_id for r in rows}
        balances = dict(db.execute(select(User.id, User.credits)).all())
        eligible = {u.id for u in db.scalars(select(User)) if svc.free_claim_eligible(u, cfg)}

        # Late painters: bots that decided to paint their free block do it eventually.
        for r in pending_free:
            bot = by_id[r.owner_id]
            if will_paint_free[bot.id] and rng.random() < 0.15:
                paint(bot, r.bx, r.by)
                actions["paint_free_late"] += 1

        order = bots[:]
        rng.shuffle(order)
        for bot in order:
            if rng.random() > bot.activity:
                continue
            credits_left = balances.get(bot.id, 0)
            try:
                # 1) Buy back a lost block
                if bot.lost and rng.random() < bot.buyback_prob:
                    target = rng.choice(sorted(bot.lost))
                    blk = svc.get_block(db, *target)
                    q = svc.quote(blk, cfg)
                    if blk.owner_id not in (None, bot.id) and q.price <= credits_left * 0.5:
                        prev = blk.owner_id
                        svc.buy_block(db, bot.id, *target, now=now, cfg=cfg)
                        bot.lost.discard(target)
                        by_id[prev].lost.add(target)
                        paint(bot, *target)
                        actions["buyback"] += 1
                        continue
                    if rng.random() < 0.3:
                        bot.lost.discard(target)  # gives up on it
                # 2) Claim a free block
                if bot.id in eligible and free_ok and rng.random() < a.free_claim_prob:
                    r = rng.choice(free_ok)
                    svc.claim_free(db, bot.id, r.bx, r.by, now=now, cfg=cfg)
                    free_ok.remove(r)
                    eligible.discard(bot.id)
                    if will_paint_free[bot.id] and rng.random() < 0.5:
                        paint(bot, r.bx, r.by)
                    actions["claim_free"] += 1
                    continue
                # 3) Rebuy (aggressive bots) or buy unowned
                mine = {(r.bx, r.by) for r in owned_by.get(bot.id, [])}
                if rebuyable and rng.random() < bot.aggression:
                    cands = [r for r in rng.sample(rebuyable, min(60, len(rebuyable))) if r.owner_id != bot.id]
                    if cands:
                        def w(r):
                            near = any((r.bx + dx, r.by + dy) in mine for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)))
                            fl = 3 if (bot.flag_member and in_flag(r.bx, r.by)) else 1
                            return centrality(r.bx, r.by) * (4 if near else 1) * fl / math.sqrt(r.current_price / 100)
                        r = rng.choices(cands, weights=[w(c) for c in cands])[0]
                        price = svc.rebuy_price(r.current_price, cfg)
                        if price <= credits_left * 0.4:
                            prev = r.owner_id
                            svc.buy_block(db, bot.id, r.bx, r.by, now=now, cfg=cfg)
                            by_id[prev].lost.add((r.bx, r.by))
                            paint(bot, r.bx, r.by)
                            actions["rebuy"] += 1
                            continue
                if unowned and credits_left >= cfg.base_price:
                    cands = rng.sample(unowned, min(60, len(unowned)))
                    def w2(r):
                        near = any((r.bx + dx, r.by + dy) in mine for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)))
                        fl = 3 if (bot.flag_member and in_flag(r.bx, r.by)) else 1
                        return centrality(r.bx, r.by) * (4 if near else 1) * fl
                    r = rng.choices(cands, weights=[w2(c) for c in cands])[0]
                    if owner_at.get((r.bx, r.by)) is None:
                        svc.buy_block(db, bot.id, r.bx, r.by, now=now, cfg=cfg)
                        unowned.remove(r)
                        owner_at[(r.bx, r.by)] = bot.id
                        paint(bot, r.bx, r.by)
                        actions["buy_unowned"] += 1
                        continue
                actions["nothing"] += 1
            except svc.GameError as e:
                errors[type(e).__name__] += 1
            finally:
                balances[bot.id] = db.get(User, bot.id).credits

        actions["reverted_free"] += svc.revert_unpainted_free_blocks(db, now=now, cfg=cfg)
        now += timedelta(minutes=a.round_minutes)
        live = a.round_delay > 0
        if live or (rnd + 1) % max(1, a.rounds // 10) == 0 or rnd + 1 == a.rounds:
            owned, revenue = db.execute(select(
                select(func.count(Block.id)).where(Block.owner_id.is_not(None)).scalar_subquery(),
                select(func.coalesce(func.sum(Transaction.platform_fee), 0)).scalar_subquery())).one()
            trades = actions["buy_unowned"] + actions["rebuy"] + actions["buyback"] + actions["claim_free"]
            line = (f"  round {rnd + 1:>4}/{a.rounds}  ·  owned {owned:>5}  ·  trades {trades:>6}  ·  rebuys "
                    f"{actions['rebuy'] + actions['buyback']:>5}  ·  revenue €{revenue / 100:>9,.2f}  ·  "
                    f"{time.time() - started:5.1f}s")
            print(("\r" + line) if live else line, end="" if live else "\n", flush=True)
            write_status(a, running=True, round=rnd + 1, owned=owned, trades=trades,
                         rebuys=actions["rebuy"] + actions["buyback"], revenue=revenue)
        if a.round_delay > 0:
            time.sleep(a.round_delay)
    if a.round_delay > 0:
        print()

    write_status(a, running=False, round=a.rounds, owned=owned, trades=trades,
                 rebuys=actions["rebuy"] + actions["buyback"], revenue=revenue)
    report(db, cfg, a, bots, start_credits, actions, errors, now - t0)


def write_status(a: argparse.Namespace, **fields) -> None:
    """Progress for the web app's simulation banner (atomic replace, so readers never see half a file)."""
    if not a.status_file:
        return
    path = Path(a.status_file)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps({**fields, "rounds": a.rounds, "bots": a.bots,
                               "updated": datetime.now(timezone.utc).isoformat()}))
    tmp.replace(path)


def report(db, cfg, a, bots, start_credits, actions, errors, sim_time):
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    s = svc.stats(db)
    txs = db.scalars(select(Transaction).order_by(Transaction.id)).all()
    blocks = db.scalars(select(Block)).all()

    # Replay transactions per block to derive buy-back and free-owner metrics.
    by_block: dict[int, list[Transaction]] = defaultdict(list)
    for t in txs:
        by_block[t.block_id].append(t)
    outbid = buybacks = 0
    free_owner_earnings = 0
    for seq in by_block.values():
        prev_owners: set[int] = set()
        prev_free = False
        for t in seq:
            if t.seller_id is not None:
                outbid += 1
                if t.buyer_id in prev_owners:
                    buybacks += 1
                if prev_free:
                    free_owner_earnings += t.seller_payout
            prev_owners.add(t.buyer_id)
            prev_free = t.was_free_claim
    # A reversion between a free claim and a later purchase means that purchase had no seller → not counted.

    prices = sorted(b.current_price for b in blocks if b.owner_id is not None)
    rebuys_per_block = Counter(t.block_id for t in txs if t.seller_id is not None)
    coords = {b.id: (b.bx, b.by) for b in blocks}
    top_rebought = [{"bx": coords[bid][0], "by": coords[bid][1], "rebuys": n,
                     "price": next(b.current_price for b in blocks if b.id == bid)}
                    for bid, n in rebuys_per_block.most_common(10)]

    def pct(p):
        return prices[min(len(prices) - 1, int(p / 100 * len(prices)))] if prices else None

    # Prices only take discrete levels (100, 110, 121, 134, ...), so count each level.
    buckets = Counter(prices)

    users = db.scalars(select(User)).all()
    deltas = [u.credits - start_credits[u.id] for u in users]
    result = {
        "params": vars(a),
        "simulated_time_hours": sim_time.total_seconds() / 3600,
        "actions": dict(actions), "rejected_actions": dict(errors),
        "total_volume": s["total_volume"], "platform_revenue": s["platform_revenue"],
        "seller_payouts": s["seller_payouts"],
        "transactions": s["transactions"], "rebuys": s["rebuys"], "free_claims": s["free_claims"],
        "blocks_owned": s["blocks_owned"], "blocks_total": s["blocks_total"],
        "price_distribution": {
            "min": prices[0] if prices else None, "p50": pct(50), "p90": pct(90), "p99": pct(99),
            "max": prices[-1] if prices else None,
            "mean": round(statistics.mean(prices), 1) if prices else None,
            "by_level": {str(k): v for k, v in sorted(buckets.items())},
        },
        "most_rebought_blocks": top_rebought,
        "outbid_events": outbid, "buybacks_after_outbid": buybacks,
        "buyback_rate_pct": round(100 * buybacks / outbid, 2) if outbid else 0.0,
        "credits_earned_by_free_block_owners": free_owner_earnings,
        "credits_still_held_by_bots": sum(u.credits for u in users),
        "credits_spent_net_by_bots": -sum(deltas),
    }

    render_canvas(db, cfg).save(out / "canvas.png")
    render_price_heatmap(db, cfg).save(out / "price_heatmap.png")
    (out / "report.json").write_text(json.dumps(result, indent=2, default=str))

    pd = result["price_distribution"]
    print("\n=== Simulation report ===")
    print(f"bots={a.bots} rounds={a.rounds} simulated={result['simulated_time_hours']:.0f}h")
    print(f"actions:            {dict(actions)}")
    print(f"rejected actions:   {dict(errors)}")
    print(f"blocks owned:       {s['blocks_owned']}/{s['blocks_total']}")
    print(f"transactions:       {s['transactions']}  (rebuys {s['rebuys']}, free claims {s['free_claims']})")
    print(f"total volume:       {s['total_volume']:,} credits (€{s['total_volume'] / 100:,.2f})")
    print(f"platform revenue:   {s['platform_revenue']:,} credits (€{s['platform_revenue'] / 100:,.2f})")
    print(f"seller payouts:     {s['seller_payouts']:,} credits")
    print(f"prices:             min {pd['min']}  p50 {pd['p50']}  p90 {pd['p90']}  p99 {pd['p99']}  max {pd['max']}")
    print(f"blocks per price:   {pd['by_level']}")
    print(f"buy-backs:          {buybacks}/{outbid} outbid events = {result['buyback_rate_pct']}%")
    print(f"free-owner earnings:{free_owner_earnings:,} credits")
    print("most rebought:      " + ", ".join(f"({b['bx']},{b['by']})×{b['rebuys']}@{b['price']}" for b in top_rebought[:5]))
    print(f"\nwrote {out}/report.json, {out}/canvas.png, {out}/price_heatmap.png")


if __name__ == "__main__":
    main()
