#!/usr/bin/env bash
#
# Stands up a throwaway mongod and checks who may open what, now that ordinary
# staff sign in to the portal rather than only super admins. Tears it down after.
#
# Nothing here touches a configured database or system. backend/.env names the
# real ones, and both bun and src/config/env.ts would load it from the folder
# they start in — so the driver starts from a scratch directory with no .env,
# with --no-env-file, and every setting it needs is passed here, the real ones
# blank. The systems a launch asks ("has this person an account?") are a
# stand-in inside the driver. The driver refuses to start if it finds a real
# setting or anything but a scratch database on 127.0.0.1.
#
#   ./scripts/access-check.sh
#
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${ACCESS_MONGO_PORT:-27089}"
STANDIN_PORT="${ACCESS_STANDIN_PORT:-5189}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/access-check.XXXXXX")"

cleanup() {
  local code=$?
  mongod --dbpath "$WORK/db" --port "$PORT" --shutdown >/dev/null 2>&1 || true
  rm -rf "$WORK"
  exit $code
}
trap cleanup EXIT INT TERM

for port in "$PORT" "$STANDIN_PORT"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is already in use. Set ACCESS_MONGO_PORT / ACCESS_STANDIN_PORT." >&2
    exit 1
  fi
done

mkdir -p "$WORK/db" "$WORK/log" "$WORK/run"
mongod --dbpath "$WORK/db" --port "$PORT" --bind_ip 127.0.0.1 --fork --logpath "$WORK/log/mongod.log" >/dev/null

export MONGODB_URI="mongodb://127.0.0.1:$PORT/root-access-e2e"
export NODE_ENV=test
export JWT_SECRET="access-e2e-access-secret-0123456789abcdef"
export JWT_REFRESH_SECRET="access-e2e-refresh-secret-0123456789abcdef"
export CLIENT_URL="http://localhost:3100"
export SMTP_HOST="" SMTP_USER="" SMTP_PASS="" SMTP_EMAIL_FROM=""
export HRMS_API_URL="" HRMS_CLIENT_ID="" HRMS_INTEGRATION_SECRET="" HRMS_ORG_ID=""
# Every system Root knows, blank: the driver sets the six it uses, pointed at its stand-in.
for code in DELTA BANGLORE DRAW REMOTE FINANCE_HQ FINANCE_BANGLORE HRMS LMS MEDIA_ERP COMMISSION; do
  for field in APP_URL API_URL MONGODB_URI SSO_SECRET SERVICE_EMAIL REMOTE_ORG_ID; do
    export "${code}_${field}="
  done
done
export LEAD_TRAFFIC_SHEET_KEY="" TRAFFIC_WORKER=false BACKUP_WORKER=false MENTOR_KPI_WORKER=false POCKET_WORKER=false
export BACKUP_R2_ACCESS_KEY_ID="" BACKUP_R2_SECRET_ACCESS_KEY="" TV_MEDIA_R2_ACCESS_KEY_ID="" TV_MEDIA_R2_SECRET_ACCESS_KEY=""
export POCKET_API_KEY="" POCKET_WEBHOOK_SECRET=""
export E2E_STANDIN_PORT="$STANDIN_PORT"

# From the scratch directory, so nothing finds a .env to fill the gaps with.
cd "$WORK/run"
bun --no-env-file "$REPO/src/scripts/access-check.ts"
