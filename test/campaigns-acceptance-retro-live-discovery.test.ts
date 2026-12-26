import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 a retro-match may only record a real historical send and must retain
// its original sender. The router and repository are real; discovery is a
// synthetic, changing source. Mounted discovery and pagination remain pending.
test('168 retro approval rechecks discovery instead of locking a previewed candidate', async t => {
  const { default: express } = await import('express');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'retro-live-discovery', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const candidate = { phone: '+12025550123', instanceId: 'original-A', language: 'en',
    messageId: 'historical-1', sentAt: new Date(Date.now() - 86400000).toISOString(), similarity: 95 };
  let available = true;
  const router = Reflect.apply(createCampaignRouter, undefined, [store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req: any, _res: any, next: any) => next(), undefined, undefined, undefined,
    async () => available ? [candidate] : []]);
  if (!router.stack.some((layer: any) => layer.route?.path === '/:id/retro-match/approve')) {
    t.skip('Branch-only tree lacks retro-match approval endpoint'); return;
  }
  await store.saveCampaign(campaign);
  const app = express(); app.use(express.json()); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/retro-match';
    const request = async (action: string, body: unknown) => {
      const response = await fetch(base + '/' + action, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(response.status, 200); return response.json();
    };
    const options = { days: 5, threshold: 80 };
    const preview = await request('preview', options);
    assert.deepEqual(preview.candidates, [candidate]);
    assert.deepEqual(await store.listSends(campaign.id), []);
    assert.deepEqual(await store.listRecipients(campaign.id), []);
    available = false;
    assert.deepEqual(await request('approve', { ...options, approved: preview.candidates }), { added: 0 });
    assert.deepEqual(await store.listSends(campaign.id), []);
    assert.deepEqual(await store.listRecipients(campaign.id), []);
    assert.equal(await store.getLifecycle(campaign.id), 'draft');
    available = true;
    assert.deepEqual(await request('approve', { ...options, approved: preview.candidates }), { added: 1 });
    const sends = await store.listSends(campaign.id); assert.equal(sends.length, 1);
    assert.equal(sends[0].phone, candidate.phone); assert.equal(sends[0].instanceId, candidate.instanceId);
    assert.equal(sends[0].messageId, candidate.messageId); assert.equal(sends[0].createdAt, candidate.sentAt);
    assert.equal(sends[0].state, 'sent'); assert.equal(sends[0].source, 'retro-matched');
    assert.deepEqual(await request('approve', { ...options, approved: preview.candidates }), { added: 0 });
    assert.deepEqual(await store.listSends(campaign.id), sends);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
