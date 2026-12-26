import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 previous-conversation stickiness holds even if the original number is
// missing from a live sender snapshot. Snapshots and transport are synthetic;
// automatic sender discovery and worker scheduling are not exercised here.
test('168 missing sticky sender is not replaced and is used when it reappears', async () => {
  const campaign = { id: 'sticky-sender-missing', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const rows = ['23', '24'].map(suffix => ({ campaignId: campaign.id, phone: '+120255501' + suffix,
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  const original = { id: 'A', connected: true, campaignsAllowed: true, region: '+30', languages: ['en'], usedToday: 0 };
  const alternate = { ...original, id: 'B', region: '+1' };
  const store = new MemoryCampaignStorage(); await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const calls: { sender: string; phone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (sender, phone) => {
    calls.push({ sender, phone }); return { messageId: 'synthetic-' + calls.length };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
  () => new Date('2026-01-05T12:00:00Z'), () => 0);
  const sticky = { region: '+1', previousInstanceId: 'A' };
  assert.equal(await dispatcher.dispatch(campaign, rows[0], sticky, [alternate]), 'sticky_sender_unavailable');
  assert.deepEqual(calls, []);
  assert.deepEqual(await store.listSends(campaign.id), []);
  // The alternate is available for a recipient without a previous conversation.
  assert.equal(await dispatcher.dispatch(campaign, rows[1], { region: '+1' }, [alternate]), 'sent');
  const beforeRetry = await store.listSends(campaign.id);
  assert.equal(beforeRetry.length, 1);
  assert.equal(beforeRetry[0].phone, rows[1].phone); assert.equal(beforeRetry[0].instanceId, 'B');
  // When A returns, its sticky recipient is sent from A, not region-matched B.
  assert.equal(await dispatcher.dispatch(campaign, rows[0], sticky, [alternate, original]), 'sent');
  assert.deepEqual(calls, [{ sender: 'B', phone: rows[1].phone }, { sender: 'A', phone: rows[0].phone }]);
  const sends = await store.listSends(campaign.id);
  assert.equal(sends.length, 2);
  for (const [index, instanceId] of ['A', 'B'].entries()) {
    const matching = sends.filter(send => send.phone === rows[index].phone);
    assert.equal(matching.length, 1);
    assert.equal(matching[0].instanceId, instanceId);
    assert.equal(matching[0].state, 'sent');
  }
});
