import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';

import type { AxiosInstance } from 'axios';

import { WebhookController } from '../src/api/integrations/event/webhook/webhook.controller';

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
