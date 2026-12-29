# Proposed only — DO NOT APPLY without approval

sync-staging.sml.boutique already has an OVH A record for 2.28.64.69.
No additional DNS write. Keep 23001 on IPv4 loopback. The current lab is disposable.
For this branch set JWT_ISSUER and SYNC_URL in deploy/docker-compose.staging.yml
to https://sync-staging.sml.boutique (see adjacent diff). Keep STAGING_ONLY=true.
The Host guard must stay enabled. The API expects localhost:3000 behind the proxy.
The Android 0.8 client expects a different API. Do not give it credentials for this branch.

## Network prerequisite

The shared Caddy runs in a container. Its 127.0.0.1 cannot reach host loopback.
Use a dedicated internal bridge with Caddy and only the staging API, alias
smlpos-lab-only, no database attached to this bridge. Retain the private
Postgres network, no published DB port. This requires separate review of the
network allowlist and timer cleanup (disconnect Caddy before teardown).
Never point to api:3000 on the production network. Keep the timer and watchdog.
Use a VPN-only source IP allowlist; replace the documentation IP before review.
With the example IP the rule intentionally denies normal clients.
Use synthetic accounts only. Do not expose the legacy /sync/upload route.
Verify certificate name, direct health JSON and that unapproved clients receive 403.
Withdraw the route before destroying staging. Never leave an orphan proxy to a reused IP.

## DO NOT RUN YET — on the host after separate approval and route review

Use an exclusive maintenance session. Stop on a changed checksum or a failed check.
Use an in-place write because the Caddyfile is a single-file bind mount.
Validate a candidate before changing the mounted file. Keep the backup private.

~~~bash
set -eu
umask 077
cfg=/opt/pos/staging/Caddyfile
test -f "$cfg" && test ! -L "$cfg"
work=$(mktemp -d /opt/smlpos-staging/tls.XXXXXXXX)
cp "$cfg" "$work/original"
cp "$cfg" "$work/candidate"
cat /opt/smlpos-staging/staging-site.caddy >> "$work/candidate"
proxy=pos-sync-staging-caddy-1
docker exec -i "$proxy" caddy validate --config - --adapter caddyfile < "$work/candidate"
cmp "$cfg" "$work/original"
cat "$work/candidate" > "$cfg"
docker exec "$proxy" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
curl --fail --max-time 10 https://sync-staging.sml.boutique/health
~~~

## DO NOT RUN YET — rollback in the same session

If the mounted file was partially written, inspect it against the backup before restoring.
On unrelated drift, stop and merge the rollback manually.

~~~bash
cmp "$cfg" "$work/candidate"
docker exec -i "$proxy" caddy validate --config - --adapter caddyfile < "$work/original"
cat "$work/original" > "$cfg"
docker exec "$proxy" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
cmp "$cfg" "$work/original"
~~~

Check existing sites after reload. Remove the dedicated bridge attachment and stop the
disposable project only after the rollback is confirmed.
