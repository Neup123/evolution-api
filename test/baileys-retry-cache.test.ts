import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retryCacheOptions } from '../src/utils/baileys-retry-cache.ts';
test('preserves bounded rc14 defaults', () => assert.deepEqual(retryCacheOptions({}), { maxMessages: 512, ttlMs: 300000 }));
test('accepts bounded operator override', () => assert.deepEqual(retryCacheOptions({ EVOLUTION_RETRY_CACHE_MAX_MESSAGES: '128', EVOLUTION_RETRY_CACHE_TTL_MS: '60000' }), { maxMessages: 128, ttlMs: 60000 }));
test('rejects invalid or unbounded values', () => {
  for (const raw of ['0', '-1', 'Infinity', '1.5', '999999999']) assert.throws(() => retryCacheOptions({ EVOLUTION_RETRY_CACHE_MAX_MESSAGES: raw }));
});
