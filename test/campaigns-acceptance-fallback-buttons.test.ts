import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { planCampaign } from '../src/campaigns/distribution';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 language fallback must select the campaign author's complete template,
// including buttons, before rendering recipient values and defaults. This
// exercises planning and direct synthetic dispatch, not worker scheduling.
test('168 language fallback preserves the selected template buttons in preview and dispatch', async () => {
  const campaign = { id: 'fallback-buttons', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: {
      en: { text: 'Hello {{name}}', buttons: [{ id: 'en-reply', label: 'Reply {{name}}' }] },
      el: { text: 'Welcome {{name}}', buttons: [{ id: 'el-reply', label: 'Respond {{name}}' }] },
    },
    variableDefaults: { name: 'Friend' }, fallbackLanguage: 'en', participatingInstances: 'all' as const,
    defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {} };
  const rows = [
    { phone: '+12025550123', variables: { name: 'Ada' }, explicitLanguage: 'unsupported' },
    { phone: '+12025550124', variables: { name: ' ' }, explicitLanguage: 'unsupported' },
  ].map(row => ({ ...row, campaignId: campaign.id, sources: ['imported'] as const, timezone: 'UTC' }));
  const contexts = [
    { region: '+1', previousLanguage: 'el', countryLanguage: 'en' },
    { region: '+1', previousLanguage: 'unsupported', countryLanguage: 'unsupported' },
  ];
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1',
    languages: ['en', 'el'], usedToday: 0 };
  const store = new MemoryCampaignStorage(); await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  const originals = structuredClone(campaign.templates);
  const expected = [
    { text: 'Welcome Ada', buttons: [{ id: 'el-reply', label: 'Respond Ada' }] },
    { text: 'Hello Friend', buttons: [{ id: 'en-reply', label: 'Reply Friend' }] },
  ];
  const plan = planCampaign(campaign, rows, new Map(rows.map((row, i) => [row.phone, contexts[i]])),
    [sender], new Date('2026-01-05T12:00:00Z'));
  assert.equal(plan.length, 2);
  for (const [index, assignment] of plan.entries()) {
    assert.ok('instanceId' in assignment);
    assert.equal(assignment.instanceId, 'A');
    assert.equal(assignment.language, ['el', 'en'][index]);
    assert.deepEqual(assignment.template, expected[index]);
  }
  assert.deepEqual(campaign.templates, originals);
  assert.deepEqual(await store.listSends(campaign.id), []);
  assert.equal(sender.usedToday, 0);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const calls: { sender: string; phone: string; template: unknown }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (id, phone, template) => {
    calls.push({ sender: id, phone, template }); return { messageId: 'synthetic-' + calls.length };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
  () => new Date('2026-01-05T12:00:00Z'), () => 0);
  for (const [index, row] of rows.entries()) {
    assert.equal(await dispatcher.dispatch(campaign, row, contexts[index], [sender]), 'sent');
  }
  assert.deepEqual(calls, rows.map((row, i) => ({ sender: 'A', phone: row.phone, template: expected[i] })));
  const sends = await store.listSends(campaign.id);
  assert.equal(sends.length, 2);
  for (const [index, row] of rows.entries()) {
    const matching = sends.filter(send => send.phone === row.phone);
    assert.equal(matching.length, 1); assert.equal(matching[0].state, 'sent');
    assert.equal(matching[0].language, ['el', 'en'][index]);
  }
  assert.deepEqual((await store.getCampaign(campaign.id))?.templates, originals);
});
