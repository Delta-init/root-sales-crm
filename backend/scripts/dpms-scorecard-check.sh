#!/usr/bin/env bash
#
# Stands up a throwaway mongod and checks DPMS Task 06: scorecard templates, the assignment engine, overrides, plan
# resolution, lifecycle, versioning and reproducibility, permissions, concurrency, bulk assignment and performance,
# through the services and the real routes, in grants mode. Tears it all down after.
#
# Nothing here touches a configured database or system.
#
#   ./scripts/dpms-scorecard-check.sh
#
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${DPMSSC_MONGO_PORT:-27324}"
API_PORT="${DPMSSC_API_PORT:-5330}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/dpms-scorecard-check.XXXXXX")"

cleanup() {
  local code=$?
  mongod --dbpath "$WORK/db" --port "$PORT" --shutdown >/dev/null 2>&1 || true
  rm -rf "$WORK"
  exit $code
}
trap cleanup EXIT INT TERM

for port in "$PORT" "$API_PORT"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is already in use. Set DPMSSC_MONGO_PORT / DPMSSC_API_PORT." >&2
    exit 1
  fi
done

mkdir -p "$WORK/db" "$WORK/log" "$WORK/run"
mongod --dbpath "$WORK/db" --port "$PORT" --bind_ip 127.0.0.1 --fork --logpath "$WORK/log/mongod.log" >/dev/null

export MONGODB_URI="mongodb://127.0.0.1:$PORT/root-dpms-scorecard-e2e"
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
export E2E_API_PORT="$API_PORT"
export DPMS_AUTHZ_MODE=grants
export DPMS_SOURCE_HOST_ALLOWLIST="" DPMS_SOURCE_DB_ALLOWLIST="" DPMS_DATA_WORKER=false
export DPMSSC_PEOPLE="${DPMSSC_PEOPLE:-5000}"

# From the scratch directory, so nothing finds a .env to fill the gaps with.
cd "$WORK/run"
bun --no-env-file "$REPO/src/scripts/dpms-scorecard-check.ts"
