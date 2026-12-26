import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 preview reads current list/contact membership rather than freezing it.
// Contacts are supplied through the existing synthetic planning snapshot.
test('168 preview recomputes AND and OR when a contact disappears and returns', async () => {
  const shared = '+12025550123', control = '+12025550124';
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  for (const combine of ['AND', 'OR'] as const) {
    const campaign = { id: 'preview-contact-removal-' + combine, name: 'Synthetic',
      audience: { sources: ['imported', 'contacts'] as const, combine },
      templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
      participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
      optOutKeywords: {} };
    const contact = (phone: string) => ({ campaignId: campaign.id, phone, sources: ['contacts'] as const,
      variables: {}, timezone: 'UTC' });
    const contacts = [contact(shared), contact(control)];
    const store = new MemoryCampaignStorage(); await store.saveCampaign(campaign);
    for (const phone of [shared, control]) await store.upsertRecipient({
      campaignId: campaign.id, phone, sources: ['imported'], variables: {}, timezone: 'UTC',
    });
    const importedBefore = await store.listRecipients(campaign.id);
    const app = express(); app.use('/campaigns', createCampaignRouter(store,
      { snapshot: async () => ({ recipients: contacts, contexts: new Map(), senders: [sender] }) },
      (_req, _res, next) => next()));
    const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    try {
      const address = server.address(); assert.ok(address && typeof address !== 'string');
      const url = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/preview';
      const preview = async () => {
        const response = await fetch(url); assert.equal(response.status, 200);
        return (await response.json()).assignments as { phone: string; instanceId?: string }[];
      };
      const assertPhones = (rows: { phone: string; instanceId?: string }[], expected: string[]) => {
        assert.deepEqual(rows.map(row => row.phone).sort(), expected.sort());
        assert.ok(rows.every(row => row.instanceId === 'A'));
      };
      assertPhones(await preview(), [shared, control]);
      contacts.splice(0, 1);
      assertPhones(await preview(), combine === 'AND' ? [control] : [shared, control]);
      contacts.push(contact(shared));
      const restored = await preview();
      assertPhones(restored, [shared, control]);
      assert.equal(restored.filter(row => row.phone === shared).length, 1);
      assert.deepEqual(await store.listRecipients(campaign.id), importedBefore);
      assert.deepEqual(await store.listSends(campaign.id), []);
      assert.equal(await store.getLifecycle(campaign.id), 'draft');
      assert.equal(sender.usedToday, 0);
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  }
});
