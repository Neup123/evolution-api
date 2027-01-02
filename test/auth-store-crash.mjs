// A synthetic unpaired account and a disposable CI-only database, with no socket.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Pool } from 'pg';
import { cleanupCrashArtifacts } from './support/shadow-crash-cleanup.mjs';
import { openPostgresAuthStore } from 'baileys';
const url = process.env.AUTH_SHADOW_URL;
if (process.env.GITHUB_ACTIONS !== 'true' || url !== 'postgresql://shadow_test@127.0.0.1:5432/shadow_test') throw new Error('Disposable shadow CI database required');
const childMode = process.argv[2] === '--child';
const pool = new Pool({ connectionString: url, application_name: childMode ? 'synthetic_shadow_writer' : 'synthetic_shadow_observer', connectionTimeoutMillis: 10000, query_timeout: 45000 });
const store = await openPostgresAuthStore({ pool });
if (childMode) {
  const account = await store.account('crash-fixture');
  account.state.creds.syntheticUnknownField = 'during-save-marker';
  await account.saveCreds();
  process.exit(2); // The parent must kill this process while its transaction is sleeping.
}
let child;
const created = { fn: false, trigger: false };
try {
  const initial = await store.account('crash-fixture');
  initial.state.creds.syntheticUnknownField = 'committed-before-crash';
  await initial.saveCreds();
  await initial.close();
  await pool.query(`CREATE FUNCTION shadow_delay_save() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.creds LIKE '%during-save-marker%' THEN PERFORM pg_sleep(30); END IF; RETURN NEW; END $$`);
  created.fn = true;
  await pool.query('CREATE TRIGGER shadow_delay BEFORE UPDATE ON baileys_sql_accounts FOR EACH ROW EXECUTE FUNCTION shadow_delay_save()');
  created.trigger = true;
  child = spawn(process.execPath, [new URL(import.meta.url).pathname, '--child'], { env: process.env, stdio: 'ignore' });
  let sleeping = false;
  for (let i = 0; i < 80; i++) {
    const result = await pool.query("SELECT 1 FROM pg_stat_activity WHERE application_name = 'synthetic_shadow_writer' AND wait_event = 'PgSleep'");
    if (result.rowCount) { sleeping = true; break; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(sleeping, true, 'child did not reach the in-transaction delay');
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  const [, signal] = await exited;
  assert.equal(signal, 'SIGKILL');
  const recovered = await store.account('crash-fixture');
  assert.equal(recovered.state.creds.syntheticUnknownField, 'committed-before-crash');
  await recovered.close();
  console.log('SHADOW_PASS: mid-save process death preserved prior committed synthetic field');
} finally {
  if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  let cleanupError;
  try { await cleanupCrashArtifacts(pool, created); } catch (error) { cleanupError = error; }
  await store.close().catch(() => {});
  await pool.end();
  if (cleanupError) throw cleanupError;
}
