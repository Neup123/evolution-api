import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 retro-match must preserve the original sender and message reference.
// The production router and storage are used with synthetic history discovery;
// mounted archive discovery and full-history pagination remain pending.
test('168 retro-match approval requires the discovered identity and preserves source metadata', async t => {
  const { default: express } = await import('express');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'retro-approval-identity', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const candidate = { phone: '+12025550123', instanceId: 'original-A', language: 'en',
    messageId: 'historical-1', sentAt: new Date(Date.now() - 86400000).toISOString(), similarity: 95 };
  const router = Reflect.apply(createCampaignRouter, undefined, [store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req: any, _res: any, next: any) => next(), undefined, undefined, undefined,
    async () => [candidate]]);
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
    assert.deepEqual((await request('preview', options)).candidates, [candidate]);
    const invalid = [
      { ...candidate, phone: '+12025550124' },
      { ...candidate, instanceId: 'other-B' },
      { ...candidate, messageId: 'other-message' },
    ];
    for (const item of invalid) {
      assert.deepEqual(await request('approve', { ...options, approved: [item] }), { added: 0 });
      assert.deepEqual(await store.listSends(campaign.id), []);
      assert.deepEqual(await store.listRecipients(campaign.id), []);
    }
    // Approval identifies a discovered message; its supplied metadata cannot
    // replace the source timestamp or language persisted in the archive.
    const altered = { ...candidate, sentAt: '2020-01-01T00:00:00.000Z', language: 'fr', similarity: 100 };
    assert.deepEqual(await request('approve', { ...options, approved: [altered] }), { added: 1 });
    const sends = await store.listSends(campaign.id); assert.equal(sends.length, 1);
    assert.equal(sends[0].phone, candidate.phone); assert.equal(sends[0].instanceId, candidate.instanceId);
    assert.equal(sends[0].messageId, candidate.messageId); assert.equal(sends[0].language, candidate.language);
    assert.equal(sends[0].createdAt, candidate.sentAt); assert.equal(sends[0].updatedAt, candidate.sentAt);
    assert.equal(sends[0].state, 'sent'); assert.equal(sends[0].source, 'retro-matched');
    assert.deepEqual(await request('approve', { ...options, approved: [candidate] }), { added: 0 });
    assert.deepEqual(await store.listSends(campaign.id), sends);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
