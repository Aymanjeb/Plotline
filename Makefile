.PHONY: install dev dev-fast backend frontend test simulate sim-live reset build

PY := backend/.venv/bin/python

install:
	cd backend && (command -v uv >/dev/null && uv venv .venv -q && uv pip install -q -p .venv/bin/python -r requirements.txt \
		|| (python3 -m venv .venv && .venv/bin/pip install -q -r requirements.txt))
	cd frontend && npm install

# Spec defaults: 24h protection, 48h free-block paint deadline.
dev:
	./dev.sh

# Short timers so you can watch protection expire and free blocks revert.
dev-fast:
	PC_PROTECTION_SECONDS=120 PC_FREE_PAINT_DEADLINE_SECONDS=300 PC_REVERT_JOB_INTERVAL_SECONDS=15 ./dev.sh

backend:
	cd backend && .venv/bin/uvicorn app.main:app --reload --port 8000

frontend:
	cd frontend && npm run dev

test:
	cd backend && .venv/bin/python -m pytest -q

simulate:
	cd backend && .venv/bin/python simulate.py $(ARGS)

# Watch the simulation live in the web app (its own DB and ports; your data is untouched).
sim-live:
	./sim-live.sh $(ARGS)

build:
	cd frontend && npm run build

reset:
	rm -f backend/pixel_canvas.db backend/pixel_canvas.db-wal backend/pixel_canvas.db-shm
