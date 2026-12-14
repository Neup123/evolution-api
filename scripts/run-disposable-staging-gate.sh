#!/bin/bash
set -Eeuo pipefail

hold="${EVOLUTION_FIXTURE_EVIDENCE_HOLD:-900}"
[[ "$hold" =~ ^[0-9]+$ ]]
root=""
pg_started=0
redis_started=0
finish() {
  result=$?
  trap - EXIT INT TERM
  set +e
  if [[ "$redis_started" == 1 ]]; then
    redis-cli -p 56379 shutdown nosave >/dev/null || result=1
  fi
  if [[ "$pg_started" == 1 ]]; then
    su-exec postgres pg_ctl -D "$root/data" -w stop >/dev/null || result=1
  fi
  if [[ -n "$root" ]]; then
    rm -rf -- "$root" || result=1
  fi
  echo "STAGING_EXIT=$result"
  sleep "$hold" &
  wait $! || true
  exit "$result"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
test ! -e .env
[[ "${SOURCE_REVISION:-}" =~ ^[a-f0-9]{40}$ ]]
echo "STAGING_SOURCE=$SOURCE_REVISION"
root=$(mktemp -d /tmp/evolution-staging.XXXXXX)
chown postgres:postgres "$root"
install -d -o postgres -g postgres "$root/data" "$root/socket"
echo STAGING_SETUP=postgres-init
su-exec postgres initdb -D "$root/data" --auth-local=trust --auth-host=trust >/dev/null
su-exec postgres pg_ctl -D "$root/data" -o "-h 127.0.0.1 -p 5432 -k $root/socket" -w start >/dev/null
pg_started=1
su-exec postgres createdb -h 127.0.0.1 -U postgres evolution_test
echo STAGING_SETUP=redis-start
redis-server --bind 127.0.0.1 --port 56379 --save "" --appendonly no --daemonize yes
redis_started=1
redis-cli -p 56379 ping | grep -qx PONG
echo STAGING_SETUP=http-browser
node scripts/test-staging-http.mjs --disposable --manager-browser
