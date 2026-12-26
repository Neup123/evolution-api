import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 balances by the share of each sender's cap already used. Sender
// snapshots are supplied by the caller; this tests dispatch, not scheduling.
test('168 dispatch selects the less utilized eligible sender using current cap fractions', async () => {
  const campaign = { id: 'dispatch-load-balance', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const rows = ['23', '24'].map(suffix => ({ campaignId: campaign.id, phone: '+120255501' + suffix,
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  const senders = [
    { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 3, privateDailyCap: 10 },
    { id: 'B', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 2, privateDailyCap: 4 },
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

  // A has more raw sends, but 30% utilization beats B's 50%.
  assert.equal(await dispatcher.dispatch(campaign, rows[0], { region: '+1' }, senders), 'sent');
  // The caller refreshes usage; B's 50% now beats A's 70%.
  const refreshed = [{ ...senders[0], usedToday: 7 }, senders[1]];
  assert.equal(await dispatcher.dispatch(campaign, rows[1], { region: '+1' }, refreshed), 'sent');
  assert.deepEqual(calls, [{ sender: 'A', phone: rows[0].phone }, { sender: 'B', phone: rows[1].phone }]);
  const sends = await store.listSends(campaign.id);
  assert.equal(sends.length, 2);
  for (const [index, sender] of ['A', 'B'].entries()) {
    const matching = sends.filter(row => row.phone === rows[index].phone);
    assert.equal(matching.length, 1);
    assert.equal(matching[0].instanceId, sender);
    assert.equal(matching[0].state, 'sent');
    assert.equal(matching[0].messageId, 'synthetic-' + (index + 1));
  }
});
