import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { BufferJSON, initAuthCreds } from 'baileys';
import { configService } from '../src/config/env.config';
import { RedisCache } from '../src/cache/rediscache';
import { redisClient } from '../src/cache/rediscache.client';
import { CacheService } from '../src/api/services/cache.service';
import { useMultiFileAuthStateRedisDb } from '../src/utils/use-multi-file-auth-state-redis-db';

async function run() {
  const uri = process.env.CACHE_REDIS_URI;
  const disposable = uri === 'redis://127.0.0.1:56379' ||
    (process.argv.includes('--disposable-compose') && uri === 'redis://redis-test:6379');
  if (!disposable || process.env.CACHE_REDIS_PREFIX_KEY !== 'synthetic-baileys-auth') {
    throw new Error('Disposable Redis fixture only');
  }
  const engine = new RedisCache(configService, 'fixture');
  const cache = new CacheService(engine);
  const client = redisClient.getConnection();
  const a = 'fixture-a-' + randomUUID();
  const b = 'fixture-b-' + randomUUID();
  const rawA = engine.buildKey(a);
  const rawB = engine.buildKey(b);
  const id = '123@lid_123@lid_message%5fA';
  const elapsed: Record<string, number> = {};
  async function measure(name: string, work: () => Promise<unknown>) {
    const start = performance.now();
    const result = await work();
    elapsed[name] = Math.round((performance.now() - start) * 100) / 100;
    return result;
  }
  try {
    await client.ping();
    const legacy = initAuthCreds();
    legacy.registered = true;
    const expectedLegacy = JSON.parse(JSON.stringify(legacy, BufferJSON.replacer), BufferJSON.reviver);
    // Exact two-layer encoding used by old CacheService + RedisCache.
    await client.hSet(rawA, 'creds', JSON.stringify(JSON.stringify(legacy, BufferJSON.replacer)));
    const legacyPreKey = { private: Buffer.alloc(32, 7), public: Buffer.alloc(32, 8) };
    await client.hSet(rawA, 'pre-key-1', JSON.stringify(JSON.stringify(legacyPreKey, BufferJSON.replacer)));
    const auth = await useMultiFileAuthStateRedisDb(a, cache);
    assert.ok(isDeepStrictEqual(auth.state.creds, expectedLegacy), 'legacy credential round-trip mismatch');
    assert.ok(isDeepStrictEqual((await auth.state.keys.get('pre-key', ['1']))['1'], legacyPreKey), 'legacy prekey mismatch');
    const prekeys = Object.fromEntries(Array.from({ length: 812 }, (_, i) => [String(i + 2), {
      private: Buffer.alloc(32, i % 256), public: Buffer.alloc(32, (i + 1) % 256),
    }]));
    await measure('prekeysWriteMs', () => auth.state.keys.set({ 'pre-key': prekeys }));
    const found = await measure('prekeysReadMs', () => auth.state.keys.get('pre-key', Object.keys(prekeys)));
    assert.ok(isDeepStrictEqual(found, prekeys), '812 prekey round-trip mismatch');
    const secret = { secret: Buffer.alloc(32, 9), timestampS: 100, expiresAtS: 200 };
    await auth.state.keys.set({ 'message-secret': { [id]: secret } } as any);
    const other = await useMultiFileAuthStateRedisDb(b, cache);
    await other.state.keys.set({ 'message-secret': { [id]: { ...secret, timestampS: 400 } } } as any);
    await other.saveCreds();
    await Promise.all([auth.saveCreds(), auth.saveCreds()]);
    const restarted = await useMultiFileAuthStateRedisDb(a, cache);
    assert.ok(isDeepStrictEqual(restarted.state.creds, expectedLegacy), 'restarted credentials mismatch');
    assert.ok(isDeepStrictEqual(await restarted.state.keys.get('message-secret' as any, [id]), { [id]: secret }), 'message-secret round-trip mismatch');
    const ids = [];
    for await (const value of (restarted.state.keys as any).listIds('message-secret')) ids.push(value);
    assert.deepEqual(ids, [id]);
    assert.equal(await client.hLen(rawA), 815, 'creds, 813 prekeys and one message secret');
    assert.equal(await client.ttl(rawA), -1, 'auth hash must not acquire an accidental expiry');
    await restarted.state.keys.set({ 'message-secret': { [id]: null } } as any);
    assert.equal((await restarted.state.keys.get('message-secret' as any, [id]))[id], null);
    assert.equal((await other.state.keys.get('message-secret' as any, [id]))[id].timestampS, 400);
    await client.hSet(rawA, 'creds', JSON.stringify(JSON.stringify({ malformed: true })));
    await assert.rejects(useMultiFileAuthStateRedisDb(a, cache), /corrupt/);
    assert.equal(await client.hGet(rawA, 'creds'), JSON.stringify(JSON.stringify({ malformed: true })));
    await other.removeCreds();
    assert.equal(await client.exists(rawB), 0);
    assert.equal(await client.exists(rawA), 1);
    console.log('REDIS_AUTH_FIXTURE_PASS ' + JSON.stringify({ legacyDoubleEncoding: true, prekeys: 812, restart: true, separateInstances: true, retention: true, corruptCredsRejected: true, elapsed }));
  } finally {
    await client.del([rawA, rawB]);
    await client.quit();
  }
}
run().catch(error => {
  // Fixture values are synthetic; never serialize credentials or Redis payloads.
  console.error('REDIS_AUTH_FIXTURE_FAILED', error?.code ?? error?.name ?? 'unknown failure', String(error?.message ?? '').split('\n')[0]);
  process.exitCode = 1;
});
