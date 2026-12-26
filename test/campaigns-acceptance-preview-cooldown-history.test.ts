import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import * as distribution from '../src/campaigns/distribution';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 cross-campaign cooldown: preview must derive prior sends from storage.
// Worker scheduling and the inbound-event path remain separately pending.
test('168 preview derives cross-campaign cooldown from stored sends', async t => {
  if (typeof (distribution as any).latestPriorCampaignTimes !== 'function') {
    t.skip('Branch-only tree lacks prior campaign preview history'); return;
  }
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'preview-cooldown-target', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 2, optOutKeywords: {} };
  const prior = { ...campaign, id: 'preview-cooldown-prior' };
  const recent = '+12025550123', expired = '+12025550124', control = '+12025550125';
  await store.saveCampaign(campaign); await store.saveCampaign(prior);
  for (const phone of [recent, expired, control]) {
    await store.upsertRecipient({ campaignId: campaign.id, phone, sources: ['imported'], variables: {} });
  }
  const now = Date.now();
  for (const [id, phone, days] of [['recent', recent, 1], ['expired', expired, 3]] as const) {
    const at = new Date(now - days * 86400000).toISOString();
    assert.equal(await store.reserve({ id, campaignId: prior.id, phone, instanceId: 'A', language: 'en',
      state: 'reserved', createdAt: at, updatedAt: at }), true);
    assert.equal(await store.transition(id, 'reserved', 'dispatching', at), true);
    assert.equal(await store.transition(id, 'dispatching', 'sent', at, 'ack-' + id), true);
  }
  const before = await store.listSends(prior.id);
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const router = createCampaignRouter(store, { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [sender] }) },
    (_req, _res, next) => next());
  const app = express(); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const response = await fetch('http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/preview');
    assert.equal(response.status, 200);
    const body = await response.json(); assert.equal(body.recipientCount, 3); assert.equal(body.assignedCount, 2);
    const row = (phone: string) => body.assignments.find((item: any) => item.phone === phone);
    assert.equal(row(recent).excluded, 'cooldown'); assert.equal(row(recent).instanceId, undefined);
    assert.equal(row(expired).instanceId, 'A'); assert.equal(row(control).instanceId, 'A');
    assert.deepEqual(await store.listSends(prior.id), before);
    assert.deepEqual(await store.listSends(campaign.id), []); assert.equal(sender.usedToday, 0);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
