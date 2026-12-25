import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 template settings and optional buttons belong to each campaign.
// This exercises the create route and direct synthetic dispatch, not
// automatic scheduling or any live messaging transport.
test('168 campaigns keep their own button choices for the same recipient', async () => {
  const store = new MemoryCampaignStorage();
  const app = express(); app.use(express.json()); app.use('/campaigns', createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/campaigns/create';
    const common = { name: 'Synthetic', audience: { sources: ['imported'], combine: 'OR' },
      variableDefaults: { name: 'Friend' }, fallbackLanguage: 'en', participatingInstances: 'all',
      defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {} };
    const templates = [
      { en: { text: 'First {{name}}', buttons: [{ id: 'answer', label: 'Join {{name}}' }] } },
      { en: { text: 'Second {{name}}', buttons: [{ id: 'answer', label: 'Decline {{name}}' }] } },
      { en: { text: 'Text only {{name}}' } },
    ];
    const campaigns = [];
    for (const template of templates) {
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...common, templates: template }) });
      assert.equal(response.status, 201); const campaign = await response.json(); assert.ok(campaign.id);
      assert.deepEqual(campaign.templates, template);
      campaigns.push(campaign);
    }
    assert.equal(new Set(campaigns.map(campaign => campaign.id)).size, 3);
    const phone = '+12025550123';
    const rows = campaigns.map(campaign => ({ campaignId: campaign.id, phone, sources: ['imported'] as const,
      variables: { name: 'Ada' }, timezone: 'UTC' }));
    for (const [index, campaign] of campaigns.entries()) {
      await store.upsertRecipient(rows[index]);
      assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
    }
    const calls: { sender: string; phone: string; template: unknown }[] = [];
    const dispatcher = new CampaignDispatcher(store, { send: async (sender, to, template) => {
      calls.push({ sender, phone: to, template }); return { messageId: 'synthetic-' + calls.length };
    } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
      failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
    () => new Date('2026-01-05T12:00:00Z'), () => 0);
    const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
    for (const [index, campaign] of campaigns.entries()) {
      const saved = await store.getCampaign(campaign.id); assert.ok(saved);
      assert.equal(await dispatcher.dispatch(saved, rows[index], { region: '+1' }, [sender]), 'sent');
    }
    assert.deepEqual(calls, [
      { sender: 'A', phone, template: { text: 'First Ada', buttons: [{ id: 'answer', label: 'Join Ada' }] } },
      { sender: 'A', phone, template: { text: 'Second Ada', buttons: [{ id: 'answer', label: 'Decline Ada' }] } },
      { sender: 'A', phone, template: { text: 'Text only Ada' } },
    ]);
    for (const [index, campaign] of campaigns.entries()) {
      assert.deepEqual((await store.getCampaign(campaign.id))?.templates, templates[index]);
      const sends = await store.listSends(campaign.id);
      assert.equal(sends.length, 1); assert.equal(sends[0].phone, phone);
      assert.equal(sends[0].instanceId, 'A'); assert.equal(sends[0].state, 'sent');
    }
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
