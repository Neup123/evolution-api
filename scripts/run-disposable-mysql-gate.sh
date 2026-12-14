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
mysql --socket="$socket" -uroot <<'SQL'
CREATE DATABASE evolution_test;
CREATE USER 'root'@'127.0.0.1' IDENTIFIED BY '';
GRANT ALL PRIVILEGES ON evolution_test.* TO 'root'@'127.0.0.1';
SQL
# Prove the same TCP connection and Prisma preflight used by the gate.
mysql --protocol=TCP -h 127.0.0.1 -P 3306 -uroot evolution_test -e 'SELECT 1 AS fixture_tcp_ready'
env -i PATH="$PATH" HOME="$HOME" DATABASE_PROVIDER=mysql DATABASE_CONNECTION_URI='mysql://root@127.0.0.1:3306/evolution_test' npm run db:generate
env -i PATH="$PATH" HOME="$HOME" DATABASE_PROVIDER=mysql DATABASE_CONNECTION_URI='mysql://root@127.0.0.1:3306/evolution_test' node --input-type=module -e '
  import { PrismaClient } from "@prisma/client";
  import { readMysqlMigrationMetadata } from "./scripts/deploy-database.mjs";
  import { prepareMysqlMigrationTree } from "./scripts/prepare-mysql-migration-tree.mjs";
  const client = new PrismaClient();
  try {
    const metadata = await readMysqlMigrationMetadata(client);
    const tree = prepareMysqlMigrationTree({root:process.cwd(),...metadata});
    tree.dispose();
    console.log("MYSQL_FIXTURE_PREFLIGHT_OK");
  } catch (error) {
    console.error("MYSQL_FIXTURE_PREFLIGHT_FAILED", error.name, error.code ?? "", String(error.message).replace(/mysql:\/\/[^\s]+/g,"[FIXTURE_DB_URI]"));
    process.exitCode = 1;
  } finally { await client.$disconnect(); }
' || echo MYSQL_FIXTURE_PREFLIGHT_DIAGNOSTIC_FAILED
set +e
node scripts/test-provider-parity.mjs --disposable-compose --container-source --loopback --mysql-only
result=$?
echo "DISPOSABLE_MYSQL_GATE_EXIT=$result"
cleanup
trap - EXIT
sleep 600
exit "$result"
