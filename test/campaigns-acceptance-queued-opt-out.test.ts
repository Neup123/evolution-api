import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 global opt-out: use the actual campaign queue-correlation and
// pre-delivery suppression check with synthetic queue receipts. The mounted
// production queue callback and external transport are not exercised here.
test('168 opt-out after queue admission suppresses only the matching queued recipient', async t => {
  const { default: express } = await import('express');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { CampaignDispatcher } = await import('../src/campaigns/dispatch');
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/:id/webhook/events')) {
    t.skip('Branch-only tree lacks campaign webhook events and queue-correlation interfaces'); return;
  }
  const optOut = await import('../src/campaigns/opt-out');
  if (typeof optOut.queuedCampaignOptOut !== 'function') {
    t.skip('Stacked base lacks queued-delivery opt-out check'); return;
  }
  const campaign = { id: 'queued-opt-out', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {}, webhook: { targetUrl: 'https://example.invalid', signingSecret: 'synthetic-only' } };
  const rows = ['23', '24'].map(suffix => ({ campaignId: campaign.id, phone: '+120255501' + suffix,
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  await store.saveOptOutSentences({ en: ['STOP'] });
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const calls: { sender: string; phone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (sender, phone) => {
    calls.push({ sender, phone }); return { queued: true as const, queueId: 'queue-' + phone.slice(-2) };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
    () => new Date('2026-01-05T12:00:00Z'), () => 0);
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  for (const row of rows) assert.equal(await dispatcher.dispatch(campaign, row, { region: '+1' }, [sender]), 'queued');
  const before = await store.listSends(campaign.id);
  assert.deepEqual(before.map(row => [row.phone, row.state, row.queueId]).sort(),
    [[rows[0].phone, 'uncertain', 'queue-23'], [rows[1].phone, 'uncertain', 'queue-24']].sort());
  assert.equal(await optOut.queuedCampaignOptOut(store, 'A', 'queue-23'), false);
  await optOut.suppressInboundOptOut(store, 'messages.upsert', {
    key: { remoteJid: rows[0].phone.slice(1) + '@s.whatsapp.net', fromMe: false },
    message: { conversation: 'Please STOP now' },
  }, '2026-01-05T12:01:00Z');
  assert.equal(await optOut.queuedCampaignOptOut(store, 'A', 'queue-23'), true);
  assert.equal(await optOut.queuedCampaignOptOut(store, 'A', 'queue-24'), false);
  assert.equal(await optOut.queuedCampaignOptOut(store, 'B', 'queue-23'), false);
  assert.equal(await optOut.queuedCampaignOptOut(store, 'A', 'unknown'), false);
  assert.equal(await dispatcher.dispatch(campaign, rows[0], { region: '+1' }, [sender]), 'opted_out');
  assert.equal(await dispatcher.dispatch(campaign, rows[1], { region: '+1' }, [sender]), 'not_reserved');
  assert.deepEqual(calls, rows.map(row => ({ sender: 'A', phone: row.phone })));
  assert.deepEqual(await store.listSends(campaign.id), before);
  const app = express(); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    const read = async (path: string) => { const response = await fetch(base + path); assert.equal(response.status, 200); return response.json(); };
    const result = (await read('/results?format=json')).rows as any[];
    assert.equal(result.length, 2);
    assert.equal(result.find(row => row.phone === rows[0].phone)?.optedOut, true);
    assert.equal(result.find(row => row.phone === rows[1].phone)?.optedOut, false);
    assert.ok(result.every(row => row.sendStatus === 'uncertain' && row.sentAt === null));
    assert.equal((await read('/stats')).totals.sent, 0);
    const sentEvents = (await read('/webhook/events')).events.filter((event: any) => event.event === 'recipient.sent');
    assert.deepEqual(sentEvents, []);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
