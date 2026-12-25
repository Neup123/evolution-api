import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 hard eligibility requires campaign participation, and existing
// conversations remain sticky. This directly dispatches with synthetic
// snapshots and transport; automatic discovery and scheduling remain pending.
test('168 explicit participant list excludes an otherwise eligible sticky sender without switching', async () => {
  const campaign = { id: 'participant-stickiness', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: ['A'], defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const rows = ['23', '24'].map(suffix => ({ campaignId: campaign.id, phone: '+120255501' + suffix,
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  const senderA = { id: 'A', connected: true, campaignsAllowed: true, region: '+30', languages: ['en'], usedToday: 0 };
  const senderB = { ...senderA, id: 'B', region: '+1' };
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const calls: { sender: string; phone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (sender, phone) => {
    calls.push({ sender, phone }); return { messageId: 'synthetic-ack' };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
  () => new Date('2026-01-05T12:00:00Z'), () => 0);
  const senders = [senderA, senderB];
  // B is connected and region-matched, but omitted from participation.
  assert.equal(await dispatcher.dispatch(campaign, rows[0], { region: '+1', previousInstanceId: 'B' }, senders),
    'sticky_sender_unavailable');
  assert.deepEqual(calls, []);
  assert.deepEqual(await store.listSends(campaign.id), []);
  // Without an existing conversation, the listed sender A remains eligible.
  assert.equal(await dispatcher.dispatch(campaign, rows[1], { region: '+1' }, senders), 'sent');
  assert.deepEqual(calls, [{ sender: 'A', phone: rows[1].phone }]);
  const sends = await store.listSends(campaign.id);
  assert.equal(sends.length, 1);
  assert.equal(sends[0].phone, rows[1].phone);
  assert.equal(sends[0].instanceId, 'A');
  assert.equal(sends[0].state, 'sent');
});
