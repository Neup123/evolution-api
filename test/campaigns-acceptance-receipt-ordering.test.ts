import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 funnel status and duplicate delivery events. The storage transitions
// below simulate receipts; production receipt ingestion and read-webhook
// delivery remain separately pending.
test('168 duplicate and stale receipts do not regress read status or duplicate delivered events', async t => {
  const { default: express } = await import('express');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { CampaignDispatcher } = await import('../src/campaigns/dispatch');
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/:id/webhook/events')) {
    t.skip('Branch-only tree lacks campaign webhook events endpoint'); return;
  }
  const campaign = { id: 'receipt-ordering', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {}, webhook: { targetUrl: 'https://example.invalid', signingSecret: 'synthetic-only' } };
  const recipient = { campaignId: campaign.id, phone: '+12025550123',
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' };
  await store.saveCampaign(campaign); await store.upsertRecipient(recipient);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const calls: string[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (_instance, phone) => {
    calls.push(phone); return { messageId: 'original-ack' };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
    () => new Date('2026-01-05T12:00:00Z'), () => 0);
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  assert.equal(await dispatcher.dispatch(campaign, recipient, { region: '+1' }, [sender]), 'sent');
  const initial = await store.listSends(campaign.id); assert.equal(initial.length, 1);
  const id = initial[0].id, deliveredAt = '2026-01-05T12:01:00Z', readAt = '2026-01-05T12:02:00Z';
  assert.equal(await store.transition(id, 'sent', 'delivered', deliveredAt, 'conflicting-ack'), false);
  assert.equal(await store.transition(id, 'sent', 'delivered', deliveredAt, 'original-ack'), true);
  assert.equal(await store.transition(id, 'sent', 'delivered', deliveredAt, 'original-ack'), false);
  assert.equal(await store.transition(id, 'delivered', 'read', readAt, 'original-ack'), true);
  assert.equal(await store.transition(id, 'delivered', 'read', readAt, 'original-ack'), false);
  assert.equal(await store.transition(id, 'read', 'delivered', readAt, 'original-ack'), false);
  const final = await store.listSends(campaign.id); assert.equal(final.length, 1);
  assert.equal(final[0].state, 'read'); assert.equal(final[0].messageId, 'original-ack');
  assert.equal(final[0].instanceId, 'A'); assert.equal(final[0].updatedAt, readAt);
  assert.deepEqual(calls, [recipient.phone]);
  const app = express(); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    const read = async (path: string) => { const response = await fetch(base + path); assert.equal(response.status, 200); return response.json(); };
    const rows = (await read('/results?format=json')).rows;
    assert.equal(rows.length, 1); assert.equal(rows[0].sendStatus, 'read'); assert.equal(rows[0].instanceId, 'A');
    const stats = await read('/stats'); assert.equal(stats.totals.sent, 1); assert.equal(stats.totals.failed, 0);
    const events = (await read('/webhook/events')).events as any[];
    const sent = events.filter(event => event.event === 'recipient.sent');
    const delivered = events.filter(event => event.event === 'recipient.delivered');
    assert.equal(sent.length, 1); assert.equal(delivered.length, 1);
    assert.equal(delivered[0].data.phone, recipient.phone); assert.equal(delivered[0].data.messageId, 'original-ack');
    assert.equal(delivered[0].occurredAt, deliveredAt);
    assert.deepEqual(events, await store.listWebhookEvents(campaign.id));
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
