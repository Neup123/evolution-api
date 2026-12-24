import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';

import { RecipientContext, SenderSnapshot } from '../src/campaigns/distribution';
import { CampaignDefinition, CampaignRecipient } from '../src/campaigns/model';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// Issue #168, criteria 1–3 and 8: real GET preview route, real audience
// selection and memory repository. Contacts and conversation history enter
// through the documented snapshot interface, not a precomputed plan.
const shared = '+12025550123';
const importedOnly = '+12025550124';
const contactOnly = '+12025550125';
const later = '+12025550126';
const unrelated = '+12025550127';
const a: SenderSnapshot = {
  id: 'A', connected: true, campaignsAllowed: true, region: '+30', languages: ['en'], usedToday: 0, privateDailyCap: 1,
};
const b: SenderSnapshot = { ...a, id: 'B', region: '+1', privateDailyCap: 4 };
type Row = { phone: string; instanceId?: string; excluded?: string; language?: string };

for (const combine of ['AND', 'OR'] as const) {
  test('168.1–3/8 actual HTTP ' + combine + ' preview dedupes, respects sticky sender and never locks state', async () => {
    const campaign: CampaignDefinition = {
      id: 'preview-' + combine, name: 'Synthetic preview',
      audience: { sources: ['imported', 'contacts'], combine },
      templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
      participatingInstances: 'all', defaultDailyCap: 4, routingRules: [],
      cooldownDays: 2, optOutKeywords: { en: ['STOP'] },
    };
    const store = new MemoryCampaignStorage();
    const row = (phone: string, source: 'imported' | 'contacts', campaignId = campaign.id): CampaignRecipient =>
      ({ campaignId, phone, sources: [source], variables: {}, timezone: 'UTC' });
    await store.saveCampaign(campaign);
    await store.upsertRecipient(row(shared, 'imported'));
    await store.upsertRecipient(row(shared, 'imported'));
    await store.upsertRecipient(row(importedOnly, 'imported'));
    const contacts = [row(shared, 'contacts'), row(shared, 'contacts'),
      row(contactOnly, 'contacts'), row(unrelated, 'contacts', 'other')];
    const contexts = new Map<string, RecipientContext>([[shared, { region: '+1', previousInstanceId: 'A' }]]);
    const senders = [{ ...a }];
    const app = express();
    app.use('/campaigns', createCampaignRouter(store, {
      snapshot: async () => ({ recipients: contacts, contexts, senders }),
    }, (req, res, next) => {
      if (req.get('apikey') !== 'synthetic-test-key') { res.sendStatus(401); return; }
      next();
    }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const url = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/preview';
      const preview = async (): Promise<Row[]> => {
        const response = await fetch(url, { headers: { apikey: 'synthetic-test-key' } });
        assert.equal(response.status, 200);
        const body = await response.json() as { asOf: string; assignments: Row[] };
        assert.ok(Number.isFinite(Date.parse(body.asOf)));
        return body.assignments;
      };
      const assertReadOnly = async (before: unknown) => {
        assert.deepEqual(await store.listRecipients(campaign.id), before);
        assert.deepEqual(await store.listSends(campaign.id), []);
        assert.deepEqual(await store.getCampaign(campaign.id), campaign);
        assert.equal(await store.getLifecycle(campaign.id), 'draft');
        assert.ok(senders.every(sender => sender.usedToday === 0));
      };
      assert.equal((await fetch(url)).status, 401);
      const initialRows = await store.listRecipients(campaign.id);
      const originalContacts = structuredClone(contacts);
      const originalContexts = structuredClone(contexts);
      const first = await preview();
      const expected = combine === 'AND' ? [shared] : [shared, importedOnly, contactOnly].sort();
      assert.deepEqual(first.map(r => r.phone).sort(), expected);
      assert.equal(first.length, expected.length);
      assert.equal(first.filter(r => r.instanceId).length, 1);
      assert.equal(first.find(r => r.phone === shared)?.instanceId, 'A');
      assert.deepEqual(await preview(), first);
      await assertReadOnly(initialRows);
      assert.deepEqual(contacts, originalContacts);
      assert.deepEqual(contexts, originalContexts);

      senders.push({ ...b });
      await store.upsertRecipient(row(later, 'imported'));
      contacts.push(row(later, 'contacts'));
      const updatedRows = await store.listRecipients(campaign.id);
      const second = await preview();
      const expectedAfter = [...expected, later].sort();
      assert.deepEqual(second.map(r => r.phone).sort(), expectedAfter);
      assert.equal(second.length, expectedAfter.length);
      assert.equal(second.find(r => r.phone === shared)?.instanceId, 'A');
      assert.equal(second.find(r => r.phone === later)?.instanceId, 'B');
      assert.equal(second.filter(r => r.instanceId === 'A').length, 1);
      assert.equal(second.filter(r => r.instanceId === 'B').length, expectedAfter.length - 1);
      assert.deepEqual(await preview(), second);
      await assertReadOnly(updatedRows);

      // Changing eligibility after preview must replan, not retain old assignments.
      senders[0].connected = false;
      const third = await preview();
      const sticky = third.find(r => r.phone === shared);
      assert.ok(sticky);
      assert.equal(sticky.phone, shared);
      assert.equal(sticky.excluded, 'sticky_sender_unavailable');
      assert.equal(sticky.instanceId, undefined);
      // The newer base adds explicit stickiness reporting to the same row.
      // Assert all three fields together when the expanded contract is present.
      if ('previousInstanceId' in sticky || 'sticky' in sticky || 'stickinessSatisfied' in sticky) {
        assert.equal(sticky.previousInstanceId, 'A');
        assert.equal(sticky.sticky, true);
        assert.equal(sticky.stickinessSatisfied, false);
      }
      assert.equal(third.filter(r => r.instanceId === 'B').length, expectedAfter.length - 1);
      await assertReadOnly(updatedRows);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
}

test.todo('168.8 GET /campaigns/:id/preview reporting fields pending: explicit total recipient count, per-number counts split by language/region, exclusion totals and estimated sending days; current response exposes asOf and assignments only, whose counts are asserted above');
