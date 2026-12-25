import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 preview does not freeze the campaign author's choice of buttons.
// This uses the repository update interface and direct synthetic dispatch;
// it does not claim an HTTP campaign-edit endpoint or worker scheduling.
test('168 button changes after preview appear in a fresh preview and dispatch', async () => {
  const campaign = { id: 'preview-button-update', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Hello {{name}}', buttons: [{ id: 'old', label: 'Old {{name}}' }] } },
    variableDefaults: { name: 'Friend' }, fallbackLanguage: 'en', participatingInstances: 'all' as const,
    defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {} };
  const updated = { ...campaign, templates: { en: { text: 'Hello {{name}}', buttons: [
    { id: 'yes', label: 'Yes {{name}}' }, { id: 'no', label: 'No {{name}}' },
  ] } } };
  const rows = ['Ada', ''].map((name, index) => ({ campaignId: campaign.id, phone: '+1202555012' + (index + 3),
    sources: ['imported'] as const, variables: { name }, timezone: 'UTC' }));
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  const app = express();
  app.use('/campaigns', createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [sender] }) },
    (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/preview';
    const preview = async () => { const response = await fetch(url); assert.equal(response.status, 200); return response.json(); };
    const first = await preview();
    assert.equal(first.assignments.length, 2);
    assert.deepEqual(first.assignments.map((row: any) => row.template.buttons), [
      [{ id: 'old', label: 'Old Ada' }], [{ id: 'old', label: 'Old Friend' }],
    ]);
    assert.equal(await store.getLifecycle(campaign.id), 'draft');
    assert.deepEqual(await store.listSends(campaign.id), []);
    await store.saveCampaign(updated);
    assert.equal(await store.getLifecycle(campaign.id), 'draft');
    const fresh = await preview();
    const expected = [
      { text: 'Hello Ada', buttons: [{ id: 'yes', label: 'Yes Ada' }, { id: 'no', label: 'No Ada' }] },
      { text: 'Hello Friend', buttons: [{ id: 'yes', label: 'Yes Friend' }, { id: 'no', label: 'No Friend' }] },
    ];
    assert.deepEqual(fresh.assignments.map((row: any) => row.template), expected);
    assert.deepEqual(await store.listSends(campaign.id), []);
    assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
    const calls: { phone: string; template: unknown }[] = [];
    const dispatcher = new CampaignDispatcher(store, { send: async (_id, phone, template) => {
      calls.push({ phone, template }); return { messageId: 'synthetic-' + calls.length };
    } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
      failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
    () => new Date('2026-01-05T12:00:00Z'), () => 0);
    const saved = await store.getCampaign(campaign.id); assert.ok(saved);
    for (const row of rows) assert.equal(await dispatcher.dispatch(saved, row, { region: '+1' }, [sender]), 'sent');
    assert.deepEqual(calls, rows.map((row, index) => ({ phone: row.phone, template: expected[index] })));
    assert.deepEqual((await store.getCampaign(campaign.id))?.templates, updated.templates);
    const sends = await store.listSends(campaign.id);
    assert.equal(sends.length, 2); assert.ok(sends.every(send => send.state === 'sent'));
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
