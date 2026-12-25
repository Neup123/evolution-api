import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 preview must recompute AND/OR audiences from live imported and
// contact sources. Automatic start-to-worker scheduling remains pending.
test('168 preview picks up a later API import and contact for both audience combinations', async t => {
  const { default: express } = await import('express');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const probeStore = new MemoryCampaignStorage();
  const probe = createCampaignRouter(probeStore,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next());
  if (!probe.stack.some(layer => layer.route?.path === '/:id/recipients/import')) {
    t.skip('Branch-only tree lacks recipient import endpoint'); return;
  }
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  for (const combine of ['AND', 'OR'] as const) {
    const campaign = { id: 'live-import-' + combine, name: 'Synthetic',
      audience: { sources: ['imported', 'contacts'] as const, combine },
      templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
      participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
      optOutKeywords: {} };
    const shared = '+12025550123', contactOnly = '+12025550124', later = '+12025550125';
    const contact = (phone: string) => ({ campaignId: campaign.id, phone, sources: ['contacts'] as const,
      variables: {}, timezone: 'UTC' });
    const contacts = [contact(shared), contact(contactOnly)];
    const store = new MemoryCampaignStorage(); await store.saveCampaign(campaign);
    const router = createCampaignRouter(store,
      { snapshot: async () => ({ recipients: contacts, contexts: new Map(), senders: [sender] }) },
      (_req, _res, next) => next());
    const app = express(); app.use(express.json()); app.use('/campaigns', router);
    const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    try {
      const address = server.address(); assert.ok(address && typeof address !== 'string');
      const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
      const add = async (phone: string, key: string) => {
        const response = await fetch(base + '/recipients/import', { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
          body: JSON.stringify({ recipients: [{ phone, timezone: 'UTC' }] }) });
        assert.equal(response.status, 200); assert.deepEqual(await response.json(), { imported: 1 });
      };
      const preview = async () => {
        const response = await fetch(base + '/preview'); assert.equal(response.status, 200);
        return (await response.json()).assignments as { phone: string; instanceId?: string }[];
      };
      await add(shared, 'first');
      const before = await preview();
      assert.deepEqual(before.map(row => row.phone).sort(), (combine === 'AND' ? [shared] : [shared, contactOnly]).sort());
      assert.ok(before.every(row => row.instanceId === 'A'));
      assert.equal(await store.getLifecycle(campaign.id), 'draft');
      assert.deepEqual(await store.listSends(campaign.id), []);
      await add(later, 'later');
      contacts.push(contact(later));
      const after = await preview();
      assert.deepEqual(after.map(row => row.phone).sort(), (combine === 'AND' ? [shared, later] : [shared, contactOnly, later]).sort());
      assert.equal(after.filter(row => row.phone === later).length, 1);
      assert.ok(after.every(row => row.instanceId === 'A'));
      assert.deepEqual((await store.listRecipients(campaign.id)).map(row => row.phone).sort(), [shared, later]);
      assert.equal(await store.getLifecycle(campaign.id), 'draft');
      assert.deepEqual(await store.listSends(campaign.id), []);
      assert.equal(sender.usedToday, 0);
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  }
});
