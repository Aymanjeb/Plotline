#!/usr/bin/env bash
# Watch a bot simulation live in the web app.
#   make sim-live                      # defaults: 120 bots, 200 rounds, 0.5 s per round
#   make sim-live ARGS="--bots 300 --rounds 400 --round-delay 0.2"
# Uses its own database and ports (API 8001, web 5174), so `make dev` and your data are untouched.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
API_PORT="${SIM_API_PORT:-8001}"
WEB_PORT="${SIM_WEB_PORT:-5174}"
DB="$ROOT/backend/sim_live.db"
STATUS="$ROOT/backend/sim_live.status.json"

[ -x "$ROOT/backend/.venv/bin/python" ] || make -C "$ROOT" install
[ -d "$ROOT/frontend/node_modules" ] || (cd "$ROOT/frontend" && npm install)

for port in "$API_PORT" "$WEB_PORT"; do
  pids="$( (command -v lsof >/dev/null && lsof -ti tcp:$port -sTCP:LISTEN) || ss -ltnpH "sport = :$port" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u || true)"
  if [ -n "$pids" ]; then
    echo "Port $port is already in use (pid $(echo $pids)). Stop it, or pick other ports with SIM_API_PORT / SIM_WEB_PORT."
    exit 1
  fi
done

rm -f "$DB" "$DB-wal" "$DB-shm" "$STATUS"
trap 'kill 0' EXIT INT TERM

(cd "$ROOT/backend" && PC_DATABASE_URL="sqlite:///$DB" PC_SIM_STATUS="$STATUS" \
  .venv/bin/uvicorn app.main:app --port "$API_PORT" --log-level warning) &
(cd "$ROOT/frontend" && API_URL="http://127.0.0.1:$API_PORT" \
  ./node_modules/.bin/vite --host 127.0.0.1 --port "$WEB_PORT" --strictPort --logLevel warn) &

for _ in $(seq 1 50); do curl -s "http://127.0.0.1:$API_PORT/config" >/dev/null 2>&1 && break; sleep 0.2; done

echo ""
echo "  Live simulation → http://127.0.0.1:$WEB_PORT   (watch the canvas fill up; open any room)"
echo ""
(cd "$ROOT/backend" && .venv/bin/python simulate.py --db "$DB" --status-file "$STATUS" --start-now \
  --bots 120 --rounds 200 --round-delay 0.5 --out sim_output "$@")
echo ""
echo "  Simulation finished. The app keeps running so you can explore it. Press Ctrl-C to stop."
wait
