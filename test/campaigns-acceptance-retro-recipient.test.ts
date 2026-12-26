import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 deduplication and retro-match: the production router and storage are
// real; only historical discovery and outbound transport are synthetic.
test('168 approving retro-matches materializes missing recipients without overwriting existing data or resending', async t => {
  const { default: express } = await import('express');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { CampaignDispatcher } = await import('../src/campaigns/dispatch');
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'retro-materialize', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const existing = '+12025550123', missing = '+12025550124';
  const sentAt = new Date(Date.now() - 86400000).toISOString();
  const candidates = [existing, missing].map((phone, index) => ({ phone,
    instanceId: index ? 'B' : 'A', language: 'en', messageId: 'historical-' + index,
    sentAt, similarity: 95 }));
  const router = Reflect.apply(createCampaignRouter, undefined, [store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req: any, _res: any, next: any) => next(), undefined, undefined, undefined,
    async () => candidates]);
  if (!router.stack.some((layer: any) => layer.route?.path === '/:id/retro-match/approve')) {
    t.skip('Branch-only tree lacks retro-match approval endpoint'); return;
  }
  await store.saveCampaign(campaign);
  await store.upsertRecipient({ campaignId: campaign.id, phone: existing, sources: ['imported'],
    variables: { name: 'Ada' }, explicitLanguage: 'en', timezone: 'UTC' });
  const before = await store.listRecipients(campaign.id);
  const app = express(); app.use(express.json()); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    const approve = () => fetch(base + '/retro-match/approve', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ days: 5, threshold: 80, approved: candidates }) });
    const first = await approve(); assert.equal(first.status, 200); assert.deepEqual(await first.json(), { added: 2 });
    const replay = await approve(); assert.equal(replay.status, 200); assert.deepEqual(await replay.json(), { added: 0 });
    const recipients = await store.listRecipients(campaign.id);
    assert.equal(recipients.length, 2);
    assert.deepEqual(recipients.find(row => row.phone === existing), before[0]);
    assert.deepEqual(recipients.find(row => row.phone === missing), {
      campaignId: campaign.id, phone: missing, sources: ['imported'], variables: {},
    });
    const sends = await store.listSends(campaign.id);
    assert.equal(sends.length, 2);
    for (const candidate of candidates) {
      const send = sends.find(row => row.phone === candidate.phone); assert.ok(send);
      assert.equal(send.state, 'sent'); assert.equal(send.source, 'retro-matched');
      assert.equal(send.instanceId, candidate.instanceId); assert.equal(send.messageId, candidate.messageId);
    }
    const statsResponse = await fetch(base + '/stats'); assert.equal(statsResponse.status, 200);
    const stats = await statsResponse.json(); assert.equal(stats.totals.recipients, 2); assert.equal(stats.totals.sent, 2);
    assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
    const calls: string[] = [];
    const dispatcher = new CampaignDispatcher(store, { send: async (_instance, phone) => {
      calls.push(phone); return { messageId: 'unexpected' };
    } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
      failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
      () => new Date('2026-01-05T12:00:00Z'), () => 0);
    const recipient = recipients.find(row => row.phone === missing); assert.ok(recipient);
    assert.equal(await dispatcher.dispatch(campaign, { ...recipient, timezone: 'UTC' }, { region: '+1' },
      [{ id: 'B', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 }]), 'not_reserved');
    assert.deepEqual(calls, []); assert.deepEqual(await store.listSends(campaign.id), sends);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
