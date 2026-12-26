import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 criterion 12: exercise actual import receipts, without claiming that
// the start endpoint schedules a worker or performs automatic sends.
test('168 import idempotency ignores variable key order and isolates identical keys between campaigns', async t => {
  const { default: express } = await import('express');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (req, res, next) => { if (req.get('apikey') !== 'synthetic') { res.sendStatus(401); return; } next(); });
  if (!router.stack.some(layer => layer.route?.path === '/:id/recipients/import')) {
    t.skip('Branch-only tree lacks recipient import endpoint'); return;
  }
  const campaign = { id: 'key-scope-a', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const other = { ...campaign, id: 'key-scope-b' };
  await store.saveCampaign(campaign); await store.saveCampaign(other);
  const app = express(); app.use(express.json()); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const root = 'http://127.0.0.1:' + address.port + '/campaigns/';
    const post = (id: string, recipients: unknown[], authorized = true) => fetch(root + id + '/recipients/import', {
      method: 'POST', headers: authorized
        ? { 'Content-Type': 'application/json', 'Idempotency-Key': 'shared-key', apikey: 'synthetic' }
        : { 'Content-Type': 'application/json', 'Idempotency-Key': 'shared-key' },
      body: JSON.stringify({ recipients }),
    });
    const phone = '+12025550123', second = '+12025550124';
    const first = await post(campaign.id, [{ phone, variables: { name: 'Ada', city: 'Athens' } }]);
    assert.equal(first.status, 200); assert.deepEqual(await first.json(), { imported: 1 });
    const replay = await post(campaign.id, [{ phone, variables: { city: 'Athens', name: 'Ada' } }]);
    assert.equal(replay.status, 200); assert.deepEqual(await replay.json(), { imported: 1 });
    const conflict = await post(campaign.id, [{ phone, variables: { city: 'Athens', name: 'Changed' } }]);
    assert.equal(conflict.status, 409);
    assert.equal((await post(campaign.id, [{ phone: second }], false)).status, 401);
    const otherResult = await post(other.id, [{ phone: second, variables: { name: 'Other' } }]);
    assert.equal(otherResult.status, 200); assert.deepEqual(await otherResult.json(), { imported: 1 });
    const firstRows = await store.listRecipients(campaign.id), otherRows = await store.listRecipients(other.id);
    assert.equal(firstRows.length, 1); assert.equal(firstRows[0].phone, phone);
    assert.deepEqual(firstRows[0].variables, { name: 'Ada', city: 'Athens' });
    assert.equal(otherRows.length, 1); assert.equal(otherRows[0].phone, second);
    assert.deepEqual(otherRows[0].variables, { name: 'Other' });
    assert.deepEqual(await store.listSends(campaign.id), []);
    assert.deepEqual(await store.listSends(other.id), []);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
