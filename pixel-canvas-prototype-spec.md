# Pixel Canvas — Prototype Spec

## Goal
Build a **local, working prototype** of a pixel marketplace to see how the mechanics behave before deciding to pursue the idea. No real payments: everything runs on simulated credits. Optimize for clarity and speed of iteration, not production hardening.

## Concept (one sentence)
A shared 1000×1000 canvas split into blocks; users buy blocks, paint them, and attach a personal page. Any block can be rebought at its price +10%, and the previous owner earns credits when that happens.

---

## Game rules (implement exactly; keep all numbers in one config file)

| Setting | Default |
|---|---|
| Canvas size | 1000 × 1000 pixels |
| Block size | 10 × 10 pixels (→ 100 × 100 grid = 10,000 blocks) |
| Currency | Credits, integers. 1 credit = €0.01 |
| Base price of an unowned block | 100 credits |
| Rebuy price | `ceil(current_price × 1.10)` |
| Protection window after purchase | 24h (make it configurable, e.g. 2 min for testing) |
| Free blocks | First 500 accounts can claim 1 free block each |
| Free block paint deadline | 48h (configurable); unpainted → block returns to unowned |
| Starting credits per new user | 0 (with a dev "top up" button) |

### Buying an unowned block
- Buyer pays the base price (100) → all to platform.
- New `current_price` = 100.

### Rebuying an owned block
- Allowed only if `protected_until` has passed and the buyer is not the current owner.
- Buyer pays `new_price = ceil(current_price × 1.10)`.
- `premium = new_price − current_price`.
- **If the seller paid for the block:** seller receives `current_price + floor(premium / 2)` credits; platform keeps the rest.
- **If the seller got it free:** seller receives only `floor(premium / 2)`; platform keeps `current_price + the rest`.
- Block's `current_price` = `new_price`, `acquired_free` = false, `protected_until` = now + protection window.
- Block pixels are reset to a neutral color for the new owner.
- Create a notification for the previous owner: "Your block (x, y) was bought. You earned N credits. Buy it back for M credits."

### Free blocks
- Eligible: a user among the first 500 accounts who hasn't claimed one yet.
- Can only be claimed on unowned blocks inside a designated "free zone" (config: a rectangle of the block grid, e.g. the bottom 20 rows), so prime central spots stay paid.
- Free block gets `current_price` = 100 (base value) and `acquired_free` = true.
- If not painted (at least one pixel changed) within the deadline, it reverts to unowned.
- **Each block can be claimed for free only once in its lifetime.** Once claimed (whether it later reverts, is rebought, or stays), it becomes paid-only forever and is no longer offered as free. Each user can also claim only one free block ever.

### Credits
- Credits have no cash value in the prototype. No withdrawal feature.
- Credits can be spent on blocks.

---

## Stack
- **Backend:** Python, FastAPI, SQLAlchemy, SQLite (schema should be Postgres-compatible).
- **Frontend:** React + Vite + TypeScript, HTML Canvas API for the grid.
- **Auth:** none for the prototype. A **dev user switcher** in the header (dropdown of users + "create user") so one person can act as several users.
- Single `README.md` with run instructions; `make dev` or one script starts both.

---

## Data model
- `users`: id, username, credits, created_at, signup_rank, claimed_free_block (bool)
- `blocks`: id, bx, by (grid coords 0–99), owner_id (nullable), current_price, acquired_free (bool), was_ever_free_claimed (bool), protected_until, paint_deadline (nullable), pixels (100 hex colors, JSON), updated_at, version (int, for optimistic locking)
- `pages`: user_id, title, bio, links (JSON list of {label, url})
- `guestbook_messages`: id, page_owner_id, author_id, text, created_at
- `transactions`: id, block_id, buyer_id, seller_id (nullable), price, seller_payout, platform_fee, was_free_claim, created_at
- `notifications`: id, user_id, text, block_id, read, created_at

Platform revenue = sum of `platform_fee` (show it on a stats page).

---

## Concurrency
Purchases must be atomic. Use a DB transaction with optimistic locking on `blocks.version`: read block, check rules, update `WHERE id = ? AND version = ?`, increment version; if 0 rows updated, return 409 "block changed, retry". Debit buyer, credit seller and write the transaction in the same DB transaction. Never allow negative credits.

---

## API (REST, JSON)
- `GET /canvas.png` — full canvas image (regenerate on change; cache in memory)
- `GET /blocks/{bx}/{by}` — owner, price, rebuy price, protected_until, acquired_free
- `POST /blocks/{bx}/{by}/buy` — buy or rebuy
- `POST /blocks/{bx}/{by}/claim-free`
- `PUT /blocks/{bx}/{by}/pixels` — owner only
- `GET/PUT /pages/{username}`
- `GET/POST /pages/{username}/guestbook`
- `GET /users`, `POST /users`, `POST /users/{id}/topup` (dev only)
- `GET /users/{id}/notifications`
- `GET /stats` — blocks owned, total volume, platform revenue, most expensive block, most rebought block
- `GET /feed` — last 50 transactions

Background job (every minute): revert unpainted free blocks past their deadline.

---

## Frontend
1. **Canvas view** — zoom + pan; hover a block shows owner, price, rebuy price, protection countdown; free zone visually marked.
2. **Block panel** (on click) — Buy / Rebuy / Claim free buttons with exact cost; link to owner's page; if mine, open the **pixel editor** (10×10 grid, color picker, save).
3. **Personal page** `/u/{username}` — title, bio, links, guestbook.
4. **Header** — dev user switcher, credit balance, notifications bell with "buy back" link.
5. **Activity feed + stats** — sidebar or separate page.

Keep the UI simple and functional; no design polish needed.

---

## Simulation (important — this is how we evaluate the idea)
Add `simulate.py` that creates N bot users with configurable behavior and runs for T simulated rounds against the same game logic:
- Bots get random starting credits (e.g. 500–20,000).
- Each round, each bot may: buy an unowned block, rebuy an owned block (more likely near the center or near blocks it already owns), buy back a block it lost (probability configurable), claim a free block, or do nothing.
- Bots paint blocks with a random color or try to complete a shared pattern with neighbors (a "flag" zone) to mimic coordination.
- Output at the end: total volume, platform revenue, price distribution, most rebought blocks, % of buy-backs after being outbid, credits earned by free-block owners, and a final `canvas.png` snapshot. Optionally a price heatmap PNG.

The simulation should call the same service layer as the API (not duplicate rules).

---

## Tests
Unit tests for: rebuy price rounding, payout split (paid vs free seller), protection window, free-claim eligibility and free-zone check, a block cannot be free-claimed twice (including after reverting), a user cannot claim two free blocks, free-block reversion, concurrent buys (one succeeds, one gets 409), no negative balances.

---

## Out of scope for the prototype
Real payments, Stripe, cash-out, real auth, moderation tools, neighbor visibility, walls, aliases, chat, alliances, seasons. Structure the code so these can be added later (game rules isolated in a service module).

---

## Roadmap after the prototype (for context only, do not build)
1. Legal check on resale payouts; real payments via Stripe Checkout, credits stay non-withdrawable at first.
2. Real auth, moderation (report button, admin takedown), deploy.
3. Launch with a seeded canvas and one committed community.
4. Neighbor visibility + neighbor chat → walls (anonymous, uneditable blocks) → aliases → alliances/proposals → live room chat → seasons/timelapse.
5. Optional cash-out via Stripe Connect once validated.
