import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 duplicate prevention: hold a synthetic transport call open while a
// second dispatch is attempted. This covers one dispatcher and repository,
// not multi-process coordination or automatic HTTP start scheduling.
test('168 overlapping dispatch cannot send the same recipient twice', { timeout: 10000 }, async () => {
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'overlapping-dispatch', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const rows = ['23', '24'].map(suffix => ({ campaignId: campaign.id, phone: '+120255501' + suffix,
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  let signalStarted!: () => void;
  let releaseFirst!: () => void;
  const started = new Promise<void>(resolve => { signalStarted = resolve; });
  const gate = new Promise<void>(resolve => { releaseFirst = resolve; });
  const calls: { sender: string; phone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (sender, phone) => {
    calls.push({ sender, phone });
    if (phone === rows[0].phone) { signalStarted(); await gate; }
    return { messageId: 'synthetic-' + calls.length };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
    () => new Date('2026-01-05T12:00:00Z'), () => 0);
  const a = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const b = { ...a, id: 'B' };
  const first = dispatcher.dispatch(campaign, rows[0], { region: '+1' }, [a]);
  await started;
  try {
    assert.equal(await dispatcher.dispatch(campaign, rows[0], { region: '+1' }, [b]), 'worker_busy');
    assert.deepEqual(calls, [{ sender: 'A', phone: rows[0].phone }]);
    const inFlight = await store.listSends(campaign.id);
    assert.equal(inFlight.length, 1); assert.equal(inFlight[0].state, 'dispatching');
    assert.equal(inFlight[0].instanceId, 'A');
  } finally { releaseFirst(); }
  assert.equal(await first, 'sent');
  assert.equal(await dispatcher.dispatch(campaign, rows[0], { region: '+1' }, [b]), 'not_reserved');
  assert.equal(await dispatcher.dispatch(campaign, rows[1], { region: '+1' }, [b]), 'sent');
  assert.deepEqual(calls, [{ sender: 'A', phone: rows[0].phone }, { sender: 'B', phone: rows[1].phone }]);
  const sends = await store.listSends(campaign.id);
  assert.equal(sends.length, 2);
  assert.equal(sends.filter(row => row.phone === rows[0].phone).length, 1);
  assert.equal(sends.find(row => row.phone === rows[0].phone)?.instanceId, 'A');
  assert.ok(sends.every(row => row.state === 'sent'));
});
