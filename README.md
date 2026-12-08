# Plotline

Every plot has a story. A prototype of a shared pixel map where people buy plots, paint them, and build the room behind each one.

A local prototype of a pixel marketplace: a shared 1000×1000 canvas split into 10×10-pixel blocks
(100×100 grid). Users buy blocks, paint them, and attach a personal page. Any block can be rebought at
its price +10%, and the previous owner earns credits. Credits are simulated; there are no real payments.

See [`pixel-canvas-prototype-spec.md`](pixel-canvas-prototype-spec.md) for the full spec.

## Quick start

Requirements: Python 3.11+, Node 18+, and `make`. `uv` is used when installed, otherwise `venv` and `pip`.

```bash
make install     # backend venv + frontend node_modules
make dev         # FastAPI on :8000 + Vite on :5173 (spec timers: 24h protection, 48h paint deadline)
make dev-fast    # same, with 2-min protection / 5-min paint deadline / 15s revert job
```

Open http://127.0.0.1:5173. Interactive API docs are at http://127.0.0.1:8000/docs.

Then:
1. In the header (**DEV** switcher), type a username and click **Create**. Create two or three users.
2. Click **+1000** to top up credits.
3. Click a block, then **Buy**. Paint it in the pixel editor and **Save**.
4. Switch to another user. Once the protection countdown has expired, rebuy the block.
5. Switch back. The 🔔 notification has a **Buy back →** link.

Other commands:

```bash
make test                                     # unit tests (pytest)
make simulate ARGS="--bots 200 --rounds 300"  # bot simulation → backend/sim_output/
make reset                                    # delete the local SQLite DB
make backend / make frontend                  # run one side only
```

## Configuration

All game numbers live in `backend/app/config.py`. You can override any of them with an
environment variable named `PC_<FIELD>`:

| Env var | Default | Meaning |
|---|---|---|
| `PC_BASE_PRICE` | 100 | price of an unowned block (credits, 1 cr = €0.01) |
| `PC_REBUY_MULTIPLIER_PCT` | 110 | rebuy = `ceil(price × 110 / 100)` |
| `PC_PROTECTION_SECONDS` | 86400 | protection after any purchase or claim |
| `PC_FREE_BLOCK_ACCOUNTS` | 500 | first N accounts get one free block |
| `PC_FREE_PAINT_DEADLINE_SECONDS` | 172800 | free blocks that are still unpainted after this revert to unowned |
| `PC_FREE_ZONE_X0/X1/Y0/Y1` | 0/99/80/99 | free-zone rectangle (block coordinates, inclusive); default is the bottom 20 rows |
| `PC_PUBLIC` | 0 | 1 = public mode: real accounts instead of the dev user switcher (see **Auth** below) |
| `PC_STARTING_CREDITS` | 0 (1000 in public mode) | credits for new users |
| `PC_DEV_TOPUP_AMOUNT` | 1000 | amount added by the header's top-up button |
| `PC_REVERT_JOB_INTERVAL_SECONDS` | 60 | how often the background revert job runs |
| `PC_DATABASE_URL` | `sqlite:///./pixel_canvas.db` | SQLite or Postgres URL; a `postgres://` or `postgresql://` URL from Neon works as is |
| `PC_STATIC_DIR` | not set | folder with the built frontend (`frontend/dist`). When set, the backend serves it at `/` and the API moves under `/api`, so production needs only one server |

## Deploy

The `Dockerfile` builds the frontend and serves it together with the API from one container. `render.yaml` describes a free [Render](https://render.com) web service that runs it, with the database on [Neon](https://neon.tech):

1. Create a Postgres database on Neon and copy its connection string.
2. On Render, choose **New → Blueprint** and pick this repository.
3. Paste the connection string when Render asks for `PC_DATABASE_URL`. Never commit it.

The free service sleeps when idle, so the first visit after a break is slow. It also loses its local files on every restart, so all data must live in Postgres. Without `PC_DATABASE_URL` the container refuses to start.

To try the image locally with a throwaway database, then open http://localhost:8000:

```bash
docker build -t plotline .
docker run --rm -p 8000:8000 -e PC_PUBLIC=1 -e PC_DATABASE_URL=sqlite:////tmp/plotline.db plotline
```

## Layout

```
backend/
  app/config.py     all game numbers
  app/models.py     SQLAlchemy models (users, blocks, pages, guestbook, transactions, notifications)
  app/services.py   ALL game rules (buy/rebuy/claim/paint/revert/stats); used by both the API and the simulation
  app/auth.py       passwords and login sessions (public mode)
  app/genome.py     deterministic per-block traits (name, material, weather, song, rarity)
  app/rooms.py      block rooms: decor, strata (fossils), candles & visitor pixels
  app/render.py     canvas.png with an incremental in-memory cache (+ price heatmap)
  app/main.py       FastAPI routes + the background revert job
  app/frontend.py   serves the built frontend in production
  simulate.py       bot simulation
  tests/            unit tests
frontend/src/
  components/       CanvasView (zoom/pan/hover), BlockPanel, PixelEditor, Header, Activity (feed/stats)
  pages/            CanvasPage, UserPage (/u/:username), ActivityPage
```

## How the rules are implemented

- **Rebuy price** is `ceil(p × 1.10)`, computed in exact integer math.
- **Payout split.** The `premium` is `new − current`.
  - A seller who paid gets `current + floor(premium/2)`.
  - A seller who got the block free gets only `floor(premium/2)`.
  - The platform keeps the rest.
- **Atomicity.** Every purchase runs in one DB transaction:
  - The block update is `UPDATE … WHERE id=? AND version=?`. If 0 rows change, the API returns **409 "block changed, retry"**.
  - The buyer is debited with `UPDATE … WHERE credits >= price`, so a balance can never go negative.
  - The seller credit, the transaction row and the notification are written in the same commit.
- **Stale UI.** The UI also sends `expected_version`, so a purchase made from an outdated view gets a 409 instead of buying at a price the user did not see.
- **Free blocks**
  - Only for users with `signup_rank ≤ 500` who have not claimed one yet.
  - Only on unowned blocks inside the free zone that have never been free-claimed before.
  - `was_ever_free_claimed` stays set forever, including after a revert or a rebuy.
  - A block counts as painted when at least one pixel differs from the neutral color.
- **Protection** also applies after a free claim, so a fresh free block can't be sniped right away.
- **Rebuy resets the pixels** to neutral for the new owner.
- **Auth.** By default there is none: the header switcher sends an `X-User-Id` header. With `PC_PUBLIC=1`:
  - People sign up and log in with a username and password. Passwords are hashed with scrypt and a per-user salt.
  - The session cookie is `HttpOnly`, `Secure` and `SameSite=Lax`, and lasts 30 days. The database stores only a hash of its token.
  - `X-User-Id` is ignored. Acting without a session gets a 401, and acting on another user's id gets a 403.
  - The top-up and `POST /users` answer 403. Users created by the dev switcher have no password, so nobody can log in as them.

### API

These are the spec's endpoints plus a few small helpers:

- `GET /config`: game settings for the UI.
- `GET /blocks`: compact data on owned blocks for hover tooltips.
- `POST /users/{id}/notifications/read`: marks notifications as read.
- `POST /auth/signup`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`: accounts (public mode only).

`GET /canvas.png` supports `ETag` / `304 Not Modified`.

## Country flags

Each user can pick a country on their own profile page (**My page → Your country**), or leave it as "Prefer not to say". The flag then appears in these places:

- On the canvas, in the corner of each block they own once you zoom in. The **Flags** button next to the zoom controls hides or shows them, and the browser remembers the choice.
- In the hover tooltip and the block panel.
- In rooms ("Kept by 🇫🇷 …") and next to former owners in the strata.
- On game leaderboards, in the user switcher, and on the profile page.

How it works:

- The server only accepts real ISO 3166-1 codes, and only from the user themselves (`PUT /users/{id}/country`).
- Flags are emoji, so they need no images or outside services. Windows shows the two letters instead of a flag.

## Block rooms

Every block is a door. To go inside, double-click a block on the canvas or click **Enter the room ↘**. The view
zooms through the block's pixels into a room behind it, drawn as a fake-3D diorama. The room's address is
`/b/{bx}/{by}`, and the arrow buttons take you to the neighbouring blocks.

**Moving around.** You stand in the middle of the room and can look all the way round:

| Action | Control |
|---|---|
| Look around (with inertia) | drag |
| Zoom | scroll |
| Turn 90° | ← → |
| Look up or down | ↑ ↓ |
| Reset pitch and zoom | double-click |
| Face a wall | the compass buttons (**Strata · Mural · Visitors · Way out**) |
| See the whole room as a dollhouse from outside | **⬚ Overview** (drag rotates it) |

You can link to a specific wall with `?face=back|left|right|front`, and to the dollhouse view with `?view=overview`.

| Wall | What's on it |
|---|---|
| Back (in front of you when you enter) | Mural, plaque, links |
| Left | Strata (fossils of previous owners) |
| Right | Visitors' pixel wall and candle shelf |
| Front, "way out" (behind you when you enter) | The door you came through, shown as stained glass made from the block's 10×10 painting (click it to return to the canvas). A window onto the 7×7 blocks around this one (click a neighbour to step into its room). A **Keepers** plaque listing every owner in order. |

Each room is built from three layers:

| Layer | Where it comes from | What it shows |
|---|---|---|
| **Genome** (`app/genome.py`) | A fixed value derived from the block's coordinates, the same for every owner. | A name (*"The Amber Lantern"*), a material (8 kinds), light, weather, and a generated ambient song (key, mode and tempo). |
| **Decor** (`rooms` table) | Chosen by the current owner. | A style (gallery, shrine, studio, aquarium, observatory, terminal or shop), a 32×32 mural (the 10×10 door is only the outside sign), a plaque, links, and switches for visitor features. Every edit is previewed live in the room before saving. |
| **Strata** (`strata` table) | Left behind by previous owners. | On a rebuy, the seller's door painting and room are saved as a sepia fossil layer on the left wall. |

**Rarity and traits.** Rarity comes from the genome:

- 90% of blocks are common.
- 10% are uncommon. They get a quirk: overgrown, lantern-lit, echoing or tilted.
- 1.5% are rare. They get a trait: mirror floor, starfield ceiling, prism edges or floating contents.
- 0.2% are legendary. They get void, endless aurora or eternal golden hour.
- Fixed landmarks: the 4 centre blocks are **The Heart** (it pulses and its song has a heartbeat), and the 4 corners are **Cornerstones**.

Rare and legendary blocks glint on the canvas, so people can hunt for them before buying.

**Rings.** Every rebuy adds a ring etched on the floor, so often-traded blocks visibly carry their history.

**Music box (legendary rooms only).** Every room plays a song generated from its genome when a visitor presses
**🔈 Listen**. Owners of a **legendary** block (the ones that glint gold on the map) can also compose their own
song in **Customize room → Music**:

- **Melody:** a 16-step × 8-note grid that always stays in the chosen scale. Drag to paint notes.
- **Sound:** key, mood (5 modes), tempo (50–180 bpm), swing, and an optional drone.
- **Instrument:** piano, chiptune, bells, synth, pluck or organ.
- **Beat:** soft, boom-bap, trap or four-on-floor.
- **Preview:** plays the song live, so edits are heard immediately.

Other rooms show the music box locked, with an explanation. Legendary rooms also get a gold picture frame. To try the music box in any room while developing, start with `PC_MUSIC_ALL_ROOMS=1`.

All sound is synthesized in the browser with WebAudio. Nothing is uploaded and no audio files are stored,
so there is no copyright or file-upload risk. Songs are saved as small JSON. When a block is rebought, the
song is kept in the seller's fossil layer, and the room's side panel can play it (**▶ their song**).

Tables created by an older local DB get new nullable columns added automatically at startup (a tiny
prototype migration in `app/db.py`).

**Room studio.** Owners customise everything from one panel (**Customize room** in the room's side panel). It has seven tabs: Style, Mural, Plaque, Music, Game, Riddle and Visitors.

- **Live preview:** every change shows up in the 3D room straight away, and the camera turns to the wall being edited.
- **One Save:** a single **Save changes** button stores everything. A dot marks tabs with unsaved changes, and errors point to their tab.
- **Shortcuts:** in the normal view, a summary card shows what's set up, and each item opens its tab.

**Room games (every owner).** In the studio's **Games** tab, an owner can add up to **4 games**. Each one gets its own sign on the back wall, its own leaderboard and its own record notifications. Owners pick a template and customise it:

| Template | The owner… | Visitors… | Score |
|---|---|---|---|
| 🧭 Maze | draws a 15×15 maze, or generates one and edits it | race from start to exit with the arrow keys, WASD or the on-screen pad | time |
| 🖼 Guess my drawing | paints a 16×16 picture and sets the answer and an optional hint | uncover 4×4 tiles and guess | 100 − 5 per tile − 8 per wrong guess |
| ⌨ Speed typing | picks the paragraph length (short / medium / long); the text itself is a fresh random shuffle of ~40 sentences every run | type it; a wrong key turns the letter red and you stay on it until you hit the right one | characters per second (server-timed from the first key; accuracy shown) |
| ✊ Rock, paper, scissors | renames the three moves (themes: classic, elements, animals) and adds a taunt | throw against a purely random bot until it beats them (ties don't count) | longest winning streak |
| ⭕ Tic-tac-toe | sets the bot's difficulty (easy / medium / unbeatable), who starts, and the two marks | play game after game until the bot wins one | 3 per win + 1 per draw in the run |
| ♟ Chess vs bot | names the bot, sets its strength (1–10) and the starting position (standard, a preset puzzle, or any FEN) | play the side to move, with drag-and-drop or click-to-move | wins rank by fewest moves; draws score low; losses aren't ranked |

- **Starting a game:** visitors open a game from its glowing sign on the back wall, from its **3D prop in the room**, or from the side panel.
- **3D props:** each game also stands in a corner of the room (in order: back-left, back-right, front-left, front-right), turned to face the middle of the room. The props are a chess table with standing pieces, an arcade cabinet for the maze, an easel of covered tiles for guess-my-drawing, a typewriter on a desk for speed typing, a pedestal with the room's three moves for RPS, and a tic-tac-toe table with the room's marks. Click a prop to play.
- **Leaderboards:** each room keeps its own (best score per player).
- **Records:** a new #1 notifies the owner ("X set a new record…") and the dethroned player ("X beat your record… Win it back?").
- **Trustworthy scores:** the server decides everything that affects a score. Guess answers and typing paragraphs are only revealed during a run, maze runs are replayed move by move, and all times are measured on the server.
- **Owner practice:** owners can test their own game, but their runs are never ranked.
- **Resets:** editing a game starts a fresh leaderboard for that game only, and all games disappear when the block changes hands.

**Riddles (every owner).** In the studio's **Riddle** tab, the owner writes a riddle, the answer and an optional hint, then chooses a mode:

- **Secret chamber:** the room stays open, and solvers unlock a hidden message (useful as a clue in a hunt across rooms).
- **Locked room:** visitors see only the riddle at the door. The server withholds the mural, plaque, links, music, game, candles and visitor pixels until they solve it.

Answers don't depend on case, accents, punctuation or a leading "a/an/the". Visitors get 6 wrong answers per 10 minutes, and every solve notifies the owner.

**Chess:** python-chess enforces the rules and Stockfish plays the bot.

- **Stockfish:** found on `PATH` or at `/usr/games/stockfish`, or set `PC_STOCKFISH`. Without it, a small built-in bot plays instead.
- **Difficulty:** levels 1–5 sometimes play a random move on purpose, so beginners can win.
- **Caveat:** a visitor could copy moves from their own engine, so chess leaderboards work on the honour system.

Game and riddle API:

- `POST /blocks/{bx}/{by}/games` (create)
- `GET|PUT|DELETE /blocks/{bx}/{by}/games/{id}`
- `POST /blocks/{bx}/{by}/games/{id}/start`
- `POST /games/sessions/{id}`
- `PUT|DELETE /blocks/{bx}/{by}/riddle`
- `POST /blocks/{bx}/{by}/riddle/solve`

**Visitors.** Any user can do two things in a room:

- Light one candle per ownership. The candles sit on the right-wall shelf, and their count is kept in the fossil layer.
- Place one pixel on the 24×12 visitors' wall. Placing again moves it.

Owners can turn either feature off.

**Ownership epochs.** Room state is tied to the current ownership (its *epoch* is the id of the block's latest
acquisition transaction). When a block changes hands, the new owner starts with an empty room, and the old
decor never comes back, not even when the previous owner buys the block back.

Room API:

- `GET /blocks/{bx}/{by}/room`
- `PUT /blocks/{bx}/{by}/room` (owner only)
- `POST /blocks/{bx}/{by}/room/candle`
- `POST /blocks/{bx}/{by}/room/pixel`
- `GET /genome/notable`

## Simulation

### Watch it live

```bash
make sim-live                                        # 120 bots, 200 rounds, 0.5 s per round
make sim-live ARGS="--bots 300 --rounds 400 --round-delay 0.2"
```

This starts a separate app on http://127.0.0.1:5174, with its own database and ports, so `make dev` and your data are untouched. It then runs the bots against it slowly enough to follow:

- The canvas fills in, flags appear and prices climb.
- The activity feed scrolls, and you can open any room.
- A banner on the canvas shows the round, a progress bar, blocks owned, trades, rebuys and platform revenue.
- The app refreshes every second while the simulation runs.

When the simulation ends, the app keeps running until Ctrl-C. Rebuys only start after the first 24 simulated hours, because blocks are protected for 24 h after purchase and each round is 1 simulated hour. The terminal shows a one-line status that updates every round.

### Batch runs

```bash
cd backend && .venv/bin/python simulate.py --help
.venv/bin/python simulate.py --bots 200 --rounds 300 --activity 0.35 --buyback-prob 0.4 --out sim_output
```

**What the bots do.** Bots start with random credits (500–20,000). Each round (1 simulated hour by
default), each active bot does one of these:

- buys back a block it lost
- claims a free block
- rebuys a block, preferring blocks near the center, next to its own blocks, or cheaper ones
- buys an unowned block
- does nothing

About 20% of bots coordinate on a three-band "flag" zone. Some free-block owners never paint, so you
can watch reversion happen.

**Output.**

- `report.json`, also printed to the console. It covers volume, platform revenue, payouts, the price distribution per price level, the most rebought blocks, the buy-back rate after being outbid, credits earned by free-block owners, and rejected actions (for example "protected").
- `canvas.png`: the final canvas.
- `price_heatmap.png`: a log-scaled price heatmap.

The simulation runs on an in-memory SQLite DB by default; use `--db sim.db` to keep it. It calls
`app/services.py` directly, so it plays by the same rules as the API.

## Out of scope (by design)

The prototype has no real payments, cash-out or moderation. It also leaves out neighbor
features, chat, alliances and seasons. Game rules are isolated in `services.py`, so these can be added
later without touching the API layer.
