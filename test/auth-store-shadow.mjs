// Isolated synthetic unpaired state only. Never points at a production database.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Pool } from 'pg';
import { openPostgresAuthStore } from 'baileys';

const url = process.env.AUTH_SHADOW_URL;
if (process.env.GITHUB_ACTIONS !== 'true' || url !== 'postgresql://shadow_test@127.0.0.1:5432/shadow_test') {
  throw new Error('Shadow fixture requires the dedicated disposable CI database.');
}
const pool = new Pool({ connectionString: url, max: 3, connectionTimeoutMillis: 10000, query_timeout: 10000, idle_in_transaction_session_timeout: 10000 });
const store = await openPostgresAuthStore({ pool });
if (process.argv[2] === '--crash-child') {
  const account = await store.account('synthetic');
  account.state.creds.syntheticUnknownField = { sentinel: 'shadow-only' };
  await account.saveCreds();
  // Deliberately omit shutdown after the save has completed: process death closes DB connections.
  process.exit(0);
}
try {
  const first = await store.account('synthetic');
  first.state.creds.syntheticUnknownField = { sentinel: 'before-takeover' };
  await first.saveCreds();
  const child = spawnSync(process.execPath, [new URL(import.meta.url).pathname, '--crash-child'], { env: process.env, encoding: 'utf8', timeout: 60000 });
  assert.equal(child.status, 0, child.stderr);
  first.state.creds.syntheticUnknownField = { sentinel: 'stale' };
  await assert.rejects(() => first.saveCreds());
  const recovered = await store.account('synthetic');
  assert.deepEqual(recovered.state.creds.syntheticUnknownField, { sentinel: 'shadow-only' });
  await recovered.close();
  console.log('SHADOW_PASS: synthetic takeover, stale writer refusal and restart after acknowledged save');
} finally {
  await store.close().catch(() => {});
  await pool.end();
}
