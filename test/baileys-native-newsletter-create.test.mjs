import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Upstream 7.2.1 newsletter-create regression against installed package.
const require = createRequire(import.meta.url);
assert.equal(require('baileys/package.json').version, '7.2.1');
const root = dirname(require.resolve('baileys/package.json'));
const lib = name => pathToFileURL(join(root, 'lib', name)).href;
let response;
let failure;
let requests = 0;
mock.module(lib('Socket/groups.js'), { namedExports: {
  makeGroupsSocket: () => ({ query: async () => {
    requests++;
    if (failure) throw failure;
    return response;
  }, generateMessageTag: () => 'fixture-tag' }),
} });
const { makeNewsletterSocket } = await import(lib('Socket/newsletter.js'));
const sock = makeNewsletterSocket({});
const id = '120363000000000000@newsletter';
const created = {
  id, state: { type: 'ACTIVE' },
  thread_metadata: {
    creation_time: '1700000000',
    description: { id: '1', text: 'Fixture description', update_time: '1700000000' },
    handle: null, invite: 'AbCdEf',
    name: { id: '2', text: 'Fixture channel', update_time: '1700000000' },
    picture: null, preview: null, subscribers_count: '0', verification: 'UNVERIFIED',
  },
  viewer_metadata: { settings: [], role: 'OWNER' },
};
const reply = value => ({ tag: 'iq', attrs: { type: 'result' },
  content: [{ tag: 'result', attrs: {}, content: Buffer.from(JSON.stringify({ data: { xwa2_newsletter_create: value } })) }] });
test('accepted creation without picture returns channel identity without a duplicate mutation', async () => {
  const count = requests;
  response = reply(created);
  const result = await sock.newsletterCreate('Fixture channel', 'Fixture description');
  assert.equal(result.id, id);
  assert.equal(result.name, 'Fixture channel');
  assert.equal(result.description, 'Fixture description');
  assert.equal(result.picture, undefined);
  assert.equal(requests - count, 1);
});
test('accepted creation without description preserves channel identity', async () => {
  const count = requests;
  response = reply({ ...created, thread_metadata: { ...created.thread_metadata, description: null } });
  const result = await sock.newsletterCreate('Fixture channel');
  assert.equal(result.id, id);
  assert.equal(result.description, undefined);
  assert.equal(requests - count, 1);
});
test('null response and ambiguous transport failure are errors, never implicit retries', async () => {
  const count = requests;
  response = reply(null);
  await assert.rejects(sock.newsletterCreate('Fixture channel'), error => error.isBoom && /Failed to create newsletter/.test(error.message));
  failure = Error('synthetic timeout after request');
  try {
    await assert.rejects(sock.newsletterCreate('Fixture channel'), /synthetic timeout/);
    assert.equal(requests - count, 2);
  } finally {
    failure = undefined;
  }
});

test('accepted creation with server picture metadata retains the channel and picture identity in one request', async () => {
  const count = requests;
  response = reply({
    ...created,
    thread_metadata: {
      ...created.thread_metadata,
      picture: { id: 'fixture-picture', direct_path: '/fixture/picture', url: 'https://example.invalid/picture', media_key: 'fixture-key' },
    },
  });
  const result = await sock.newsletterCreate('Fixture channel', 'Fixture description');
  assert.equal(result.id, id);
  assert.equal(result.picture?.id, 'fixture-picture');
  assert.equal(result.picture?.directPath, '/fixture/picture');
  assert.equal(requests - count, 1);
});
