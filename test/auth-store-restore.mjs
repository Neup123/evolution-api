// Read only the disposable restored CI database; never open a WhatsApp socket.
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { openPostgresAuthStore } from 'baileys';
const url = process.env.AUTH_SHADOW_RESTORE_URL;
if (process.env.GITHUB_ACTIONS !== 'true' || url !== 'postgresql://shadow_test@127.0.0.1:5432/shadow_restore') throw new Error('Disposable shadow restore database required');
const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 10000, query_timeout: 10000 });
let store;
try {
  store = await openPostgresAuthStore({ pool });
  const account = await store.account('crash-fixture', { readOnly: true });
  assert.equal(account.state.creds.syntheticUnknownField, 'committed-before-crash');
  await account.close();
  console.log('SHADOW_PASS: synthetic backup restored and read through auth store');
} finally {
  if (store) await store.close();
  await pool.end();
}
