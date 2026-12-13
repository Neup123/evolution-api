import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retryCacheOptions, retryCounterCacheOptions } from '../src/utils/baileys-retry-cache.ts';
import NodeCache from 'node-cache';
test('preserves bounded rc14 defaults', () => assert.deepEqual(retryCacheOptions({}), { maxMessages: 512, ttlMs: 300000 }));
test('accepts bounded operator override', () => assert.deepEqual(retryCacheOptions({ EVOLUTION_RETRY_CACHE_MAX_MESSAGES: '128', EVOLUTION_RETRY_CACHE_TTL_MS: '60000' }), { maxMessages: 128, ttlMs: 60000 }));
test('rejects invalid or unbounded values', () => {
  for (const raw of ['0', '-1', 'Infinity', '1.5', '999999999']) assert.throws(() => retryCacheOptions({ EVOLUTION_RETRY_CACHE_MAX_MESSAGES: raw }));
});

test('socket counter storage is finite and expires without evicting existing retry budgets', () => {
  const options = retryCounterCacheOptions();
  assert.equal(options.stdTTL, 3600);
  assert.equal(options.maxKeys, 16384);
  const counters = new NodeCache({ ...options, maxKeys: 2, checkperiod: 0 });
  try {
    counters.set('existing', 4);
    counters.set('another', 1);
    assert.throws(() => counters.set('overflow', 1));
    assert.equal(counters.get('existing'), 4);
    assert.equal(counters.get('overflow'), undefined);
    counters.del('another');
    assert.equal(counters.set('new', 1), true);
    assert.ok(counters.getTtl('existing')! > Date.now());
  } finally { counters.close(); }
});
