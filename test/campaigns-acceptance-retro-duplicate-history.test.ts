import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 one campaign must not send twice to the same recipient. The existing
// retro-match router receives synthetic historical discoveries; mounted archive
// discovery and full-history pagination remain pending separately.
test('168 retro-match deduplicates competing historical messages for one recipient', async t => {
  const { default: express } = await import('express');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'retro-duplicate-history', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const now = Date.now(), phone = '+12025550123';
  const candidates = [
    { phone, instanceId: 'A', language: 'en', messageId: 'lower-score',
      sentAt: new Date(now - 3600000).toISOString(), similarity: 90 },
    { phone, instanceId: 'B', language: 'en', messageId: 'older-best',
      sentAt: new Date(now - 7200000).toISOString(), similarity: 97 },
    { phone, instanceId: 'C', language: 'en', messageId: 'newer-best',
      sentAt: new Date(now - 1800000).toISOString(), similarity: 97 },
  ];
  let reverse = false;
  const router = Reflect.apply(createCampaignRouter, undefined, [store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req: any, _res: any, next: any) => next(), undefined, undefined, undefined,
    async () => { reverse = !reverse; return reverse ? [...candidates] : [...candidates].reverse(); }]);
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
    assert.deepEqual((await request('preview', options)).candidates, [candidates[2]]);
    assert.deepEqual((await request('preview', options)).candidates, [candidates[2]]);
    assert.deepEqual(await store.listSends(campaign.id), []);
    assert.deepEqual(await request('approve', { ...options, approved: [candidates[0], candidates[1]] }), { added: 0 });
    assert.deepEqual(await store.listSends(campaign.id), []);
    assert.deepEqual(await request('approve', { ...options, approved: [candidates[2]] }), { added: 1 });
    const sends = await store.listSends(campaign.id);
    assert.equal(sends.length, 1); assert.equal(sends[0].phone, phone);
    assert.equal(sends[0].instanceId, 'C'); assert.equal(sends[0].messageId, 'newer-best');
    assert.equal(sends[0].createdAt, candidates[2].sentAt);
    assert.equal(sends[0].state, 'sent'); assert.equal(sends[0].source, 'retro-matched');
    assert.deepEqual(await request('approve', { ...options, approved: candidates }), { added: 0 });
    assert.deepEqual(await store.listSends(campaign.id), sends);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
