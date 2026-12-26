import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 audience sources are optional and selectable. Exercise the real
// preview with synthetic repository rows and contact snapshots.
test('168 single-source preview excludes recipients found only in the unselected source', async () => {
  const shared = '+12025550123', importedOnly = '+12025550124', contactOnly = '+12025550125';
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  for (const source of ['imported', 'contacts'] as const) {
    for (const combine of ['AND', 'OR'] as const) {
      const campaign = { id: 'single-source-' + source + '-' + combine, name: 'Synthetic',
        audience: { sources: [source], combine },
        templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
        participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
        optOutKeywords: {} };
      const store = new MemoryCampaignStorage(); await store.saveCampaign(campaign);
      for (const phone of [shared, importedOnly]) await store.upsertRecipient({
        campaignId: campaign.id, phone, sources: ['imported'], variables: {}, timezone: 'UTC',
      });
      const contacts = [shared, contactOnly].map(phone => ({
        campaignId: campaign.id, phone, sources: ['contacts'] as const, variables: {}, timezone: 'UTC',
      }));
      const before = await store.listRecipients(campaign.id);
      const app = express(); app.use('/campaigns', createCampaignRouter(store,
        { snapshot: async () => ({ recipients: contacts, contexts: new Map(), senders: [sender] }) },
        (_req, _res, next) => next()));
      const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
      try {
        const address = server.address(); assert.ok(address && typeof address !== 'string');
        const response = await fetch('http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/preview');
        assert.equal(response.status, 200);
        const assignments = (await response.json()).assignments as { phone: string; instanceId?: string }[];
        const expected = source === 'imported' ? [shared, importedOnly] : [shared, contactOnly];
        assert.deepEqual(assignments.map(row => row.phone).sort(), expected.sort());
        assert.equal(assignments.filter(row => row.phone === shared).length, 1);
        assert.ok(assignments.every(row => row.instanceId === 'A'));
        assert.deepEqual(await store.listRecipients(campaign.id), before);
        assert.deepEqual(await store.listSends(campaign.id), []);
        assert.equal(await store.getLifecycle(campaign.id), 'draft');
        assert.equal(sender.usedToday, 0);
      } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
    }
  }
});
