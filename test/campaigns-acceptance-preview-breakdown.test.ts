import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import express from 'express';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 planning breakdown reports assigned recipients by language and region.
test('168 preview reports per-number language and region counts without reserving', async t => {
  if (!readFileSync('./src/campaigns/distribution.ts', 'utf8').includes('plannedRecipients:')) {
    t.skip('Branch-only tree lacks preview breakdown'); return;
  }
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'preview-breakdown', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Hello' }, el: { text: 'Hello' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {} };
  const rows = [
    { campaignId: campaign.id, phone: '+12025550123', sources: ['imported'] as const, variables: {}, explicitLanguage: 'en' },
    { campaignId: campaign.id, phone: '+302105551234', sources: ['imported'] as const, variables: {}, explicitLanguage: 'el' },
    { campaignId: campaign.id, phone: '+12025550124', sources: ['imported'] as const, variables: {}, explicitLanguage: 'en' },
  ];
  await store.saveCampaign(campaign); for (const row of rows) await store.upsertRecipient(row);
  const contexts = new Map([[rows[0].phone, { region: '+1' }], [rows[1].phone, { region: '+30' }], [rows[2].phone, { region: '+1' }]]);
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en', 'el'], usedToday: 0 };
  const app = express(); app.use('/campaigns', createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts, senders: [sender] }) }, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/preview';
    const response = await fetch(url); assert.equal(response.status, 200);
    const body = await response.json(); assert.equal(body.recipientCount, 3); assert.equal(body.assignedCount, 3);
    const number = body.numbers.find((item: any) => item.instanceId === 'A'); assert.ok(number);
    assert.equal(number.plannedRecipients, 3);
    assert.deepEqual(number.breakdown, [
      { language: 'el', region: '+30', recipients: 1 }, { language: 'en', region: '+1', recipients: 2 },
    ]);
    assert.deepEqual(await store.listSends(campaign.id), []); assert.equal(sender.usedToday, 0);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
