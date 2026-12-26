import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const hasBlockers = readFileSync('./src/campaigns/distribution.ts', 'utf8').includes('function senderBlockers(');
import * as distribution from '../src/campaigns/distribution';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { planCampaign } from '../src/campaigns/distribution';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 a prior conversation stays on its original sender even when that
// sender has exhausted its private daily cap. Snapshots and transport are
// synthetic; automatic cap refresh and scheduling are not exercised here.
test('168 sticky sender at its private cap waits for capacity rather than switching', async () => {
  const campaign = { id: 'sticky-cap-refresh', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const row = { campaignId: campaign.id, phone: '+12025550123', sources: ['imported'] as const,
    variables: {}, timezone: 'UTC' };
  const original = { id: 'A', connected: true, campaignsAllowed: true, region: '+30', languages: ['en'],
    privateDailyCap: 2, usedToday: 2 };
  const alternate = { id: 'B', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'],
    privateDailyCap: 10, usedToday: 0 };
  const context = { region: '+1', previousInstanceId: 'A' };
  const store = new MemoryCampaignStorage(); await store.saveCampaign(campaign); await store.upsertRecipient(row);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const calls: { sender: string; phone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (sender, phone) => {
    calls.push({ sender, phone }); return { messageId: 'synthetic-ack' };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
  () => new Date('2026-01-05T12:00:00Z'), () => 0);
  const plan = (senders: typeof original[]) => planCampaign(campaign, [row], new Map([[row.phone, context]]),
    senders, new Date('2026-01-05T12:00:00Z'))[0];
  const capped = [original, alternate];
  assert.deepEqual(plan(capped), { phone: row.phone, excluded: 'sticky_sender_unavailable',
    ...('planCampaignWithQuota' in distribution
      ? { capBlocks: [{ instanceId: 'A', category: 'NEW', tiers: ['number'] }] } : {}), ...(hasBlockers ? { blockers: [{ tier: 'number', reason: 'cold_opening_cap', instanceId: 'A' }] } : {}) });
  assert.equal(await dispatcher.dispatch(campaign, row, context, capped), 'sticky_sender_unavailable');
  assert.deepEqual(calls, []); assert.deepEqual(await store.listSends(campaign.id), []);
  const refreshed = [{ ...original, usedToday: 0 }, alternate];
  const assignment = plan(refreshed);
  assert.ok('instanceId' in assignment); assert.equal(assignment.instanceId, 'A');
  assert.equal(await dispatcher.dispatch(campaign, row, context, refreshed), 'sent');
  assert.deepEqual(calls, [{ sender: 'A', phone: row.phone }]);
  const sends = await store.listSends(campaign.id);
  assert.equal(sends.length, 1); assert.equal(sends[0].phone, row.phone);
  assert.equal(sends[0].instanceId, 'A'); assert.equal(sends[0].state, 'sent');
  assert.equal(sends[0].messageId, 'synthetic-ack');
});
