import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkHistory } from './check-mysql-migration-history.mjs';

// Only original, successfully applied v5.5.2 bytes are allowed as alternatives.
// Never execute these historical variants on a fresh MySQL database.
const legacyChecksums = Object.freeze({
  '20260914020000_recipient_engagement': 'd8a1f2df0198365f5835534df246459e61874f14cf30b199715694896aaae448',
  '20260916020000_fuzzy_duplicate_similarity': '6e2c44bd40a6546ae9db866ed5e28deeded0c8d4021ccb2baef1b0a226f6617a',
});
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

// Prepare a private disposable migration tree; source files and database history
// are never modified. The caller must dispose it, including on migration failure.
export function prepareMysqlMigrationTree({ root, rows, tables }) {
  if (!Array.isArray(rows) || !Array.isArray(tables) || tables.some((name) => typeof name !== 'string')) {
    throw new Error('Invalid MySQL schema metadata');
  }
  const existing = rows.length > 0;
  if (!existing && tables.some((name) => name !== '_prisma_migrations')) {
    throw new Error('Nonempty database without applied migration history');
  }
  if (existing && !tables.includes('_prisma_migrations')) throw new Error('Missing migration history table');
  const source = resolve(root, 'prisma');
  const directory = mkdtempSync(join(tmpdir(), 'evolution-mysql-migrations-'));
  const migrations = join(directory, 'migrations');
  const schema = join(directory, 'schema.prisma');
  const variants = [];
  try {
    cpSync(join(source, 'mysql-migrations'), migrations, { recursive: true, errorOnExist: true, force: false });
    cpSync(join(source, 'mysql-schema.prisma'), schema, { errorOnExist: true, force: false });
    for (const [name, checksum] of Object.entries(legacyChecksums)) {
      const matches = rows.filter((row) => row?.migration_name === name && row.finished_at !== null && row.rolled_back_at === null && typeof row.checksum === 'string' && row.checksum.toLowerCase() === checksum);
      if (!matches.length) continue;
      const bytes = readFileSync(join(source, 'mysql-history-v5.5.2', name, 'migration.sql'));
      if (sha256(bytes) !== checksum) throw new Error('Historical migration variant integrity failure');
      writeFileSync(join(migrations, name, 'migration.sql'), bytes);
      variants.push(name);
    }
    const history = existing ? checkHistory(rows, migrations) : null;
    if (history && !history.ok) throw new Error('Existing MySQL migration history requires review');
    return { directory, schema, variants, history, dispose: () => rmSync(directory, { recursive: true, force: true }) };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
