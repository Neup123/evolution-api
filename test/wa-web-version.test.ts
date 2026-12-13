import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { configuredWaVersionOptions, createWaVersionResolver, WA_WEB_VERSION_FALLBACK } from '../src/utils/wa-web-version.ts';

const newer = (n: number) => [2, 3000, WA_WEB_VERSION_FALLBACK[2] + n];
const good = (n: number) => async () => ({ version: newer(n), isLatest: true });
const fail = async () => { throw new Error('test network failure'); };

async function withCache(run: (path: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'evolution-wa-version-'));
  try { await run(join(dir, 'version.json')); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

test('cold start, offline fallback, persisted restart and server rollback', () => withCache(async cachePath => {
  const resolve = createWaVersionResolver();
  const fallback = await resolve({ cachePath, fetchVersion: fail, retries: 0 });
  assert.deepEqual(fallback.version, WA_WEB_VERSION_FALLBACK);
  assert.equal(fallback.error, 'fetch-failed');
  assert.equal(fallback.source, 'fallback');
  const first = await resolve({ cachePath, fetchVersion: good(10), retries: 0 });
  assert.deepEqual(first.version, newer(10));
  assert.equal(first.source, 'fetch');
  const restarted = createWaVersionResolver();
  const offline = await restarted({ cachePath, fetchVersion: fail, skipFetch: true });
  assert.deepEqual(offline.version, newer(10));
  assert.equal(offline.source, 'cache');
  const older = await restarted({ cachePath, fetchVersion: good(3), force: true, retries: 0 });
  assert.deepEqual(older.version, newer(10));
  assert.equal(older.error, 'older-version');
  assert.deepEqual(JSON.parse(await readFile(cachePath, 'utf8')).version, newer(10));
}));

test('concurrent calls serialize and use a single fresh fetch', () => withCache(async cachePath => {
  const resolve = createWaVersionResolver();
  let calls = 0;
  const fetchVersion = async () => { calls++; return { version: newer(20), isLatest: true }; };
  const results = await Promise.all(Array.from({ length: 10 }, () => resolve({ cachePath, fetchVersion })));
  assert.equal(calls, 1);
  assert.ok(results.every(result => result.version[2] === newer(20)[2]));
  const forced = await Promise.all([resolve({ cachePath, fetchVersion: good(30), force: true }), resolve({ cachePath, fetchVersion: good(25), force: true })]);
  assert.ok(forced.every(result => result.version[2] === newer(30)[2]));
  assert.deepEqual(JSON.parse(await readFile(cachePath, 'utf8')).version, newer(30));
}));

test('malformed cache and unsupported protocol are not accepted', () => withCache(async cachePath => {
  await writeFile(cachePath, '{invalid');
  const resolve = createWaVersionResolver();
  const result = await resolve({ cachePath, fetchVersion: async () => ({ version: [9, 3000, 9999999999], isLatest: true }), retries: 0 });
  assert.deepEqual(result.version, WA_WEB_VERSION_FALLBACK);
  assert.equal(result.error, 'unsupported-version');
  await writeFile(cachePath, JSON.stringify({ version: [2, 3000, 3.5], fetchedAt: Date.now() }));
  const restored = await createWaVersionResolver()({ cachePath, fetchVersion: fail, skipFetch: true });
  assert.deepEqual(restored.version, WA_WEB_VERSION_FALLBACK);
}));

test('fetch timeout and retry budget are enforced even if fetch ignores abort', () => withCache(async cachePath => {
  let calls = 0;
  const result = await createWaVersionResolver()({ cachePath, fetchVersion: () => { calls++; return new Promise(() => {}); }, timeoutMs: 5, retries: 1 });
  assert.equal(calls, 2);
  assert.equal(result.error, 'fetch-failed');
  assert.deepEqual(result.version, WA_WEB_VERSION_FALLBACK);
}));

test('write failure is observable and never prevents version resolution', () => withCache(async cachePath => {
  await mkdir(cachePath);
  const result = await createWaVersionResolver()({ cachePath, fetchVersion: good(50) });
  assert.deepEqual(result.version, newer(50));
  assert.equal(result.cacheWriteFailed, true);
}));

test('failed upstream fallback is not mistaken for a verified live fetch', () => withCache(async cachePath => {
  const result = await createWaVersionResolver()({ cachePath, fetchVersion: async () => ({ version: newer(99), isLatest: false, error: 'failed' }), retries: 0 });
  assert.deepEqual(result.version, WA_WEB_VERSION_FALLBACK);
  assert.equal(result.isLatest, false);
  assert.equal(result.error, 'fetch-failed');
}));


test('uint32 wire bound rejects poisoned cache and oversized remote revision', () => withCache(async cachePath => {
  await writeFile(cachePath, JSON.stringify({ version: [2, 3000, 0x100000000], fetchedAt: Date.now() }));
  const resolve = createWaVersionResolver();
  const invalid = await resolve({ cachePath, fetchVersion: async () => ({ version: [2, 3000, 0x100000000], isLatest: true }), retries: 0 });
  assert.deepEqual(invalid.version, WA_WEB_VERSION_FALLBACK);
  assert.equal(invalid.error, 'unsupported-version');
  const valid = await resolve({ cachePath, fetchVersion: async () => ({ version: [2, 3000, 0xffffffff], isLatest: true }), force: true, retries: 0 });
  assert.deepEqual(valid.version, [2, 3000, 0xffffffff]);
  assert.equal(valid.source, 'fetch');
}));

test('rc14 persisted cache format and explicit offline mode survive restart', () => withCache(async cachePath => {
  const previous = { version: newer(70), fetchedAt: Date.now() - 1000 };
  await writeFile(cachePath, JSON.stringify(previous, null, 2));
  let calls = 0;
  const result = await createWaVersionResolver()({ cachePath, fetchVersion: async () => { calls++; return { version: newer(80), isLatest: true }; }, skipFetch: true, force: true });
  assert.equal(calls, 0);
  assert.equal(result.source, 'cache');
  assert.deepEqual(result.version, previous.version);
  assert.deepEqual(JSON.parse(await readFile(cachePath, 'utf8')), previous);
}));

test('a stale disk revision below the fallback is not reported as the selected cache', () => withCache(async cachePath => {
  await writeFile(cachePath, JSON.stringify({ version: newer(-1), fetchedAt: Date.now() }));
  const result = await createWaVersionResolver()({ cachePath, fetchVersion: fail, skipFetch: true });
  assert.deepEqual(result.version, WA_WEB_VERSION_FALLBACK);
  assert.equal(result.source, 'fallback');
}));

test('shared configuration preserves legacy default and honors persisted path/offline opt-in', () => {
  const cwd = join(tmpdir(), 'evolution-fixture');
  assert.equal(configuredWaVersionOptions({}, cwd), undefined);
  assert.equal(configuredWaVersionOptions({ EVOLUTION_WA_VERSION_OFFLINE: 'true' }, cwd), undefined);
  assert.deepEqual(configuredWaVersionOptions({ EVOLUTION_WA_VERSION_MONOTONIC: 'true' }, cwd), {
    cachePath: join(cwd, 'instances', 'wa-web-version.json'), skipFetch: false,
  });
  const explicit = join(cwd, 'operator-cache.json');
  assert.deepEqual(configuredWaVersionOptions({ EVOLUTION_WA_VERSION_MONOTONIC: 'true', EVOLUTION_WA_VERSION_CACHE_PATH: explicit, EVOLUTION_WA_VERSION_OFFLINE: 'true' }, cwd), {
    cachePath: explicit, skipFetch: true,
  });
});
