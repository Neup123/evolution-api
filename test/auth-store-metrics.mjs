// A single disposable CI observation, not a production benchmark.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { Pool } from 'pg';
import { openPostgresAuthStore } from 'baileys';
const url = process.env.AUTH_SHADOW_URL;
if (process.env.GITHUB_ACTIONS !== 'true' || url !== 'postgresql://shadow_test@127.0.0.1:5432/shadow_test') throw new Error('Disposable shadow CI database required');
const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 10000, query_timeout: 10000 });
let store;
const rssBefore = process.memoryUsage().rss;
const timed = async fn => { const start = performance.now(); const value = await fn(); return [value, performance.now() - start]; };
try {
  const [opened, openMs] = await timed(() => openPostgresAuthStore({ pool })); store = opened;
  const [account, accountMs] = await timed(() => store.account('metrics-fixture'));
  account.state.creds.syntheticUnknownField = 'metrics-only';
  const [, saveMs] = await timed(() => account.saveCreds());
  const [, accountCloseMs] = await timed(() => account.close());
  const [, storeCloseMs] = await timed(() => store.close()); store = undefined;
  const measurements = { openMs, accountMs, saveMs, accountCloseMs, storeCloseMs, rssBefore, rssAfter: process.memoryUsage().rss };
  for (const value of Object.values(measurements)) assert.ok(Number.isFinite(value) && value >= 0);
  console.log('SHADOW_METRICS_UNPAIRED_SYNTHETIC', JSON.stringify(measurements));
} finally {
  if (store) await store.close().catch(() => {});
  await pool.end();
}
