import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';

// Exercises the stored-event delivery boundary; automatic outbox polling,
// other event types, and production network delivery remain separate TODOs.
test('168 stored outcome event retries with stable signature and persists each delivery attempt', { timeout: 60000 }, async t => {
  const { default: express } = await import('express');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/:id/webhook/attempts')) {
    t.skip('Branch-only tree lacks webhook attempt endpoint'); return;
  }
  const { WebhookController } = await import('../src/api/integrations/event/webhook/webhook.controller');
  if (typeof WebhookController.prototype.deliverStoredCampaignEvent !== 'function') {
    t.skip('Stacked base lacks stored webhook delivery interface'); return;
  }
  const campaign = { id: 'stored-webhook-acceptance', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {}, webhook: { url: 'https://example.invalid', secret: 'synthetic-only' },
    outcomeStatuses: [{ id: 'review', name: 'Review', color: '#123456', countsAsSuccess: false }],
  };
  const phone = '+12025550123';
  await store.saveCampaign(campaign);
  await store.upsertRecipient({ campaignId: campaign.id, phone, sources: ['imported'], variables: {} });
  const app = express(); app.use(express.json()); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    const mark = await fetch(base + '/recipients/' + encodeURIComponent(phone) + '/outcome', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ statusId: 'review', note: 'Synthetic', markedBy: 'test-actor' }),
    });
    assert.equal(mark.status, 201);
    const eventResponse = await fetch(base + '/webhook/events'); assert.equal(eventResponse.status, 200);
    const events = (await eventResponse.json()).events;
    assert.equal(events.length, 1); assert.equal(events[0].event, 'recipient.outcome_changed');
    const event = events[0];
    const calls: { body: string; headers: Record<string, string> }[] = [];
    const client = { post: async (_path: string, body: string, options: { headers: Record<string, string> }) => {
      calls.push({ body, headers: options.headers });
      if (calls.length < 3) throw { response: { status: 503 }, message: 'synthetic unavailable' };
      return { status: 204 };
    } };
    const controller = Object.create(WebhookController.prototype);
    controller.logger = { log() {}, error() {} };
    await controller.deliverStoredCampaignEvent(client, 'synthetic-only', store, campaign.id, event.id);
    assert.equal(calls.length, 3);
    for (const call of calls) {
      assert.deepEqual(JSON.parse(call.body), event);
      assert.equal(call.headers['Idempotency-Key'], event.id);
      assert.equal(call.headers['X-Webhook-Signature'],
        'sha256=' + createHmac('sha256', 'synthetic-only').update(call.body).digest('hex'));
    }
    const attemptsResponse = await fetch(base + '/webhook/attempts'); assert.equal(attemptsResponse.status, 200);
    const attempts = (await attemptsResponse.json()).attempts;
    assert.equal(attempts.length, 3);
    assert.deepEqual(attempts.map((row: any) => row.statusCode), [503, 503, 204]);
    assert.deepEqual(attempts.map((row: any) => row.error), ['http', 'http', null]);
    assert.equal(new Set(attempts.map((row: any) => row.id)).size, 3);
    for (const attempt of attempts) {
      assert.equal(attempt.campaignId, campaign.id); assert.equal(attempt.eventId, event.id);
      assert.ok(Number.isFinite(Date.parse(attempt.attemptedAt)));
    }
    assert.deepEqual(await store.listWebhookAttempts(campaign.id), attempts);
    assert.equal(JSON.stringify(attempts).includes('synthetic-only'), false);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
