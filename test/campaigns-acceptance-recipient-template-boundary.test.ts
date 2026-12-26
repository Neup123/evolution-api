import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 campaign-level templates: imported recipient data may supply variable
// values, but cannot replace text or button configuration. This uses the real
// import, preview and dispatcher interfaces with synthetic transport.
test('168 recipient import cannot override campaign-level template text or buttons', async t => {
  const { default: express } = await import('express');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { CampaignDispatcher } = await import('../src/campaigns/dispatch');
  const store = new MemoryCampaignStorage();
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const router = createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [sender] }) },
    (_req, _res, next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/:id/recipients/import')) {
    t.skip('Branch-only tree lacks recipient import endpoint'); return;
  }
  const campaign = { id: 'template-boundary', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Hello {{name}}', buttons: [{ id: 'campaign-button', label: 'Reply {{name}}' }] } },
    variableDefaults: { name: 'Friend' }, fallbackLanguage: 'en', participatingInstances: 'all' as const,
    defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {} };
  await store.saveCampaign(campaign);
  const app = express(); app.use(express.json()); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    const phone = '+12025550123';
    const imported = await fetch(base + '/recipients/import', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'synthetic-import' },
      body: JSON.stringify({ recipients: [{ phone, explicitLanguage: 'en', variables: { name: 'Ada' },
        text: 'Recipient override', buttons: [{ id: 'recipient-button', label: 'Override' }],
        template: { text: 'Another override' } }] }) });
    assert.equal(imported.status, 200); assert.deepEqual(await imported.json(), { imported: 1 });
    const recipients = await store.listRecipients(campaign.id); assert.equal(recipients.length, 1);
    assert.deepEqual(recipients[0], { campaignId: campaign.id, phone, sources: ['imported'],
      variables: { name: 'Ada' }, explicitLanguage: 'en' });
    const expected = { text: 'Hello Ada', buttons: [{ id: 'campaign-button', label: 'Reply Ada' }] };
    const preview = await fetch(base + '/preview'); assert.equal(preview.status, 200);
    const assignments = (await preview.json()).assignments;
    assert.equal(assignments.length, 1); assert.equal(assignments[0].phone, phone);
    assert.deepEqual(assignments[0].template, expected);
    assert.deepEqual(await store.listSends(campaign.id), []);
    const started = await fetch(base + '/start', { method: 'POST' }); assert.equal(started.status, 200);
    const calls: { sender: string; phone: string; template: unknown }[] = [];
    const dispatcher = new CampaignDispatcher(store, { send: async (id, number, template) => {
      calls.push({ sender: id, phone: number, template }); return { messageId: 'synthetic-ack' };
    } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
      failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
      () => new Date('2026-01-05T12:00:00Z'), () => 0);
    assert.equal(await dispatcher.dispatch(campaign, { ...recipients[0], timezone: 'UTC' }, { region: '+1' }, [sender]), 'sent');
    assert.deepEqual(calls, [{ sender: 'A', phone, template: expected }]);
    assert.deepEqual((await store.getCampaign(campaign.id))?.templates, campaign.templates);
    assert.equal((await store.listSends(campaign.id)).length, 1);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
