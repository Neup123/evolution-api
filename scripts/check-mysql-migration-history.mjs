import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const safeName = /^[0-9]{14}_[a-zA-Z0-9_-]+$/;
const validHash = /^[a-f0-9]{64}$/i;
const timestampOrNull = (value) => value === null || (typeof value === 'string' && value.trim().length > 0);

// Read-only, conservative promotion gate. A checksum match is not schema parity.
// Input contains only Prisma migration metadata, never database credentials or logs.
export function checkHistory(rows, directory) {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('Non-empty existing migration history required');
  const migrations = new Map();
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    if (!item.isDirectory()) continue;
    if (!safeName.test(item.name)) throw new Error('Unexpected migration directory name');
    const sql = readFileSync(join(directory, item.name, 'migration.sql'));
    migrations.set(item.name, sha256(sql));
  }
  if (!migrations.size) throw new Error('No candidate migrations found');
  const applied = new Set();
  const findings = [];
  for (const row of rows) {
    if (!row || !safeName.test(row.migration_name || '') || !validHash.test(row.checksum || '') ||
        !timestampOrNull(row.finished_at) || !timestampOrNull(row.rolled_back_at)) {
      throw new Error('Invalid migration metadata');
    }
    const name = row.migration_name;
    if (row.rolled_back_at !== null) continue;
    if (row.finished_at === null) {
      findings.push({ name, reason: 'unfinished-migration' });
      continue;
    }
    if (applied.has(name)) findings.push({ name, reason: 'duplicate-applied-migration' });
    applied.add(name);
    const expected = migrations.get(name);
    if (!expected) findings.push({ name, reason: 'missing-candidate-migration' });
    else if (expected !== row.checksum.toLowerCase()) findings.push({ name, reason: 'checksum-mismatch' });
  }
  if (!applied.size) findings.push({ reason: 'no-applied-migrations' });
  const pending = [...migrations.keys()].filter((name) => !applied.has(name)).sort();
  const newestApplied = [...applied].sort().at(-1);
  if (newestApplied) {
    for (const name of pending) if (name < newestApplied) findings.push({ name, reason: 'historical-migration-gap' });
  }
  return { ok: findings.length === 0, applied: applied.size, pending, findings, excludes: ['database schema drift', 'SQL execution', 'migration data preservation', 'rollback'] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node scripts/check-mysql-migration-history.mjs <migration-metadata.json>');
    const result = checkHistory(JSON.parse(readFileSync(process.argv[2], 'utf8')), 'prisma/mysql-migrations');
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } catch {
    // Never echo supplied file contents or credentials.
    console.error('MySQL history preflight failed: unreadable or invalid migration metadata/files.');
    process.exitCode = 2;
  }
}
