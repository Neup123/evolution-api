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
