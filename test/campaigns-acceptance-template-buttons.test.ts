import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 campaign-level multilingual templates support optional buttons and
// variable defaults. Synthetic transport observes the actual dispatcher output.
test('168 multilingual templates render optional buttons and defaults without adding buttons to text-only messages', async () => {
  const store = new MemoryCampaignStorage();
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en', 'el'], usedToday: 0 };
  const source = { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [sender] }) };
  const app = express(); app.use(express.json()); app.use('/campaigns', createCampaignRouter(store, source, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const root = 'http://127.0.0.1:' + address.port + '/campaigns';
    const definition = { name: 'Synthetic buttons', audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Hello {{name}}', buttons: [{ id: 'reply-1', label: 'Reply {{name}}' }] },
        el: { text: 'Welcome {{name}}' } }, variableDefaults: { name: 'Friend' }, fallbackLanguage: 'en',
      participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {} };
    const created = await fetch(root + '/create', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(definition) });
    assert.equal(created.status, 201); const campaign = await created.json(); assert.ok(campaign.id);
    const rows = [
      { phone: '+12025550123', explicitLanguage: 'en', variables: { name: 'Ada' } },
      { phone: '+12025550124', explicitLanguage: 'el', variables: { name: 'Eli' } },
      { phone: '+12025550125', explicitLanguage: 'en', variables: { name: ' ' } },
    ].map(row => ({ ...row, campaignId: campaign.id, sources: ['imported'] as const, timezone: 'UTC' }));
    for (const row of rows) await store.upsertRecipient(row);
    const expected = [
      { text: 'Hello Ada', buttons: [{ id: 'reply-1', label: 'Reply Ada' }] },
      { text: 'Welcome Eli' },
      { text: 'Hello Friend', buttons: [{ id: 'reply-1', label: 'Reply Friend' }] },
    ];
    const preview = await fetch(root + '/' + campaign.id + '/preview'); assert.equal(preview.status, 200);
    const assignments = (await preview.json()).assignments as any[];
    assert.equal(assignments.length, 3);
    for (const [index, row] of rows.entries()) {
      const assignment = assignments.find(item => item.phone === row.phone); assert.ok(assignment);
      assert.equal(assignment.language, row.explicitLanguage); assert.deepEqual(assignment.template, expected[index]);
    }
    assert.deepEqual(await store.listSends(campaign.id), []);
    const start = await fetch(root + '/' + campaign.id + '/start', { method: 'POST' }); assert.equal(start.status, 200);
    const calls: { sender: string; phone: string; template: unknown }[] = [];
    const dispatcher = new CampaignDispatcher(store, { send: async (id, phone, template) => {
      calls.push({ sender: id, phone, template }); return { messageId: 'synthetic-' + calls.length };
    } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
      failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
      () => new Date('2026-01-05T12:00:00Z'), () => 0);
    for (const row of rows) assert.equal(await dispatcher.dispatch(campaign, row, { region: '+1' }, [sender]), 'sent');
    assert.deepEqual(calls, rows.map((row, index) => ({ sender: 'A', phone: row.phone, template: expected[index] })));
    assert.deepEqual((await store.getCampaign(campaign.id))?.templates, definition.templates);
    assert.equal((await store.listSends(campaign.id)).length, 3);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
