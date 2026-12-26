import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 sending safety: recipient-local hours and Shabbat checks must fail
// closed. This exercises the dispatcher, not the production queue or calendar.
test('168 dispatch honors recipient-local window boundaries and fails closed on timezone or calendar errors', async () => {
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'window-fail-closed', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const rows = ['23', '24', '25', '26', '27', '28'].map(suffix => ({
    campaignId: campaign.id, phone: '+120255501' + suffix, sources: ['imported'] as const,
    variables: {}, timezone: 'Europe/Athens',
  }));
  await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  let now = new Date('2026-01-05T06:59:00Z'); // Athens 08:59, standard time.
  let calendarError = false;
  const calls: { instance: string; phone: string }[] = [];
  const calendarChecks: { at: string; timezone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (instance, phone) => {
    calls.push({ instance, phone }); return { messageId: 'synthetic-ack' };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: (at, timezone) => {
      calendarChecks.push({ at: at.toISOString(), timezone });
      if (calendarError) throw new Error('synthetic calendar failure');
      return false;
    } }, () => now, () => 0);
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const dispatch = (row: typeof rows[number]) => dispatcher.dispatch(campaign, row, { region: '+1' }, [sender]);
  assert.equal(await dispatch(rows[0]), 'outside_window');
  now = new Date('2026-01-05T15:00:00Z'); // Athens 17:00: exclusive end.
  assert.equal(await dispatch(rows[1]), 'outside_window');
  now = new Date('2026-01-05T07:00:00Z'); // Athens 09:00: inclusive start.
  assert.equal(await dispatch({ ...rows[2], timezone: '' }), 'outside_window');
  assert.equal(await dispatch({ ...rows[3], timezone: 'Invalid/Timezone' }), 'outside_window');
  calendarError = true;
  assert.equal(await dispatch(rows[4]), 'outside_window');
  assert.deepEqual(calls, []); assert.deepEqual(await store.listSends(campaign.id), []);
  calendarError = false;
  assert.equal(await dispatch(rows[5]), 'sent');
  assert.deepEqual(calls, [{ instance: 'A', phone: rows[5].phone }]);
  assert.deepEqual((await store.listSends(campaign.id)).map(row => [row.phone, row.state]), [[rows[5].phone, 'sent']]);
  assert.deepEqual(calendarChecks, [
    { at: '2026-01-05T07:00:00.000Z', timezone: 'Europe/Athens' },
    { at: '2026-01-05T07:00:00.000Z', timezone: 'Europe/Athens' },
  ]);
});
