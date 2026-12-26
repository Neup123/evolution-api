import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 prefers a matching country and language among eligible senders even
// without explicit routing rules. Dispatch is direct with synthetic transport.
test('168 dispatch applies default country and language preferences to available senders', async () => {
  const campaign = { id: 'dispatch-default-preference', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Hello' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const rows = ['23', '24', '25'].map(suffix => ({ campaignId: campaign.id, phone: '+120255501' + suffix,
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  const senders = [
    { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 8 },
    { id: 'B', connected: true, campaignsAllowed: true, region: '+30', languages: ['en'], usedToday: 5 },
    { id: 'C', connected: true, campaignsAllowed: true, region: '+30', languages: ['el'], usedToday: 0 },
  ];
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const calls: { sender: string; phone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (sender, phone) => {
    calls.push({ sender, phone });
    return { messageId: 'synthetic-' + calls.length };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
  () => new Date('2026-01-05T12:00:00Z'), () => 0);

  // Country match A is preferred even though B has used less of its cap.
  assert.equal(await dispatcher.dispatch(campaign, rows[0], { region: '+1' }, senders), 'sent');
  // With A disconnected, language match B is preferred over less-used C.
  const withoutA = senders.map(sender => sender.id === 'A' ? { ...sender, connected: false } : sender);
  assert.equal(await dispatcher.dispatch(campaign, rows[1], { region: '+1' }, withoutA), 'sent');
  // Without either match, the remaining eligible sender is used.
  const withoutAB = withoutA.map(sender => sender.id === 'B' ? { ...sender, connected: false } : sender);
  assert.equal(await dispatcher.dispatch(campaign, rows[2], { region: '+1' }, withoutAB), 'sent');
  assert.deepEqual(calls, rows.map((row, index) => ({ sender: ['A', 'B', 'C'][index], phone: row.phone })));
  const sends = await store.listSends(campaign.id);
  assert.equal(sends.length, rows.length);
  for (const [index, row] of rows.entries()) {
    const matching = sends.filter(send => send.phone === row.phone);
    assert.equal(matching.length, 1);
    assert.equal(matching[0].instanceId, ['A', 'B', 'C'][index]);
    assert.equal(matching[0].state, 'sent');
  }
});
