import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';

import type { AxiosInstance } from 'axios';

import { WebhookController } from '../src/api/integrations/event/webhook/webhook.controller';
import { deliverConfiguredWebhook } from '../src/campaigns/webhook-delivery';
import { CampaignWebhookWorker, webhookWorkerOptions } from '../src/campaigns/webhook-worker';
import { createCampaignWebhookClient } from '../src/campaigns/webhook-destination';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

test('recorded read produces one scoped outbox event with stable delivery id', async () => {
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'read-webhook', name: 'Synthetic', audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Hello' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {},
    webhook: { targetUrl: 'https://example.invalid/hooks', signingSecret: 'synthetic-only' } };
  const at = '2026-01-05T12:00:00Z';
  const readAt = '2026-01-05T12:10:00Z';
  await store.saveCampaign(campaign);
  const send = { id: 'read-send', campaignId: campaign.id, phone: '+12025550123', instanceId: 'original',
    language: 'en', state: 'reserved' as const, createdAt: at, updatedAt: at };
  assert.equal(await store.reserve(send), true);
  assert.equal(await store.transition(send.id, 'reserved', 'dispatching', at), true);
  assert.equal(await store.transition(send.id, 'dispatching', 'sent', at, 'message-1'), true);
  assert.equal(await store.transition(send.id, 'sent', 'read', readAt), true);
  assert.equal(await store.transition(send.id, 'sent', 'read', readAt), false);
  const events = (await store.listWebhookEvents(campaign.id)).filter(event => event.event === 'recipient.read');
  assert.equal(events.length, 1);
  assert.equal(events[0].id, 'send:read-send:read');
  assert.equal(events[0].campaignId, campaign.id);
  assert.equal(events[0].occurredAt, readAt);
  assert.deepEqual(events[0].data, { ...send, state: 'read', updatedAt: readAt, sentAt: at, readAt, messageId: 'message-1' });
  assert.ok(!JSON.stringify(events).includes('synthetic-only'));
  const calls: unknown[][] = [];
  const controller = Object.create(WebhookController.prototype);
  controller.retryWebhookRequest = async (...args: unknown[]) => { calls.push(args); };
  await controller.deliverCampaignEvent({} as AxiosInstance, 'synthetic-only', events[0]);
  await controller.deliverCampaignEvent({} as AxiosInstance, 'synthetic-only', events[0]);
  assert.equal((calls[0][7] as Record<string, string>)['Idempotency-Key'], events[0].id);
  assert.equal(calls[0][1], calls[1][1]);
  assert.deepEqual(calls[0][7], calls[1][7]);
  await store.saveCampaign({ ...campaign, id: 'no-webhook', webhook: undefined });
  assert.equal(await store.reserve({ ...send, id: 'no-webhook-send', campaignId: 'no-webhook' }), true);
  assert.equal(await store.transition('no-webhook-send', 'reserved', 'dispatching', at), true);
  assert.equal(await store.transition('no-webhook-send', 'dispatching', 'sent', at, 'message-2'), true);
  assert.equal(await store.transition('no-webhook-send', 'sent', 'read', readAt), true);
  assert.deepEqual(await store.listWebhookEvents('no-webhook'), []);
});

test('campaign webhook signs exact body and uses stable event ID through existing retry boundary', async () => {
  const calls: unknown[][] = [];
  const controller = Object.create(WebhookController.prototype);
  controller.retryWebhookRequest = async (...args: unknown[]) => { calls.push(args); };
  const event = { id: 'event-1', campaignId: 'campaign-1', event: 'recipient.outcome_changed',
    occurredAt: '2026-01-01T00:00:00Z', data: { statusId: 'custom' } };
  const secret = 'synthetic-test-secret';
  const client = {} as AxiosInstance;
  await controller.deliverCampaignEvent(client, secret, event);
  await controller.deliverCampaignEvent(client, secret, event);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[0][0], client);
  assert.equal(calls[0][1], JSON.stringify(event));
  assert.deepEqual(calls[0][7], {
    'Content-Type': 'application/json',
    'X-Webhook-Signature': 'sha256=' + createHmac('sha256', secret).update(JSON.stringify(event)).digest('hex'),
    'Idempotency-Key': event.id,
  });
  assert.ok(!JSON.stringify(calls).includes(secret));
});

test('campaign delivery records sanitized HTTP outcomes without repeating a successful request on audit failure', async () => {
  const controller = Object.create(WebhookController.prototype);
  controller.logger = { log() {}, error() {} };
  const event = { id: 'event-2', campaignId: 'campaign-1', event: 'recipient.sent',
    occurredAt: '2026-01-01T00:00:00Z', data: {} };
  const attempts: any[] = [];
  let posts = 0;
  const client = { post: async () => { posts++; return { status: 204 }; } };
  await controller.deliverCampaignEvent(client, 'synthetic-only', event, async (attempt: unknown) => {
    attempts.push(attempt);
    throw new Error('synthetic audit failure');
  });
  assert.equal(posts, 1);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].eventId, event.id);
  assert.equal(attempts[0].campaignId, event.campaignId);
  assert.equal(attempts[0].statusCode, 204);
  assert.equal(attempts[0].error, null);
  const failure = { response: { status: 400 }, message: 'synthetic-only' };
  const badClient = { post: async () => { throw failure; } };
  await assert.rejects(controller.deliverCampaignEvent(badClient, 'synthetic-only', event,
    async (attempt: unknown) => { attempts.push(attempt); }), (error: unknown) => error === failure);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].statusCode, 400);
  assert.equal(attempts[1].error, 'http');
  assert.notEqual(attempts[0].id, attempts[1].id);
  assert.ok(!JSON.stringify(attempts).includes('synthetic-only'));
});

test('campaign destination rejects unsafe and mixed DNS answers and pins public TLS lookup', async () => {
  for (const target of ['http://example.com', 'https://user:pass@example.com', 'https://127.0.0.1',
    'https://169.254.169.254', 'https://[::1]', 'https://[::ffff:127.0.0.1]']) {
    await assert.rejects(createCampaignWebhookClient(target));
  }
  await assert.rejects(createCampaignWebhookClient('https://example.com', async () => [
    { address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 },
  ]));
  const client = await createCampaignWebhookClient('https://example.com/hooks?x=1', async () => [
    { address: '8.8.8.8', family: 4 },
  ]);
  assert.equal(client.defaults.baseURL, 'https://example.com/hooks?x=1');
  assert.equal(client.defaults.maxRedirects, 0);
  assert.equal(client.defaults.proxy, false);
  const pinned = await new Promise((resolve, reject) => {
    client.defaults.httpsAgent.options.lookup('example.com', { all: true }, (error: Error | null, addresses: unknown) =>
      error ? reject(error) : resolve(addresses));
  });
  assert.deepEqual(pinned, [{ address: '8.8.8.8', family: 4 }]);
  client.defaults.httpsAgent.destroy();
});

test('configured delivery validates destination before transport and closes its client', async () => {
  const calls: string[] = [];
  const storage = {
    getCampaign: async (id: string) => id === 'enabled' ? {
      webhook: { targetUrl: 'https://example.com/hooks', signingSecret: 'synthetic-only' },
    } : undefined,
  } as any;
  const client = { defaults: { httpsAgent: { destroy: () => calls.push('closed') } } } as unknown as AxiosInstance;
  const transport = {
    deliverStoredCampaignEvent: async (actual: AxiosInstance, secret: string, actualStorage: unknown,
      campaignId: string, eventId: string) => {
      assert.equal(actual, client);
      assert.equal(secret, 'synthetic-only');
      assert.equal(actualStorage, storage);
      assert.equal(campaignId, 'enabled');
      assert.equal(eventId, 'event-1');
      calls.push('delivered');
    },
  };
  const factory = async (target: string) => {
    assert.equal(target, 'https://example.com/hooks');
    calls.push('validated');
    return client;
  };
  assert.equal(await deliverConfiguredWebhook(storage, transport, 'disabled', 'event-1', factory), false);
  assert.deepEqual(calls, []);
  await assert.rejects(deliverConfiguredWebhook(storage, transport, 'enabled', 'event-1', async () => {
    throw new Error('unsafe destination');
  }), /unsafe destination/);
  assert.deepEqual(calls, []);
  assert.equal(await deliverConfiguredWebhook(storage, transport, 'enabled', 'event-1', factory), true);
  assert.deepEqual(calls, ['validated', 'delivered', 'closed']);
  await assert.rejects(deliverConfiguredWebhook(storage, {
    deliverStoredCampaignEvent: async () => { throw new Error('delivery failure'); },
  }, 'enabled', 'event-1', factory), /delivery failure/);
  assert.deepEqual(calls.slice(-2), ['validated', 'closed']);
});

test('webhook worker consumes bounded claims through the delivery boundary and isolates failures', async () => {
  const claims = ['ok', 'bad', 'disabled'].map(id => ({
    event: { id, campaignId: 'campaign', event: 'campaign.started', occurredAt: '2026-01-01T00:00:00Z', data: {} },
    token: id + '-token',
  }));
  const completed: unknown[] = [];
  const storage = {
    claimWebhook: async (lease: number) => { assert.equal(lease, 3600000); return claims.shift(); },
    finishWebhook: async (claim: any, result: string) => { completed.push([claim.token, result]); return true; },
  } as any;
  const transport = {} as any;
  const worker = new CampaignWebhookWorker(storage, transport, { leaseMs: 3600000, pollMs: 1000, batchSize: 2 },
    () => assert.fail('unexpected worker error'), async (actual, sender, campaignId, eventId) => {
      assert.equal(actual, storage);
      assert.equal(sender, transport);
      assert.equal(campaignId, 'campaign');
      if (eventId === 'bad') throw new Error('delivery failed');
      return eventId !== 'disabled';
    });
  assert.equal(await worker.drain(), 2);
  assert.equal(await worker.drain(), 1);
  assert.equal(await worker.drain(), 0);
  assert.deepEqual(completed, [['ok-token', 'delivered'], ['bad-token', 'failed'], ['disabled-token', 'disabled']]);
});

test('webhook worker renews a live claim and does not finish a lost claim', async () => {
  const claim = { event: { id: 'slow', campaignId: 'campaign', event: 'campaign.started',
    occurredAt: '2026-01-01T00:00:00Z', data: {} }, token: 'lease' };
  let release!: () => void;
  const renewal = new Promise<void>(resolve => { release = resolve; });
  let renewals = 0;
  let finishes = 0;
  let errors = 0;
  const storage = {
    claimWebhook: async () => claim,
    renewWebhook: async (actual: unknown, lease: number) => {
      assert.equal(actual, claim);
      assert.equal(lease, 30);
      renewals++;
      release();
      return false;
    },
    finishWebhook: async () => { finishes++; return true; },
  } as any;
  const worker = new CampaignWebhookWorker(storage, {} as any, { leaseMs: 30, pollMs: 1000, batchSize: 1 },
    () => { errors++; }, async () => {
      const keepAlive = setTimeout(() => release(), 1000);
      await renewal;
      clearTimeout(keepAlive);
      return true;
    });
  assert.equal(await worker.drain(), 1);
  assert.equal(renewals, 1);
  assert.equal(finishes, 0);
  assert.equal(errors, 1);
});

test('worker runtime configuration and stop prevent further claims', async () => {
  assert.equal(webhookWorkerOptions({ DATABASE_PROVIDER: 'mysql' }), undefined);
  assert.equal(webhookWorkerOptions({ CAMPAIGN_WEBHOOK_WORKER_ENABLED: 'false' }), undefined);
  const options = webhookWorkerOptions({ CAMPAIGN_WEBHOOK_BATCH_SIZE: '2', CAMPAIGN_WEBHOOK_POLL_MS: '50' })!;
  assert.equal(options.batchSize, 2);
  assert.equal(options.pollMs, 50);
  let claims = 0;
  let finishes = 0;
  const claim = { event: { id: 'one', campaignId: 'campaign', event: 'campaign.started',
    occurredAt: '2026-01-01T00:00:00Z', data: {} }, token: 'token' };
  const storage = {
    claimWebhook: async () => { claims++; return claim; },
    finishWebhook: async () => { finishes++; return true; },
  } as any;
  const worker = new CampaignWebhookWorker(storage, {} as any, options, () => assert.fail('worker error'),
    async () => { worker.stop(); return true; });
  assert.equal(await worker.drain(), 1);
  assert.equal(await worker.drain(), 0);
  assert.equal(claims, 1);
  assert.equal(finishes, 1);
});
