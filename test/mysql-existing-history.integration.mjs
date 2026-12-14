// Real MySQL integration fixture. The baseline schema is reconstructed from
// canonical SQL on current MySQL; Prisma resolve seeds ORIGINAL legacy history
// into an independent synthetic clone. No existing ledger is rewritten.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

assert(process.argv.includes('--disposable-mysql'), 'Explicit disposable fixture required');
assert(!existsSync('.env'), 'Refusing a checkout containing .env');
assert(!process.env.DATABASE_CONNECTION_URI && !process.env.DATABASE_URL && !process.env.MYSQL_PWD, 'Refusing inherited database configuration');
const baseline = 'ddc6e9c65d429bf53adffff6866916cabc06925d';
const require = createRequire(import.meta.url);
const prisma = require.resolve('prisma/build/index.js');
const root = process.cwd();
const temp = mkdtempSync(join(tmpdir(), 'evolution-mysql-upgrade-fixture-'));
const prefix = 'evolution_fixture_' + randomBytes(8).toString('hex');
const source = prefix + '_baseline';
const upgrade = prefix + '_upgrade';
const fresh = prefix + '_fresh';
const owned = [];
const mysqlArgs = ['--no-defaults', '--protocol=TCP', '--host=127.0.0.1', '--port=3306', '--user=root'];
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => ['PATH','HOME','USER','LOGNAME','LANG','LC_ALL','TZ','TMPDIR','TERM','CI','HUSKY'].includes(k)));
function mysql(sql, database) {
  return execFileSync('mysql', [...mysqlArgs, '--batch', '--skip-column-names', ...(database ? ['--database', database] : [])], { input: sql, encoding: 'utf8', env: cleanEnv, maxBuffer: 32 * 1024 * 1024 });
}
function create(name) {
  assert(name.startsWith(prefix));
  mysql('CREATE DATABASE ' + name + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;');
  owned.push(name);
}
function envFor(name) {
  assert(owned.includes(name));
  return { ...cleanEnv, DATABASE_PROVIDER: 'mysql', DATABASE_CONNECTION_URI: 'mysql://root@127.0.0.1:3306/' + name };
}
function cli(args, database) {
  return execFileSync(process.execPath, [prisma, ...args], { cwd: root, env: envFor(database), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}
function deploy(database) {
  return execFileSync('npm', ['run', 'db:deploy'], { cwd: root, env: envFor(database), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}
function history(database) {
  return new Map(mysql('SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name;', database).trim().split('\n').filter(Boolean).map((line) => line.split('\t')));
}
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
function git(args) { return execFileSync('git', args, { cwd: root, env: cleanEnv }); }
function buildTree(kind, paths) {
  const dir = join(temp, kind);
  const schema = join(dir, 'schema.prisma');
  mkdirSync(join(dir, 'migrations'), { recursive: true });
  writeFileSync(schema, git(['show', baseline + ':prisma/mysql-schema.prisma']));
  for (const path of paths) {
    const dest = join(dir, 'migrations', path.slice('prisma/mysql-migrations/'.length));
    mkdirSync(dirname(dest), { recursive: true });
    if (kind === 'corrected-baseline') copyFileSync(join(root, path), dest);
    else writeFileSync(dest, git(['show', baseline + ':' + path]));
  }
  return schema;
}
function verifyCandidate(name, before) {
  const after = history(name);
  const candidates = readdirSync(join(root, 'prisma', 'mysql-migrations'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.deepEqual([...after.keys()].sort(), candidates.sort());
  for (const [migration, checksum] of before) assert.equal(after.get(migration), checksum, 'Preserve prior checksum: ' + migration);
  for (const migration of candidates.filter((n) => !before.has(n))) assert.equal(after.get(migration), sha(readFileSync(join(root, 'prisma', 'mysql-migrations', migration, 'migration.sql'))));
  return after;
}
try {
  const paths = git(['ls-tree', '-r', '--name-only', baseline, '--', 'prisma/mysql-migrations']).toString().trim().split('\n');
  assert(paths.length > 2 && paths.every((p) => p.startsWith('prisma/mysql-migrations/')));
  const original = buildTree('original-baseline', paths);
  const corrected = buildTree('corrected-baseline', paths);
  const names = paths.filter((p) => p.endsWith('/migration.sql')).map((p) => p.split('/')[2]).sort();
  create(source);
  cli(['migrate', 'deploy', '--schema', corrected], source);
  mysql("INSERT INTO Instance (id,name,updatedAt) VALUES ('synthetic-sentinel','synthetic-sentinel',CURRENT_TIMESTAMP);", source);
  const dump = execFileSync('mysqldump', [...mysqlArgs, '--no-tablespaces', '--skip-triggers', '--ignore-table=' + source + '._prisma_migrations', source], { env: cleanEnv, maxBuffer: 32 * 1024 * 1024 });
  create(upgrade);
  execFileSync('mysql', [...mysqlArgs, '--database', upgrade], { input: dump, env: cleanEnv, maxBuffer: 32 * 1024 * 1024 });
  for (const name of names) cli(['migrate', 'resolve', '--applied', name, '--schema', original], upgrade);
  const before = history(upgrade);
  assert.equal(before.size, names.length);
  for (const name of names) assert.equal(before.get(name), sha(readFileSync(join(dirname(original), 'migrations', name, 'migration.sql'))));
  deploy(upgrade);
  const after = verifyCandidate(upgrade, before);
  assert.equal(mysql("SELECT COUNT(*) FROM Instance WHERE id='synthetic-sentinel' AND name='synthetic-sentinel';", upgrade).trim(), '1');
  deploy(upgrade);
  assert.deepEqual(history(upgrade), after);
  console.log('MYSQL_EXISTING_HISTORY_PASS ' + JSON.stringify({ prior: before.size, after: after.size, legacySeed: 'Prisma resolve on synthetic baseline clone', sentinel: true, repeated: true }));

  create(fresh);
  deploy(fresh);
  const freshHistory = verifyCandidate(fresh, new Map());
  deploy(fresh);
  assert.deepEqual(history(fresh), freshHistory);
  console.log('MYSQL_FRESH_HISTORY_PASS ' + JSON.stringify({ migrations: freshHistory.size, repeated: true }));
} finally {
  for (const database of owned.reverse()) mysql('DROP DATABASE ' + database + ';');
  rmSync(temp, { recursive: true, force: true });
}
