#!/usr/bin/env bash
# SMLPOS one-time enrollment gate. Used ONLY as a forced SSH command for the
# restricted "smlpos-enroll-once" key. It can: report status, enroll the Seed PC
# (once), create the first admin (once, only if no users), and lock seeding
# (which also removes the key). Nothing else is reachable through this key.
set -euo pipefail
DEPLOY=/opt/pos/staging
ENV="$DEPLOY/.env"
AUTH="$HOME/.ssh/authorized_keys"
UUID7='^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
HEX64='^[0-9a-f]{64}$'

cmd="${SSH_ORIGINAL_COMMAND:-}"
verb="${cmd%% *}"
rest=""
[[ "$cmd" == *" "* ]] && rest="${cmd#* }"

getenv() { grep -E "^$1=" "$ENV" 2>/dev/null | head -1 | cut -d= -f2- || true; }
upsert() {
  if grep -qE "^$1=" "$ENV"; then sed -i "s|^$1=.*|$1=$2|" "$ENV"; else printf '\n%s=%s\n' "$1" "$2" >> "$ENV"; fi
}
usercount() {
  cd "$DEPLOY"
  docker compose exec -T postgres psql -U pos_api -d pos -tAc 'SELECT count(*) FROM app_users' | tr -d '[:space:]'
}
recreate_api() {
  cd "$DEPLOY"
  docker compose up -d --no-deps api >/dev/null 2>&1
  for _ in $(seq 1 30); do
    if curl -fsS http://127.0.0.1:13000/health >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  echo "API_NOT_HEALTHY"; return 1
}

case "$verb" in
  status)
    pc3="$(getenv PC3_DEVICE_ID)"; [[ -z "$pc3" ]] && pc3="none"
    seed="$(getenv SEED_PRODUCTION_ENABLED)"; [[ -z "$seed" ]] && seed="false"
    health="down"; curl -fsS http://127.0.0.1:13000/health >/dev/null 2>&1 && health="ok"
    echo "pc3=$pc3 users=$(usercount) seed=$seed health=$health"
    ;;
  enroll)
    id="${rest%% *}"; hash="${rest#* }"
    if [[ ! "$id" =~ $UUID7 || ! "$hash" =~ $HEX64 ]]; then echo "INVALID_ARGS"; exit 2; fi
    current="$(getenv PC3_DEVICE_ID)"
    if [[ -n "$current" ]]; then
      if [[ "$current" == "$id" && "$(getenv PC3_SECRET_SHA256)" == "$hash" ]]; then echo "ALREADY_ENROLLED_SAME"; exit 0; fi
      echo "ALREADY_ENROLLED_OTHER"; exit 3
    fi
    upsert PC3_DEVICE_ID "$id"
    upsert PC3_SECRET_SHA256 "$hash"
    upsert SEED_PRODUCTION_ENABLED true
    recreate_api
    echo "ENROLLED"
    ;;
  create-admin)
    if [[ "$(usercount)" != "0" ]]; then echo "USERS_EXIST"; exit 4; fi
    payload="$(head -c 2000)"
    cd "$DEPLOY"
    printf '%s' "$payload" | docker compose exec -T api node src/admin.ts create-user
    echo "ADMIN_CREATED"
    ;;
  lock-seed)
    upsert SEED_PRODUCTION_ENABLED false
    recreate_api
    sed -i '/smlpos-enroll-once/d' "$AUTH"
    echo "SEED_LOCKED_KEY_REVOKED"
    ;;
  *)
    echo "DENIED"; exit 1
    ;;
esac
