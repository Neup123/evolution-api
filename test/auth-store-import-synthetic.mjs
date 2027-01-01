// Run only with an isolated loopback PostgreSQL service containing synthetic data.
// This does not connect to WhatsApp or verify a real account can resume without QR.
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { initAuthCreds, openPostgresAuthStore, BufferJSON } from 'baileys';
const url = process.env.AUTH_SHADOW_URL;
if (process.env.AUTH_SHADOW_ISOLATED !== '1' || url !== 'postgresql://shadow_test@127.0.0.1:5432/shadow_test') throw new Error('Disposable loopback shadow database required');
const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 10000, query_timeout: 10000 });
let store;
try {
  const creds = initAuthCreds();
  creds.me = { id: '15550000000:1@s.whatsapp.net', name: 'synthetic-only' };
  creds.account = { details: Buffer.alloc(16, 1), accountSignature: Buffer.alloc(64, 2), accountSignatureKey: Buffer.alloc(32, 3), deviceSignature: Buffer.alloc(64, 4) };
  creds.syntheticUnknownField = { sentinel: 'shadow-import' };
  const before = JSON.stringify(creds, BufferJSON.replacer);
  const keys = { async *list() {}, async get() { return {}; }, async set() {} };
  store = await openPostgresAuthStore({ pool });
  await store.importAccount('synthetic-import', { creds, keys });
  assert.equal(JSON.stringify(creds, BufferJSON.replacer), before, 'source credentials changed');
  const imported = await store.account('synthetic-import', { readOnly: true });
  assert.deepEqual(imported.state.creds.syntheticUnknownField, { sentinel: 'shadow-import' });
  assert.equal(imported.state.creds.me.id, creds.me.id);
  await imported.close();
  await assert.rejects(() => store.importAccount('synthetic-import', { creds, keys }));
  assert.equal(JSON.stringify(creds, BufferJSON.replacer), before, 'failed second import changed source');
  console.log('SHADOW_PASS: synthetic import retained source, identity and unknown field');
} finally {
  if (store) await store.close();
  await pool.end();
}
