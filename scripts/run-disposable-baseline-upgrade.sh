#!/bin/bash
set -Eeuo pipefail

# Single-use, local fixture state only. The test scripts independently verify
# the database data directory. Never accept a deployment connection URI.
provider="${1:-}"
hold="${EVOLUTION_FIXTURE_EVIDENCE_HOLD:-900}"
[[ "$hold" =~ ^[0-9]{1,3}$ ]] && (( 10#$hold <= 900 )) || { echo "Invalid fixture evidence hold" >&2; exit 2; }
hold=$((10#$hold))
root=""
pg_started=0
mysql_pid=""
mysql_socket=""
finish() {
  result=$?
  trap - EXIT INT TERM
  set +e
  if [[ "$pg_started" == 1 ]]; then
    runuser -u postgres -- pg_ctl -D "$root/data" -w stop >/dev/null || result=1
  fi
  if [[ -n "$mysql_pid" ]]; then
    if kill -0 "$mysql_pid" 2>/dev/null; then
      mysqladmin --protocol=socket --socket="$mysql_socket" -uroot shutdown >/dev/null 2>&1 || {
        kill "$mysql_pid" 2>/dev/null || true
        result=1
      }
    fi
    wait "$mysql_pid" 2>/dev/null || true
  fi
  if [[ -n "$root" ]]; then
    rm -rf -- "$root" || result=1
  fi
  echo "BASELINE_UPGRADE_EXIT=$result"
  # Bounded observation window for Coolify; CI retains its own terminal logs.
  sleep "$hold" &
  wait $! || true
  exit "$result"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
test ! -e .env
test "$(git rev-parse HEAD)" = "${TEST_SOURCE_REVISION:?Exact fixture revision required}"
echo "BASELINE_UPGRADE_SOURCE=$TEST_SOURCE_REVISION"
case "$provider" in
  postgresql)
    root=$(mktemp -d /tmp/evolution-pg-upgrade.XXXXXX)
    chown postgres:postgres "$root"
    install -d -o postgres -g postgres "$root/data" "$root/socket"
    runuser -u postgres -- initdb -D "$root/data" --auth-local=trust --auth-host=trust >/dev/null
    runuser -u postgres -- pg_ctl -D "$root/data" -o "-h 127.0.0.1 -p 5432 -k $root/socket" -w start >/dev/null
    pg_started=1
    EVOLUTION_DISPOSABLE_PG_ROOT="$root" node scripts/test-postgresql-baseline-upgrade.mjs --disposable-compose
    ;;
  mysql)
    root=$(mktemp -d /tmp/evolution-mysql-upgrade.XXXXXX)
    chown mysql:mysql "$root"
    install -d -o mysql -g mysql "$root/data"
    mysql_socket="$root/mysql.sock"
    mysqld --initialize-insecure --user=mysql --datadir="$root/data"
    mysqld --user=mysql --datadir="$root/data" --bind-address=127.0.0.1 --port=3306 --socket="$mysql_socket" --pid-file="$root/mysql.pid" --mysqlx=OFF &
    mysql_pid=$!
    for i in $(seq 1 90); do
      if mysqladmin --protocol=socket --socket="$mysql_socket" -uroot ping >/dev/null 2>&1; then break; fi
      kill -0 "$mysql_pid"
      sleep 1
    done
    mysqladmin --protocol=socket --socket="$mysql_socket" -uroot ping >/dev/null
    EVOLUTION_DISPOSABLE_MYSQL_ROOT="$root" node scripts/test-mysql-baseline-upgrade.mjs --disposable-compose
    ;;
  *) echo "Unsupported disposable provider" >&2; exit 2 ;;
esac
