import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 campaign lifecycle and per-campaign recipient identity: cancelling
// one campaign must not cancel another campaign containing the same person.
// This exercises direct dispatch with synthetic transport, not a worker.
test('168 cancelling one campaign does not block the same recipient in another campaign', async () => {
  const first = { id: 'lifecycle-isolation-first', name: 'First',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'First' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 0,
    optOutKeywords: {} };
  const second = { ...first, id: 'lifecycle-isolation-second', name: 'Second', templates: { en: { text: 'Second' } } };
  const phone = '+12025550123';
  const firstRow = { campaignId: first.id, phone, sources: ['imported'] as const, variables: {}, timezone: 'UTC' };
  const secondRow = { ...firstRow, campaignId: second.id };
  const store = new MemoryCampaignStorage();
  for (const [campaign, row] of [[first, firstRow], [second, secondRow]] as const) {
    await store.saveCampaign(campaign);
    await store.upsertRecipient(row);
    assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  }
  assert.equal(await store.transitionLifecycle(first.id, 'running', 'cancel'), true);
  assert.equal(await store.getLifecycle(first.id), 'cancelled');
  assert.equal(await store.getLifecycle(second.id), 'running');
  const calls: { sender: string; phone: string; text: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (sender, to, template) => {
    calls.push({ sender, phone: to, text: template.text });
    return { messageId: 'synthetic-ack' };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
  () => new Date('2026-01-05T12:00:00Z'), () => 0);
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  assert.equal(await dispatcher.dispatch(first, firstRow, { region: '+1' }, [sender]), 'campaign_inactive');
  assert.equal(await dispatcher.dispatch(second, secondRow, { region: '+1' }, [sender]), 'sent');
  assert.deepEqual(calls, [{ sender: 'A', phone, text: 'Second' }]);
  assert.deepEqual(await store.listSends(first.id), []);
  const sends = await store.listSends(second.id);
  assert.equal(sends.length, 1);
  assert.equal(sends[0].phone, phone);
  assert.equal(sends[0].instanceId, 'A');
  assert.equal(sends[0].state, 'sent');
  assert.equal(sends[0].messageId, 'synthetic-ack');
  assert.equal(await store.getLifecycle(first.id), 'cancelled');
});
