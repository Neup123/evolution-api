// Adapted from the MIT-licensed Baileys v7.2.0 link-preview.test.ts.
// Actual installed preview implementation; all network responses and DNS are synthetic.
import assert from 'node:assert/strict';
import { promises as dns } from 'node:dns';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const root = dirname(require.resolve('baileys/package.json'));
const { assertPublicHttpUrl, getUrlInfo } = await import(pathToFileURL(join(root, 'lib/Utils/link-preview.js')).href);
const page = 'https://preview.example/article';
const opts = { thumbnailWidth: 192, fetchOpts: { timeout: 1000, dispatcher: {} } };
const html = (image = '') => new Response(
  '<html><head><title>Fixture title</title><meta property="og:image" content="' + image + '"></head></html>',
  { headers: { 'content-type': 'text/html' } },
);

test('installed preview rejects private and mixed DNS results before fetching', async (t) => {
  t.mock.method(dns, 'lookup', async () => [{ address: '93.184.215.14', family: 4 }, { address: '127.0.0.1', family: 4 }]);
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network access'); });
  await assert.rejects(assertPublicHttpUrl(page), /public address/);
  await assert.rejects(getUrlInfo(page, opts), /public address/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('installed preview parses HTML and refuses a private redirect or thumbnail', async (t) => {
  t.mock.method(dns, 'lookup', async (host) => [{ address: host === '127.0.0.1' ? '127.0.0.1' : '93.184.215.14', family: 4 }]);
  const responses = [
    new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } }),
    html('http://127.0.0.1/fixture.png'),
  ];
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    assert.ok(responses.length, 'Unexpected network access');
    return responses.shift();
  });
  await assert.rejects(getUrlInfo(page, opts), /public address/);
  const info = await getUrlInfo(page, opts);
  assert.equal(info.title, 'Fixture title');
  assert.equal(info.jpegThumbnail, undefined);
  assert.deepEqual(fetch.mock.calls.map(call => String(call.arguments[0])), [page, page]);
});

test('installed preview strips synthetic authorization on cross-origin redirect', async (t) => {
  t.mock.method(dns, 'lookup', async () => [{ address: '93.184.215.14', family: 4 }]);
  const responses = [
    new Response(null, { status: 302, headers: { location: 'https://other.example/article' } }),
    html(),
  ];
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    assert.ok(responses.length, 'Unexpected network access');
    return responses.shift();
  });
  const info = await getUrlInfo(page, { ...opts, fetchOpts: { ...opts.fetchOpts, headers: { authorization: 'fixture-only', 'user-agent': 'fixture-agent' } } });
  assert.equal(info.title, 'Fixture title');
  const headers = fetch.mock.calls.map(call => new Headers(call.arguments[1].headers));
  assert.equal(headers[0].get('authorization'), 'fixture-only');
  assert.equal(headers[1].get('authorization'), null);
  assert.equal(headers[1].get('user-agent'), 'fixture-agent');
});
