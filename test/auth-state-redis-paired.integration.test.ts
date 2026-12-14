import assert from 'node:assert/strict';
import { BufferJSON } from 'baileys';
import { isDeepStrictEqual } from 'node:util';
import { performance } from 'node:perf_hooks';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { configService } from '../src/config/env.config';
import { RedisCache } from '../src/cache/rediscache';
import { redisClient } from '../src/cache/rediscache.client';
import { CacheService } from '../src/api/services/cache.service';
import { useMultiFileAuthStateRedisDb } from '../src/utils/use-multi-file-auth-state-redis-db';

async function run() {
  const phase = process.argv[2];
  const prefix = 'synthetic-baileys-auth-paired';
  assert.equal(process.env.CACHE_REDIS_URI, 'redis://127.0.0.1:56379');
  assert.equal(process.env.CACHE_REDIS_PREFIX_KEY, prefix);
  assert.ok(['baseline', 'candidate', 'rollback'].includes(phase));
  const engine = new RedisCache(configService, 'paired');
  const cache = new CacheService(engine);
  const client = redisClient.getConnection();
  const instance = 'isolated-paired-fixture';
  const raw = engine.buildKey(instance);
  const prekeys = Object.fromEntries(Array.from({ length: 812 }, (_, i) => [String(i+1), {
    private: Buffer.alloc(32, i % 256), public: Buffer.alloc(32, (i+1) % 256),
  }]));
  const keys = Object.keys(prekeys);
  const times: { writeMs: number; readMs: number }[] = [];
  try {
    await client.ping();
    if (phase === 'baseline') {
      assert.equal(await client.exists(raw), 0);
    } else {
      assert.equal(await client.hLen(raw), 813);
    }
    const auth = await useMultiFileAuthStateRedisDb(instance, cache);
    if (phase !== 'baseline') {
      assert.equal(auth.state.creds.registered, true);
      assert.equal(auth.state.creds.nextPreKeyId, phase === 'candidate' ? 813 : 814);
      assert.ok(isDeepStrictEqual(await auth.state.keys.get('pre-key', keys), prekeys), 'previous-version prekey mismatch');
    }
    if (phase !== 'rollback') {
      auth.state.creds.registered = true;
      auth.state.creds.nextPreKeyId = phase === 'baseline' ? 813 : 814;
      await auth.saveCreds();
      for (let i=0;i<6;i++) {
        const start = performance.now();
        await auth.state.keys.set({ 'pre-key': prekeys });
        const written = performance.now();
        const read = await auth.state.keys.get('pre-key', keys);
        const ended = performance.now();
        assert.ok(isDeepStrictEqual(read, prekeys), 'written prekey mismatch');
        if (i>0) times.push({writeMs: written-start, readMs: ended-written});
      }
      assert.equal(await client.hLen(raw), 813);
      assert.equal(await client.ttl(raw), -1);
    }
    const restarted = await useMultiFileAuthStateRedisDb(instance, cache);
    const expectedStored = JSON.parse(JSON.stringify(auth.state.creds, BufferJSON.replacer), BufferJSON.reviver);
    assert.ok(isDeepStrictEqual(restarted.state.creds, expectedStored), 'persisted credential round-trip mismatch');
    assert.ok(isDeepStrictEqual(await restarted.state.keys.get('pre-key', keys), prekeys), 'restarted prekey mismatch');
    console.log('PAIRED_REDIS_AUTH ' + JSON.stringify({
      phase, revision: execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
      lockSha256: createHash('sha256').update(readFileSync('package-lock.json')).digest('hex'),
      node: process.version, count: keys.length, times, restart: true, hashFields: 813,
    }));
    if (phase === 'rollback') await client.del(raw);
  } finally { await client.quit(); }
}
run().catch(error => { console.error('PAIRED_REDIS_AUTH_FAILED', error?.name, String(error?.message ?? '').split('\n')[0]); process.exitCode = 1; });
