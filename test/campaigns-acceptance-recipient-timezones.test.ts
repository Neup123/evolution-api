import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 sending windows follow each recipient's local timezone. The fixed
// calendar stub isolates the window calculation; production calendar and
// automatic worker scheduling are not exercised here.
test('168 dispatch applies recipient-local windows across winter and summer offsets', async () => {
  const campaign = { id: 'recipient-timezones', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const rows = [
    { phone: '+12025550123', timezone: 'Europe/Athens' },
    { phone: '+12025550124', timezone: 'America/New_York' },
    { phone: '+12025550125', timezone: 'Europe/Athens' },
    { phone: '+12025550126', timezone: 'America/New_York' },
  ].map(row => ({ ...row, campaignId: campaign.id, sources: ['imported'] as const, variables: {} }));
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  let now = new Date('2026-01-05T13:30:00Z');
  const calls: string[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (_sender, phone) => {
    calls.push(phone); return { messageId: 'synthetic-' + calls.length };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false }, () => now, () => 0);
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const send = (index: number) => dispatcher.dispatch(campaign, rows[index], { region: '+1' }, [sender]);

  // At 13:30 UTC in January Athens is 15:30, New York is 08:30.
  assert.equal(await send(0), 'sent');
  assert.equal(await send(1), 'outside_window');
  assert.deepEqual(calls, [rows[0].phone]);
  assert.deepEqual((await store.listSends(campaign.id)).map(row => row.phone), [rows[0].phone]);
  now = new Date('2026-01-05T14:00:00Z'); // New York reaches 09:00.
  assert.equal(await send(1), 'sent');
  // At the same UTC time in July Athens is 16:30 and New York is 09:30.
  now = new Date('2026-07-06T13:30:00Z');
  assert.equal(await send(2), 'sent');
  assert.equal(await send(3), 'sent');
  assert.deepEqual(calls, rows.map(row => row.phone));
  const sends = await store.listSends(campaign.id);
  assert.equal(sends.length, rows.length);
  for (const row of rows) {
    const matching = sends.filter(send => send.phone === row.phone);
    assert.equal(matching.length, 1);
    assert.equal(matching[0].state, 'sent');
    assert.equal(matching[0].instanceId, 'A');
  }
});
