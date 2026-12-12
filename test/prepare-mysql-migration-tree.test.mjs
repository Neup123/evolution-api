import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { prepareMysqlMigrationTree } from '../scripts/prepare-mysql-migration-tree.mjs';

const names = ['20260914020000_recipient_engagement', '20260916020000_fuzzy_duplicate_similarity', '20261211010000_direct_receipt_played_at'];
const archive = fileURLToPath(new URL('../prisma/mysql-history-v5.5.2', import.meta.url));
const current = ['SELECT 1;\n', 'SELECT 2;\n', 'SELECT 3;\n'];
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const old = (i) => readFileSync(join(archive, names[i], 'migration.sql'));
const row = (i, bytes = current[i], extra = {}) => ({ migration_name: names[i], checksum: hash(bytes), finished_at: '2026-09-16T00:00:00Z', rolled_back_at: null, ...extra });
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'mysql-tree-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prisma = join(root, 'prisma');
  const migrations = join(prisma, 'mysql-migrations');
  mkdirSync(migrations, { recursive: true });
  cpSync(archive, join(prisma, 'mysql-history-v5.5.2'), { recursive: true });
  writeFileSync(join(prisma, 'mysql-schema.prisma'), 'datasource db {}\n');
  writeFileSync(join(migrations, 'migration_lock.toml'), 'provider = "mysql"\n');
  names.forEach((name, i) => {
    mkdirSync(join(migrations, name));
    writeFileSync(join(migrations, name, 'migration.sql'), current[i]);
  });
  return { root, prisma, migrations };
}
const tables = ['_prisma_migrations', 'Instance'];
function prepare(t, root, rows, schemaTables = tables) {
  const tree = prepareMysqlMigrationTree({ root, rows, tables: schemaTables });
  t.after(tree.dispose);
  return tree;
}
const staged = (tree, i) => readFileSync(join(tree.directory, 'migrations', names[i], 'migration.sql'));

test('existing v5.5.2 checksums preserve exact original files and pending new SQL', (t) => {
  const { root, migrations } = fixture(t);
  const tree = prepare(t, root, [row(0, old(0)), row(1, old(1))]);
  assert.deepEqual(tree.variants, names.slice(0, 2));
  assert.deepEqual(tree.history.pending, [names[2]]);
  assert.deepEqual(staged(tree, 0), old(0));
  assert.deepEqual(staged(tree, 1), old(1));
  assert.equal(staged(tree, 2).toString(), current[2]);
  assert.equal(readFileSync(join(migrations, names[0], 'migration.sql'), 'utf8'), current[0]);
  assert.equal(readFileSync(join(tree.directory, 'migrations', 'migration_lock.toml'), 'utf8'), 'provider = "mysql"\n');
  assert.ok(existsSync(tree.schema));
  tree.dispose();
  assert.ok(!existsSync(tree.directory));
});
test('empty schema uses only corrected canonical migrations', (t) => {
  const { root } = fixture(t);
  const tree = prepare(t, root, [], []);
  assert.deepEqual(tree.variants, []);
  assert.equal(tree.history, null);
  names.forEach((_, i) => assert.equal(staged(tree, i).toString(), current[i]));
});
test('mixed known history selects only the successfully applied variant', (t) => {
  const { root } = fixture(t);
  const tree = prepare(t, root, [row(0, old(0)), row(1)]);
  assert.deepEqual(tree.variants, [names[0]]);
  assert.equal(staged(tree, 1).toString(), current[1]);
});
test('rolled-back legacy migration does not select old SQL', (t) => {
  const { root } = fixture(t);
  const tree = prepare(t, root, [row(0), row(1, old(1), { finished_at: null, rolled_back_at: '2026-09-17' })]);
  assert.deepEqual(tree.variants, []);
  assert.equal(staged(tree, 1).toString(), current[1]);
});
test('unknown checksum, failed migration and historical gap are blocked', (t) => {
  const { root } = fixture(t);
  for (const rows of [[row(0, 'unknown')], [row(0, current[0], { finished_at: null })], [row(0), row(2)]]) {
    assert.throws(() => prepareMysqlMigrationTree({ root, rows, tables }), /requires review/);
  }
});
test('unknown nonempty schema and missing history table are blocked', (t) => {
  const { root } = fixture(t);
  assert.throws(() => prepareMysqlMigrationTree({ root, rows: [], tables: ['Instance'] }), /Nonempty database/);
  assert.throws(() => prepareMysqlMigrationTree({ root, rows: [row(0)], tables: [] }), /Missing migration history table/);
});
test('tampered legacy variant is blocked', (t) => {
  const { root, prisma } = fixture(t);
  writeFileSync(join(prisma, 'mysql-history-v5.5.2', names[0], 'migration.sql'), 'tampered');
  assert.throws(() => prepareMysqlMigrationTree({ root, rows: [row(0, old(0))], tables }), /integrity failure/);
});
