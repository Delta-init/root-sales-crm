#!/usr/bin/env bash
#
# Stands up a throwaway mongod and checks the DPMS data source engine (Task 04B): sources, mappings, metrics,
# collection, quality and security, through the real routes, in grants mode. Tears it all down after.
#
# Nothing here touches a configured database or system.
#
#   ./scripts/dpms-data-check.sh
#
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${DPMSSCALE_MONGO_PORT:-27097}"
STANDIN_PORT="${DPMSSCALE_API_PORT:-5189}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/dpms-scale-check.XXXXXX")"

cleanup() {
  local code=$?
  mongod --dbpath "$WORK/db" --port "$PORT" --shutdown >/dev/null 2>&1 || true
  rm -rf "$WORK"
  exit $code
}
trap cleanup EXIT INT TERM

for port in "$PORT" "$STANDIN_PORT"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is already in use. Set DPMSDATA_MONGO_PORT / DPMSDATA_API_PORT." >&2
    exit 1
  fi
done

mkdir -p "$WORK/db" "$WORK/log" "$WORK/run"
mongod --dbpath "$WORK/db" --port "$PORT" --bind_ip 127.0.0.1 --fork --logpath "$WORK/log/mongod.log" >/dev/null

export MONGODB_URI="mongodb://127.0.0.1:$PORT/root-dpms-scale-e2e"
export NODE_ENV=test
export JWT_SECRET="dpms-e2e-access-secret-0123456789abcdef"
export JWT_REFRESH_SECRET="dpms-e2e-refresh-secret-0123456789abcdef"
export CLIENT_URL="http://localhost:3100"
export SMTP_HOST="" SMTP_USER="" SMTP_PASS="" SMTP_EMAIL_FROM=""
export DPMS_WORKER=false DPMS_RETRY_BASE_MS=0 DPMS_GROUP_NAME="E2E Group" DPMS_HRMS_ORG_IDS="" DPMS_TENANT="e2e"
# Every system Root knows, blank.
for code in DELTA BANGLORE DRAW REMOTE FINANCE_HQ FINANCE_BANGLORE HRMS LMS MEDIA_ERP COMMISSION; do
  for field in APP_URL API_URL MONGODB_URI SSO_SECRET SERVICE_EMAIL REMOTE_ORG_ID; do
    export "${code}_${field}="
  done
done
export HRMS_API_URL="" HRMS_CLIENT_ID="" HRMS_INTEGRATION_SECRET="" HRMS_ORG_ID=""
export LEAD_TRAFFIC_SHEET_KEY="" TRAFFIC_WORKER=false BACKUP_WORKER=false MENTOR_KPI_WORKER=false POCKET_WORKER=false
export BACKUP_R2_ACCESS_KEY_ID="" BACKUP_R2_SECRET_ACCESS_KEY="" TV_MEDIA_R2_ACCESS_KEY_ID="" TV_MEDIA_R2_SECRET_ACCESS_KEY=""
export POCKET_API_KEY="" POCKET_WEBHOOK_SECRET=""
export E2E_API_PORT="$STANDIN_PORT"
export DPMS_AUTHZ_MODE=grants
# The demonstration source's stand-in server, and nothing else, may be called.
export DPMSDATA_STANDIN_PORT="${DPMSSCALE_STANDIN_PORT:-5188}"
export DPMS4B_STANDIN2_PORT="${DPMSSCALE_STANDIN2_PORT:-5187}"
export DPMS_SOURCE_HOST_ALLOWLIST="http://127.0.0.1:$DPMSDATA_STANDIN_PORT,http://127.0.0.1:$DPMS4B_STANDIN2_PORT"
# The CRM fixtures are databases on the scratch mongod; only that host may be opened, read-only.
export DPMS_SOURCE_DB_ALLOWLIST="127.0.0.1:$PORT"
export DPMS4B_MONGO_PORT="$PORT"
export DPMS_DATA_WORKER=false

# From the scratch directory, so nothing finds a .env to fill the gaps with.
cd "$WORK/run"
bun --no-env-file "$REPO/src/scripts/dpms-data-scale-check.ts"
