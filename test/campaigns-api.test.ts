import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import express from 'express';

import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { renderCampaignTemplate } from '../src/campaigns/distribution';
import { CampaignCommand, CampaignState, nextCampaignState } from '../src/campaigns/lifecycle';
import { CampaignDefinition, CampaignRecipient } from '../src/campaigns/model';
import { queuedCampaignOptOut, suppressInboundOptOut } from '../src/campaigns/opt-out';
import { resolveSenderOptOutThreshold } from '../src/campaigns/opt-out-rate';
import { campaignOptOutTagSummary, projectCampaignOptOutTag } from '../src/campaigns/opt-out-tag';
import { phoneFromJid, resolveRecipientHints } from '../src/campaigns/planning-source';
import { CampaignReplyTransport, createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';
import { discoverCustomVariablePolicy, discoverVariableFields, isAllowedCustomVariable, resolveCampaignVariables } from '../src/campaigns/variable-fields';

test('campaign HTTP different inbound message mode validates and persists', async () => {
  const storage = new MemoryCampaignStorage();
  const definition: Omit<CampaignDefinition, 'id'> = {
    name: 'Synthetic inbound mode',
    audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'List greeting {{name}}' } },
    variableDefaults: { name: 'friend' },
    fallbackLanguage: 'en',
    participatingInstances: 'all',
    defaultDailyCap: 10,
    routingRules: [],
    cooldownDays: 2,
    optOutKeywords: { en: ['STOP'] },
  };
  const same = { existing: true, newRecipients: false, delayMinutes: 60, messageMode: 'same' };
  const different = {
    ...same,
    messageMode: 'different',
    templates: { en: { text: 'Inbound greeting {{name}}', linkPreview: false } },
  };
  const app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
  }, (req, res, next) => {
    if (req.get('apikey') !== 'synthetic-test-key') return void res.sendStatus(401);
    next();
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns';
    const headers = { apikey: 'synthetic-test-key', 'Content-Type': 'application/json' };
    const write = (path: string, method: 'POST' | 'PATCH', body: unknown) =>
      fetch(base + path, { method, headers, body: JSON.stringify(body) });
    const createDifferent = await write('/create', 'POST', { ...definition, inboundTrigger: different });
    assert.equal(createDifferent.status, 201);
    const createdDifferent = await createDifferent.json() as CampaignDefinition;
    assert.deepEqual(createdDifferent.inboundTrigger, different);
    assert.deepEqual((await storage.getCampaign(createdDifferent.id))?.inboundTrigger, different);
    const createSame = await write('/create', 'POST', { ...definition, inboundTrigger: same });
    assert.equal(createSame.status, 201);
    const createdSame = await createSame.json() as CampaignDefinition;
    const path = '/' + createdSame.id;
    const update = await write(path, 'PATCH', { inboundTrigger: different });
    assert.equal(update.status, 200);
    const updated = await update.json() as CampaignDefinition;
    assert.deepEqual(updated.inboundTrigger, different);
    assert.deepEqual(updated.templates, definition.templates);
    const persisted = await storage.getCampaign(createdSame.id);
    assert.deepEqual(persisted?.inboundTrigger, different);
    assert.deepEqual(persisted?.templates, definition.templates);
    const invalid = [
      { ...different, templates: undefined },
      { ...different, templates: { he: { text: 'Missing fallback' } } },
      { ...different, templates: { en: { text: '{{contact.remoteJid}}' } } },
      { ...different, templates: { en: { text: 'Invalid preview', linkPreview: true, buttons: [{ id: 'b', label: 'Button' }] } } },
      { ...different, templates: { en: { text: 'Duplicate', buttons: [{ id: 'same', label: 'One' }, { id: 'same', label: 'Two' }] } } },
      { ...different, templates: { en: { text: 'Too many', buttons: Array.from({ length: 11 }, (_, i) => ({ id: String(i), label: 'One' })) } } },
      { ...different, messageMode: 'same' },
      { ...different, messageMode: 'none' },
      { ...different, delayMinutes: 4 },
    ];
    for (const inboundTrigger of invalid) {
      assert.equal((await write('/create', 'POST', { ...definition, inboundTrigger })).status, 400);
      assert.equal((await write(path, 'PATCH', { inboundTrigger })).status, 400);
    }
    assert.equal((await write('/create', 'POST', { ...definition, inboundTrigger: different, defaultDailyCap: -1 })).status, 400);
    assert.equal((await write(path, 'PATCH', { inboundTrigger: different, defaultDailyCap: -1 })).status, 400);
    assert.deepEqual(await storage.getCampaign(createdSame.id), persisted);
    const readback = await fetch(base + path, { headers });
    assert.equal(readback.status, 200);
    assert.deepEqual((await readback.json() as CampaignDefinition).inboundTrigger, different);
    assert.deepEqual((await storage.getCampaign(createdSame.id))?.templates, definition.templates);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('campaign HTTP routes validate, authorize, persist and preview without reservations', async () => {
  const baseStorage = new MemoryCampaignStorage();
  const assessedScopes: Array<string | undefined> = [];
  const storage = Object.assign(baseStorage, {
    async listSenderProtection(campaignId?: string) {
      assessedScopes.push(campaignId);
      const campaign = campaignId ? await baseStorage.getCampaign(campaignId) : undefined;
      return { ...(campaignId === undefined ? {} : { campaignId }), numbers: [
        { instanceId: 'a', name: 'Synthetic number', decision: 'allowed' as const, reason: 'no_opt_outs',
          ...resolveSenderOptOutThreshold(undefined, campaign?.optOutPausePercent) },
      ] };
    },
  });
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
    const fieldsUrl = base + '/variable-fields';
    assert.equal((await fetch(fieldsUrl)).status, 401);
    const fieldsResponse = await fetch(fieldsUrl, { headers });
    assert.equal(fieldsResponse.status, 200);
    const catalog = await fieldsResponse.json();
    assert.deepEqual(catalog.fields, discoverVariableFields());
    assert.deepEqual(catalog.customNamePolicy, discoverCustomVariablePolicy());
    assert.equal((await post({ ...definition, templates: { en: { text: '{{contact.remoteJid}}' } } })).status, 400);
    assert.equal((await post({ ...definition, variableDefaults: { 'chat.unreadCount': '1' } })).status, 400);
    const settingsUrl = base + '/opt-out-sentences';
    const putSentences = (body: unknown, authorized = true) => fetch(settingsUrl, {
      method: 'PUT', headers: authorized ? headers : { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const validSentences = { en: ['stop'], el: ['μην στέλνετε'] };
    assert.deepEqual(await (await fetch(settingsUrl, { headers })).json(), {
      en: ['STOP'], he: ['הסר'], el: ['παύση'],
    });
    assert.equal((await putSentences(validSentences, false)).status, 401);
    assert.equal((await putSentences(validSentences)).status, 200);
    for (const invalid of [null, [], { en: 'stop' }, { en: [42] }, { en: ['stop', null] },
      { en: ['  '] }, { en: { phrase: 'stop' } }, { en: ['stop'], el: false }]) {
      assert.equal((await putSentences(invalid)).status, 400);
      assert.deepEqual(await storage.getOptOutSentences(), validSentences);
    }
    assert.deepEqual(await (await fetch(settingsUrl, { headers })).json(), validSentences);
    assert.equal((await putSentences({})).status, 200);
    assert.deepEqual(await storage.getOptOutSentences(), {});
    assert.equal((await post(definition, false)).status, 401);
    assert.equal((await post({ ...definition, defaultDailyCap: -1 })).status, 400);
    for (const invalid of [null, '5', 0, -1, 101, NaN, Infinity, false, {}])
      assert.equal((await post({ ...definition, optOutPausePercent: invalid })).status, 400);
    assert.equal((await post({ ...definition, optOutPausePercent: 12.5 })).status, 201);
    const lower = await post({ ...definition, optOutPausePercent: 2 });
    assert.equal(lower.status, 201);
    const lowerId = (await lower.json() as CampaignDefinition).id;
    const operatorUrl = base + '/operator/sender-protection';
    assert.equal((await fetch(operatorUrl)).status, 401);
    for (const query of ['?campaignId=', '?campaignId=a&campaignId=b', '?campaignId=%20a', '?campaignId=' + 'x'.repeat(201)])
      assert.equal((await fetch(operatorUrl + query, { headers })).status, 400);
    assert.equal((await fetch(operatorUrl + '?campaignId=missing', { headers })).status, 404);
    assert.deepEqual(assessedScopes, []);
    const numberOnly = await fetch(operatorUrl, { headers });
    assert.equal(numberOnly.status, 200);
    assert.deepEqual(await numberOnly.json(), { numbers: [{ instanceId: 'a', name: 'Synthetic number',
      decision: 'allowed', reason: 'no_opt_outs', numberThreshold: 5, numberThresholdSource: 'default', threshold: 5, thresholdSource: 'default' }] });
    const scoped = await fetch(operatorUrl + '?campaignId=' + encodeURIComponent(lowerId), { headers });
    assert.equal(scoped.status, 200);
    assert.deepEqual(await scoped.json(), { campaignId: lowerId, numbers: [{ instanceId: 'a', name: 'Synthetic number',
      decision: 'allowed', reason: 'no_opt_outs', numberThreshold: 5, numberThresholdSource: 'default', threshold: 2, thresholdSource: 'campaign' }] });
    assert.deepEqual(assessedScopes, [undefined, lowerId]);
    assert.equal((await baseStorage.getCampaign(lowerId))?.optOutPausePercent, 2);
    assert.deepEqual(await baseStorage.listSends(lowerId), []);
    const { cooldownDays: _cooldownDays, ...withoutCooldown } = definition;
    const defaulted = await post(withoutCooldown);
    assert.equal(defaulted.status, 201);
    const defaultCampaign = await defaulted.json() as CampaignDefinition;
    assert.equal(defaultCampaign.cooldownDays, 14);
    assert.equal((await storage.getCampaign(defaultCampaign.id))?.cooldownDays, 14);
    const custom = await post({ ...definition, cooldownDays: 0 });
    assert.equal(custom.status, 201);
    assert.equal((await custom.json()).cooldownDays, 0);
    const triggered = await post({ ...definition, inboundTrigger: { existing: true, newRecipients: false } });
    assert.equal(triggered.status, 201);
    assert.equal((await triggered.json()).inboundTrigger.delayMinutes, 5);
    assert.equal((await post({ ...definition, inboundTrigger: { existing: true, newRecipients: false,
      templates: { en: { text: 'Inbound greeting' } } } })).status, 201);
    assert.equal((await post({ ...definition, inboundTrigger: { existing: true, newRecipients: false,
      templates: { en: { text: '{{contact.remoteJid}}' } } } })).status, 400);
    assert.equal((await post({ ...definition, inboundTrigger: { existing: true, newRecipients: false,
      delayMinutes: 1440, messageMode: 'none' } })).status, 201);
    assert.equal((await post({ ...definition, inboundTrigger: { existing: true, newRecipients: false,
      delayMinutes: 60, messageMode: 'different' } })).status, 400);
    assert.equal((await post({ ...definition, inboundTrigger: { existing: true, newRecipients: false,
      delayMinutes: 60, messageMode: 'same', templates: { en: { text: 'unused' } } } })).status, 400);
    assert.equal((await post({ ...definition, inboundTrigger: { existing: true, newRecipients: false, delayMinutes: 4 } })).status, 400);
    assert.equal((await post({ ...definition, cooldownDays: null })).status, 400);
    assert.equal((await post({ ...definition, cooldownDays: -1 })).status, 400);
    assert.equal((await fetch(base + '/missing/preview', { headers })).status, 404);
    const created = await post(definition);
    assert.equal(created.status, 201);
    const campaign = await created.json() as CampaignDefinition;
    assert.ok(campaign.id);
    assert.deepEqual(await storage.getCampaign(campaign.id), campaign);
    const importUrl = base + '/' + campaign.id + '/recipients/import';
    const importRows = (body: unknown) => fetch(importUrl, {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    const keyedImport = (body: unknown, key: string) => fetch(importUrl, {
      method: 'POST', headers: { ...headers, 'Idempotency-Key': key }, body: JSON.stringify(body),
    });
    const importedPhone = '+12025550999';
    const row = { phone: importedPhone, variables: { name: 'Custom' }, explicitLanguage: 'en', timezone: 'Asia/Jerusalem', location: { latitude: 31.8, longitude: 35.2 } };
    assert.equal((await importRows({ recipients: [row, { phone: 'invalid' }] })).status, 400);
    assert.deepEqual(await storage.listRecipients(campaign.id), []);
    assert.equal((await importRows({ recipients: [{ ...row, variables: { name: 7 } }] })).status, 400);
    assert.equal((await importRows({ recipients: [{ ...row, location: { latitude: 90, longitude: 0 } }] })).status, 400);
    assert.equal((await importRows({ recipients: [row, row] })).status, 200);
    assert.equal((await keyedImport({ recipients: [row] }, 'batch-1')).status, 200);
    assert.equal((await keyedImport({ recipients: [row] }, 'batch-1')).status, 200);
    assert.equal((await keyedImport({ recipients: [{ ...row, variables: { name: 'changed' } }] }, 'batch-1')).status, 409);
    assert.deepEqual(await storage.listRecipients(campaign.id), [{
      campaignId: campaign.id, phone: importedPhone, sources: ['imported'],
      variableOrigins: { name: 'custom' }, variables: { name: 'Custom' }, explicitLanguage: 'en', country: 'US', timezoneSource: 'provided', timezone: 'Asia/Jerusalem', location: { latitude: 31.8, longitude: 35.2 },
    }]);
    const preview = async () => {
      const response = await fetch(base + '/' + campaign.id + '/preview', { headers });
      assert.equal(response.status, 200);
      return (await response.json()).assignments;
    };
    assert.equal((await preview()).length, 1);
    const person: CampaignRecipient = {
      campaignId: campaign.id, phone: '+12025550123', sources: ['imported'], variables: {},
    };
    await storage.upsertRecipient(person);
    assert.equal((await preview()).find((row: { phone: string }) => row.phone === importedPhone).instanceId, 'a');
    recipients.push({ ...person, phone: '+12025550124', sources: ['contacts'] });
    assert.equal((await preview()).length, 3);
    await storage.optOut({ phone: person.phone, sourceCampaignId: campaign.id, optedOutAt: new Date().toISOString() });
    assert.equal((await preview()).find((row: { phone: string }) => row.phone === person.phone).excluded, 'opted_out');
    assert.deepEqual(await storage.listSends(campaign.id), []);
    const at = new Date().toISOString();
    assert.equal(await storage.reserve({ id: 'existing', campaignId: campaign.id, phone: importedPhone,
      instanceId: 'a', language: 'en', state: 'reserved', createdAt: at, updatedAt: at }), true);
    const saved = await storage.listSends(campaign.id);
    const report = await (await fetch(base + '/' + campaign.id + '/preview', { headers })).json();
    assert.equal(report.assignments.find((entry: { phone: string }) => entry.phone === importedPhone).excluded, 'already_processed');
    assert.equal(report.assignedCount, 1);
    assert.equal(report.duration.status, 'estimated');
    assert.equal(report.duration.estimatedDays, 1);
    assert.equal(report.duration.forecastedRecipients, 1);
    assert.deepEqual(report.numbers[0].breakdown, [{ language: 'en', region: '+1', recipients: 1 }]);
    assert.equal(report.numbers[0].plannedRecipients, 1);
    assert.deepEqual(await storage.listSends(campaign.id), saved);
    assert.equal(await storage.transition('existing', 'reserved', 'released', at), true);
    const afterRelease = await (await fetch(base + '/' + campaign.id + '/preview', { headers })).json();
    assert.equal(afterRelease.assignedCount, 2);
    assert.equal(afterRelease.numbers[0].plannedRecipients, 2);
    const derivedRows = [{ phone: '+306944444444' }, { phone: '+14155552671' }, { phone: '+999123456789' }];
    assert.equal((await keyedImport({ recipients: derivedRows }, 'timezone-fixture')).status, 200);
    assert.equal((await keyedImport({ recipients: derivedRows }, 'timezone-fixture')).status, 200);
    const storedHints = await storage.listRecipients(campaign.id);
    const greek = storedHints.find((entry) => entry.phone === derivedRows[0].phone);
    const american = storedHints.find((entry) => entry.phone === derivedRows[1].phone);
    const unknown = storedHints.find((entry) => entry.phone === derivedRows[2].phone);
    assert.equal(greek?.country, 'GR'); assert.equal(greek?.timezone, 'Europe/Athens');
    assert.equal(greek?.timezoneSource, 'phone-prefix'); assert.equal(greek?.location, null);
    assert.equal(american?.country, 'US'); assert.equal(american?.timezone, undefined); assert.equal(american?.timezoneSource, 'unknown');
    assert.equal(unknown?.country, null); assert.equal(unknown?.timezoneSource, 'unknown');
    const hintPreview = await preview();
    const greekPreview = hintPreview.find((entry: { phone: string }) => entry.phone === derivedRows[0].phone);
    assert.equal(greekPreview.timezone, 'Europe/Athens'); assert.ok(greekPreview.sendBlockers.includes('coordinates_missing'));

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

test('GET campaign and status enforce authentication, isolate campaigns and report persisted attempts', async () => {
  const storage = new MemoryCampaignStorage();
  const definition: CampaignDefinition = {
    id: 'target',
    name: 'Synthetic status fixture',
    audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Test' } },
    variableDefaults: {},
    fallbackLanguage: 'en',
    participatingInstances: 'all',
    defaultDailyCap: 10,
    routingRules: [],
    cooldownDays: 2,
    optOutKeywords: { en: ['STOP'] },
  };
  await storage.saveCampaign(definition);
  await storage.saveCampaign({ ...definition, id: 'other' });
  const app = express();
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => { throw new Error('Read endpoints must not invoke planning'); },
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
    const headers = { apikey: 'synthetic-test-key' };
    const get = (path: string) => fetch(base + path, { headers });
    for (const suffix of ['', '/status']) {
      assert.equal((await fetch(base + '/target' + suffix)).status, 401);
      assert.equal((await get('/missing' + suffix)).status, 404);
    }
    const campaign = await get('/target');
    assert.equal(campaign.status, 200);
    assert.deepEqual(await campaign.json(), { ...definition, contentRevision: null, editability: { editable: true, contentEditable: false, reason: null, lockedOutcomeStatusIds: [] } });
    const status = async () => {
      const response = await get('/target/status');
      assert.equal(response.status, 200);
      return response.json();
    };
    assert.deepEqual(await status(), { campaignId: 'target', sendCounts: {}, totalAttempts: 0 });
    const at = '2026-01-05T12:00:00Z';
    for (const [id, campaignId, phone] of [
      ['one', 'target', '+12025550123'],
      ['two', 'target', '+12025550124'],
      ['three', 'other', '+12025550125'],
    ]) {
      assert.equal(await storage.reserve({
        id, campaignId, phone, instanceId: 'a', language: 'en', state: 'reserved', createdAt: at, updatedAt: at,
      }), true);
    }
    assert.equal(await storage.transition('one', 'reserved', 'dispatching', at), true);
    assert.equal(await storage.transition('one', 'dispatching', 'sent', at, 'message-1'), true);
    assert.deepEqual(await status(), { campaignId: 'target', sendCounts: { sent: 1, reserved: 1 }, totalAttempts: 2 });
    assert.equal(await storage.transition('two', 'reserved', 'dispatching', at), true);
    assert.equal(await storage.transition('two', 'dispatching', 'uncertain', at), true);
    assert.deepEqual(await status(), { campaignId: 'target', sendCounts: { sent: 1, uncertain: 1 }, totalAttempts: 2 });
    assert.equal((await storage.listSends('target')).length, 2);
    assert.equal((await storage.listSends('other')).length, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('campaign lifecycle allows start, pause, resume and cancel only from valid states', () => {
  assert.equal(nextCampaignState('draft', 'start'), 'running');
  assert.equal(nextCampaignState('running', 'pause'), 'paused');
  assert.equal(nextCampaignState('paused', 'resume'), 'running');
  assert.equal(nextCampaignState('draft', 'pause'), undefined);
  assert.equal(nextCampaignState('draft', 'resume'), undefined);
  assert.equal(nextCampaignState('running', 'start'), undefined);
  assert.equal(nextCampaignState('running', 'resume'), undefined);
  assert.equal(nextCampaignState('paused', 'start'), undefined);
  assert.equal(nextCampaignState('paused', 'pause'), undefined);
});

test('cancellation is available from every nonterminal state and cannot be reversed', () => {
  for (const state of ['draft', 'running', 'paused'] as const) {
    assert.equal(nextCampaignState(state, 'cancel'), 'cancelled');
  }
  for (const command of ['start', 'pause', 'resume', 'cancel'] as const) {
    assert.equal(nextCampaignState('cancelled', command), undefined);
  }
});

test('HTTP lifecycle commands authorize and enforce valid transitions', async () => {
  const states = new Map<string, CampaignState>([['target', 'draft'], ['keyed', 'draft']]);
  const receipts = new Map<string, string>();
  const storage = Object.assign(new MemoryCampaignStorage(), {
    getLifecycle: async (id: string) => states.get(id),
    getCampaign: async (id: string) => states.has(id) ? { id, participatingInstances: 'all' as const } as CampaignDefinition : undefined,
    startIdempotent: async (id: string, key: string): Promise<'started' | 'missing' | 'conflict'> => {
      if (!states.has(id)) return 'missing';
      if (receipts.get(id) === key) return 'started';
      if (states.get(id) !== 'draft') return 'conflict';
      states.set(id, 'running');
      receipts.set(id, key);
      return 'started';
    },
    transitionLifecycle: async (id: string, expected: CampaignState, command: CampaignCommand) => {
      if (states.get(id) !== expected) return false;
      const next = nextCampaignState(expected, command);
      if (!next) return false;
      states.set(id, next);
      return true;
    },
  });
  const app = express();
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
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
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/';
    const post = (command: CampaignCommand, id = 'target', authorized = true) => fetch(base + id + '/' + command, {
      method: 'POST', headers: authorized ? { apikey: 'synthetic-test-key' } : {},
    });
    assert.equal((await post('start', 'target', false)).status, 401);
    assert.equal((await post('start', 'missing')).status, 404);
    assert.equal((await post('pause')).status, 409);
    assert.equal((await post('resume')).status, 409);
    assert.equal(states.get('target'), 'draft');
    const advance = async (command: CampaignCommand, state: CampaignState) => {
      const response = await post(command);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { campaignId: 'target', state });
      assert.equal(states.get('target'), state);
    };
    await advance('start', 'running');
    assert.equal((await post('start')).status, 409);
    await advance('pause', 'paused');
    assert.equal((await post('pause')).status, 409);
    await advance('resume', 'running');
    assert.equal((await post('resume')).status, 409);
    await advance('cancel', 'cancelled');
    for (const command of ['start', 'pause', 'resume', 'cancel'] as const) {
      const response = await post(command);
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), { message: 'Invalid lifecycle transition', state: 'cancelled' });
    }
    assert.equal(states.get('target'), 'cancelled');
    const keyedStart = (key: string) => fetch(base + 'keyed/start', {
      method: 'POST', headers: { apikey: 'synthetic-test-key', 'Idempotency-Key': key },
    });
    assert.equal((await keyedStart('')).status, 400);
    const first = await keyedStart('request-1');
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { campaignId: 'keyed', state: 'running' });
    assert.equal((await post('pause', 'keyed')).status, 200);
    const replay = await keyedStart('request-1');
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), { campaignId: 'keyed', state: 'running' });
    assert.equal(states.get('keyed'), 'paused');
    assert.equal((await keyedStart('request-2')).status, 409);
    assert.equal((await post('cancel', 'keyed')).status, 200);
    assert.equal((await keyedStart('request-1')).status, 200);
    assert.equal(states.get('keyed'), 'cancelled');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('campaign reply HTTP endpoints enforce scope, original sender and transport acknowledgement', async () => {
  class LegacyEvidenceStorage extends MemoryCampaignStorage {
    override async listSends(campaignId: string) {
      return (await super.listSends(campaignId)).map(row => {
        if (row.id === 'invalid-legacy') return { ...row, sentAt: undefined, createdAt: 'invalid' };
        if (row.id === 'valid-legacy') return { ...row, sentAt: undefined };
        return row;
      });
    }
  }
  const storage = new LegacyEvidenceStorage();
  const definition: CampaignDefinition = {
    id: 'target',
    name: 'Synthetic reply fixture',
    audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Test' } },
    variableDefaults: {},
    fallbackLanguage: 'en',
    participatingInstances: 'all',
    defaultDailyCap: 10,
    routingRules: [],
    cooldownDays: 2,
    optOutKeywords: { en: ['STOP'] },
    outcomeStatuses: [{ id: 'needs-follow-up', name: 'Needs follow-up', color: '#000000', countsAsSuccess: false, labelId: 'follow-up' }],
  };
  await storage.saveCampaign(definition);
  await storage.saveCampaign({ ...definition, id: 'other' });
  const at = '2026-01-05T12:00:00Z';
  const phone = '+12025550123';
  const suppressed = '+12025550124';
  const unrelated = '+12025550125';
  const pending = '+12025550126';
  const invalidLegacy = '+12025550127', validLegacy = '+12025550128';
  for (const [id, campaignId, recipient, instanceId] of [
    ['first', 'target', phone, 'original'],
    ['second', 'target', suppressed, 'original'],
    ['third', 'other', unrelated, 'alternative'],
    ['fourth', 'target', pending, 'original'],
    ['invalid-legacy', 'target', invalidLegacy, 'original'],
    ['valid-legacy', 'target', validLegacy, 'original'],
  ]) {
    assert.equal(await storage.reserve({
      id, campaignId, phone: recipient, instanceId, language: 'en', state: 'reserved', createdAt: at, updatedAt: at,
    }), true);
    if (id !== 'fourth') {
      assert.equal(await storage.transition(id, 'reserved', 'dispatching', at), true);
      assert.equal(await storage.transition(id, 'dispatching', 'sent', at, 'initial-' + id), true);
    }
  }
  assert.equal(await storage.transition('second', 'sent', 'replied', at), true);
  await storage.optOut({ phone: suppressed, sourceCampaignId: 'target', optedOutAt: at });
  await storage.upsertRecipient({ campaignId: 'target', phone, sources: ['imported'], variables: { full_name: 'Miriam Example' } });
  const inbound = {
    id: 'inbound', campaignId: 'target', phone, instanceId: 'original', messageId: 'incoming',
    direction: 'inbound' as const, text: 'Hello', createdAt: at,
  };
  await storage.saveReply(inbound);
  await storage.saveReply({ ...inbound, id: 'invalid-legacy-inbound', phone: invalidLegacy, messageId: 'legacy-invalid-reply' });
  await storage.saveReply({ ...inbound, id: 'valid-legacy-inbound', phone: validLegacy, messageId: 'legacy-valid-reply' });
  await storage.saveReply({ ...inbound, id: 'wrong-sender', instanceId: 'alternative', messageId: 'wrong-sender' });
  await storage.saveReply({ ...inbound, id: 'wrong-campaign', campaignId: 'other', messageId: 'wrong-campaign' });
  const calls: string[][] = [];
  let connected = true;
  const transport: CampaignReplyTransport = {
    send: async (instanceId, recipient, text) => {
      calls.push([instanceId, recipient, text]);
      if (!connected) throw new Error('Original campaign sending instance unavailable');
      return { messageId: 'reply-ack' };
    },
  };
  const labels: string[] = [];
  const makeRouter = (sender?: CampaignReplyTransport) => createCampaignRouter(storage, {
    snapshot: async () => { throw new Error('Reply endpoints must not invoke planning'); },
    variablesFor: async (recipient, instance) => recipient === phone && instance === 'original' ? { 'contact.pushName': 'Miriam', 'chat.name': 'Miriam Cohen', 'contact.username': 'miri' } : {},
  }, (req, res, next) => {
    if (req.get('apikey') !== 'synthetic-test-key') {
      res.sendStatus(401);
      return;
    }
    next();
  }, sender, async (instance, recipient, label, action) => {
    assert.ok(await storage.getOutcomeLabelClaim('target', recipient));
    labels.push([instance, recipient, label, action].join(':'));
  });
  const app = express();
  app.use(express.json());
  app.use('/campaigns', makeRouter(transport));
  app.use('/unmounted', makeRouter());
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port;
    const headers = { apikey: 'synthetic-test-key', 'Content-Type': 'application/json' };
    const route = '/campaigns/target/replies';
    const post = (body: unknown, path = route, authorized = true) => fetch(base + path, {
      method: 'POST', headers: authorized ? headers : { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal((await fetch(base + route)).status, 401);
    assert.equal((await post({ phone, text: 'Reply' }, route, false)).status, 401);
    assert.equal((await fetch(base + '/campaigns/missing/replies', { headers })).status, 404);
    assert.equal((await fetch(base + route, { headers })).status, 200);
    assert.equal((await storage.listOutcomes('target', phone)).length, 0);
    assert.equal(labels.length, 0);
    assert.equal((await post({}, route + '/initialize-outcomes')).status, 204);
    const list = await fetch(base + route, { headers });
    assert.equal(list.status, 200);
    const { conversations } = await list.json();
    assert.equal(conversations.length, 4);
    const legacyRow = (phone: string) => conversations.find((row: { phone: string }) => row.phone === phone);
    assert.equal(legacyRow(invalidLegacy).replied, false);
    assert.equal(legacyRow(invalidLegacy).replyEvidence, null);
    assert.equal(legacyRow(validLegacy).replied, true);
    assert.equal(legacyRow(validLegacy).replyEvidence, 'attributed');
    assert.equal((await storage.listOutcomes('target', phone)).length, 0);
    await Promise.all([post({}, route + '/initialize-outcomes'), post({}, route + '/initialize-outcomes')]);
    assert.equal((await storage.listOutcomes('target', phone)).length, 0);
    assert.equal((await storage.listOutcomes('target', suppressed)).length, 0);
    assert.deepEqual(labels, []);
    // A bare historic send state and global opt-out flag are not inbound reply evidence.
    const suppressionOnly = conversations.find((row: { phone: string }) => row.phone === suppressed);
    assert.equal(suppressionOnly.replied, false);
    assert.equal(suppressionOnly.replyEvidence, null);
    assert.equal(suppressionOnly.optedOut, true);
    assert.deepEqual(conversations.find((row: { phone: string }) => row.phone === phone), {
      campaignId: 'target', phone, instanceId: 'original', historyUrl: `/campaigns/target/replies/${encodeURIComponent(phone)}/history`, language: 'en', name: 'Miriam', searchNames: ['Miriam', 'Miriam Cohen', 'miri', 'Miriam Example'], outcomeStatusId: null, outcomeStatusName: null, outcomeStatusSource: null, outcomeLabelPending: false, optedOut: false, optOutTagApplied: false, replied: true, replyEvidence: 'attributed', replies: [inbound],
    });
    // The opt-out conversation enters With replies only when an actual STOP arrives.
    await storage.saveReply({ ...inbound, id: 'inbound-stop', phone: suppressed, messageId: 'incoming-stop', text: 'STOP' });
    const withStop = (await (await fetch(base + route, { headers })).json()).conversations.find((row: { phone: string }) => row.phone === suppressed);
    assert.equal(withStop.replied, true);
    assert.equal(withStop.replyEvidence, 'attributed');
    assert.equal(withStop.optedOut, true);
    assert.equal(withStop.outcomeStatusId, null);
    assert.equal((await post({ phone: unrelated, text: 'Reply' })).status, 404);
    assert.equal((await post({ phone: pending, text: 'Reply' })).status, 404);
    assert.equal((await post({ phone: suppressed, text: 'Reply' })).status, 409);
    assert.equal((await post({ phone, text: 'Reply', instanceId: 'alternative' })).status, 403);
    assert.equal((await post({ phone, text: 'Reply' }, '/unmounted/target/replies')).status, 503);
    assert.deepEqual(calls, []);
    connected = false;
    assert.equal((await post({ phone, text: 'Disconnected' })).status, 500);
    assert.deepEqual(calls, [['original', phone, 'Disconnected']]);
    assert.equal((await storage.listReplies('target')).filter((row) => row.direction === 'outbound').length, 0);
    connected = true;
    const response = await post({ phone, text: 'Reply' });
    assert.equal(response.status, 201);
    const reply = await response.json();
    assert.equal(reply.instanceId, 'original');
    assert.equal(reply.messageId, 'reply-ack');
    assert.equal(reply.direction, 'outbound');
    assert.deepEqual(calls, [['original', phone, 'Disconnected'], ['original', phone, 'Reply']]);
    assert.deepEqual((await storage.listReplies('target')).filter((row) => row.direction === 'outbound'), [reply]);
    const answered = (await (await fetch(base + route, { headers })).json()).conversations.find((row: { phone: string }) => row.phone === phone);
    assert.equal(answered.replied, true);
    assert.equal(answered.replyEvidence, 'attributed');
    assert.equal(answered.outcomeStatusId, null);
    assert.deepEqual(labels, []);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});


test('campaign opt-out tag is exact-instance internal evidence and global campaign suppression remains', async () => {
  const storage = new MemoryCampaignStorage();
  const definition: CampaignDefinition = {
    id: 'sender-a-campaign',
    name: 'Synthetic campaign opt-out tag',
    audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Synthetic greeting' } },
    variableDefaults: {},
    fallbackLanguage: 'en',
    participatingInstances: 'all',
    defaultDailyCap: 10,
    routingRules: [],
    cooldownDays: 2,
    optOutKeywords: { en: ['STOP'] },
  };
  const senderA = 'sender-a';
  const senderB = 'sender-b';
  const campaignA = definition.id;
  const campaignB = 'sender-b-campaign';
  const queueCampaign = 'queued-campaign';
  const futureCampaign = 'future-campaign';
  for (const id of [campaignA, campaignB, queueCampaign, futureCampaign])
    await storage.saveCampaign({ ...definition, id });
  const phone = '+12025550131';
  const legacyPhone = '+12025550132';
  const incompletePhone = '+12025550133';
  const sentAt = '2026-01-05T11:00:00Z';
  const at = '2026-01-05T12:00:00Z';
  const confirmed = async (id: string, campaignId: string, recipient: string, instanceId: string) => {
    assert.equal(
      await storage.reserve({
        id,
        campaignId,
        phone: recipient,
        instanceId,
        language: 'en',
        state: 'reserved',
        createdAt: sentAt,
        updatedAt: sentAt,
      }),
      true,
    );
    assert.equal(await storage.transition(id, 'reserved', 'dispatching', sentAt), true);
    assert.equal(await storage.transition(id, 'dispatching', 'sent', sentAt, 'sent-' + id), true);
  };
  await confirmed('sent-a', campaignA, phone, senderA);
  await confirmed('sent-b', campaignB, phone, senderB);
  await confirmed('legacy-a', campaignA, legacyPhone, senderA);
  await confirmed('incomplete-b', campaignB, incompletePhone, senderB);
  assert.equal(
    await storage.reserve({
      id: 'queued',
      campaignId: queueCampaign,
      phone,
      instanceId: senderB,
      language: 'en',
      state: 'reserved',
      createdAt: sentAt,
      updatedAt: sentAt,
    }),
    true,
  );
  assert.equal(await storage.transition('queued', 'reserved', 'dispatching', sentAt), true);
  assert.equal(await storage.recordQueueAdmission('queued', 'queued-b', sentAt), true);
  assert.equal(await queuedCampaignOptOut(storage, senderB, 'queued-b'), false);

  const incoming = {
    key: { id: 'inbound-stop', fromMe: false, remoteJid: phone.slice(1) + '@s.whatsapp.net' },
    messageTimestamp: Date.parse(at) / 1000,
    message: { conversation: 'STOP' },
  };
  assert.equal(await suppressInboundOptOut(storage, 'messages.upsert', [incoming], at, senderA), true);
  assert.equal(await suppressInboundOptOut(storage, 'messages.upsert', [incoming], at, senderA), true);
  assert.equal(
    await suppressInboundOptOut(
      storage,
      'messages.upsert',
      [{ ...incoming, key: { ...incoming.key, id: 'second-stop' } }],
      at,
      senderA,
    ),
    true,
  );
  await storage.optOut({ phone: legacyPhone, optedOutAt: at });
  assert.equal(
    await suppressInboundOptOut(
      storage,
      'messages.upsert',
      [{
        ...incoming,
        key: { ...incoming.key, id: 'undated-stop', remoteJid: incompletePhone.slice(1) + '@s.whatsapp.net' },
        messageTimestamp: undefined,
      }],
      at,
      senderB,
    ),
    true,
  );

  const evidenceA = await storage.listOptOutEvidence(senderA);
  const evidenceB = await storage.listOptOutEvidence(senderB);
  assert.equal(evidenceA.length, 2);
  assert.deepEqual(evidenceB, []);
  assert.deepEqual(campaignOptOutTagSummary(senderA, evidenceA), {
    id: 'campaign-opt-out', type: 'internal', recipientCount: 1,
  });
  assert.deepEqual(campaignOptOutTagSummary(senderB, evidenceB), {
    id: 'campaign-opt-out', type: 'internal', recipientCount: 0,
  });
  assert.deepEqual(
    [...projectCampaignOptOutTag(senderA, [
      ...evidenceA,
      { ...evidenceA[0], instanceId: senderB, phone: legacyPhone },
      { ...evidenceA[0], phone: '12025550132' },
      { ...evidenceA[0], messageId: '', phone: legacyPhone },
      { ...evidenceA[0], optedOutAt: 'missing', phone: incompletePhone },
    ])],
    [phone],
  );
  assert.ok(await storage.getOptOut(phone));
  assert.ok(await storage.getOptOut(legacyPhone));
  assert.ok(await storage.getOptOut(incompletePhone));
  assert.equal(
    await storage.reserve({
      id: 'future',
      campaignId: futureCampaign,
      phone,
      instanceId: senderB,
      language: 'en',
      state: 'reserved',
      createdAt: at,
      updatedAt: at,
    }),
    false,
  );
  assert.equal(await queuedCampaignOptOut(storage, senderB, 'queued-b'), true);
  // An unrelated ordinary queue record is not a campaign opt-out target.
  assert.equal(await queuedCampaignOptOut(storage, senderB, 'ordinary-unlinked'), false);

  let transportCalls = 0;
  let providerLabelCalls = 0;
  const app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
  }, (req, res, next) => {
    if (req.get('apikey') !== 'synthetic-tag-key') return void res.sendStatus(401);
    next();
  }, {
    send: async () => { transportCalls++; throw new Error('No provider send expected'); },
  }, async () => { providerLabelCalls++; throw new Error('No provider label expected'); }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns';
    const headers = { apikey: 'synthetic-tag-key', 'Content-Type': 'application/json' };
    const read = async (campaignId: string) => {
      const result = await fetch(base + '/' + campaignId + '/replies', { headers });
      assert.equal(result.status, 200);
      const body = await result.json() as { conversations: Array<{ phone: string; optedOut: boolean; optOutTagApplied: boolean }> };
      return body.conversations;
    };
    assert.equal((await fetch(base + '/' + campaignA + '/replies')).status, 401);
    const first = await read(campaignA);
    const second = await read(campaignB);
    assert.deepEqual(first.map(({ phone, optedOut, optOutTagApplied }) => ({ phone, optedOut, optOutTagApplied })), [
      { phone, optedOut: true, optOutTagApplied: true },
      { phone: legacyPhone, optedOut: true, optOutTagApplied: false },
    ]);
    assert.deepEqual(second.map(({ phone, optedOut, optOutTagApplied }) => ({ phone, optedOut, optOutTagApplied })), [
      { phone, optedOut: true, optOutTagApplied: false },
      { phone: incompletePhone, optedOut: true, optOutTagApplied: false },
    ]);
    for (const [campaign, instanceId] of [[campaignA, senderA], [campaignB, senderB]]) {
      const refused = await fetch(base + '/' + campaign + '/replies', {
        method: 'POST',
        headers,
        body: JSON.stringify({ phone, instanceId, text: 'Synthetic forbidden campaign reply' }),
      });
      assert.equal(refused.status, 409);
      assert.equal((await refused.json()).code, 'campaign_reply_opted_out');
    }
    assert.equal(transportCalls, 0);
    assert.equal(providerLabelCalls, 0);
    assert.deepEqual(await storage.listOptOutEvidence(senderA), evidenceA);
    assert.deepEqual(await storage.listOptOutEvidence(senderB), evidenceB);
    assert.equal((await storage.listOutcomes(campaignA, phone)).length, 0);
    assert.equal((await storage.listOutcomes(campaignB, phone)).length, 0);
    assert.equal((await storage.getOptOut(phone))?.instanceId, senderA);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('manual campaign reply transport preserves safety refusal and distinguishes confirmed, queued and unknown replies', async () => {
  const { createCoreCampaignReplyTransport } = await import('../src/campaigns/reply-transport');
  class ReplyStorage extends MemoryCampaignStorage {
    failRecording = false;
    throwAfterRecording = false;
    failReadback = false;
    ambiguousReadback = false;
    outboundWrites = 0;
    override async saveReply(value: Parameters<MemoryCampaignStorage['saveReply']>[0]) {
      if (value.direction === 'outbound') this.outboundWrites++;
      if (this.failRecording && value.direction === 'outbound') throw new Error('Synthetic local history write failure');
      const inserted = await super.saveReply(value);
      if (this.throwAfterRecording && inserted && value.direction === 'outbound')
        throw new Error('Synthetic lost local commit receipt');
      return inserted;
    }
    override async listReplies(campaignId: string) {
      if (this.failReadback) throw new Error('Synthetic readback unavailable');
      const rows = await super.listReplies(campaignId);
      return this.ambiguousReadback ? [...rows, ...rows] : rows;
    }
  }
  const storage = new ReplyStorage();
  const id = 'manual-reply-transport', phone = '+12025550180', at = '2026-01-05T12:00:00Z';
  await storage.saveCampaign({
    id, name: 'Manual reply', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {},
  });
  assert.equal(await storage.reserve({ id: 'initial', campaignId: id, phone, instanceId: 'original',
    language: 'en', state: 'reserved', createdAt: at, updatedAt: at }), true);
  assert.equal(await storage.transition('initial', 'reserved', 'dispatching', at), true);
  assert.equal(await storage.transition('initial', 'dispatching', 'sent', at, 'initial-ack'), true);
  let mode: 'blocked' | 'sent' | 'queued' | 'missing' | 'unknown' | 'accepted-error' | 'generic' | 'duplicate' | 'history-error' | 'committed-error' | 'mismatch' = 'blocked';
  let connected = true, supported = true;
  let readiness: boolean | 'missing' | 'throw' = true;
  let providerCalls = 0, lookups = 0, implicitEnqueues = 0;
  const safetyError = { status: 429, error: 'Too Many Requests', message: [{
    code: 'minimum_interval', message: 'Synthetic outbound safety refusal', retryAfterSeconds: 12,
  }] };
  const unknownCode = (code: string) => ({ status: 400, error: 'Bad Request', message: [{
    code, message: 'Synthetic delivery reconciliation required', retryable: false,
  }] });
  const transport = createCoreCampaignReplyTransport(async (instanceId) => {
    lookups++; assert.equal(instanceId, 'original');
    return {
      connectionStatus: { state: connected ? 'open' : 'close' },
      ...(readiness === 'missing' ? {} : {isSendReady: () => {
        if (readiness === 'throw') throw new Error('Synthetic readiness unavailable');
        return readiness === true;
      }}),
      // A custom provider that exposes only ordinary text must never be invoked as a fallback.
      async textMessage() { implicitEnqueues++; return { queued: true, queueId: 'hidden-queue' }; },
      sendManualCampaignReply: supported ? async (recipient: string, text: string) => {
        providerCalls++;
        assert.equal(recipient, phone); assert.equal(text, 'Synthetic reply');
        if (mode === 'blocked') throw safetyError;
        if (mode === 'queued') return { queued: true, queueId: 'unexpected-queue' };
        if (mode === 'missing') return {};
        if (mode === 'unknown') throw unknownCode('delivery_unknown');
        if (mode === 'accepted-error') throw unknownCode('post_acceptance_failed');
        if (mode === 'generic') throw new Error('Synthetic private provider detail');
        return { key: { id: mode === 'history-error' ? 'history-ack' :
          mode === 'committed-error' ? 'committed-ack' : mode === 'mismatch' ? 'mismatch-ack' : 'manual-ack' } };
      } : undefined,
    };
  });
  const app = express(); app.use(express.json());
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => { throw new Error('Manual replies must not use campaign planning'); },
  }, (_req, _res, next) => next(), transport));
  // Mirror the production global exception response for existing core safety/uncertainty errors.
  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = err.status || 500;
    return res.status(status).json({ status, error: err.error || 'Internal Server Error', response: { message: err.message } });
  });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/campaigns/${id}/replies`;
    const post = (body: object = { phone, instanceId: 'original', text: 'Synthetic reply' }) => fetch(base, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const check = async (response: Response, status: number, code: string) => {
      assert.equal(response.status, status);
      const data = await response.json();
      assert.equal(data.code, code);
      return data;
    };
    await check(await post({ phone, instanceId: 'alternative', text: 'Synthetic reply' }), 403, 'campaign_reply_wrong_sender');
    await check(await post({ phone: '+12025550181', text: 'Synthetic reply' }), 404, 'campaign_reply_conversation_not_found');
    assert.equal(lookups, 0); assert.equal(providerCalls, 0);
    connected = false;
    const unavailable = await check(await post(), 503, 'campaign_reply_sender_unavailable');
    assert.equal(unavailable.retryable, true); assert.equal(providerCalls, 0);
    connected = true; supported = false;
    const unsupported = await check(await post(), 503, 'campaign_reply_transport_unavailable');
    assert.equal(unsupported.retryable, false); assert.equal(providerCalls, 0); assert.equal(implicitEnqueues, 0);
    supported = true;
    for (const value of [false, 'missing', 'throw'] as const) {
      readiness = value;
      const notReady = await check(await post(), 503, 'campaign_reply_sender_unavailable');
      assert.equal(notReady.retryable, true);
      assert.equal(providerCalls, 0); assert.equal(implicitEnqueues, 0);
    }
    readiness = true;
    const refused = await post(); assert.equal(refused.status, 429);
    assert.deepEqual((await refused.json()).response.message, safetyError.message);
    assert.equal(implicitEnqueues, 0); assert.equal(providerCalls, 1);
    assert.equal((await storage.listReplies(id)).length, 0);

    for (const [scenario, code] of [
      ['queued', 'campaign_reply_unexpected_queue'],
      ['missing', 'campaign_reply_delivery_unknown'],
      ['generic', 'campaign_reply_delivery_unknown'],
    ] as const) {
      mode = scenario;
      const before = providerCalls;
      const result = await check(await post(), 409, code);
      assert.equal(result.retryable, false); assert.equal(providerCalls, before + 1);
      if (scenario === 'queued') { assert.equal(result.queued, true); assert.equal(result.queueId, 'unexpected-queue'); }
      assert.ok(!JSON.stringify(result).includes('Synthetic private provider detail'));
      assert.equal((await storage.listReplies(id)).length, 0);
    }
    for (const [scenario, code] of [['unknown', 'delivery_unknown'], ['accepted-error', 'post_acceptance_failed']] as const) {
      mode = scenario;
      const before = providerCalls;
      const response = await post(); assert.equal(response.status, 400);
      assert.deepEqual((await response.json()).response.message, unknownCode(code).message);
      assert.equal(providerCalls, before + 1); assert.equal((await storage.listReplies(id)).length, 0);
    }
    mode = 'sent';
    const sent = await post(); assert.equal(sent.status, 201);
    const reply = await sent.json();
    assert.equal(reply.instanceId, 'original'); assert.equal(reply.phone, phone);
    assert.equal(reply.direction, 'outbound'); assert.equal(reply.messageId, 'manual-ack');
    assert.deepEqual(await storage.listReplies(id), [reply]);

    // Recording is idempotent for a repeated provider acknowledgement, not
    // whole-POST delivery idempotency: this explicit synthetic request invokes
    // transport once, and the router never invokes it or writes a ledger row again.
    mode = 'duplicate';
    const beforeDuplicate = providerCalls, writesBeforeDuplicate = storage.outboundWrites;
    const duplicate = await post(); assert.equal(duplicate.status, 201);
    assert.deepEqual(await duplicate.json(), reply);
    assert.equal(providerCalls, beforeDuplicate + 1);
    assert.equal(storage.outboundWrites, writesBeforeDuplicate + 1);
    assert.deepEqual(await storage.listReplies(id), [reply]);

    // Multiple, unavailable or mismatched readback records cannot establish
    // a canonical receipt even when the provider acknowledged.
    storage.ambiguousReadback = true;
    const ambiguous = await check(await post(), 409, 'campaign_reply_history_unconfirmed');
    assert.equal(ambiguous.providerAccepted, true); assert.equal(ambiguous.retryable, false);
    storage.ambiguousReadback = false;
    storage.failReadback = true;
    const readError = await check(await post(), 409, 'campaign_reply_history_unconfirmed');
    assert.equal(readError.providerAccepted, true); assert.equal(readError.retryable, false);
    storage.failReadback = false;
    assert.deepEqual(await storage.listReplies(id), [reply]);

    // The local write can commit and then lose its response; return the persisted
    // record's original ID/time, not a manufactured new row or another send.
    mode = 'committed-error'; storage.throwAfterRecording = true;
    const beforeCommitError = providerCalls, writesBeforeCommitError = storage.outboundWrites;
    const committed = await post(); assert.equal(committed.status, 201);
    const committedReply = await committed.json();
    storage.throwAfterRecording = false;
    assert.equal(committedReply.messageId, 'committed-ack');
    assert.equal(providerCalls, beforeCommitError + 1); assert.equal(storage.outboundWrites, writesBeforeCommitError + 1);
    assert.deepEqual(await storage.listReplies(id), [reply, committedReply]);

    const conflicting = { ...reply, id: 'existing-mismatch', messageId: 'mismatch-ack', text: 'Different synthetic reply' };
    assert.equal(await storage.saveReply(conflicting), true);
    mode = 'mismatch';
    const mismatch = await check(await post(), 409, 'campaign_reply_history_unconfirmed');
    assert.equal(mismatch.providerAccepted, true); assert.equal(mismatch.retryable, false);
    assert.equal(mismatch.messageId, 'mismatch-ack');
    assert.deepEqual(await storage.listReplies(id), [reply, committedReply, conflicting]);

    mode = 'history-error'; storage.failRecording = true;
    const historyError = await check(await post(), 409, 'campaign_reply_history_unconfirmed');
    assert.equal(historyError.providerAccepted, true); assert.equal(historyError.retryable, false);
    assert.equal(historyError.messageId, 'history-ack');
    assert.deepEqual(await storage.listReplies(id), [reply, committedReply, conflicting]);
    assert.equal(implicitEnqueues, 0);
    storage.failRecording = false;
    await storage.optOut({ phone, optedOutAt: at });
    const before = providerCalls;
    await check(await post(), 409, 'campaign_reply_opted_out');
    assert.equal(providerCalls, before);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('neutral reply projection preserves legacy history, label claims and explicit operator marks without automatic effects', async () => {
  const storage = new MemoryCampaignStorage();
  const definition: CampaignDefinition = {
    id: 'neutral', name: 'Neutral replies', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 2, optOutKeywords: {},
    outcomeStatuses: [{ id: 'needs-follow-up', name: 'Needs follow-up', color: '#b45309', countsAsSuccess: false, labelId: 'legacy-label' }],
    webhook: { targetUrl: 'https://example.invalid/hooks', signingSecret: 'synthetic-only' },
  };
  await storage.saveCampaign(definition);
  const at = '2026-01-05T12:00:00Z';
  const [legacyReply, legacyNoReply, manual, keyedSystem, pending, freshReply] =
    ['+12025550141', '+12025550142', '+12025550143', '+12025550144', '+12025550145', '+12025550146'];
  const phones = [legacyReply, legacyNoReply, manual, keyedSystem, pending, freshReply];
  for (const [index, phone] of phones.entries()) {
    await storage.upsertRecipient({ campaignId: definition.id, phone, sources: ['imported'], variables: {} });
    const id = 'neutral-send-' + index;
    assert.equal(await storage.reserve({ id, campaignId: definition.id, phone, instanceId: 'sender',
      language: 'en', state: 'reserved', createdAt: at, updatedAt: at }), true);
    assert.equal(await storage.transition(id, 'reserved', 'dispatching', at), true);
    assert.equal(await storage.transition(id, 'dispatching', 'sent', at, 'message-' + index), true);
  }
  for (const phone of [legacyReply, manual, pending, freshReply]) {
    await storage.saveReply({ id: 'reply-' + phone, campaignId: definition.id, phone, instanceId: 'sender',
      messageId: 'inbound-' + phone, direction: 'inbound', text: 'Synthetic inbound', createdAt: at });
  }
  const automatic = (phone: string, id: string) => ({
    id, campaignId: definition.id, phone, statusId: 'needs-follow-up', markedBy: 'system', markedAt: at,
  });
  const firstLegacy = await storage.appendOutcome(automatic(legacyReply, '11111111-1111-4111-8111-111111111111'));
  const otherLegacy = await storage.appendOutcome(automatic(legacyNoReply, '22222222-2222-4222-8222-222222222222'));
  const explicit = await storage.appendOutcome({ ...automatic(manual, '33333333-3333-4333-8333-333333333333'), markedBy: 'Operator' });
  const keyed = await storage.appendOutcome(automatic(keyedSystem, 'key:explicit-historical-system'));
  const claim = {
    claimId: 'pending-claim', change: automatic(pending, '44444444-4444-4444-8444-444444444444'),
    instanceId: 'sender', addLabelId: 'legacy-label',
  };
  assert.equal(await storage.claimOutcomeLabel(claim), true);
  const initialEvents = await storage.listWebhookEvents(definition.id);
  const labels: unknown[][] = [];
  const app = express(); app.use(express.json());
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
  }, (_req, _res, next) => next(), undefined, async (...args) => { labels.push(args); }));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/campaigns/${definition.id}`;
    const outcomePath = (phone: string) => base + '/recipients/' + encodeURIComponent(phone) + '/outcome';
    const get = async (path: string) => {
      const response = await fetch(path); assert.equal(response.status, 200); return response.json();
    };
    const mark = (phone: string, key: string) => fetch(outcomePath(phone), {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ statusId: 'needs-follow-up', markedBy: 'system' }),
    });
    const initialize = () => fetch(base + '/replies/initialize-outcomes', { method: 'POST' });
    assert.deepEqual((await Promise.all([initialize(), initialize()])).map(r => r.status), [204, 204]);
    const threads = (await get(base + '/replies')).conversations as any[];
    const thread = (phone: string) => threads.find(r => r.phone === phone);
    for (const phone of [legacyReply, legacyNoReply]) {
      assert.equal(thread(phone).outcomeStatusId, null);
      assert.equal(thread(phone).outcomeStatusName, null);
      assert.equal(thread(phone).outcomeStatusSource, 'legacy-automatic');
      const detail = await get(outcomePath(phone));
      assert.equal(detail.current, null); assert.equal(detail.effectiveCurrent, null);
      assert.equal(detail.outcomeStatusSource, 'legacy-automatic');
      assert.deepEqual(detail.history, [phone === legacyReply ? firstLegacy : otherLegacy]);
    }
    assert.equal(thread(legacyReply).replied, true);
    assert.equal(thread(legacyNoReply).replied, false);
    assert.equal(thread(freshReply).replied, true);
    assert.equal(thread(freshReply).outcomeStatusId, null);
    assert.equal(thread(freshReply).outcomeStatusSource, null);
    for (const phone of [manual, keyedSystem]) {
      assert.equal(thread(phone).outcomeStatusId, 'needs-follow-up');
      assert.equal(thread(phone).outcomeStatusSource, 'operator');
    }
    assert.deepEqual((await get(outcomePath(manual))).current, explicit);
    assert.deepEqual((await get(outcomePath(keyedSystem))).current, keyed);
    assert.equal(thread(pending).replied, true);
    assert.equal(thread(pending).outcomeStatusId, null);
    assert.equal(thread(pending).outcomeLabelPending, true);
    assert.equal((await get(outcomePath(pending))).outcomeLabelPending, true);
    assert.deepEqual(await storage.getOutcomeLabelClaim(definition.id, pending), claim);
    assert.equal((await mark(pending, 'pending-blocked')).status, 409);
    const results = (await get(base + '/results')).rows as any[];
    const output = (phone: string) => results.find(r => r.phone === phone);
    assert.equal(output(legacyReply).outcomeStatusId, null);
    assert.equal(output(legacyReply).markedBy, null);
    assert.equal(output(legacyReply).replied, true);
    assert.equal(output(legacyNoReply).replied, false);
    assert.equal(output(manual).outcomeStatusId, 'needs-follow-up');
    assert.equal(output(legacyReply).countsAsSuccess, false);
    const csv = await (await fetch(base + '/results?format=csv')).text();
    const lines = csv.split('\r\n');
    const legacyLine = lines.find(line => line.includes(legacyReply));
    assert.ok(legacyLine); assert.ok(!legacyLine.includes('Needs follow-up'));
    const stats = await get(base + '/stats');
    assert.equal(stats.totals.replied, 4);
    assert.equal(stats.totals.successes, 0);
    assert.equal(stats.outcomes.find((row: any) => row.statusId === 'needs-follow-up').count, 2);
    assert.equal(stats.outcomes.find((row: any) => row.statusId === null).count, 4);
    assert.deepEqual(await storage.listWebhookEvents(definition.id), initialEvents);
    assert.deepEqual(labels, []);
    // Explicitly choosing follow-up is still possible even if the historical
    // automatic row happened to have the same provider label/status.
    const saved = await mark(legacyReply, 'explicit-follow-up');
    assert.equal(saved.status, 201); const savedChange = await saved.json();
    assert.equal(savedChange.source, 'operator');
    assert.equal(savedChange.previousStatusId, 'needs-follow-up');
    const replay = await mark(legacyReply, 'explicit-follow-up');
    assert.equal(replay.status, 201); assert.deepEqual(await replay.json(), savedChange);
    const detail = await get(outcomePath(legacyReply));
    assert.deepEqual(detail.current, savedChange);
    assert.equal(detail.outcomeStatusSource, 'operator');
    assert.deepEqual(detail.history, [firstLegacy, savedChange]);
    assert.deepEqual(await storage.listOutcomes(definition.id, legacyNoReply), [otherLegacy]);
    assert.deepEqual(await storage.getOutcomeLabelClaim(definition.id, pending), claim);
    assert.equal((await storage.listWebhookEvents(definition.id)).length, initialEvents.length + 1);
    assert.deepEqual(labels, []);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('draft editability covers creation fields and preserves recorded outcome status semantics', async () => {
  class PausedOutcomeStorage extends MemoryCampaignStorage {
    beforeOutcomeLock?: () => Promise<void>;
    override async withOutcomeLock<T>(campaignId: string, phone: string, action: (storage: import('../src/campaigns/storage').CampaignStorage) => Promise<T>): Promise<T> {
      await this.beforeOutcomeLock?.();
      return super.withOutcomeLock(campaignId, phone, action);
    }
  }
  const storage = new PausedOutcomeStorage();
  const definition: Omit<CampaignDefinition, 'id'> = {
    name: 'Editable fixture', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Initial' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 2, optOutKeywords: {},
  };
  const app = express(); app.use(express.json());
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
  }, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  let releaseRace: (() => void) | undefined;
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/campaigns`;
    const headers = { 'Content-Type': 'application/json' };
    const write = (path: string, method: 'POST' | 'PATCH', body: unknown) =>
      fetch(base + path, { method, headers, body: JSON.stringify(body) });
    const create = async (body: unknown) => {
      const response = await write('/create', 'POST', body); assert.equal(response.status, 201);
      return (await response.json()).id as string;
    };
    const detail = async (id: string) => {
      const response = await fetch(base + '/' + id); assert.equal(response.status, 200); return response.json();
    };
    const parent = await create({ ...definition, name: 'Parent' });
    const id = await create(definition);
    const allFields = {
      name: 'Edited definition',
      audience: { sources: ['imported', 'contacts'], combine: 'AND' },
      templates: { en: { text: 'List {{name}}', linkPreview: false, buttons: [{ id: 'b', label: 'Yes' }] }, el: { text: 'Synthetic' } },
      variableDefaults: { name: 'friend' },
      fallbackLanguage: 'el',
      participatingInstances: ['sender-a', 'sender-b'],
      defaultDailyCap: 14,
      warmup: { startedAt: '2026-01-05T00:00:00.000Z', dailyCaps: [5, 10] },
      hourlyCap: 8,
      followUpOfCampaignId: parent,
      optOutPausePercent: 12.5,
      startDate: '2026-01-05',
      endDate: '2026-01-10',
      sendingWindow: { startHour: 9, endHour: 17 },
      routingRules: [{ dimension: 'language', recipientValue: 'el', senderValue: 'el', enforcement: 'mandatory' }],
      cooldownDays: 0,
      optOutKeywords: { en: ['STOP'], el: ['παύση'] },
      optOutLines: { en: 'Reply STOP to opt out.', el: 'Απάντηση παύση για εξαίρεση.' },
      outcomeStatuses: [{ id: 'manual', name: 'Manual', color: '#123456', countsAsSuccess: true, labelId: 'old-label' },
        { id: 'claim', name: 'Pending label', color: '#456789', countsAsSuccess: false, labelId: 'pending-label' }],
      webhook: { targetUrl: 'https://example.invalid/hooks', signingSecret: 'synthetic-only-edit-secret' },
      inboundTrigger: { existing: true, newRecipients: false, delayMinutes: 60, messageMode: 'different',
        templates: { el: { text: 'Different inbound' } } },
    };
    assert.deepEqual((await detail(id)).editability, { editable: true, contentEditable: false, reason: null, lockedOutcomeStatusIds: [] });
    assert.equal((await write('/' + id, 'PATCH', allFields)).status, 200);
    const edited = await detail(id);
    for (const [field, expected] of Object.entries(allFields)) {
      if (field === 'webhook') assert.deepEqual(edited.webhook, { targetUrl: allFields.webhook.targetUrl, configured: true });
      else assert.deepEqual(edited[field], expected, field);
    }
    assert.equal((await storage.getCampaign(id))?.webhook?.signingSecret, allFields.webhook.signingSecret);
    assert.deepEqual(edited.editability, { editable: true, contentEditable: false, reason: null, lockedOutcomeStatusIds: [] });
    assert.equal((await write('/' + id, 'PATCH', { defaultDailyCap: -1 })).status, 400);
    assert.equal((await detail(id)).defaultDailyCap, 14);
    const phone = '+12025550171', claimPhone = '+12025550172';
    for (const recipient of [phone, claimPhone]) await storage.upsertRecipient({ campaignId: id, phone: recipient, sources: ['imported'], variables: {} });
    assert.equal((await write('/' + id + '/recipients/' + encodeURIComponent(phone) + '/outcome', 'POST', {
      statusId: 'manual', markedBy: 'Operator',
    })).status, 201);
    assert.equal(await storage.claimOutcomeLabel({
      claimId: 'existing-claim', change: { id: 'claim-change', campaignId: id, phone: claimPhone,
        statusId: 'claim', markedBy: 'Operator', markedAt: '2026-01-05T00:00:00Z' },
      instanceId: 'sender-a', addLabelId: 'pending-label',
    }), true);
    assert.deepEqual((await detail(id)).editability, { editable: true, contentEditable: false, reason: null, lockedOutcomeStatusIds: ['claim', 'manual'] });
    const cosmetic = allFields.outcomeStatuses.map(status => ({ ...status, name: status.name + ' edited', color: '#abcdef' }));
    assert.equal((await write('/' + id, 'PATCH', { outcomeStatuses: cosmetic })).status, 200);
    for (const invalid of [
      { outcomeStatuses: cosmetic.filter(status => status.id !== 'manual') },
      { outcomeStatuses: cosmetic.filter(status => status.id !== 'claim') },
      { outcomeStatuses: cosmetic.map(status => status.id === 'manual' ? { ...status, countsAsSuccess: false } : status) },
      { outcomeStatuses: cosmetic.map(status => status.id === 'claim' ? { ...status, labelId: 'changed-label' } : status) },
      { outcomeStatuses: null },
    ]) {
      const response = await write('/' + id, 'PATCH', invalid);
      assert.equal(response.status, 409);
      const rejected = await response.json(); assert.equal(rejected.reason, 'used-outcome-status');
    }
    assert.deepEqual((await detail(id)).outcomeStatuses, cosmetic);
    assert.equal((await storage.listOutcomes(id, phone)).length, 1);
    assert.equal((await storage.getOutcomeLabelClaim(id, claimPhone))?.claimId, 'existing-claim');
    assert.equal((await write('/' + id, 'PATCH', { name: 'Unrelated edit' })).status, 200);
    assert.equal((await storage.getCampaign(id))?.webhook?.signingSecret, allFields.webhook.signingSecret);
    assert.equal((await write('/' + id, 'PATCH', { webhook: null, inboundTrigger: null, sendingWindow: null,
      startDate: null, endDate: null, warmup: null, hourlyCap: null, followUpOfCampaignId: null, optOutPausePercent: null,
      optOutLines: {} })).status, 200);
    const cleared = await detail(id);
    for (const field of ['webhook', 'inboundTrigger', 'sendingWindow', 'startDate', 'endDate', 'warmup',
      'hourlyCap', 'followUpOfCampaignId', 'optOutPausePercent']) assert.equal(cleared[field], undefined, field);
    assert.deepEqual(cleared.optOutLines, {});
    assert.equal(await storage.transitionLifecycle(id, 'draft', 'start'), true);
    assert.equal((await detail(id)).editability.reason, 'sealed-after-start');
    assert.equal((await write('/' + id, 'PATCH', { name: 'Must not rename after start' })).status, 409);
    assert.equal((await detail(id)).name, 'Unrelated edit');

    const sealed = await create(definition);
    const at = '2026-01-05T00:00:00Z';
    assert.equal(await storage.reserve({ id: 'sealed-send', campaignId: sealed, phone, instanceId: 'sender-a',
      language: 'en', state: 'reserved', createdAt: at, updatedAt: at }), true);
    assert.equal(await storage.transition('sealed-send', 'reserved', 'released', at), true);
    assert.deepEqual((await detail(sealed)).editability, { editable: false, contentEditable: false, reason: 'has-send-records', lockedOutcomeStatusIds: [] });
    const sealedPatch = await write('/' + sealed, 'PATCH', { defaultDailyCap: 12 });
    assert.equal(sealedPatch.status, 409); assert.equal((await sealedPatch.json()).reason, 'has-send-records');
    assert.equal((await detail(sealed)).defaultDailyCap, 10);

    // Inverse race: an operator prevalidates a status, then a draft edit wins
    // before the per-recipient lock. Re-read inside the existing lock refuses
    // the stale mark, rather than writing a now-removed status/label.
    const race = await create({ ...definition, outcomeStatuses: [{ id: 'race', name: 'Race', color: '#000000', countsAsSuccess: false }] });
    await storage.upsertRecipient({ campaignId: race, phone, sources: ['imported'], variables: {} });
    let entered!: () => void;
    const beforeLock = new Promise<void>(resolve => { entered = resolve; });
    const wait = new Promise<void>(resolve => { releaseRace = resolve; });
    storage.beforeOutcomeLock = async () => { entered(); await wait; };
    const mark = write('/' + race + '/recipients/' + encodeURIComponent(phone) + '/outcome', 'POST', { statusId: 'race', markedBy: 'Operator' });
    await Promise.race([beforeLock, new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error('outcome pre-read not entered')), 5000); timer.unref();
    })]);
    assert.equal((await write('/' + race, 'PATCH', { outcomeStatuses: [{ id: 'new', name: 'New', color: '#123456', countsAsSuccess: false }] })).status, 200);
    releaseRace!(); assert.equal((await mark).status, 400);
    assert.deepEqual(await storage.listOutcomes(race, phone), []);
    assert.deepEqual((await detail(race)).editability.lockedOutcomeStatusIds, []);
  } finally {
    releaseRace?.();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('preview reports deduplicated AND and OR counts and stickiness without writes', async () => {
  const storage = new MemoryCampaignStorage();
  const definition: CampaignDefinition = {
    id: 'target', name: 'Preview reporting', audience: { sources: ['imported', 'contacts'], combine: 'OR' },
    templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 2, optOutKeywords: {},
  };
  const sticky = '+12025550123';
  const unavailable = '+12025550124';
  const imported = '+12025550125';
  const contact = '+12025550126';
  const person = (phone: string, source: 'imported' | 'contacts'): CampaignRecipient => ({
    campaignId: definition.id, phone, sources: [source], variables: {},
  });
  await storage.saveCampaign(definition);
  for (const phone of [sticky, unavailable, imported]) await storage.upsertRecipient(person(phone, 'imported'));
  const contacts = [sticky, unavailable, contact, sticky].map((phone) => person(phone, 'contacts'));
  const contexts = new Map([
    [sticky, { region: '+1', previousInstanceId: 'original' }],
    [unavailable, { region: '+1', previousInstanceId: 'offline' }],
  ]);
  const senders = [
    { id: 'original', connected: true, campaignsAllowed: true, region: '+44', languages: ['en'], usedToday: 0 },
    { id: 'alternative', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 },
    { id: 'offline', connected: false, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 },
  ];
  const app = express();
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: contacts, contexts, senders }),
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
    const url = 'http://127.0.0.1:' + address.port + '/campaigns/target/preview';
    const headers = { apikey: 'synthetic-test-key' };
    const savedRecipients = await storage.listRecipients(definition.id);
    for (const combine of ['OR', 'AND'] as const) {
      const current: CampaignDefinition = { ...definition, audience: { ...definition.audience, combine } };
      await storage.saveCampaign(current);
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await fetch(url, { headers });
        assert.equal(response.status, 200);
        const result = await response.json();
        assert.equal(result.recipientCount, combine === 'OR' ? 4 : 2);
        assert.equal(result.assignedCount, combine === 'OR' ? 3 : 1);
        assert.equal(result.assignments.length, result.recipientCount);
        assert.equal(result.numbers.length, senders.length);
        const quota = result.numbers.find((row: { instanceId: string }) => row.instanceId === 'original');
        assert.equal(quota.effectiveCap, 10);
        assert.equal(quota.coldOpeningsUsed, 0);
        assert.equal(quota.remaining, 10);
        assert.ok(quota.projectedColdOpenings >= 1);
        assert.equal(result.numbers.reduce((sum: number, number: { plannedRecipients: number }) => sum + number.plannedRecipients, 0), result.assignedCount);
        assert.deepEqual(quota.breakdown, [{ language: 'en', region: '+1', recipients: 1 }]);
        assert.equal(senders[0].usedToday, 0);
        const rows = new Map<string, Record<string, unknown>>(
          result.assignments.map((row: { phone: string }) => [row.phone, row]),
        );
        assert.equal(rows.size, result.recipientCount);
        assert.equal(rows.get(sticky)?.instanceId, 'original');
        assert.equal(rows.get(sticky)?.previousInstanceId, 'original');
        assert.equal(rows.get(sticky)?.sticky, true);
        assert.equal(rows.get(sticky)?.stickinessSatisfied, true);
        assert.equal(rows.get(unavailable)?.previousInstanceId, 'offline');
        assert.equal(rows.get(unavailable)?.sticky, true);
        assert.equal(rows.get(unavailable)?.stickinessSatisfied, false);
        assert.equal(rows.get(unavailable)?.excluded, 'sticky_sender_unavailable');
        assert.equal(rows.get(unavailable)?.instanceId, undefined);
        for (const phone of [imported, contact]) {
          assert.equal(rows.has(phone), combine === 'OR');
          if (combine === 'OR') {
            assert.equal(rows.get(phone)?.previousInstanceId, null);
            assert.equal(rows.get(phone)?.sticky, false);
            assert.equal(rows.get(phone)?.stickinessSatisfied, false);
          }
        }
        assert.deepEqual(await storage.getCampaign(definition.id), current);
        assert.equal(await storage.getLifecycle(definition.id), 'draft');
        assert.deepEqual(await storage.listRecipients(definition.id), savedRecipients);
        assert.deepEqual(await storage.listSends(definition.id), []);
        assert.ok(senders.every((sender) => sender.usedToday === 0));
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('preview applies cross-campaign cooldown using persisted attempts without mutating its source', async () => {
  const storage = new MemoryCampaignStorage();
  const target: CampaignDefinition = {
    id: 'target-cooldown', name: 'Target', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {},
  };
  const prior = { ...target, id: 'prior-cooldown' };
  await storage.saveCampaign(target);
  await storage.saveCampaign(prior);
  const phones = ['+12025550131', '+12025550132', '+12025550133', '+12025550134'];
  for (const phone of phones) await storage.upsertRecipient({ campaignId: target.id, phone, sources: ['imported'], variables: {} });
  const recent = new Date(Date.now() - 86400000).toISOString();
  const old = new Date(Date.now() - 15 * 86400000).toISOString();
  for (const [index, phone] of phones.entries()) {
    const at = index === 3 ? old : recent;
    const id = 'old-' + index;
    assert.equal(await storage.reserve({ id, campaignId: prior.id, phone, instanceId: 'original', language: 'en',
      state: 'reserved', createdAt: at, updatedAt: at }), true);
    if (index === 2) assert.equal(await storage.transition(id, 'reserved', 'released', at), true);
    else {
      assert.equal(await storage.transition(id, 'reserved', 'dispatching', at), true);
      assert.equal(await storage.transition(id, 'dispatching', index === 1 ? 'failed' : 'sent', at), true);
    }
  }
  const sourceContexts = new Map(phones.map(phone => [phone, { region: '+1' }]));
  const app = express();
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: [], contexts: sourceContexts, senders: [
      { id: 'original', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 },
    ] }),
  }, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}/campaigns/${target.id}/preview`;
    const before = await storage.listSends(prior.id);
    const result = await (await fetch(url)).json();
    const rows = new Map<string, any>(result.assignments.map((row: { phone: string }) => [row.phone, row]));
    assert.equal(rows.get(phones[0]).excluded, 'cooldown');
    assert.deepEqual(rows.get(phones[0]).blockers, [{ tier: 'campaign', reason: 'cooldown' }]);
    for (const phone of phones.slice(1)) assert.equal(rows.get(phone).instanceId, 'original');
    assert.equal(result.assignedCount, 3);
    assert.deepEqual(await storage.listSends(prior.id), before);
    assert.deepEqual(await storage.listSends(target.id), []);
    assert.deepEqual(sourceContexts.get(phones[0]), { region: '+1' });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('optional webhook configuration persists privately and never returns its signing secret', async () => {
  const storage = new MemoryCampaignStorage();
  const definition: Omit<CampaignDefinition, 'id'> = {
    name: 'Webhook fixture', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 2, optOutKeywords: {},
  };
  const webhook = { targetUrl: 'https://example.invalid/events', signingSecret: 'synthetic-signing-secret' };
  const app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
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
    const create = (body: unknown) => fetch(base + '/create', {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    for (const invalid of [
      { ...webhook, targetUrl: 'http://example.invalid/events' },
      { ...webhook, targetUrl: 'https://user:pass@example.invalid/events' },
      { ...webhook, signingSecret: '' },
    ]) {
      assert.equal((await create({ ...definition, webhook: invalid })).status, 400);
    }
    const response = await create({ ...definition, webhook });
    assert.equal(response.status, 201);
    const created = await response.json();
    assert.deepEqual(created.webhook, { targetUrl: webhook.targetUrl, configured: true });
    assert.ok(!JSON.stringify(created).includes(webhook.signingSecret));
    assert.deepEqual((await storage.getCampaign(created.id))?.webhook, webhook);
    const retrieved = await fetch(base + '/' + created.id, { headers });
    assert.equal(retrieved.status, 200);
    assert.deepEqual(await retrieved.json(), { ...created, contentRevision: null, editability: { editable: true, contentEditable: false, reason: null, lockedOutcomeStatusIds: [] } });
    const without = await create(definition);
    assert.equal(without.status, 201);
    assert.equal((await without.json()).webhook, undefined);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('manual outcome audit preserves stable IDs and invokes mapped labels on the original instance', async () => {
  const storage = new MemoryCampaignStorage();
  const definition: CampaignDefinition = {
    id: 'outcome', name: 'Outcome fixture', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {},
    outcomeStatuses: [
      { id: 'custom', name: 'Follow up', color: '#123456', countsAsSuccess: false, labelId: 'label-a' },
      { id: 'done', name: 'Done', color: '#123456', countsAsSuccess: true, labelId: 'label-b' },
    ],
  };
  await storage.saveCampaign(definition);
  const phone = '+12025550123';
  const at = new Date().toISOString();
  await storage.reserve({ id: 's', campaignId: definition.id, phone, instanceId: 'original', language: 'en',
    state: 'reserved', createdAt: at, updatedAt: at });
  await storage.transition('s', 'reserved', 'dispatching', at);
  await storage.transition('s', 'dispatching', 'sent', at, 'message');
  const calls: unknown[][] = [];
  const app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
  }, (req, res, next) => {
    if (req.get('apikey') !== 'synthetic-test-key') { res.sendStatus(401); return; }
    next();
  }, undefined, async (...args) => { calls.push(args); }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/campaigns/outcome/recipients/' + phone + '/outcome';
    const headers = { apikey: 'synthetic-test-key', 'Content-Type': 'application/json' };
    const mark = (statusId: string, authorized = true) => fetch(url, {
      method: 'POST', headers: authorized ? headers : { 'Content-Type': 'application/json' },
      body: JSON.stringify({ statusId, markedBy: 'operator', note: 'manual' }),
    });
    assert.equal((await mark('custom', false)).status, 401);
    assert.equal((await mark('missing')).status, 400);
    assert.equal((await mark('custom')).status, 201);
    assert.equal((await mark('done')).status, 201);
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.current.statusId, 'done');
    assert.equal(result.history.length, 2);
    assert.equal(result.history[0].previousStatusId, null);
    assert.equal(result.history[1].previousStatusId, 'custom');
    assert.equal(result.current.markedBy, 'operator');
    assert.equal(result.current.note, 'manual');
    assert.deepEqual(calls, [
      ['original', phone, 'label-a', 'add'],
      ['original', phone, 'label-b', 'add'],
      ['original', phone, 'label-a', 'remove'],
    ]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('campaign discovery, exports and statistics share recipient data and UTC buckets', async () => {
  const storage = new MemoryCampaignStorage();
  const definition: CampaignDefinition = {
    id: 'results', name: 'Results', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {},
    webhook: { targetUrl: 'https://example.invalid/events', signingSecret: 'synthetic-only' },
  };
  await storage.saveCampaign(definition);
  const phone = '+12025550123';
  const at = '2026-01-05T12:00:00Z';
  await storage.upsertRecipient({ campaignId: definition.id, phone, sources: ['imported'], variables: {} });
  await storage.reserve({ id: 'send', campaignId: definition.id, phone, instanceId: 'original', language: 'en',
    state: 'reserved', createdAt: at, updatedAt: at });
  await storage.transition('send', 'reserved', 'dispatching', at);
  await storage.transition('send', 'dispatching', 'sent', at, 'message');
  await storage.transition('send', 'sent', 'delivered', '2026-01-07T12:00:00Z');
  await storage.saveReply({ id: 'reply', campaignId: definition.id, phone, instanceId: 'original',
    messageId: 'reply-message', direction: 'inbound', text: 'Reply', createdAt: '2026-01-08T12:00:00Z' });
  await storage.appendOutcome({ id: 'mark', campaignId: definition.id, phone, statusId: 'successful',
    markedBy: 'operator', markedAt: at, note: '  =SUM(1,2)' });
  const app = express();
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
  }, (req, res, next) => {
    if (req.get('apikey') !== 'synthetic-test-key') { res.sendStatus(401); return; }
    next();
  }, undefined, undefined, async (instanceId, recipient, messageId, fromMe) => {
    assert.equal(instanceId, 'original');
    assert.equal(recipient, phone);
    assert.equal(messageId, fromMe ? 'message' : 'reply-message');
    return fromMe ? '2026-01-04T12:00:00Z' : '2026-01-06T12:00:00Z';
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns';
    const headers = { apikey: 'synthetic-test-key' };
    assert.equal((await fetch(base)).status, 401);
    const discovery = await (await fetch(base, { headers })).json();
    assert.equal(discovery.campaigns[0].id, definition.id);
    assert.equal(discovery.campaigns[0].state, 'draft');
    assert.equal(discovery.campaigns[0].webhook.signingSecret, undefined);
    const json = await (await fetch(base + '/results/results', { headers })).json();
    assert.equal(json.rows.length, 1);
    assert.equal(json.rows[0].phone, phone);
    assert.equal(json.rows[0].outcomeStatusId, 'successful');
    assert.equal(json.rows[0].sentAt, '2026-01-04T12:00:00Z');
    assert.equal(json.rows[0].firstReplyAt, '2026-01-06T12:00:00Z');
    const csv = await (await fetch(base + '/results/results?format=csv', { headers })).text();
    assert.equal(csv.split('\r\n').length, 2);
    assert.ok(csv.includes(phone));
    assert.equal(json.rows[0].note, '  =SUM(1,2)');
    assert.ok(csv.includes("\"'  =SUM(1,2)\""));
    for (const note of ['\tordinary', '\rordinary', '\nordinary', '  +1', '  -1', '  @SUM(1)', 'ordinary "quote"']) {
      await storage.appendOutcome({ id: 'mark-' + note, campaignId: definition.id, phone,
        statusId: 'successful', markedBy: 'operator', markedAt: at, note });
      const exported = await (await fetch(base + '/results/results?format=csv', { headers })).text();
      const raw = await (await fetch(base + '/results/results', { headers })).json();
      assert.equal(raw.rows[0].note, note);
      const expected = note.startsWith('ordinary') ? note : "'" + note;
      assert.ok(exported.includes('"' + expected.replace(/"/g, '""') + '"'));
    }
    const stats = await (await fetch(base + '/results/stats', { headers })).json();
    assert.equal(stats.totals.recipients, json.rows.length);
    assert.equal(stats.totals.successes, 1);
    assert.deepEqual(stats.timeSeries, [
      { date: '2026-01-04', sent: 1, replied: 0, optOuts: 0, successes: 0 },
      { date: '2026-01-05', sent: 0, replied: 0, optOuts: 0, successes: 1 },
      { date: '2026-01-06', sent: 0, replied: 1, optOuts: 0, successes: 0 },
    ]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('funnel and exports retain recorded delivery and read receipts after a reply', async () => {
  const storage = new MemoryCampaignStorage();
  const definition: CampaignDefinition = {
    id: 'funnel', name: 'Funnel', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Test' }, el: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {},
  };
  await storage.saveCampaign(definition);
  const at = '2026-01-05T12:00:00Z';
  const cases = [
    { phone: '+12025550131', instanceId: 'a', language: 'en', stages: ['sent'] },
    { phone: '+12025550132', instanceId: 'a', language: 'en', stages: ['sent', 'delivered'] },
    { phone: '+12025550133', instanceId: 'b', language: 'el', stages: ['sent', 'delivered', 'read', 'replied'] },
    { phone: '+12025550134', instanceId: 'b', language: 'el', stages: ['sent', 'replied'] },
    { phone: '+12025550135', instanceId: 'b', language: 'en', stages: ['failed'] },
  ] as const;
  for (const [index, item] of cases.entries()) {
    await storage.upsertRecipient({ campaignId: definition.id, phone: item.phone, sources: ['imported'], variables: {} });
    const id = 'funnel-' + index;
    assert.equal(await storage.reserve({ id, campaignId: definition.id, phone: item.phone, instanceId: item.instanceId,
      language: item.language, state: 'reserved', createdAt: at, updatedAt: at }), true);
    assert.equal(await storage.transition(id, 'reserved', 'dispatching', at), true);
    let previous: any = 'dispatching';
    for (const stage of item.stages) {
      assert.equal(await storage.transition(id, previous, stage, at, stage === 'sent' ? 'msg-' + index : undefined), true);
      previous = stage;
    }
  }
  // Lifecycle receipts alone do not prove inbound messages. Preserve them on the
  // two actual replied threads, so the funnel tests both facts independently.
  for (const index of [2, 3]) {
    const item = cases[index];
    await storage.saveReply({ id: 'inbound-funnel-' + index, campaignId: definition.id, phone: item.phone,
      instanceId: item.instanceId, messageId: 'reply-funnel-' + index, direction: 'inbound',
      text: 'Synthetic inbound', createdAt: at });
  }
  await storage.optOut({ phone: cases[4].phone, optedOutAt: at });
  await storage.appendOutcome({ id: 'm1', campaignId: definition.id, phone: cases[0].phone, statusId: 'successful', markedBy: 'test', markedAt: at });
  await storage.appendOutcome({ id: 'm2', campaignId: definition.id, phone: cases[1].phone, statusId: 'successful', markedBy: 'test', markedAt: at });
  await storage.appendOutcome({ id: 'm3', campaignId: definition.id, phone: cases[1].phone, statusId: 'pending', markedBy: 'test', markedAt: at });
  const app = express();
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
  }, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/campaigns/funnel`;
    const result = await (await fetch(base + '/results')).json();
    const stats = await (await fetch(base + '/stats')).json();
    assert.deepEqual(result.rows.map((row: any) => [row.delivered, row.read, row.replied]), [
      [false, false, false], [true, false, false], [true, true, true], [false, false, true], [false, false, false],
    ]);
    for (const [key, count] of Object.entries({ sent: 4, delivered: 2, read: 1, replied: 2, failed: 1, optOuts: 1 }))
      assert.equal(stats.totals[key], count);
    assert.equal(stats.byInstance.find((row: any) => row.instanceId === 'b').read, 1);
    assert.equal(stats.byLanguage.find((row: any) => row.language === 'en').delivered, 1);
    assert.equal(stats.totals.delivered, result.rows.filter((row: any) => row.delivered).length);
    assert.equal(stats.totals.read, result.rows.filter((row: any) => row.read).length);
    assert.equal(stats.totals.successes, result.rows.filter((row: any) => row.countsAsSuccess).length);
    assert.equal(stats.totals.successes, 1);
    assert.equal(result.rows.find((row: any) => row.phone === cases[1].phone).outcomeStatusId, 'pending');
    const csv = await (await fetch(base + '/results?format=csv')).text();
    assert.ok(csv.split('\r\n')[0].includes('sentAt,delivered,read,replied'));
    assert.equal(csv.split('\r\n').length, cases.length + 1);
    const [header, ...lines] = csv.split('\r\n');
    const columns = header.split(',');
    const csvRows = lines.map((line: string) => line.split(',').map((cell: string) => cell.slice(1, -1)));
    const csvByPhone = new Map(csvRows.map((row: string[]) => [row[columns.indexOf('phone')].replace(/^'/, ''), row[columns.indexOf('outcomeStatusId')]]));
    assert.deepEqual(result.rows.map((row: any) => [row.phone, row.outcomeStatusId ?? '']), result.rows.map((row: any) => [row.phone, csvByPhone.get(row.phone)]));
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('retro-match preview is read only and approval records historical sends without transport', async () => {
  const storage = new MemoryCampaignStorage();
  const definition: CampaignDefinition = {
    id: 'retro', name: 'Retro', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {},
  };
  await storage.saveCampaign(definition);
  const candidate = { phone: '+12025550123', instanceId: 'original', messageId: 'old-message',
    language: 'en', sentAt: new Date(Date.now() - 86400000).toISOString(), similarity: 95 };
  const app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
  }, (_req, _res, next) => next(), { send: async () => { throw new Error('must never send'); } },
  undefined, undefined, async (_campaign, since, threshold) => {
    assert.ok(Date.parse(candidate.sentAt) >= since.getTime());
    assert.equal(threshold, 90);
    return [candidate];
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/retro/retro-match/';
    const post = (action: string, body: unknown) => fetch(base + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const preview = await (await post('preview', { days: 7, threshold: 90 })).json();
    assert.deepEqual(preview.candidates, [candidate]);
    assert.equal((await storage.listSends('retro')).length, 0);
    const approved = [candidate];
    assert.equal((await (await post('approve', { days: 7, threshold: 90, approved })).json()).added, 1);
    assert.equal((await (await post('approve', { days: 7, threshold: 90, approved })).json()).added, 0);
    const rows = await storage.listSends('retro');
    assert.equal(rows[0].source, 'retro-matched');
    assert.equal(rows[0].state, 'sent');
    assert.equal(rows[0].messageId, candidate.messageId);
    assert.equal(rows[0].createdAt, candidate.sentAt);
    assert.equal(await storage.reserve({ ...rows[0], id: 'new', state: 'reserved' }), false);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('variable catalog exposes only intentional fields and localized metadata', () => {
  const fields = discoverVariableFields();
  assert.deepEqual(fields.map(field => field.name), ['contact.pushName', 'recipient.firstName', 'recipient.phone', 'chat.name', 'contact.username', 'recipient.lastWroteToUs', 'recipient.language', 'recipient.region', 'sender.name', 'campaign.name']);
  assert.ok(fields.every(field => ['en', 'he', 'el'].every(locale => field.label[locale] && field.example[locale])));
  assert.ok(!fields.some(field => /jid|unread|lastInboundAt|timestamp/i.test(field.name)));
  assert.equal(new Set(fields.map(field => field.name)).size, fields.length);
  assert.deepEqual(fields.filter(field => !field.defaultAllowed).map(field => field.name), ['recipient.phone', 'recipient.lastWroteToUs', 'recipient.language', 'recipient.region', 'sender.name', 'campaign.name']);
  assert.ok(fields.every(field => field.defaultAllowed === (field.contextOnly !== true)));
  const policy = discoverCustomVariablePolicy();
  const fromMetadata = (name: string) => new RegExp(policy.pattern).test(name) && name.split('.').every(part => !!part && !policy.reservedParts.includes(part.toLowerCase()));
  for (const [name, allowed] of [['greeting_name', true], ['optional.detail', true], ['chat.unreadCount', false], ['recipient.phone', false], ['remoteJid', false], ['custom.__proto__', false], ['two words', false], ['optional..value', false]] as const) {
    assert.equal(isAllowedCustomVariable(name), allowed);
    assert.equal(fromMetadata(name), allowed);
  }
});

test('draft CRUD and variable source preview are authenticated and non-reserving', async () => {
  const storage = new MemoryCampaignStorage();
  const phone = '+12025550123';
  const campaign: CampaignDefinition = { id: 'crud-test', name: 'Before', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Hello {{contact.pushName}} {{custom}}' } }, variableDefaults: { 'contact.pushName': 'Friend', custom: 'Default' },
    fallbackLanguage: 'en', participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {} };
  await storage.saveCampaign(campaign);
  await storage.upsertRecipient({ campaignId: campaign.id, phone, sources: ['imported'], variables: { custom: 'Personal' }, variableOrigins: { custom: 'custom' } });
  const app = express(); app.use(express.json());
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [{ id: 'sender', connected: true,
      campaignsAllowed: true, region: '', languages: ['en'], usedToday: 0 }] }),
    variablesFor: async (target, sender) => { assert.equal(target, phone); assert.equal(sender, 'sender'); return { 'contact.pushName': 'Database' }; },
  }, (req, res, next) => req.get('apikey') === 'test' ? next() : res.sendStatus(401)));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/campaigns/${campaign.id}`;
    const headers = { apikey: 'test', 'Content-Type': 'application/json' };
    assert.equal((await fetch(base, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
    assert.equal((await fetch(base, { method: 'PATCH', headers, body: JSON.stringify({ lifecycle: 'running' }) })).status, 400);
    const patchSchedule = (body: unknown) => fetch(base, { method: 'PATCH', headers, body: JSON.stringify(body) });
    assert.equal((await patchSchedule({ startDate: '2027-01-05', endDate: '2027-01-15', sendingWindow: { startHour: 10, endHour: 21 } })).status, 200);
    assert.equal((await storage.getCampaign(campaign.id))?.startDate, '2027-01-05');
    assert.equal((await patchSchedule({ endDate: '2027-01-01' })).status, 400);
    assert.equal((await patchSchedule({ sendingWindow: { startHour: 22, endHour: 9 } })).status, 400);
    assert.equal((await storage.getCampaign(campaign.id))?.endDate, '2027-01-15');
    assert.equal((await patchSchedule({ startDate: null, endDate: null, sendingWindow: null })).status, 200);
    const cleared = await storage.getCampaign(campaign.id);
    assert.equal(cleared?.startDate, undefined); assert.equal(cleared?.endDate, undefined); assert.equal(cleared?.sendingWindow, undefined);
    assert.equal((await fetch(base, { method: 'PATCH', headers, body: JSON.stringify({ name: 'After' }) })).status, 200);
    assert.equal((await storage.getCampaign(campaign.id))?.name, 'After');
    assert.equal(await storage.updateDraft({ ...campaign, name: 'Stale' }, campaign), false);
    assert.equal((await storage.getCampaign(campaign.id))?.name, 'After');
    const preview = await (await fetch(base + '/preview', { headers })).json();
    assert.deepEqual(preview.variableSources['contact.pushName'], { custom: 0, database: 1, default: 0, unknownStored: 0, missing: 0, unassigned: 0 });
    assert.deepEqual(preview.variableSources.custom, { custom: 1, database: 0, default: 0, unknownStored: 0, missing: 0, unassigned: 0 });
    assert.equal(preview.assignments[0].template.text, 'Hello Database Personal\nTo opt out, reply STOP.');
    assert.deepEqual((await storage.listRecipients(campaign.id))[0].variables, { custom: 'Personal' });
    assert.equal((await fetch(base, { method: 'DELETE', headers })).status, 204);
    assert.equal((await fetch(base, { headers })).status, 404);
    assert.equal(await storage.startIdempotent(campaign.id, 'key'), 'missing');
    await storage.saveCampaign({ ...campaign, id: 'running' });
    assert.equal(await storage.startIdempotent('running', 'key'), 'started');
    assert.equal((await fetch(base.replace('crud-test', 'running'), { method: 'DELETE', headers })).status, 409);
  } finally { server.close(); }
});


test('core variable lookup stays on the selected instance and schema-approved fields', async () => {
  const { CoreCampaignPlanningSource } = await import('../src/campaigns/planning-source');
  const calls: unknown[] = [];
  const capture = (result: unknown) => async (query: unknown) => { calls.push(query); return result; };
  const source = new CoreCampaignPlanningSource({
    contact: { findUnique: capture({ pushName: 'Name', profilePicUrl: 'private' }) },
    chat: { findUnique: capture({ name: 'Chat name' }) },
    recipientEngagement: { findUnique: capture({ lastInboundAt: new Date('2026-01-01') }) },
  } as any, () => true, async () => undefined, async () => ({ region: '' }));
  const result = await source.variablesFor('+12025550123', 'only-sender', 'en', 'UTC');
  assert.equal(result['contact.pushName'], 'Name'); assert.equal(result['chat.name'], 'Chat name');
  assert.equal(result['recipientengagement.lastInboundAt'], undefined);
  assert.equal(result['contact.profilePicUrl'], undefined);
  assert.equal(result['recipient.lastWroteToUs'], new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date('2026-01-01')));
  for (const language of ['he', 'el']) {
    const localized = await source.variablesFor('+12025550123', 'only-sender', language, 'UTC');
    assert.equal(localized['recipient.lastWroteToUs'], new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date('2026-01-01')));
  }
  const local = await source.variablesFor('+12025550123', 'only-sender', 'en', 'America/Los_Angeles');
  assert.equal(local['recipient.lastWroteToUs'], new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'America/Los_Angeles' }).format(new Date('2026-01-01')));
  const missingZone = await source.variablesFor('+12025550123', 'only-sender', 'en');
  assert.equal(missingZone['recipient.lastWroteToUs'], undefined);
  calls.splice(3);
  assert.deepEqual(calls, [
    { where: { remoteJid_instanceId: { remoteJid: '12025550123@s.whatsapp.net', instanceId: 'only-sender' } } },
    { where: { instanceId_remoteJid: { instanceId: 'only-sender', remoteJid: '12025550123@s.whatsapp.net' } } },
    { where: { instanceId_recipient: { instanceId: 'only-sender', recipient: '12025550123@s.whatsapp.net' } } },
  ]);
});

test('synthetic outcome reconciles webhook event, JSON, CSV and statistics', async () => {
  const { WebhookController } = await import('../src/api/integrations/event/webhook/webhook.controller');
  const store = new MemoryCampaignStorage();
  const campaign: CampaignDefinition = { id: 'cross-boundary', name: 'Synthetic', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all',
    defaultDailyCap: 1, routingRules: [], cooldownDays: 0, optOutKeywords: {},
    webhook: { targetUrl: 'https://example.invalid/hooks', signingSecret: 'synthetic-only' } };
  const phone = '+12025550123', at = '2026-01-05T12:00:00Z'; let reportedDate = 'Jan 5, 2026';
  await store.saveCampaign(campaign);
  await store.upsertRecipient({ campaignId: campaign.id, phone, sources: ['imported'], variables: { custom: 'Imported', remoteJid: 'private', lastInboundAt: '2026-01-05T00:00:00.000Z' }, variableOrigins: { custom: 'custom', remoteJid: 'custom', lastInboundAt: 'custom' }, timezone: 'Europe/Athens' });
  await store.reserve({ id: 'send', campaignId: campaign.id, phone, instanceId: 'original', language: 'en', state: 'reserved', createdAt: at, updatedAt: at });
  await store.transition('send', 'reserved', 'dispatching', at); await store.transition('send', 'dispatching', 'sent', at, 'message');
  const app = express(); app.use(express.json());
  app.use('/campaigns', createCampaignRouter(store, { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }), variablesFor: async (target, sender, language, timezone) => { assert.equal(target, phone); assert.equal(sender, 'original'); assert.equal(language, 'en'); assert.equal(timezone, 'Europe/Athens'); return { 'contact.pushName': 'David Cohen', 'recipient.lastWroteToUs': reportedDate }; } }, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/campaigns/${campaign.id}`;
    const resolved = await (await fetch(base + '/recipients/' + encodeURIComponent(phone) + '/reply-variables?sender=forged&language=he')).json();
    assert.deepEqual(resolved.imported, { custom: 'Imported' }); assert.equal(resolved.values['recipient.firstName'], 'David'); assert.equal(resolved.values['recipient.lastWroteToUs'], 'Jan 5, 2026');
    reportedDate = '2026-01-05T00:00:00.000Z';
    const raw = await (await fetch(base + '/recipients/' + encodeURIComponent(phone) + '/reply-variables')).json();
    assert.equal(raw.values['recipient.lastWroteToUs'], '');
    const marked = await fetch(base + '/recipients/' + encodeURIComponent(phone) + '/outcome', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ statusId: 'successful', markedBy: 'operator', note: 'confirmed' }) });
    assert.equal(marked.status, 201);
    const event = (await store.listWebhookEvents(campaign.id)).find(row => row.event === 'recipient.outcome_changed'); assert.ok(event);
    const controller = Object.create(WebhookController.prototype); controller.logger = { log() {}, error() {} };
    const delivered: any[] = []; controller.retryWebhookRequest = async (_client: unknown, body: string, _origin: unknown, _base: unknown, _server: unknown, _a: unknown, _b: unknown, headers: any, observe: any) => { delivered.push({ body: JSON.parse(body), headers }); await observe(204, null); };
    await controller.deliverStoredCampaignEvent({} as any, 'synthetic-only', store, campaign.id, event.id);
    assert.equal(delivered[0].headers['Idempotency-Key'], event.id); assert.equal(delivered[0].body.data.statusId, 'successful');
    assert.equal((await store.listWebhookAttempts(campaign.id)).filter(row => row.eventId === event.id).length, 1);
    const json = await (await fetch(base + '/results')).json(); const csv = await (await fetch(base + '/results?format=csv')).text(); const stats = await (await fetch(base + '/stats')).json();
    assert.equal(json.rows.length, 1); assert.equal(json.rows[0].outcomeStatusId, 'successful'); assert.equal(json.rows[0].note, 'confirmed');
    assert.ok(csv.includes('"successful"') && csv.includes('"confirmed"')); assert.equal(stats.totals.recipients, 1); assert.equal(stats.totals.successes, 1);
  } finally { server.close(); }
});

test('authoritative context flows through preview, dispatch and reply without import impersonation', async () => {
  const storage = new MemoryCampaignStorage();
  const phone = '+12025550123';
  const names = ['recipient.language', 'recipient.region', 'sender.name', 'campaign.name', 'recipient.phone', 'recipient.lastWroteToUs'];
  const text = names.map(name => '{{' + name + '}}').join(' | ');
  const campaign: CampaignDefinition = { id: 'context-values', name: 'Community', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text } }, variableDefaults: Object.fromEntries(names.map(name => [name, 'FORGED DEFAULT'])),
    fallbackLanguage: 'en', participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {} };
  const person: CampaignRecipient = { campaignId: campaign.id, phone, sources: ['imported'], timezone: 'UTC', explicitLanguage: 'en',
    variables: Object.fromEntries(names.map(name => [name, 'FORGED IMPORT'])),
    variableOrigins: Object.fromEntries(names.map(name => [name, 'custom'])) as CampaignRecipient['variableOrigins'] };
  const sender = { id: 'sender-id', name: 'Authorized sender', connected: true, campaignsAllowed: true, region: '', languages: ['en'], usedToday: 0 };
  const context = { region: '+30' };
  const { CoreCampaignPlanningSource } = await import('../src/campaigns/planning-source');
  const core = new CoreCampaignPlanningSource({ instance: { findUnique: async ({ where, select }: any) => {
    assert.deepEqual(select, { name: true });
    return where.id === sender.id ? { name: sender.name } : null;
  } } } as any, () => false, async () => undefined, async () => ({ region: '' }));
  assert.equal(await core.senderNameFor('missing'), undefined);
  await storage.saveCampaign(campaign);
  await storage.upsertRecipient(person);
  const source = {
    snapshot: async () => ({ recipients: [], contexts: new Map([[phone, context]]), senders: [sender] }),
    contextFor: async () => context,
    senderNameFor: (id: string) => core.senderNameFor(id),
    variablesFor: async () => ({ ...Object.fromEntries(names.map(name => [name, 'FORGED DATABASE'])), 'recipient.lastWroteToUs': '2026-01-05T00:00:00.000Z' }),
  };
  const app = express(); app.use(express.json()); app.use('/campaigns', createCampaignRouter(storage, source, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/campaigns/${campaign.id}`;
    const expected = 'en | +30 | Authorized sender | Community | +12025550123 |\nTo opt out, reply STOP.';
    const preview = await (await fetch(base + '/preview')).json();
    assert.equal(preview.assignments[0].template.text, expected);
    assert.ok(names.slice(0, -1).every(name => preview.variableSources[name].database === 1));
    assert.equal(preview.variableSources['recipient.lastWroteToUs'].missing, 1);
    assert.equal(await storage.transitionLifecycle(campaign.id, 'draft', 'start'), true);
    const sent: string[] = [];
    const dispatcher = new CampaignDispatcher(storage, {
      send: async (_, __, template) => { sent.push(template.text); return { messageId: 'fake-ack' }; },
    }, { startHour: 9, endHour: 22, minimumIntervalMs: 3000, jitterMs: 0,
      failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false }, () => new Date('2026-01-05T12:00:00Z'), () => 0);
    assert.equal(await dispatcher.dispatch(campaign, person, context, [sender]), 'sent');
    assert.deepEqual(sent, [expected]);
    assert.equal((await storage.listSends(campaign.id))[0].state, 'sent');
    const reply = await (await fetch(base + '/recipients/' + encodeURIComponent(phone) + '/reply-variables?sender=forged')).json();
    assert.deepEqual(names.map(name => reply.values[name]), ['en', '+30', 'Authorized sender', 'Community', phone, '']);
    assert.ok(names.every(name => !(name in reply.imported)));
    const unknown = { ...person, phone: '12025550123@s.whatsapp.net', explicitLanguage: undefined, timezone: undefined };
    const missing = resolveCampaignVariables(campaign, unknown, Object.fromEntries(names.map(name => [name, 'FORGED DATABASE'])), {});
    assert.deepEqual(names.map(name => missing.values[name]), ['', '', '', 'Community', '', '']);
    const rendered = renderCampaignTemplate(campaign, { ...unknown, variables: missing.values,
      variableOrigins: { 'campaign.name': 'database', 'recipient.phone': 'database', 'recipient.lastWroteToUs': 'database' } }, 'en');
    assert.equal(rendered.text, ' |  |  | Community |  |\nTo opt out, reply STOP.');
  } finally { server.close(); }
});


test('active campaign content HTTP edit preserves sealed fields and revisions', async () => {
  const storage = new MemoryCampaignStorage();
  const definition: Omit<CampaignDefinition, 'id'> = {
    name: 'Synthetic active content',
    audience: { sources: ['imported'], combine: 'OR' },
    templates: {
      en: { text: 'Original English', linkPreview: false },
      he: { text: 'טקסט קודם', buttons: [{ id: 'existing-button', label: 'קישור' }] },
    },
    inboundTrigger: {
      existing: true, newRecipients: false, delayMinutes: 45, messageMode: 'different',
      templates: { en: { text: 'Original inbound', linkPreview: false } },
    },
    variableDefaults: { name: 'Friend' },
    fallbackLanguage: 'en',
    participatingInstances: ['sender'],
    defaultDailyCap: 10,
    hourlyCap: 4,
    warmup: { startedAt: '2026-01-01T00:00:00.000Z', dailyCaps: [5, 10] },
    routingRules: [{ dimension: 'language', recipientValue: 'he', senderValue: 'he', enforcement: 'mandatory' }],
    cooldownDays: 2,
    optOutKeywords: { en: ['STOP'], he: ['הסר'] },
    optOutPausePercent: 12,
    webhook: { targetUrl: 'https://example.invalid/hooks', signingSecret: 'synthetic-only' },
  };
  const app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
  }, (req, res, next) => {
    if (req.get('apikey') !== 'synthetic-test-key') return void res.sendStatus(401);
    next();
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns';
    const headers = { apikey: 'synthetic-test-key', 'Content-Type': 'application/json' };
    const write = (path: string, method: 'POST' | 'PATCH', body: unknown, authorized = true) =>
      fetch(base + path, { method, headers: authorized ? headers : { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const details = async (id: string) => {
      const response = await fetch(base + '/' + id, { headers });
      assert.equal(response.status, 200);
      return response.json();
    };
    const createdResponse = await write('/create', 'POST', {
      ...definition, contentRevision: 'forged', contentHistory: [{ revision: 'forged' }], contentSelectedOptOutLines: { en: 'forged' },
    });
    assert.equal(createdResponse.status, 201);
    const { id } = await createdResponse.json();
    assert.equal((await storage.getCampaign(id))?.contentRevision, undefined);
    assert.equal((await storage.getCampaign(id))?.contentHistory, undefined);
    assert.equal((await storage.getCampaign(id))?.contentSelectedOptOutLines, undefined);
    const path = '/' + id + '/content';
    const edit = {
      expectedRevision: null,
      templates: { en: 'New English greeting {{name}}', he: 'טקסט חדש' },
      inboundTemplates: { en: 'New inbound greeting {{name}}' },
      optOutLines: { en: 'Not relevant? Reply STOP and we will not message again.', he: 'לא רלוונטי? כתבו הסר.' },
    };
    assert.equal((await details(id)).editability.contentEditable, false);
    assert.equal((await write(path, 'PATCH', edit)).status, 409);
    assert.equal((await write(path, 'PATCH', edit, false)).status, 401);
    assert.equal(await storage.startIdempotent(id, 'synthetic-start', ['sender']), 'started');
    const at = '2026-01-05T12:00:00.000Z';
    for (const [sendId, phone] of [['old-sent', '+12025550981'], ['old-queued', '+12025550982']]) {
      await storage.upsertRecipient({ campaignId: id, phone, sources: ['imported'], variables: {} });
      assert.equal(await storage.reserve({ id: sendId, campaignId: id, phone, instanceId: 'sender', language: 'en',
        state: 'reserved', createdAt: at, updatedAt: at }, null), true);
      assert.equal(await storage.transition(sendId, 'reserved', 'dispatching', at), true);
    }
    assert.equal(await storage.transition('old-sent', 'dispatching', 'sent', at, 'historic-message-id'), true);
    assert.equal(await storage.recordQueueAdmission('old-queued', 'old-queue-id', at), true);
    const sentBefore = await storage.listSends(id);
    const before = await storage.getCampaign(id);
    const active = await details(id);
    assert.equal(active.editability.editable, false);
    assert.equal(active.editability.contentEditable, true);
    assert.equal(active.contentRevision, null);
    assert.equal((await write('/' + id, 'PATCH', { templates: definition.templates })).status, 409);
    for (const invalid of [
      { ...edit, defaultDailyCap: 2000 }, { ...edit, hourlyCap: null }, { ...edit, variableDefaults: {} },
      { ...edit, optOutKeywords: {} }, { ...edit, optOutPausePercent: 100 }, { ...edit, name: 'Changed name' },
      { ...edit, templates: { en: 'Only one' } }, { ...edit, templates: { ...edit.templates, el: 'New language' } },
      { ...edit, templates: { ...edit.templates, en: { text: 'Change transport shape' } } },
      { ...edit, templates: { ...edit.templates, en: '{{contact.remoteJid}}' } },
      { ...edit, inboundTemplates: { en: 'Valid', he: 'New inbound language' } },
      { ...edit, optOutLines: { en: 'No existing response keyword here' } },
      { ...edit, optOutLines: { en: 'Reply STOP\nSecond line' } },
      { ...edit, optOutLines: { he: null } }, { ...edit, optOutLines: { el: 'Reply παύση' } },
      { ...edit, contentRevision: 'forged' }, { ...edit, contentHistory: [] }, { ...edit, contentSelectedOptOutLines: {} },
    ]) {
      assert.equal((await write(path, 'PATCH', invalid)).status, 400, JSON.stringify(invalid));
    }
    assert.deepEqual(await storage.getCampaign(id), before);
    const response = await write(path, 'PATCH', edit);
    assert.equal(response.status, 200);
    const saved = await response.json();
    assert.ok(typeof saved.contentRevision === 'string' && saved.contentRevision.length > 0);
    assert.equal(saved.editability.contentEditable, true);
    assert.equal(saved.contentHistory, undefined);
    assert.equal(saved.contentSelectedOptOutLines, undefined);
    assert.deepEqual(saved.webhook, { targetUrl: definition.webhook!.targetUrl, configured: true });
    assert.deepEqual(saved.templates, {
      en: { text: edit.templates.en, linkPreview: false },
      he: { text: edit.templates.he, buttons: definition.templates.he.buttons },
    });
    assert.deepEqual(saved.inboundTrigger, {
      ...definition.inboundTrigger, templates: { en: { text: edit.inboundTemplates.en, linkPreview: false } },
    });
    assert.deepEqual(saved.optOutLines, edit.optOutLines);
    const current = await storage.getCampaign(id);
    assert.ok(current && before);
    assert.deepEqual(current.contentHistory?.map(({ replacedAt: _at, ...entry }) => entry), [
      { revision: null, templates: { en: 'Original English', he: 'טקסט קודם' }, inboundTemplates: { en: 'Original inbound' },
        selectedOptOutLines: { en: 'To opt out, reply STOP.', he: 'להסרה, השיבו הסר.' } },
    ]);
    assert.deepEqual(current.contentSelectedOptOutLines, edit.optOutLines);
    for (const key of ['name', 'audience', 'variableDefaults', 'fallbackLanguage', 'participatingInstances',
      'enrolledInstanceIds', 'defaultDailyCap', 'hourlyCap', 'warmup', 'routingRules', 'cooldownDays',
      'optOutKeywords', 'optOutPausePercent', 'webhook'] as const) {
      assert.deepEqual(current[key], before[key], key);
    }
    assert.deepEqual(await storage.listSends(id), sentBefore);
    const readback = await details(id);
    assert.equal(readback.contentRevision, saved.contentRevision);
    assert.deepEqual(readback.templates, saved.templates);
    assert.equal(readback.contentHistory, undefined);
    assert.equal(readback.contentSelectedOptOutLines, undefined);
    const catalog = await (await fetch(base + '/', { headers })).json();
    const listed = catalog.campaigns.find((row: CampaignDefinition) => row.id === id);
    assert.ok(listed);
    assert.equal(listed.contentHistory, undefined);
    assert.equal(listed.contentRevision, undefined);
    assert.equal(listed.contentSelectedOptOutLines, undefined);
    assert.equal((await write(path, 'PATCH', edit)).status, 409);
    const unchanged = await write(path, 'PATCH', { ...edit, expectedRevision: saved.contentRevision });
    assert.equal(unchanged.status, 200);
    assert.equal((await unchanged.json()).contentRevision, saved.contentRevision);
    assert.equal((await storage.getCampaign(id))?.contentHistory?.length, 1);

    // Competing edits of the same version cannot both succeed.
    const writes = await Promise.all(['One', 'Two'].map((text) => write(path, 'PATCH', {
      ...edit, expectedRevision: saved.contentRevision, templates: { ...edit.templates, en: text },
    })));
    assert.deepEqual(writes.map((result) => result.status).sort(), [200, 409]);
    assert.deepEqual(await storage.listSends(id), sentBefore);
    assert.equal(await storage.transitionLifecycle(id, 'running', 'pause'), true);
    assert.equal((await details(id)).editability.contentEditable, true);
    const paused = await write(path, 'PATCH', {
      ...edit, expectedRevision: (await details(id)).contentRevision,
      templates: { ...edit.templates, en: 'Paused draft message' },
    });
    assert.equal(paused.status, 200);
    assert.equal(await storage.transitionLifecycle(id, 'paused', 'cancel'), true);
    assert.equal((await details(id)).editability.contentEditable, false);
    assert.equal((await write(path, 'PATCH', {
      ...edit, expectedRevision: (await details(id)).contentRevision,
    })).status, 409);

    // Adding an override to the fallback cannot silently alter an unedited,
    // unsupported alternate locale which previously used the standard default.
    const guarded = await write('/create', 'POST', {
      ...definition, inboundTrigger: { ...definition.inboundTrigger,
        templates: { en: { text: 'Inbound English' }, fr: { text: 'Inbound French' } } },
    });
    assert.equal(guarded.status, 201);
    const guardedId = (await guarded.json()).id;
    assert.equal(await storage.startIdempotent(guardedId, 'alternate-start', ['sender']), 'started');
    assert.equal((await write('/' + guardedId + '/content', 'PATCH', {
      expectedRevision: null,
      templates: edit.templates,
      optOutLines: { en: edit.optOutLines.en },
    })).status, 400);
    assert.equal((await storage.getCampaign(guardedId))?.contentRevision, undefined);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
