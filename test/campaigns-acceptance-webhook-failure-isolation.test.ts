import assert from 'node:assert/strict';
import { test } from 'node:test';

// #168 webhook delivery failures must not block campaign sending. This uses
// the stored-event delivery boundary and direct dispatcher with synthetic HTTP
// and transport. Automatic outbox worker scheduling remains pending.
test('168 a stalled and failing webhook delivery does not block campaign dispatch', { timeout: 15000 }, async t => {
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { CampaignDispatcher } = await import('../src/campaigns/dispatch');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { WebhookController } = await import('../src/api/integrations/event/webhook/webhook.controller');
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/:id/webhook/attempts') ||
      typeof WebhookController.prototype.deliverStoredCampaignEvent !== 'function') {
    t.skip('Branch-only tree lacks stored webhook delivery or attempts interface'); return;
  }
  const campaign = { id: 'webhook-failure-isolation', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {}, webhook: { targetUrl: 'https://example.invalid/synthetic', signingSecret: 'synthetic-only' } };
  const recipient = { campaignId: campaign.id, phone: '+12025550123',
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' };
  await store.saveCampaign(campaign); await store.upsertRecipient(recipient);
  assert.equal(await store.startIdempotent(campaign.id, 'start'), 'started');
  const events = await store.listWebhookEvents(campaign.id);
  const started = events.find(event => event.event === 'campaign.started'); assert.ok(started);
  let unblock!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  const began = new Promise<void>(resolve => { entered = resolve; });
  const client = { post: async () => { entered(); await gate; throw { response: { status: 400 }, message: 'synthetic rejection' }; } };
  const controller = Object.create(WebhookController.prototype);
  controller.logger = { log() {}, error() {} };
  const delivery = controller.deliverStoredCampaignEvent(client, 'synthetic-only', store, campaign.id, started.id)
    .then(() => null, (error: unknown) => error);
  const calls: string[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (_id, phone) => {
    calls.push(phone); return { messageId: 'synthetic-ack' };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
  () => new Date('2026-01-05T12:00:00Z'), () => 0);
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await began;
    // The webhook request remains deliberately unresolved during dispatch.
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Dispatch blocked on webhook')), 3000);
    });
    assert.equal(await Promise.race([dispatcher.dispatch(campaign, recipient, { region: '+1' }, [sender]), timeout]), 'sent');
    assert.deepEqual(calls, [recipient.phone]);
    const sends = await store.listSends(campaign.id); assert.equal(sends.length, 1);
    assert.equal(sends[0].state, 'sent'); assert.equal(sends[0].messageId, 'synthetic-ack');
  } finally { if (timer) clearTimeout(timer); unblock(); }
  const error = await delivery;
  assert.equal((error as any)?.response?.status, 400);
  const attempts = await store.listWebhookAttempts(campaign.id);
  assert.equal(attempts.length, 1); assert.equal(attempts[0].eventId, started.id);
  assert.equal(attempts[0].statusCode, 400); assert.equal(attempts[0].error, 'http');
  const finalEvents = await store.listWebhookEvents(campaign.id);
  assert.equal(finalEvents.filter(event => event.event === 'recipient.sent').length, 1);
  assert.deepEqual(calls, [recipient.phone]);
});
