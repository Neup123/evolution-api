import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 authors choose optional buttons per campaign-language template.
// Exercise HTTP planning and direct synthetic dispatch, not worker scheduling.
test('168 language fallback to a text-only template does not inherit another language buttons', async () => {
  const campaign = { id: 'fallback-text-only', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Hello {{name}}', buttons: [{ id: 'en-reply', label: 'Reply {{name}}' }] },
      el: { text: 'Welcome {{name}}' } },
    variableDefaults: { name: 'Friend' }, fallbackLanguage: 'en', participatingInstances: 'all' as const,
    defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {} };
  const rows = [
    { phone: '+12025550123', variables: { name: 'Ada' }, explicitLanguage: 'unsupported' },
    { phone: '+12025550124', variables: { name: 'Eli' }, explicitLanguage: 'unsupported' },
  ].map(row => ({ ...row, campaignId: campaign.id, sources: ['imported'] as const, timezone: 'UTC' }));
  const contexts = [
    { region: '+1', previousLanguage: 'el', countryLanguage: 'en' },
    { region: '+1', previousLanguage: 'unsupported', countryLanguage: 'unsupported' },
  ];
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1',
    languages: ['en', 'el'], usedToday: 0 };
  const store = new MemoryCampaignStorage(); await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  const app = express(); app.use('/campaigns', createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(rows.map((row, i) => [row.phone, contexts[i]])),
      senders: [sender] }) }, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const response = await fetch('http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/preview');
    assert.equal(response.status, 200);
    const assignments = (await response.json()).assignments as any[];
    assert.equal(assignments.length, 2);
    const first = assignments.find(item => item.phone === rows[0].phone);
    const second = assignments.find(item => item.phone === rows[1].phone);
    assert.equal(first.language, 'el'); assert.deepEqual(first.template, { text: 'Welcome Ada' });
    assert.equal(Object.prototype.hasOwnProperty.call(first.template, 'buttons'), false);
    assert.equal(second.language, 'en');
    assert.deepEqual(second.template, { text: 'Hello Eli', buttons: [{ id: 'en-reply', label: 'Reply Eli' }] });
    assert.deepEqual(await store.listSends(campaign.id), []); assert.equal(sender.usedToday, 0);
    assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
    const calls: { phone: string; template: unknown }[] = [];
    const dispatcher = new CampaignDispatcher(store, { send: async (_id, phone, template) => {
      calls.push({ phone, template }); return { messageId: 'synthetic-' + calls.length };
    } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
      failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
    () => new Date('2026-01-05T12:00:00Z'), () => 0);
    for (const [index, row] of rows.entries()) {
      assert.equal(await dispatcher.dispatch(campaign, row, contexts[index], [sender]), 'sent');
    }
    assert.deepEqual(calls, [
      { phone: rows[0].phone, template: { text: 'Welcome Ada' } },
      { phone: rows[1].phone, template: { text: 'Hello Eli', buttons: [{ id: 'en-reply', label: 'Reply Eli' }] } },
    ]);
    const sends = await store.listSends(campaign.id); assert.equal(sends.length, 2);
    assert.equal(sends.find(send => send.phone === rows[0].phone)?.language, 'el');
    assert.equal(sends.find(send => send.phone === rows[1].phone)?.language, 'en');
    assert.ok(sends.every(send => send.state === 'sent'));
    assert.deepEqual((await store.getCampaign(campaign.id))?.templates, campaign.templates);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
