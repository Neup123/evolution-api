import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 recipient locations feed timezone and Shabbat safety. Rejected batches
// must not partially import, and validation must not consume the receipt key.
test('168 import validates recipient location boundaries atomically', async t => {
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store, { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/:id/recipients/import')) {
    t.skip('Branch-only tree lacks recipient import endpoint'); return;
  }
  const campaign = { id: 'import-location', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const }, templates: { en: { text: 'Synthetic' } },
    variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all' as const, defaultDailyCap: 10,
    routingRules: [], cooldownDays: 14, optOutKeywords: {} };
  await store.saveCampaign(campaign);
  const app = express(); app.use(express.json()); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/recipients/import';
    const good = { phone: '+12025550123', location: { latitude: 59.9, longitude: 180 } };
    const bad = { phone: '+12025550124', location: { latitude: 60, longitude: 0 } };
    const post = (recipients: unknown[]) => fetch(url, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'location-key' },
      body: JSON.stringify({ recipients }) });
    assert.equal((await post([good, bad])).status, 400);
    assert.deepEqual(await store.listRecipients(campaign.id), []);
    const response = await post([good]); assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { imported: 1 });
    const rows = await store.listRecipients(campaign.id); assert.equal(rows.length, 1);
    assert.equal(rows[0].phone, good.phone); assert.deepEqual(rows[0].location, good.location);
    const replay = await post([good]); assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), { imported: 1 });
    assert.deepEqual(await store.listRecipients(campaign.id), rows);
    assert.deepEqual(await store.listSends(campaign.id), []);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
