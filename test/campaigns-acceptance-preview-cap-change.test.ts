import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 preview cannot lock campaign capacity. This changes configuration via
// the repository, then uses HTTP preview and direct synthetic dispatch; no
// campaign-edit endpoint or automatic scheduler is claimed.
test('168 raising the campaign cap after preview makes a previously excluded recipient eligible', async () => {
  const campaign = { id: 'preview-cap-change', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 0, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const recipient = { campaignId: campaign.id, phone: '+12025550123',
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' };
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const store = new MemoryCampaignStorage(); await store.saveCampaign(campaign); await store.upsertRecipient(recipient);
  const originalRecipients = await store.listRecipients(campaign.id);
  const app = express(); app.use('/campaigns', createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [sender] }) }, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    const preview = async () => {
      const response = await fetch(base + '/preview'); assert.equal(response.status, 200);
      const assignments = (await response.json()).assignments as { phone: string; instanceId?: string; excluded?: string }[];
      assert.equal(assignments.length, 1); assert.equal(assignments[0].phone, recipient.phone);
      return assignments[0];
    };
    assert.equal((await preview()).excluded, 'no_eligible_sender');
    assert.equal(await store.getLifecycle(campaign.id), 'draft');
    assert.deepEqual(await store.listSends(campaign.id), []);
    await store.saveCampaign({ ...campaign, defaultDailyCap: 1 });
    const updatedPlan = await preview();
    assert.equal(updatedPlan.instanceId, 'A'); assert.equal(updatedPlan.excluded, undefined);
    assert.deepEqual(await store.listRecipients(campaign.id), originalRecipients);
    assert.deepEqual(await store.listSends(campaign.id), []); assert.equal(sender.usedToday, 0);
    assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
    const saved = await store.getCampaign(campaign.id); assert.ok(saved);
    const calls: { sender: string; phone: string }[] = [];
    const dispatcher = new CampaignDispatcher(store, { send: async (id, phone) => {
      calls.push({ sender: id, phone }); return { messageId: 'synthetic-ack' };
    } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
      failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
    () => new Date('2026-01-05T12:00:00Z'), () => 0);
    assert.equal(await dispatcher.dispatch(saved, recipient, { region: '+1' }, [sender]), 'sent');
    assert.deepEqual(calls, [{ sender: 'A', phone: recipient.phone }]);
    const sends = await store.listSends(campaign.id);
    assert.equal(sends.length, 1); assert.equal(sends[0].phone, recipient.phone);
    assert.equal(sends[0].instanceId, 'A'); assert.equal(sends[0].state, 'sent');
    assert.equal(sends[0].messageId, 'synthetic-ack');
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
