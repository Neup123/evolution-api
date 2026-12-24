import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import express from 'express';

import { CampaignDefinition, CampaignRecipient } from '../src/campaigns/model';
import { phoneFromJid, resolveRecipientHints } from '../src/campaigns/planning-source';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

test('campaign HTTP routes validate, authorize, persist and preview without reservations', async () => {
  const storage = new MemoryCampaignStorage();
  const recipients: CampaignRecipient[] = [];
  const definition: Omit<CampaignDefinition, 'id'> = {
    name: 'Synthetic',
    audience: { sources: ['imported', 'contacts'], combine: 'OR' },
    templates: { en: { text: 'Hello {{name}}' } },
    variableDefaults: { name: 'friend' },
    fallbackLanguage: 'en',
    participatingInstances: 'all',
    defaultDailyCap: 10,
    routingRules: [],
    cooldownDays: 2,
    optOutKeywords: { en: ['STOP'] },
  };
  const app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({
      recipients,
      contexts: new Map(),
      senders: [{ id: 'a', connected: true, campaignsAllowed: true, region: '', languages: ['en'], usedToday: 0 }],
    }),
  }, (req, res, next) => {
    if (req.get('apikey') !== 'synthetic-test-key') {
      res.sendStatus(401);
      return;
    }
    next();
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns';
    const headers = { apikey: 'synthetic-test-key', 'Content-Type': 'application/json' };
    const post = (body: unknown, authorized = true) => fetch(base + '/create', {
      method: 'POST', headers: authorized ? headers : { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal((await post(definition, false)).status, 401);
    assert.equal((await post({ ...definition, defaultDailyCap: -1 })).status, 400);
    assert.equal((await fetch(base + '/missing/preview', { headers })).status, 404);
    const created = await post(definition);
    assert.equal(created.status, 201);
    const campaign = await created.json() as CampaignDefinition;
    assert.ok(campaign.id);
    assert.deepEqual(await storage.getCampaign(campaign.id), campaign);
    const preview = async () => {
      const response = await fetch(base + '/' + campaign.id + '/preview', { headers });
      assert.equal(response.status, 200);
      return (await response.json()).assignments;
    };
    assert.deepEqual(await preview(), []);
    const person: CampaignRecipient = {
      campaignId: campaign.id, phone: '+12025550123', sources: ['imported'], variables: {},
    };
    await storage.upsertRecipient(person);
    assert.equal((await preview())[0].instanceId, 'a');
    recipients.push({ ...person, phone: '+12025550124', sources: ['contacts'] });
    assert.equal((await preview()).length, 2);
    await storage.optOut({ phone: person.phone, sourceCampaignId: campaign.id, optedOutAt: new Date().toISOString() });
    assert.equal((await preview()).find((row: { phone: string }) => row.phone === person.phone).excluded, 'opted_out');
    assert.deepEqual(await storage.listSends(campaign.id), []);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('recipient phone hints resolve calling region and supported country language', () => {
  const phone = phoneFromJid('302101234567@s.whatsapp.net');
  assert.equal(phone, '+302101234567');
  assert.deepEqual(resolveRecipientHints(phone!, { region: '' }), { region: '+30', countryLanguage: 'el' });
  assert.deepEqual(resolveRecipientHints('+12025550123', { region: '' }), { region: '+1', countryLanguage: 'en' });
});

test('recipient hints preserve authoritative context and safely fall back for unknown language', () => {
  const known = { region: '+44', countryLanguage: 'en', previousLanguage: 'fr', previousInstanceId: 'a' };
  assert.deepEqual(resolveRecipientHints('+302101234567', known), known);
  assert.deepEqual(resolveRecipientHints('+33123456789', { region: '' }), {
    region: '+33',
    countryLanguage: undefined,
  });
  const unknown = { region: '', previousInstanceId: 'b' };
  assert.deepEqual(resolveRecipientHints('+999123456789', unknown), unknown);
  assert.equal(phoneFromJid('123456789@g.us'), undefined);
  assert.equal(phoneFromJid('123456789@lid'), undefined);
});
