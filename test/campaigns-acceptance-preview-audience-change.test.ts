import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 preview is a live plan, not a lock on campaign configuration.
// The configuration update uses the repository interface; no campaign-edit
// HTTP endpoint or automatic worker scheduling is claimed here.
test('168 audience combination can change after preview before campaign start', async () => {
  const campaign = { id: 'preview-audience-change', name: 'Synthetic',
    audience: { sources: ['imported', 'contacts'] as const, combine: 'AND' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const shared = '+12025550123', importedOnly = '+12025550124', contactOnly = '+12025550125';
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const store = new MemoryCampaignStorage(); await store.saveCampaign(campaign);
  for (const phone of [shared, importedOnly]) await store.upsertRecipient({
    campaignId: campaign.id, phone, sources: ['imported'], variables: {}, timezone: 'UTC',
  });
  const contacts = [shared, contactOnly].map(phone => ({ campaignId: campaign.id, phone,
    sources: ['contacts'] as const, variables: {}, timezone: 'UTC' }));
  const before = await store.listRecipients(campaign.id);
  const app = express(); app.use('/campaigns', createCampaignRouter(store,
    { snapshot: async () => ({ recipients: contacts, contexts: new Map(), senders: [sender] }) },
    (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    const preview = async () => {
      const response = await fetch(base + '/preview'); assert.equal(response.status, 200);
      return (await response.json()).assignments as { phone: string; instanceId?: string }[];
    };
    const first = await preview();
    assert.deepEqual(first.map(row => row.phone), [shared]);
    assert.equal(first[0].instanceId, 'A');
    assert.equal(await store.getLifecycle(campaign.id), 'draft');
    assert.deepEqual(await store.listSends(campaign.id), []);
    await store.saveCampaign({ ...campaign, audience: { ...campaign.audience, combine: 'OR' } });
    assert.equal(await store.getLifecycle(campaign.id), 'draft');
    const updated = await preview();
    assert.deepEqual(updated.map(row => row.phone).sort(), [shared, importedOnly, contactOnly].sort());
    assert.equal(updated.length, 3); assert.ok(updated.every(row => row.instanceId === 'A'));
    assert.equal(updated.filter(row => row.phone === shared).length, 1);
    assert.deepEqual(await store.listRecipients(campaign.id), before);
    assert.deepEqual(await store.listSends(campaign.id), []);
    assert.equal(sender.usedToday, 0);
    const started = await fetch(base + '/start', { method: 'POST' });
    assert.equal(started.status, 200); assert.equal((await started.json()).state, 'running');
    assert.equal(await store.getLifecycle(campaign.id), 'running');
    assert.equal((await store.getCampaign(campaign.id))?.audience.combine, 'OR');
    assert.deepEqual(await store.listSends(campaign.id), []);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
