import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 preview cannot reserve capacity or lock send order. This exercises the
// HTTP preview and direct dispatch with synthetic snapshots and transport;
// automatic worker scheduling is not exercised here.
test('168 dispatch can change preview order while preserving sticky sender capacity', async () => {
  const campaign = { id: 'preview-order-not-locked', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const rows = ['23', '24'].map(suffix => ({ campaignId: campaign.id, phone: '+120255501' + suffix,
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  const a = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'],
    privateDailyCap: 1, usedToday: 0 };
  const b = { id: 'B', connected: true, campaignsAllowed: true, region: '+30', languages: ['en'],
    privateDailyCap: 10, usedToday: 0 };
  const sticky = { region: '+1', previousInstanceId: 'A' };
  const contexts = new Map([[rows[0].phone, { region: '+1' }], [rows[1].phone, sticky]]);
  const store = new MemoryCampaignStorage(); await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  const app = express(); app.use('/campaigns', createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts, senders: [a, b] }) }, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/preview';
    const response = await fetch(url); assert.equal(response.status, 200);
    const assignments = (await response.json()).assignments as { phone: string; instanceId?: string; excluded?: string }[];
    assert.equal(assignments.length, 2);
    assert.equal(assignments.find(row => row.phone === rows[0].phone)?.instanceId, 'A');
    assert.equal(assignments.find(row => row.phone === rows[1].phone)?.excluded, 'sticky_sender_unavailable');
    assert.deepEqual(await store.listSends(campaign.id), []);
    assert.deepEqual([a.usedToday, b.usedToday], [0, 0]);
    assert.equal(await store.getLifecycle(campaign.id), 'draft');
    assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
    const calls: { sender: string; phone: string }[] = [];
    const dispatcher = new CampaignDispatcher(store, { send: async (sender, phone) => {
      calls.push({ sender, phone }); return { messageId: 'synthetic-' + calls.length };
    } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
      failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
    () => new Date('2026-01-05T12:00:00Z'), () => 0);
    // The sticky recipient goes first using real, unreserved A capacity.
    assert.equal(await dispatcher.dispatch(campaign, rows[1], sticky, [a, b]), 'sent');
    // The caller refreshes usage; the non-sticky recipient can use B.
    assert.equal(await dispatcher.dispatch(campaign, rows[0], { region: '+1' }, [{ ...a, usedToday: 1 }, b]), 'sent');
    assert.deepEqual(calls, [{ sender: 'A', phone: rows[1].phone }, { sender: 'B', phone: rows[0].phone }]);
    const sends = await store.listSends(campaign.id);
    assert.equal(sends.length, 2);
    for (const [index, sender] of ['B', 'A'].entries()) {
      const matching = sends.filter(send => send.phone === rows[index].phone);
      assert.equal(matching.length, 1); assert.equal(matching[0].instanceId, sender);
      assert.equal(matching[0].state, 'sent');
    }
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
