#!/usr/bin/env bash
#
# End-to-end check of Pocket recordings in Root (2026-12-07): Pocket's webhook
# (POST /api/v1/public/pocket/webhook) and the root admins' routes under
# /api/v1/pocket — the poll, who made each recording, who it was with, the
# list and its filters, a client by hand, "not work", the people mapping.
#
# Stands up a throwaway mongod holding the portal's database and a scratch
# Sales CRM database (its users, 3CX calls and leads), starts the real backend
# against them, and drives it. Pocket's API, CS Portal and the LMS are
# stand-ins inside the check. Tears everything down afterwards.
#
# Nothing here touches a configured database or Pocket itself. backend/.env
# names the real ones, and src/config/env.ts loads it through dotenv whatever
# bun is told — so both processes start from a scratch directory with no .env,
# and every setting they need is passed explicitly. The key and the webhook
# secret below are made up for the check. The driver refuses anything but
# scratch databases on 127.0.0.1.
#
#   ./scripts/pocket-check.sh
#
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MONGO_PORT="${POCKET_MONGO_PORT:-27097}"
API_PORT="${POCKET_API_PORT:-5197}"
STANDIN_PORT="${POCKET_STANDIN_PORT:-5198}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/pocket-check.XXXXXX")"

release_port() {
  local port="$1" pids
  for _ in $(seq 1 20); do
    pids="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true)"
    [ -z "$pids" ] && return 0
    # shellcheck disable=SC2086
    kill $pids 2>/dev/null || true
    sleep 0.25
  done
}

cleanup() {
  local code=$?
  release_port "$API_PORT"
  mongod --dbpath "$WORK/db" --port "$MONGO_PORT" --shutdown >/dev/null 2>&1 || true
  release_port "$MONGO_PORT"
  rm -rf "$WORK"
  exit $code
}
trap cleanup EXIT INT TERM

for port in "$MONGO_PORT" "$API_PORT" "$STANDIN_PORT"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is already in use. Set POCKET_MONGO_PORT / POCKET_API_PORT / POCKET_STANDIN_PORT." >&2
    exit 1
  fi
done

mkdir -p "$WORK/db" "$WORK/log" "$WORK/run"
echo "Starting a throwaway mongod on :$MONGO_PORT"
mongod --dbpath "$WORK/db" --port "$MONGO_PORT" --bind_ip 127.0.0.1 --fork --logpath "$WORK/log/mongod.log" >/dev/null

MONGO="mongodb://127.0.0.1:$MONGO_PORT"
STANDIN="http://127.0.0.1:$STANDIN_PORT"
export MONGODB_URI="$MONGO/root-pocket-e2e"
export PORT="$API_PORT"
export NODE_ENV=test
export JWT_SECRET="pocket-e2e-access-secret-0123456789abcdef"
export JWT_REFRESH_SECRET="pocket-e2e-refresh-secret-0123456789abcdef"
export CLIENT_URL="http://localhost:3100"
export SMTP_HOST="" SMTP_USER="" SMTP_PASS="" SMTP_EMAIL_FROM=""
export HRMS_API_URL="" HRMS_CLIENT_ID="" HRMS_INTEGRATION_SECRET="" HRMS_ORG_ID="" HRMS_SSO_SECRET=""
# The Sales CRM is read from its database (scratch); Draw is in the registry with no database, on purpose.
export DELTA_MONGODB_URI="$MONGO/delta-crm-pocket-e2e" DELTA_API_URL="" DELTA_SSO_SECRET=""
export DRAW_MONGODB_URI="" DRAW_API_URL="" DRAW_SSO_SECRET=""
export BANGLORE_MONGODB_URI="" BANGLORE_API_URL="" BANGLORE_SSO_SECRET=""
export REMOTE_MONGODB_URI="" REMOTE_API_URL="" REMOTE_SSO_SECRET=""
# CS Portal and the LMS answer for themselves: a stand-in, inside the check, on its own port.
export COMMISSION_API_URL="$STANDIN/commission/api/v1" COMMISSION_SSO_SECRET="pocket-e2e-commission-secret"
export LMS_API_URL="$STANDIN/lms/api/v1" LMS_SSO_SECRET="pocket-e2e-lms-secret" LMS_REMOTE_ORG_ID=""
export FINANCE_HQ_API_URL="" FINANCE_HQ_SSO_SECRET="" MEDIA_ERP_API_URL="" MEDIA_ERP_SSO_SECRET=""
export LEAD_TRAFFIC_SHEET_KEY="" TRAFFIC_WORKER=false BACKUP_WORKER=false MENTOR_KPI_WORKER=false
# Pocket is a stand-in too. Made-up key and secret; nothing before ten days ago is taken; the poll only when asked.
export POCKET_API_URL="$STANDIN/pocket/api/v1"
export POCKET_API_KEY="pk_e2e_made_up_for_the_check"
export POCKET_WEBHOOK_SECRET="pocket-e2e-made-up-webhook-secret"
POCKET_SYNC_FROM="$(date -u -v-10d +%F 2>/dev/null || date -u -d '10 days ago' +%F)"
export POCKET_SYNC_FROM POCKET_WORKER=false POCKET_POLL_MINUTES=10
export E2E_STANDIN_PORT="$STANDIN_PORT"
export E2E_API_PORT="$API_PORT"

# From the scratch directory, so dotenv finds no .env to fill the gaps with.
cd "$WORK/run"
echo "Starting the portal backend on :$API_PORT"
bun --no-env-file "$REPO/src/index.ts" > "$WORK/log/api.log" 2>&1 &

for _ in $(seq 1 60); do
  curl -sf "http://127.0.0.1:$API_PORT/api/v1/health" >/dev/null 2>&1 && break
  sleep 0.25
done
curl -sf "http://127.0.0.1:$API_PORT/api/v1/health" >/dev/null || {
  echo "The backend did not start:" >&2; tail -30 "$WORK/log/api.log" >&2; exit 1
}
if ! grep -q "MongoDB connected: root-pocket-e2e" "$WORK/log/api.log"; then
  echo "The backend did not report connecting to the scratch database:" >&2
  tail -30 "$WORK/log/api.log" | sed -E 's#mongodb(\+srv)?://[^ ]*#<uri>#g' >&2
  exit 1
fi

echo "Driving Pocket's webhook and the Pocket routes"
if ! bun --no-env-file "$REPO/src/scripts/pocket-check.ts"; then
  echo
  echo "--- last 40 lines of the backend log ---" >&2
  tail -40 "$WORK/log/api.log" | sed -E 's#mongodb(\+srv)?://[^ ]*#<uri>#g' >&2
  exit 1
fi

# The key and the secret never reach the backend's own log.
if grep -qF -e "$POCKET_API_KEY" -e "$POCKET_WEBHOOK_SECRET" "$WORK/log/api.log"; then
  echo "✗ The backend's log carries the Pocket key or the webhook secret" >&2
  exit 1
fi
echo "  ✓ neither the key nor the webhook secret is in the backend's log"
