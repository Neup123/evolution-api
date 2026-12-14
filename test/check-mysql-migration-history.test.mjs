import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { checkHistory } from '../scripts/check-mysql-migration-history.mjs';

const names = ['20260914020000_recipient_engagement', '20260916020000_fuzzy_duplicate_similarity', '20261211010000_direct_receipt_played_at'];
const sql = ['SELECT 1;\n', 'SELECT 2;\n', 'SELECT 3;\n'];
const digest = (s) => createHash('sha256').update(s).digest('hex');
const row = (i, extra = {}) => ({ migration_name: names[i], checksum: digest(sql[i]), finished_at: '2026-09-16T00:00:00Z', rolled_back_at: null, ...extra });
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'mysql-history-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'prisma', 'mysql-migrations');
  mkdirSync(dir, { recursive: true });
  names.forEach((name, i) => {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, 'migration.sql'), sql[i]);
  });
  return { root, dir };
}

test('matching existing history allows only later migrations', (t) => {
  const { dir } = fixture(t);
  const result = checkHistory([row(0), row(1)], dir);
  assert.equal(result.ok, true);
  assert.equal(result.applied, 2);
  assert.deepEqual(result.pending, [names[2]]);
});
test('rejects both changed historical checksums', (t) => {
  const { dir } = fixture(t);
  const result = checkHistory([row(0, { checksum: digest('old 1') }), row(1, { checksum: digest('old 2') })], dir);
  assert.equal(result.ok, false);
  assert.deepEqual(result.findings.map((f) => f.reason), ['checksum-mismatch', 'checksum-mismatch']);
});
test('rejects migration missing from candidate', (t) => {
  const { dir } = fixture(t);
  assert.ok(checkHistory([row(0, { migration_name: '20260913000000_missing' })], dir).findings.some((f) => f.reason === 'missing-candidate-migration'));
});
test('rejects unfinished migration and duplicate successful rows', (t) => {
  const { dir } = fixture(t);
  const result = checkHistory([row(0), row(0), row(1, { finished_at: null })], dir);
  assert.equal(result.ok, false);
  assert.deepEqual(result.findings.map((f) => f.reason), ['duplicate-applied-migration', 'unfinished-migration']);
});
test('rolled-back attempt is not mistaken for a successful migration', (t) => {
  const { dir } = fixture(t);
  assert.equal(checkHistory([row(0), row(1, { finished_at: null, rolled_back_at: '2026-09-17' }), row(1)], dir).ok, true);
  assert.equal(checkHistory([row(0, { finished_at: null, rolled_back_at: '2026-09-17' })], dir).ok, false);
});
test('rejects gaps in historical migration order', (t) => {
  const { dir } = fixture(t);
  assert.deepEqual(checkHistory([row(0), row(2)], dir).findings, [{ name: names[1], reason: 'historical-migration-gap' }]);
});
test('rejects malformed or absent history', (t) => {
  const { dir } = fixture(t);
  for (const input of [[], null, {}, [row(0, { checksum: 'bad' })], [row(0, { migration_name: '../secret' })], [row(0, { finished_at: undefined })]]) {
    assert.throws(() => checkHistory(input, dir));
  }
});
test('CLI returns distinct success, mismatch and invalid-input exits', (t) => {
  const { root } = fixture(t);
  const path = join(root, 'metadata.json');
  const script = fileURLToPath(new URL('../scripts/check-mysql-migration-history.mjs', import.meta.url));
  const run = (input) => {
    writeFileSync(path, input);
    return spawnSync(process.execPath, [script, path], { cwd: root, encoding: 'utf8' });
  };
  assert.equal(run(JSON.stringify([row(0), row(1)])).status, 0);
  assert.equal(run(JSON.stringify([row(0, { checksum: digest('old') })])).status, 1);
  const invalid = run('PRIVATE_MARKER_INVALID_JSON');
  assert.equal(invalid.status, 2);
  assert.ok(!`${invalid.stdout}${invalid.stderr}`.includes('PRIVATE_MARKER'));
});
