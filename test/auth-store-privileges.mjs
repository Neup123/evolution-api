// Isolated PostgreSQL permissions probe; no real authentication data or socket.
import assert from 'node:assert/strict';
import { Pool } from 'pg';
const url = process.env.AUTH_SHADOW_URL;
if (process.env.GITHUB_ACTIONS !== 'true' || url !== 'postgresql://shadow_test@127.0.0.1:5432/shadow_test') throw new Error('Disposable shadow CI database required');
const admin = new Pool({ connectionString: url, connectionTimeoutMillis: 10000, query_timeout: 10000 });
let reader;
try {
  await admin.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  await admin.query('CREATE ROLE shadow_reader LOGIN');
  await admin.query('GRANT USAGE ON SCHEMA public TO shadow_reader');
  await admin.query('GRANT SELECT ON TABLE baileys_sql_accounts TO shadow_reader');
  reader = new Pool({ connectionString: 'postgresql://shadow_reader@127.0.0.1:5432/shadow_test', connectionTimeoutMillis: 10000, query_timeout: 10000 });
  const rows = await reader.query("SELECT id FROM baileys_sql_accounts WHERE id = 'crash-fixture'");
  assert.equal(rows.rowCount, 1);
  await assert.rejects(() => reader.query("UPDATE baileys_sql_accounts SET owner = owner WHERE id = 'crash-fixture'"), error => error.code === '42501');
  await assert.rejects(() => reader.query('CREATE TABLE shadow_denied (id integer)'), error => error.code === '42501');
  console.log('SHADOW_PASS: synthetic reader can select but cannot update or create');
} finally {
  if (reader) await reader.end();
  await admin.query('DROP OWNED BY shadow_reader').catch(() => {});
  await admin.query('DROP ROLE IF EXISTS shadow_reader').catch(() => {});
  await admin.end();
}
