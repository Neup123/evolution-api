import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 no duplicate sends and accurate reporting. The queue response and
// later acknowledgement are synthetic; production queue reconciliation and
// automatic worker integration remain separate TODOs.
test('168 queue admission is not reported as sent before acknowledgement and cannot trigger a duplicate', async t => {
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
  const campaign = { id: 'queue-admission-reporting', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {}, webhook: { targetUrl: 'https://example.invalid', signingSecret: 'synthetic-only' } };
  const recipient = { campaignId: campaign.id, phone: '+12025550123',
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' };
  await store.saveCampaign(campaign); await store.upsertRecipient(recipient);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const calls: { sender: string; phone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (sender, phone) => {
    calls.push({ sender, phone }); return { queued: true as const, queueId: 'synthetic-queue-id' };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
    () => new Date('2026-01-05T12:00:00Z'), () => 0);
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const app = express(); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    const read = async (path: string) => { const response = await fetch(base + path); assert.equal(response.status, 200); return response.json(); };
    assert.equal(await dispatcher.dispatch(campaign, recipient, { region: '+1' }, [sender]), 'queued');
    const sends = await store.listSends(campaign.id); assert.equal(sends.length, 1);
    assert.equal(sends[0].state, 'uncertain'); assert.equal(sends[0].messageId, undefined);
    assert.equal(await store.getLifecycle(campaign.id), 'running');
    let rows = (await read('/results?format=json')).rows;
    assert.equal(rows.length, 1); assert.equal(rows[0].sendStatus, 'uncertain'); assert.equal(rows[0].sentAt, null);
    assert.equal((await read('/stats')).totals.sent, 0);
    assert.equal((await read('/webhook/events')).events.filter((event: any) => event.event === 'recipient.sent').length, 0);
    assert.equal(await dispatcher.dispatch(campaign, recipient, { region: '+1' }, [sender]), 'not_reserved');
    assert.deepEqual(calls, [{ sender: 'A', phone: recipient.phone }]);
    assert.equal(await store.transition(sends[0].id, 'uncertain', 'sent', '2026-01-05T12:01:00Z', 'synthetic-late-ack'), true);
    rows = (await read('/results?format=json')).rows;
    assert.equal(rows[0].sendStatus, 'sent'); assert.equal(rows[0].sentAt, '2026-01-05T12:01:00Z');
    assert.equal((await read('/stats')).totals.sent, 1);
    const sentEvents = (await read('/webhook/events')).events.filter((event: any) => event.event === 'recipient.sent');
    assert.equal(sentEvents.length, 1); assert.equal(sentEvents[0].data.phone, recipient.phone);
    assert.equal(sentEvents[0].data.messageId, 'synthetic-late-ack');
    assert.equal(await dispatcher.completeIfFinished(campaign), true);
    assert.equal(await store.getLifecycle(campaign.id), 'completed');
    assert.equal((await store.listSends(campaign.id)).length, 1); assert.equal(calls.length, 1);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
