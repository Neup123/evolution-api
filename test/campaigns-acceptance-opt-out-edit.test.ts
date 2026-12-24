import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// Owner decision on issue #168: configured global opt-out words are editable
// and apply when they occur within inbound sentences. This uses the real
// configuration route and inbound adapter; production event mounting is separate.
test('168 edited global opt-out phrases govern subsequent inbound events without clearing existing suppression', async t => {
  const { default: express } = await import('express');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (req, res, next) => { if (req.get('apikey') !== 'synthetic-key') { res.sendStatus(401); return; } next(); });
  if (!router.stack.some(layer => layer.route?.path === '/opt-out-sentences')) {
    t.skip('Branch-only tree lacks editable global opt-out route'); return;
  }
  const { suppressInboundOptOut } = await import('../src/campaigns/opt-out');
  const app = express(); app.use(express.json()); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/campaigns/opt-out-sentences';
    const put = (body: unknown, authorized = true) => fetch(url, {
      method: 'PUT', headers: authorized
        ? { 'Content-Type': 'application/json', apikey: 'synthetic-key' }
        : { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const at = '2026-01-05T12:00:00Z';
    const event = (phone: string, text: string) => ({
      key: { remoteJid: phone.slice(1) + '@s.whatsapp.net', fromMe: false },
      message: { extendedTextMessage: { text } },
    });
    const prior = '+12025550123', removed = '+12025550124';
    const added = '+12025550125', substring = '+12025550126';
    assert.equal((await put({ en: ['STOP'] })).status, 200);
    await suppressInboundOptOut(store, 'messages.upsert', event(prior, 'Please STOP now'), at);
    const original = await store.getOptOut(prior); assert.ok(original);
    assert.equal(original.optedOutAt, at);
    assert.equal((await put({ el: ['ΔΙΑΓΡΑΦΗ'] })).status, 200);
    assert.equal((await put({ en: ['STOP'] }, false)).status, 401);
    await suppressInboundOptOut(store, 'MESSAGES_UPSERT', [
      event(removed, 'Please STOP now'), event(added, 'Παρακαλώ ΔΙΑΓΡΑΦΗ!'),
      event(substring, 'ΔΙΑΓΡΑΦΗΜΕΝΟ'),
    ], '2026-01-06T12:00:00Z');
    assert.deepEqual(await store.getOptOut(prior), original);
    assert.equal(await store.getOptOut(removed), undefined);
    assert.equal(await store.getOptOut(substring), undefined);
    assert.equal((await store.getOptOut(added))?.optedOutAt, '2026-01-06T12:00:00Z');
    const response = await fetch(url, { headers: { apikey: 'synthetic-key' } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { el: ['ΔΙΑΓΡΑΦΗ'] });
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
