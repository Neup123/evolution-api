import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { deployDatabase, readMysqlMigrationMetadata } from '../scripts/deploy-database.mjs';

const name = '20261211010000_direct_receipt_played_at';
const sql = 'SELECT 1;\n';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'mysql-deploy-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const migration = join(root, 'prisma', 'mysql-migrations', name);
  mkdirSync(migration, { recursive: true });
  writeFileSync(join(migration, 'migration.sql'), sql);
  writeFileSync(join(root, 'prisma', 'mysql-schema.prisma'), 'datasource db {}\n');
  const calls = [];
  let staged;
  const args = {
    provider: 'mysql', root,
    runPrisma: async (argv) => {
      calls.push(argv[0]);
      if (argv[0] === 'migrate') {
        staged = dirname(argv[3]);
        assert.equal(readFileSync(join(staged, 'migrations', name, 'migration.sql'), 'utf8'), sql);
      }
    },
    readMetadata: async () => { calls.push('metadata'); return { tables: [], rows: [] }; },
    runExistingProvider: () => { calls.push('existing-provider'); },
  };
  return { args, calls, getStaged: () => staged };
}
test('fresh MySQL generates client, reads metadata, deploys and removes staged tree', async (t) => {
  const { args, calls, getStaged } = fixture(t);
  await deployDatabase(args);
  assert.deepEqual(calls, ['generate', 'metadata', 'migrate']);
  assert.ok(getStaged());
  assert.equal(existsSync(getStaged()), false);
});
test('existing valid migration history runs without rewriting source', async (t) => {
  const { args, calls } = fixture(t);
  args.readMetadata = async () => ({ tables: ['_prisma_migrations'], rows: [{ migration_name: name, checksum: createHash('sha256').update(sql).digest('hex'), finished_at: '2026-12-11', rolled_back_at: null }] });
  await deployDatabase(args);
  assert.deepEqual(calls, ['generate', 'migrate']);
});
test('unknown history blocks before migration execution', async (t) => {
  const { args, calls } = fixture(t);
  args.readMetadata = async () => ({ tables: ['Instance'], rows: [] });
  await assert.rejects(deployDatabase(args), /Nonempty database/);
  assert.deepEqual(calls, ['generate']);
});
test('metadata connection failure blocks before migration execution', async (t) => {
  const { args, calls } = fixture(t);
  args.readMetadata = async () => { throw new Error('connection failed'); };
  await assert.rejects(deployDatabase(args), /connection failed/);
  assert.deepEqual(calls, ['generate']);
});
test('failed deploy still removes the temporary tree', async (t) => {
  const { args, getStaged } = fixture(t);
  const original = args.runPrisma;
  args.runPrisma = async (argv) => { await original(argv); if (argv[0] === 'migrate') throw new Error('failed'); };
  await assert.rejects(deployDatabase(args), /failed/);
  assert.ok(getStaged());
  assert.equal(existsSync(getStaged()), false);
});
test('PostgreSQL and PgBouncer use existing provider path; invalid provider is rejected', async (t) => {
  const { args, calls } = fixture(t);
  for (const provider of ['postgresql', 'psql_bouncer']) await deployDatabase({ ...args, provider });
  await assert.rejects(deployDatabase({ ...args, provider: 'unexpected' }), /Unsupported/);
  assert.deepEqual(calls, ['existing-provider', 'existing-provider']);
});
test('metadata reads only fixed SELECT statements and omits migration logs', async () => {
  const queries = [];
  const client = { $queryRaw: async (strings, ...values) => {
    assert.equal(values.length, 0);
    queries.push(strings.join(''));
    return queries.length === 1 ? [{ name: '_prisma_migrations' }] : [{ migration_name: name }];
  } };
  assert.deepEqual(await readMysqlMigrationMetadata(client), { tables: ['_prisma_migrations'], rows: [{ migration_name: name }] });
  assert.equal(queries.length, 2);
  assert.ok(queries.every((q) => q.startsWith('SELECT ')));
  assert.ok(!queries[1].includes('logs'));
});
test('fresh schema does not query a missing history table', async () => {
  let calls = 0;
  const client = { $queryRaw: async () => { calls++; return []; } };
  assert.deepEqual(await readMysqlMigrationMetadata(client), { tables: [], rows: [] });
  assert.equal(calls, 1);
});
