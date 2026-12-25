import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { test } from 'node:test';

// #168 no duplicates and truthful delivery reporting. Synthetic queue
// outcomes call the production reconciliation boundary; mounted queue
// callbacks and real outbound delivery remain separate pending coverage.
test('168 confirmed queue outcomes update reports and events exactly once while unknown outcomes remain pending', async t => {
  if (!existsSync('src/campaigns/queue-reconciliation.ts')) {
    t.skip('Branch-only tree lacks campaign queue reconciliation interface'); return;
  }
  const { default: express } = await import('express');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { CampaignDispatcher } = await import('../src/campaigns/dispatch');
  const { reconcileCampaignQueue } = await import('../src/campaigns/queue-reconciliation');
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'queue-reconcile-acceptance', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {}, webhook: { targetUrl: 'https://example.invalid', signingSecret: 'synthetic-only' } };
  const rows = ['23', '24'].map(suffix => ({ campaignId: campaign.id, phone: '+120255501' + suffix,
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const calls: string[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (_sender, phone) => {
    calls.push(phone); return { queued: true as const, queueId: 'queue-' + phone.slice(-2) };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
    () => new Date('2026-01-05T12:00:00Z'), () => 0);
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  for (const row of rows) assert.equal(await dispatcher.dispatch(campaign, row, { region: '+1' }, [sender]), 'queued');
  const initial = await store.listSends(campaign.id);
  assert.deepEqual(initial.map(row => row.state), ['uncertain', 'uncertain']);
  const at = '2026-01-05T12:01:00Z';
  assert.equal(await reconcileCampaignQueue(store, 'A', 'queue-23', { kind: 'unknown' }, at), false);
  assert.equal(await reconcileCampaignQueue(store, 'B', 'queue-23', { kind: 'sent', messageId: 'wrong-sender' }, at), false);
  assert.deepEqual(await store.listSends(campaign.id), initial);
  assert.equal(await store.getLifecycle(campaign.id), 'running');
  assert.equal(await reconcileCampaignQueue(store, 'A', 'queue-23', { kind: 'sent', messageId: 'ack-23' }, at), true);
  assert.equal(await reconcileCampaignQueue(store, 'A', 'queue-24', { kind: 'rejected' }, at), true);
  assert.equal(await reconcileCampaignQueue(store, 'A', 'queue-23', { kind: 'sent', messageId: 'again' }, at), false);
  assert.equal(await reconcileCampaignQueue(store, 'A', 'queue-24', { kind: 'rejected' }, at), false);
  const router = createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next());
  const app = express(); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    const read = async (path: string) => { const response = await fetch(base + path); assert.equal(response.status, 200); return response.json(); };
    const result = (await read('/results?format=json')).rows as any[];
    assert.deepEqual(result.map(row => [row.phone, row.sendStatus]), [[rows[0].phone, 'sent'], [rows[1].phone, 'failed']]);
    assert.equal(result[0].sentAt, at); assert.equal(result[1].sentAt, null);
    const stats = await read('/stats'); assert.equal(stats.totals.sent, 1); assert.equal(stats.totals.failed, 1);
    const events = (await read('/webhook/events')).events as any[];
    const sent = events.filter(event => event.event === 'recipient.sent');
    const failed = events.filter(event => event.event === 'recipient.failed');
    assert.equal(sent.length, 1); assert.equal(failed.length, 1);
    assert.equal(sent[0].data.phone, rows[0].phone); assert.equal(sent[0].data.messageId, 'ack-23');
    assert.equal(failed[0].data.phone, rows[1].phone); assert.equal(failed[0].data.queueId, 'queue-24');
    assert.equal(await dispatcher.completeIfFinished(campaign), true);
    assert.equal(await store.getLifecycle(campaign.id), 'completed');
    assert.deepEqual(calls, rows.map(row => row.phone));
    assert.equal((await store.listSends(campaign.id)).length, 2);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
