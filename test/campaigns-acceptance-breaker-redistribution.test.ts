import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 safety: an ambiguous attempt cannot be resent, while a non-sticky
// pending recipient may use an eligible sender during a circuit pause.
// This exercises the dispatcher directly; shared safety/queue integration and
// automatic worker redistribution remain separate TODOs.
test('168 breaker redistributes non-sticky pending recipients without retrying an ambiguous attempt', async () => {
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'breaker-redistribution', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const rows = ['23', '24', '25'].map(suffix => ({ campaignId: campaign.id, phone: '+120255501' + suffix,
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  let now = Date.parse('2026-01-05T12:00:00Z');
  const calls: { sender: string; phone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (sender, phone) => {
    calls.push({ sender, phone });
    if (phone === rows[0].phone) throw new Error('synthetic ambiguous delivery');
    return { messageId: 'synthetic-' + calls.length };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 1, breakerPauseMs: 60000, isShabbat: () => false }, () => new Date(now), () => 0);
  const a = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const b = { ...a, id: 'B' };
  const dispatch = (index: number) => dispatcher.dispatch(campaign, rows[index], { region: '+1' }, [a, b]);
  assert.equal(await dispatch(0), 'uncertain');
  const first = await store.listSends(campaign.id);
  assert.equal(first.length, 1); assert.equal(first[0].instanceId, 'A'); assert.equal(first[0].state, 'uncertain');
  now += 59999;
  assert.equal(await dispatch(1), 'sent');
  assert.equal(await dispatch(0), 'not_reserved');
  assert.deepEqual(calls, [{ sender: 'A', phone: rows[0].phone }, { sender: 'B', phone: rows[1].phone }]);
  const duringPause = await store.listSends(campaign.id);
  assert.equal(duringPause.length, 2);
  assert.deepEqual(duringPause.find(row => row.phone === rows[0].phone), first[0]);
  assert.equal(duringPause.find(row => row.phone === rows[1].phone)?.instanceId, 'B');
  now += 1;
  assert.equal(await dispatch(2), 'sent');
  assert.deepEqual(calls, [
    { sender: 'A', phone: rows[0].phone }, { sender: 'B', phone: rows[1].phone },
    { sender: 'A', phone: rows[2].phone },
  ]);
  const final = await store.listSends(campaign.id);
  assert.equal(final.length, 3);
  assert.equal(final.filter(row => row.phone === rows[0].phone).length, 1);
  assert.equal(final.find(row => row.phone === rows[0].phone)?.state, 'uncertain');
});
