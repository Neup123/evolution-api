#!/bin/bash
set -euo pipefail
test ! -e .env
test -n "${SOURCE_COMMIT:-}"
# Fresh, private temporary database; never use the image's persistent data directory.
datadir=$(mktemp -d)
chown mysql:mysql "$datadir"
socket="$datadir/mysql.sock"
mysqld --initialize-insecure --user=mysql --datadir="$datadir"
mysqld --user=mysql --datadir="$datadir" --bind-address=127.0.0.1 --port=3306 --socket="$socket" --pid-file="$datadir/mysql.pid" --mysqlx=OFF &
pid=$!
cleanup() { mysqladmin --socket="$socket" -uroot shutdown >/dev/null 2>&1 || kill "$pid" 2>/dev/null || true; }
trap cleanup EXIT
for i in $(seq 1 90); do
  mysqladmin --socket="$socket" -uroot ping >/dev/null 2>&1 && break
  kill -0 "$pid"
  sleep 1
done
mysql --socket="$socket" -uroot -e 'CREATE DATABASE evolution_test'
set +e
node scripts/test-provider-parity.mjs --disposable-compose --container-source --loopback --mysql-only
result=$?
echo "DISPOSABLE_MYSQL_GATE_EXIT=$result"
cleanup
trap - EXIT
sleep 600
exit "$result"
