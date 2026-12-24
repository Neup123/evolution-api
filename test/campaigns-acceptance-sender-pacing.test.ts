import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 sending safety: paced sending with jitter is per sender. This tests
// the existing dispatcher with a synthetic clock, RNG and transport; queue
// integration and adoption of the shared outbound safety service remain TODO.
test('168 jittered pacing blocks only the selected sender until its exact next-send time', async () => {
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'sender-pacing', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const rows = ['23', '24', '25'].map(suffix => ({ campaignId: campaign.id,
    phone: '+120255501' + suffix, sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  let now = new Date('2026-01-05T12:00:00.000Z');
  const calls: { sender: string; phone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (sender, phone) => {
    calls.push({ sender, phone }); return { messageId: 'synthetic-' + calls.length };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 1000, jitterMs: 400,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false }, () => now, () => 0.5);
  const senderA = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const senderB = { ...senderA, id: 'B' };
  const send = (row: typeof rows[number], sender: string) => dispatcher.dispatch(campaign, row,
    { region: '+1', previousInstanceId: sender }, [senderA, senderB]);
  assert.equal(await send(rows[0], 'A'), 'sent');
  now = new Date('2026-01-05T12:00:01.199Z');
  assert.equal(await send(rows[1], 'A'), 'paced');
  assert.deepEqual((await store.listSends(campaign.id)).map(row => row.phone), [rows[0].phone]);
  assert.equal(await send(rows[2], 'B'), 'sent');
  now = new Date('2026-01-05T12:00:01.200Z');
  assert.equal(await send(rows[1], 'A'), 'sent');
  assert.deepEqual(calls, [
    { sender: 'A', phone: rows[0].phone }, { sender: 'B', phone: rows[2].phone },
    { sender: 'A', phone: rows[1].phone },
  ]);
  const sends = await store.listSends(campaign.id);
  assert.equal(sends.length, 3);
  assert.deepEqual(sends.map(row => row.phone).sort(), rows.map(row => row.phone).sort());
  assert.ok(sends.every(row => row.state === 'sent'));
});
