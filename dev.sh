#!/usr/bin/env bash
# Start backend (FastAPI :8000) and frontend (Vite :5173) together. Ctrl-C stops both.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"

[ -x "$ROOT/backend/.venv/bin/python" ] || make -C "$ROOT" install
[ -d "$ROOT/frontend/node_modules" ] || (cd "$ROOT/frontend" && npm install)

# Refuse to start if a previous run (e.g. an orphaned `uvicorn --reload`) still holds a port.
for port in 8000 5173; do
  pids="$( (command -v lsof >/dev/null && lsof -ti tcp:$port -sTCP:LISTEN) || ss -ltnpH "sport = :$port" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u || true)"
  if [ -n "$pids" ]; then
    echo "Port $port is already in use by:"
    for p in $pids; do ps -o pid=,etime=,cmd= -p "$p" | cut -c1-120; done
    echo ""
    echo "If that's a leftover Plotline server, stop it with:  kill $(echo $pids)"
    exit 1
  fi
done

trap 'kill 0' EXIT INT TERM
(cd "$ROOT/backend" && .venv/bin/uvicorn app.main:app --reload --port 8000) &
(cd "$ROOT/frontend" && npm run dev -- --host 127.0.0.1) &
echo ""
echo "  Plotline → http://127.0.0.1:5173   (API: http://127.0.0.1:8000/docs)"
echo ""
wait
