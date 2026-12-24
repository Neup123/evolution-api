import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 configurable outcome success and webhooks. This covers the actual
// marking, outbox and statistics interfaces, not external webhook delivery.
test('168 success events follow classification changes rather than status names or repeated success marks', async t => {
  const { default: express } = await import('express');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/:id/webhook/events')) {
    t.skip('Branch-only tree lacks outcome webhook events endpoint'); return;
  }
  const campaign = { id: 'success-classification', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {}, webhook: { targetUrl: 'https://example.invalid', signingSecret: 'synthetic-only' },
    outcomeStatuses: [
      { id: 'review', name: 'Successful', color: '#123456', countsAsSuccess: false },
      { id: 'won', name: 'Pending', color: '#234567', countsAsSuccess: true },
      { id: 'complete', name: 'Other', color: '#345678', countsAsSuccess: true },
    ] };
  const phone = '+12025550123';
  await store.saveCampaign(campaign);
  await store.upsertRecipient({ campaignId: campaign.id, phone, sources: ['imported'], variables: {} });
  const app = express(); app.use(express.json()); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    const read = async (path: string) => { const response = await fetch(base + path); assert.equal(response.status, 200); return response.json(); };
    const cases = [
      { id: 'review', successes: 0, events: 0 },
      { id: 'won', successes: 1, events: 1 },
      { id: 'complete', successes: 1, events: 1 },
      { id: 'review', successes: 0, events: 2 },
    ];
    const successChanges: any[] = [];
    for (const [index, item] of cases.entries()) {
      const response = await fetch(base + '/recipients/' + encodeURIComponent(phone) + '/outcome', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ statusId: item.id, markedBy: 'synthetic-actor', note: 'mark-' + index }),
      });
      assert.equal(response.status, 201);
      const change = await response.json();
      const events = (await read('/webhook/events')).events as any[];
      const changes = events.filter(event => event.event === 'recipient.outcome_changed');
      const successEvents = events.filter(event => event.event === 'recipient.case_marked_success');
      assert.equal(changes.length, index + 1); assert.equal(successEvents.length, item.events);
      assert.equal(events.length, changes.length + successEvents.length);
      assert.deepEqual(changes[index].data, change);
      assert.equal(new Set(events.map(event => event.id)).size, events.length);
      const stats = await read('/stats'); assert.equal(stats.totals.successes, item.successes);
      if (index === 1 || index === 3) successChanges.push(change);
    }
    const events = (await read('/webhook/events')).events as any[];
    const successEvents = events.filter(event => event.event === 'recipient.case_marked_success');
    assert.deepEqual(successEvents.map(event => event.data), [
      { ...successChanges[0], success: true, previousSuccess: false },
      { ...successChanges[1], success: false, previousSuccess: true },
    ]);
    for (const event of successEvents) {
      assert.equal(event.campaignId, campaign.id); assert.equal(event.data.phone, phone);
      assert.equal(event.occurredAt, event.data.markedAt);
    }
    assert.deepEqual(await store.listWebhookEvents(campaign.id), events);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
