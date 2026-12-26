import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 distribution and live preview: compare consumed cap fractions rather
// than raw counts, and ensure the preview only changes its local snapshot.
test('168 preview balances cap utilization and recomputes when sender usage changes', async () => {
  const campaign = { id: 'preview-load-balance', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const rows = ['23', '24', '25', '26'].map(suffix => ({ campaignId: campaign.id,
    phone: '+120255501' + suffix, sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  const senders = [
    { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 3, privateDailyCap: 10 },
    { id: 'B', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 2, privateDailyCap: 4 },
  ];
  const store = new MemoryCampaignStorage(); await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  const app = express(); app.use('/campaigns', createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders }) }, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/preview';
    const preview = async () => { const response = await fetch(url); assert.equal(response.status, 200); return response.json(); };
    const before = await store.listRecipients(campaign.id);
    const first = await preview();
    assert.equal(first.assignments.length, 4);
    // A starts at 30% while B starts at 50%; A wins the 50% tie by ID.
    assert.deepEqual(first.assignments.map((row: any) => row.instanceId), ['A', 'A', 'A', 'B']);
    assert.deepEqual(senders.map(sender => sender.usedToday), [3, 2]);
    assert.deepEqual((await preview()).assignments, first.assignments);
    assert.deepEqual(await store.listRecipients(campaign.id), before);
    assert.deepEqual(await store.listSends(campaign.id), []);
    senders[0].usedToday = 7;
    const changed = await preview();
    // B now starts at 50% while A starts at 70%, so the first assignment changes.
    assert.equal(changed.assignments[0].instanceId, 'B');
    assert.deepEqual(senders.map(sender => sender.usedToday), [7, 2]);
    assert.deepEqual(await store.listRecipients(campaign.id), before);
    assert.deepEqual(await store.listSends(campaign.id), []);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
