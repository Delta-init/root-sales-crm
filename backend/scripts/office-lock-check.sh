#!/usr/bin/env bash
#
# Stands up a throwaway mongod, the portal backend and stand-ins for finance, the HRMS, CS Portal, the LMS and two
# sales CRMs, and checks the office lock (2026-12-16): somebody kept to Bangalore gets Bangalore's figures on every
# page they were given and is refused everything else — whatever they ask for by address. Tears it all down after.
#
# Nothing here touches a configured database or system. backend/.env names the real ones, and both bun and
# src/config/env.ts would load it from the folder they start in — so everything starts from a scratch directory with
# no .env, with --no-env-file, and every setting is passed here: the real ones blank, the rest pointed at 127.0.0.1.
#
#   ./scripts/office-lock-check.sh
#
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MONGO_PORT="${OFFICE_MONGO_PORT:-27099}"
API_PORT="${OFFICE_API_PORT:-5181}"
STANDIN_PORT="${OFFICE_STANDIN_PORT:-5182}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/office-lock-check.XXXXXX")"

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
    echo "Port $port is already in use. Set OFFICE_MONGO_PORT / OFFICE_API_PORT / OFFICE_STANDIN_PORT." >&2
    exit 1
  fi
done

mkdir -p "$WORK/db" "$WORK/log" "$WORK/run"
echo "Starting a throwaway mongod on :$MONGO_PORT"
mongod --dbpath "$WORK/db" --port "$MONGO_PORT" --bind_ip 127.0.0.1 --fork --logpath "$WORK/log/mongod.log" >/dev/null

MONGO="mongodb://127.0.0.1:$MONGO_PORT"
STANDIN="http://127.0.0.1:$STANDIN_PORT"
export MONGODB_URI="$MONGO/root-office-lock-e2e"
export PORT="$API_PORT"
export NODE_ENV=test
export JWT_SECRET="office-e2e-access-secret-0123456789abcdef"
export JWT_REFRESH_SECRET="office-e2e-refresh-secret-0123456789abcdef"
export CLIENT_URL="http://localhost:3100"
export SMTP_HOST="" SMTP_USER="" SMTP_PASS="" SMTP_EMAIL_FROM=""
export HRMS_CLIENT_ID="" HRMS_INTEGRATION_SECRET="" HRMS_ORG_ID=""
# Every system Root knows, blank first — then the ones this check uses, each pointed at the stand-in.
for code in DELTA BANGLORE DRAW REMOTE FINANCE_HQ FINANCE_BANGLORE HRMS LMS MEDIA_ERP COMMISSION; do
  for field in APP_URL API_URL MONGODB_URI SSO_SECRET SERVICE_EMAIL REMOTE_ORG_ID; do
    export "${code}_${field}="
  done
done
for pair in DELTA:delta BANGLORE:banglore FINANCE_HQ:finance HRMS:hrms COMMISSION:commission LMS:lms; do
  key="${pair%%:*}"; name="${pair##*:}"
  export "${key}_API_URL=$STANDIN/$name/api/v1"
  export "${key}_SSO_SECRET=office-e2e-$name-secret"
done
export DELTA_MONGODB_URI="$MONGO/delta-crm-office-e2e" BANGLORE_MONGODB_URI="$MONGO/banglore-crm-office-e2e"
export LEAD_TRAFFIC_SHEET_KEY="" TRAFFIC_WORKER=false BACKUP_WORKER=false MENTOR_KPI_WORKER=false POCKET_WORKER=false
export BACKUP_R2_ACCESS_KEY_ID="" BACKUP_R2_SECRET_ACCESS_KEY="" TV_MEDIA_R2_ACCESS_KEY_ID="" TV_MEDIA_R2_SECRET_ACCESS_KEY=""
export POCKET_API_KEY="" POCKET_WEBHOOK_SECRET=""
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
if ! grep -q "MongoDB connected: root-office-lock-e2e" "$WORK/log/api.log"; then
  echo "The backend did not report connecting to the scratch database:" >&2
  tail -30 "$WORK/log/api.log" | sed -E 's#mongodb(\+srv)?://[^ ]*#<uri>#g' >&2
  exit 1
fi

echo "Trying every door as somebody kept to Bangalore"
if ! bun --no-env-file "$REPO/src/scripts/office-lock-check.ts"; then
  echo
  echo "--- last 40 lines of the backend log ---" >&2
  tail -40 "$WORK/log/api.log" | sed -E 's#mongodb(\+srv)?://[^ ]*#<uri>#g' >&2
  exit 1
fi
