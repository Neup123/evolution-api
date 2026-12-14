#!/bin/bash
set -euo pipefail
test ! -e .env
test -n "${SOURCE_COMMIT:-}"
# Use fresh, container-local temporary state. No external database, mounts, or credentials.
pgdata=$(mktemp -d)
chown postgres:postgres "$pgdata"
runuser -u postgres -- initdb -D "$pgdata" --auth-local=trust --auth-host=trust >/dev/null
runuser -u postgres -- pg_ctl -D "$pgdata" -o "-h 127.0.0.1 -p 5432" -w start >/dev/null
runuser -u postgres -- createdb -h 127.0.0.1 evolution_test
redis-server --bind 127.0.0.1 --port 56379 --save "" --appendonly no --daemonize yes
set +e
node scripts/test-provider-parity.mjs --disposable-compose --container-source --loopback --postgresql-only
result=$?
echo "DISPOSABLE_POSTGRES_GATE_EXIT=$result"
redis-cli -p 56379 shutdown nosave
runuser -u postgres -- pg_ctl -D "$pgdata" -w stop
# Keep log retrieval available for a bounded operator inspection window.
sleep 600
exit "$result"
