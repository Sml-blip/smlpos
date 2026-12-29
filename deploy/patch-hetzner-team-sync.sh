#!/usr/bin/env bash
# SMLPOS Team Sync — One-step Hetzner Server Patch & Rollout Helper
# Usage on Hetzner VPS (inside repo root or deploy/ parent):
#   1) Initial Seed PC enrollment + open one-time seed window:
#      bash deploy/patch-hetzner-team-sync.sh --seed-pc-id <UUIDv7> --seed-pc-hash <64-hex> --enable-initial-seed
#   2) Right after Seed PC finishes initial seed (locks seed off, keeps live Team Sync ON):
#      bash deploy/patch-hetzner-team-sync.sh --lock-seed

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="$SCRIPT_DIR"
ENV_FILE="$DEPLOY_DIR/.env"

SEED_PC_ID=""
SEED_PC_HASH=""
MODE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --seed-pc-id)   SEED_PC_ID="${2:-}"; shift 2 ;;
    --seed-pc-hash) SEED_PC_HASH="${2:-}"; shift 2 ;;
    --enable-initial-seed) MODE="seed-open"; shift ;;
    --lock-seed)    MODE="seed-lock"; shift ;;
    *) echo "Unknown flag: $1" >&2; exit 2 ;;
  esac
done

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: Missing $ENV_FILE on Hetzner." >&2
  exit 1
fi

upsert_env() {
  local key="$1" val="$2"
  if grep -qE "^${key}=" "$ENV_FILE"; then
    sed -i "s|^${key}=.*|${key}=${val}|" "$ENV_FILE"
  else
    printf '\n%s=%s\n' "$key" "$val" >> "$ENV_FILE"
  fi
}

if [[ -n "$SEED_PC_ID" || -n "$SEED_PC_HASH" ]]; then
  if [[ ! "$SEED_PC_ID" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-7[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$ ]]; then
    echo "ERROR: --seed-pc-id must be a valid UUIDv7." >&2
    exit 2
  fi
  if [[ ! "$SEED_PC_HASH" =~ ^[0-9a-f]{64}$ ]]; then
    echo "ERROR: --seed-pc-hash must be a lowercase 64-character SHA-256 hex digest." >&2
    exit 2
  fi
  upsert_env "PC3_DEVICE_ID" "${SEED_PC_ID,,}"
  upsert_env "PC3_SECRET_SHA256" "$SEED_PC_HASH"
fi

echo "==> [1/4] Backing up PostgreSQL database before patching..."
BACKUP_DIR="$DEPLOY_DIR/backups"
mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
cd "$DEPLOY_DIR"
docker compose exec -T postgres pg_dump -U postgres -d pos -Fc > "$BACKUP_DIR/pos-pre-teamsync-$STAMP.dump"
echo "    Saved DB dump: $BACKUP_DIR/pos-pre-teamsync-$STAMP.dump"

echo "==> [2/4] Applying additive Team Sync migrations..."
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U pos_api -d pos < "$DEPLOY_DIR/api/migrations/20261226_device_approval.sql"
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U pos_api -d pos < "$DEPLOY_DIR/api/migrations/20261227_team_users.sql"
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U pos_api -d pos < "$DEPLOY_DIR/api/migrations/20261227_device_invites.sql"

echo "==> [3/4] Updating environment gates ($MODE)..."
upsert_env "MIN_CLIENT_VERSION" "1.9.1039"
upsert_env "STAGING_ONLY" "false"
upsert_env "LIVE_WRITES_ENABLED" "false"
upsert_env "SYNC2_ENABLED" "true"
upsert_env "SYNC2_PUSH_ENABLED" "true"
upsert_env "SYNC2_ALLOW_PRODUCTION_WRITES" "true"

if [[ "$MODE" == "seed-open" ]]; then
  upsert_env "SEED_PRODUCTION_ENABLED" "true"
else
  upsert_env "SEED_PRODUCTION_ENABLED" "false"
fi

echo "==> [4/4] Rebuilding and restarting API container..."
docker compose up -d --build api

for i in {1..20}; do
  if HEALTH="$(curl -fsS http://127.0.0.1:13000/health 2>/dev/null)"; then
    echo "    API healthy: $HEALTH"
    exit 0
  fi
  sleep 2
done

echo "ERROR: API healthcheck did not pass in time." >&2
docker compose logs --tail=40 api
exit 1
