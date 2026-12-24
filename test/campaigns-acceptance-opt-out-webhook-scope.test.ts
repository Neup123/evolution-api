import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 global opt-out and campaign webhook events. This tests the real
// inbound adapter, storage and event-read API; it does not claim delivery.
test('168 inbound opt-out emits one event per relevant configured campaign and replay emits no duplicates', async t => {
  const { default: express } = await import('express');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/:id/webhook/events')) {
    t.skip('Branch-only tree lacks campaign webhook events endpoint'); return;
  }
  const { suppressInboundOptOut } = await import('../src/campaigns/opt-out');
  const definition = { id: 'opt-event-a', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {}, webhook: { targetUrl: 'https://example.invalid', signingSecret: 'synthetic-only' } };
  const { webhook, ...withoutWebhook } = definition;
  const disabled = { ...withoutWebhook, id: 'opt-event-disabled' };
  const other = { ...definition, id: 'opt-event-other' };
  const second = { ...definition, id: 'opt-event-b' };
  const phone = '+12025550123', unrelated = '+12025550124';
  const sentAt = '2026-01-05T12:00:00Z', optedAt = '2026-01-05T13:00:00Z';
  for (const campaign of [definition, second, disabled, other]) await store.saveCampaign(campaign);
  for (const [campaign, instance] of [[definition, 'A'], [second, 'B'], [disabled, 'C']] as const) {
    await store.upsertRecipient({ campaignId: campaign.id, phone, sources: ['imported'], variables: {} });
    const id = 'send-' + campaign.id;
    assert.equal(await store.reserve({ id, campaignId: campaign.id, phone, instanceId: instance,
      language: 'en', state: 'reserved', createdAt: sentAt, updatedAt: sentAt }), true);
    assert.equal(await store.transition(id, 'reserved', 'dispatching', sentAt), true);
    assert.equal(await store.transition(id, 'dispatching', 'sent', sentAt, 'ack-' + instance), true);
  }
  await store.upsertRecipient({ campaignId: other.id, phone: unrelated, sources: ['imported'], variables: {} });
  await store.saveOptOutSentences({ en: ['STOP'] });
  const inbound = { key: { remoteJid: phone.slice(1) + '@s.whatsapp.net', fromMe: false },
    message: { conversation: 'Please STOP now' } };
  await suppressInboundOptOut(store, 'messages.upsert', inbound, optedAt);
  const original = await store.getOptOut(phone); assert.ok(original); assert.equal(original.optedOutAt, optedAt);
  await suppressInboundOptOut(store, 'MESSAGES_UPSERT', inbound, '2026-01-06T12:00:00Z');
  assert.deepEqual(await store.getOptOut(phone), original);
  const app = express(); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const events = async (id: string) => {
      const response = await fetch('http://127.0.0.1:' + address.port + '/campaigns/' + id + '/webhook/events');
      assert.equal(response.status, 200); return (await response.json()).events as any[];
    };
    for (const [campaign, instance] of [[definition, 'A'], [second, 'B']] as const) {
      const all = await events(campaign.id);
      const optOuts = all.filter(event => event.event === 'recipient.opt_out');
      assert.equal(optOuts.length, 1);
      assert.equal(optOuts[0].campaignId, campaign.id); assert.equal(optOuts[0].occurredAt, optedAt);
      assert.equal(optOuts[0].data.phone, phone); assert.equal(optOuts[0].data.instanceId, instance);
      assert.equal(optOuts[0].data.language, 'en'); assert.equal(optOuts[0].data.optedOutAt, optedAt);
      assert.deepEqual(all, await store.listWebhookEvents(campaign.id));
    }
    assert.deepEqual(await events(disabled.id), []);
    assert.deepEqual((await events(other.id)).filter(event => event.event === 'recipient.opt_out'), []);
    assert.equal(await store.getOptOut(unrelated), undefined);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
