import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { request } = require('@figuro/chatwoot-sdk/dist/core/request');
const { Server } = require('socket.io');
const { io } = require('socket.io-client');

async function loopback(t, handler, autoCleanup = true) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  if (autoCleanup) t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return { server, url: 'http://127.0.0.1:' + server.address().port };
}

// Real SDK request wrapper, synthetic credentials and loopback HTTP only.
test('Chatwoot SDK retains JSON request, token header and response contract', async (t) => {
  const captured = [];
  const { url } = await loopback(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    captured.push({ method: req.method, url: req.url, token: req.headers.api_access_token, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ payload: [{ id: 7 }] }));
  });
  const result = await request({ basePath: url, with_credentials: true, credentials: 'include', token: 'fixture-only-not-a-real-token' }, {
    method: 'POST', url: '/api/v1/accounts/1/contacts/filter', body: { payload: [] },
  });
  assert.deepEqual(result, { payload: [{ id: 7 }] });
  assert.deepEqual(captured, [{ method: 'POST', url: '/api/v1/accounts/1/contacts/filter', token: 'fixture-only-not-a-real-token', body: { payload: [] } }]);
});

test('Socket.IO actual WebSocket transport retains event and acknowledgement contract', { timeout: 15000 }, async (t) => {
  const { server, url } = await loopback(t, undefined, false);
  const sio = new Server(server, { transports: ['websocket'] });
  const socket = io(url, { transports: ['websocket'], reconnection: false, autoConnect: false, timeout: 5000 });
  t.after(async () => {
    socket.disconnect();
    await new Promise((resolve) => sio.close(resolve));
  });
  sio.on('connection', (peer) => {
    peer.on('fixture', (data, ack) => ack({ received: data }));
  });
  const connected = once(socket, 'connect');
  socket.connect();
  await connected;
  assert.equal(socket.io.engine.transport.name, 'websocket');
  assert.deepEqual(await socket.timeout(5000).emitWithAck('fixture', { count: 0 }), { received: { count: 0 } });
});


// Exercise the installed versions through the same options and static translation files as src/utils/i18n.ts.
test('i18next retains bundled translation and fallback behavior', async () => {
  const { readFile } = await import('node:fs/promises');
  const { createInstance } = require('i18next');
  const languages = ['en', 'pt-BR', 'es'];
  const resources = {};
  for (const language of languages) {
    resources[language] = { translation: JSON.parse(await readFile(new URL('../src/utils/translations/' + language + '.json', import.meta.url), 'utf8')) };
  }
  const leaves = (object, prefix = '') => Object.entries(object).flatMap(([key, value]) =>
    typeof value === 'string' ? [[prefix + key, value]] : value && typeof value === 'object' ? leaves(value, prefix + key + '.') : []);
  for (const lng of languages) {
    const i18n = createInstance();
    await i18n.init({ resources: structuredClone(resources), fallbackLng: 'en', lng, debug: false, interpolation: { escapeValue: false } });
    const values = { inboxName: 'Synthetic inbox', state: 'fixture', totalMessagesImported: 3, error: 'Fixture error' };
    for (const [key, template] of leaves(resources[lng].translation)) {
      const expected = template.replace(/\{\{(\w+)\}\}/g, (_, name) => {
        assert.ok(Object.hasOwn(values, name), 'Missing fixture interpolation: ' + name);
        return String(values[name]);
      });
      assert.equal(i18n.t(key, values), expected, lng + ':' + key);
    }
    assert.equal(i18n.t('nonexistent.fixture.key'), 'nonexistent.fixture.key');
  }
  const i18n = createInstance();
  await i18n.init({ resources: { en: { translation: { fallback: 'English {{name}}' } }, es: { translation: {} } }, lng: 'es', fallbackLng: 'en', interpolation: { escapeValue: false } });
  assert.equal(i18n.t('fallback', { name: '<fixture>' }), 'English <fixture>');
});

test('node-cron retains the Chatwoot half-hour schedule and stop lifecycle', async (t) => {
  const cron = require('node-cron');
  assert.equal(cron.validate('0,30 * * * *'), true);
  let executions = 0;
  const task = cron.schedule('0,30 * * * *', async () => { executions++; });
  t.after(() => task.destroy());
  await task.start();
  const next = task.getNextRun();
  assert.ok(next instanceof Date);
  assert.ok([0, 30].includes(next.getMinutes()));
  await task.execute();
  assert.equal(executions, 1);
  await task.stop();
  assert.equal(task.getStatus(), 'stopped');
});
