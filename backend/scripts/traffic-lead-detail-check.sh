#!/usr/bin/env bash
#
# Stands up a throwaway mongod and checks what the Lead traffic page shows of each lead in its CRM (2026-12-13):
# the table's columns and the pop-up's WhatsApp, calls, activity and notes. Stand-in Sales/Draw/Remote databases on the
# same mongod. Runs from an empty scratch folder so Root's env.ts finds no .env (production). Tears it all down after.
#
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${LEAD_DETAIL_MONGO_PORT:-27139}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/lead-detail-check.XXXXXX")"

cleanup() {
  local code=$? pid
  pid="$(lsof -ti:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"
  if [ -n "$pid" ]; then
    kill $pid 2>/dev/null || true
    for _ in $(seq 1 50); do kill -0 $pid 2>/dev/null || break; sleep 0.2; done
  fi
  rm -rf "$WORK"
  exit $code
}
if lsof -ti:"$PORT" >/dev/null 2>&1; then
  echo "Port $PORT is already in use. Set LEAD_DETAIL_MONGO_PORT." >&2
  rm -rf "$WORK"
  exit 1
fi
trap cleanup EXIT INT TERM

mkdir -p "$WORK/db" "$WORK/log" "$WORK/run"
mongod --dbpath "$WORK/db" --port "$PORT" --bind_ip 127.0.0.1 --fork --logpath "$WORK/log/mongod.log" >/dev/null

M="mongodb://127.0.0.1:$PORT"
cd "$WORK/run"
env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test \
  MONGODB_URI="$M/root-lead-detail-scratch" \
  JWT_SECRET="lead-detail-check-access-secret-0123456789" JWT_REFRESH_SECRET="lead-detail-check-refresh-secret-0123456789" \
  CLIENT_URL="http://localhost:3100" \
  DELTA_MONGODB_URI="$M/delta-lead-detail-scratch" DRAW_MONGODB_URI="$M/draw-lead-detail-scratch" \
  REMOTE_MONGODB_URI="mongodb://127.0.0.1:1/unreachable" \
  DRAW_APP_URL="https://draw.example.test/" \
  bun --no-env-file run "$REPO/src/scripts/traffic-lead-detail-check.ts"
