import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import express from 'express';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 preview should reflect live reservation state without locking recipients.
test('168 released reservation becomes plannable until the recipient is sent', async t => {
  const source = readFileSync('./src/campaigns/distribution.ts', 'utf8');
  if (!source.includes('processedPhones')) {
    t.skip('Branch-only tree lacks processed-recipient preview'); return;
  }
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'preview-release', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {} };
  const phone = '+12025550123', at = '2026-01-05T12:00:00Z';
  await store.saveCampaign(campaign);
  await store.upsertRecipient({ campaignId: campaign.id, phone, sources: ['imported'], variables: {} });
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const app = express(); app.use('/campaigns', createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [sender] }) }, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/preview';
    const preview = async () => {
      const response = await fetch(url); assert.equal(response.status, 200); return response.json();
    };
    assert.equal(await store.reserve({ id: 'first', campaignId: campaign.id, phone, instanceId: 'A',
      language: 'en', state: 'reserved', createdAt: at, updatedAt: at }), true);
    const reservedBefore = await store.listSends(campaign.id);
    const blocked = await preview();
    assert.equal(blocked.recipientCount, 1); assert.equal(blocked.assignedCount, 0);
    assert.equal(blocked.assignments[0].phone, phone); assert.equal(blocked.assignments[0].excluded, 'already_processed');
    assert.deepEqual(await store.listSends(campaign.id), reservedBefore);
    assert.equal(await store.transition('first', 'reserved', 'released', at), true);
    const releasedBefore = await store.listSends(campaign.id);
    const released = await preview();
    assert.equal(released.recipientCount, 1); assert.equal(released.assignedCount, 1);
    assert.equal(released.assignments[0].phone, phone); assert.equal(released.assignments[0].instanceId, 'A');
    assert.deepEqual(await store.listSends(campaign.id), releasedBefore);
    assert.equal(await store.reserve({ id: 'second', campaignId: campaign.id, phone, instanceId: 'A',
      language: 'en', state: 'reserved', createdAt: at, updatedAt: at }), true);
    assert.equal(await store.transition('second', 'reserved', 'dispatching', at), true);
    assert.equal(await store.transition('second', 'dispatching', 'sent', at, 'synthetic-ack'), true);
    const sentBefore = await store.listSends(campaign.id);
    const sent = await preview();
    assert.equal(sent.recipientCount, 1); assert.equal(sent.assignedCount, 0);
    assert.equal(sent.assignments[0].excluded, 'already_processed');
    assert.deepEqual(await store.listSends(campaign.id), sentBefore);
    assert.deepEqual(sentBefore.map(row => row.state).sort(), ['released', 'sent']);
    assert.equal(sender.usedToday, 0);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
