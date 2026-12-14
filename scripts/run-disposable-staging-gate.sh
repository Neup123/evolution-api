#!/bin/bash
set -euo pipefail
test ! -e .env
test -n "${SOURCE_REVISION:-}"
pgdata=$(mktemp -d)
chown postgres:postgres "$pgdata"
mkdir -p /run/postgresql
chown postgres:postgres /run/postgresql
su-exec postgres initdb -D "$pgdata" --auth-local=trust --auth-host=trust >/dev/null
su-exec postgres pg_ctl -D "$pgdata" -o "-h 127.0.0.1 -p 5432" -w start >/dev/null
trap 'redis-cli -p 56379 shutdown nosave || true; su-exec postgres pg_ctl -D "$pgdata" -w stop || true; rm -rf "$pgdata"' EXIT
su-exec postgres createdb -h 127.0.0.1 evolution_test
redis-server --bind 127.0.0.1 --port 56379 --save "" --appendonly no --daemonize yes
set +e
node scripts/test-staging-http.mjs --disposable --manager-browser
result=$?
echo STAGING_EXIT=$result
redis-cli -p 56379 shutdown nosave
su-exec postgres pg_ctl -D "$pgdata" -w stop
rm -rf "$pgdata"
trap - EXIT
sleep 600
exit "$result"
