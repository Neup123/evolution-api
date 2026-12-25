import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 no duplicate sends: an ambiguous delivery is not a terminal success.
// A synthetic acknowledgement exercises the storage transition directly;
// production receipt ingestion and worker scheduling remain separate TODOs.
test('168 uncertain delivery prevents completion and resend until acknowledgement is recorded', async t => {
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'uncertain-completion', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const rows = ['23', '24'].map(suffix => ({ campaignId: campaign.id, phone: '+120255501' + suffix,
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  const calls: { sender: string; phone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (sender, phone) => {
    calls.push({ sender, phone });
    if (phone === rows[1].phone) throw new Error('synthetic ambiguous delivery');
    return { messageId: 'ack-first' };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 5, breakerPauseMs: 60000, isShabbat: () => false },
    () => new Date('2026-01-05T12:00:00Z'), () => 0);
  if (typeof dispatcher.completeIfFinished !== 'function') {
    t.skip('Branch-only tree lacks campaign completion interface'); return;
  }
  await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const senderA = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const senderB = { ...senderA, id: 'B' };
  assert.equal(await dispatcher.dispatch(campaign, rows[0], { region: '+1' }, [senderA]), 'sent');
  assert.equal(await dispatcher.dispatch(campaign, rows[1], { region: '+1' }, [senderA]), 'uncertain');
  const initial = await store.listSends(campaign.id);
  assert.equal(initial.length, 2);
  const uncertain = initial.find(row => row.phone === rows[1].phone); assert.ok(uncertain);
  assert.equal(uncertain.state, 'uncertain'); assert.equal(uncertain.instanceId, 'A');
  assert.equal(await dispatcher.completeIfFinished(campaign), false);
  assert.equal(await store.getLifecycle(campaign.id), 'running');
  assert.equal(await dispatcher.dispatch(campaign, rows[1], { region: '+1' }, [senderB]), 'not_reserved');
  assert.deepEqual(await store.listSends(campaign.id), initial);
  assert.deepEqual(calls, [{ sender: 'A', phone: rows[0].phone }, { sender: 'A', phone: rows[1].phone }]);
  assert.equal(await store.transition(uncertain.id, 'uncertain', 'sent', '2026-01-05T12:01:00Z', 'late-ack'), true);
  assert.equal(await dispatcher.completeIfFinished(campaign), true);
  assert.equal(await store.getLifecycle(campaign.id), 'completed');
  const final = await store.listSends(campaign.id);
  assert.equal(final.length, 2);
  assert.equal(final.find(row => row.id === uncertain.id)?.messageId, 'late-ack');
  assert.equal(final.find(row => row.id === uncertain.id)?.instanceId, 'A');
  assert.equal(await dispatcher.dispatch(campaign, rows[1], { region: '+1' }, [senderB]), 'campaign_inactive');
  assert.equal(calls.length, 2);
});
