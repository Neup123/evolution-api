import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const hasBlockers = readFileSync('./src/campaigns/distribution.ts', 'utf8').includes('function senderBlockers(');
import * as distribution from '../src/campaigns/distribution';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { planCampaign } from '../src/campaigns/distribution';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 criteria 3 and 4: a sticky sender cannot bypass mandatory rules,
// and separate numbers cannot collectively satisfy one recipient's rules.
// This tests planning and direct dispatch, not worker scheduling.
test('168 mandatory region and language must both match one eligible sender, including sticky assignments', async () => {
  const campaign = { id: 'mandatory-intersection', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10,
    routingRules: [
      { dimension: 'region' as const, recipientValue: '+1', senderValue: '+1', enforcement: 'mandatory' as const },
      { dimension: 'language' as const, recipientValue: 'en', senderValue: 'en', enforcement: 'mandatory' as const },
    ], cooldownDays: 14, optOutKeywords: {} };
  const rows = ['23', '24', '25'].map(suffix => ({ campaignId: campaign.id, phone: '+120255501' + suffix,
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  const a = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['el'], usedToday: 0 };
  const b = { ...a, id: 'B', languages: ['en'] };
  const c = { ...b, id: 'C', region: '+30' };
  const now = new Date('2026-01-05T12:00:00Z');
  const store = new MemoryCampaignStorage(); await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const calls: { sender: string; phone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (sender, phone) => {
    calls.push({ sender, phone }); return { messageId: 'synthetic-ack' };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false }, () => now, () => 0);
  const sticky = { region: '+1', previousInstanceId: 'A' };
  const plain = { region: '+1' };
  assert.deepEqual(planCampaign(campaign, [rows[0]], new Map([[rows[0].phone, sticky]]), [a, b, c], now),
    [{ phone: rows[0].phone, excluded: 'sticky_sender_unavailable',
      ...('planCampaignWithQuota' in distribution ? { capBlocks: [] } : {}), ...(hasBlockers ? { blockers: [{ tier: 'campaign', reason: 'mandatory_routing', instanceId: 'A', dimension: 'language' }] } : {}) }]);
  assert.equal(await dispatcher.dispatch(campaign, rows[0], sticky, [a, b, c]), 'sticky_sender_unavailable');
  assert.deepEqual(planCampaign(campaign, [rows[1]], new Map([[rows[1].phone, plain]]), [a, c], now),
    [{ phone: rows[1].phone, excluded: 'no_eligible_sender',
      ...('planCampaignWithQuota' in distribution ? { capBlocks: [] } : {}), ...(hasBlockers ? { blockers: [{ tier: 'campaign', reason: 'mandatory_routing', instanceId: 'A', dimension: 'language' }, { tier: 'campaign', reason: 'mandatory_routing', instanceId: 'C', dimension: 'region' }] } : {}) }]);
  assert.equal(await dispatcher.dispatch(campaign, rows[1], plain, [a, c]), 'no_eligible_sender');
  assert.deepEqual(await store.listSends(campaign.id), []); assert.deepEqual(calls, []);
  const plan = planCampaign(campaign, [rows[2]], new Map([[rows[2].phone, plain]]), [a, b, c], now);
  assert.equal(plan.length, 1); assert.equal(plan[0].instanceId, 'B');
  assert.equal(await dispatcher.dispatch(campaign, rows[2], plain, [a, b, c]), 'sent');
  assert.deepEqual(calls, [{ sender: 'B', phone: rows[2].phone }]);
  const sends = await store.listSends(campaign.id);
  assert.equal(sends.length, 1); assert.equal(sends[0].phone, rows[2].phone);
  assert.equal(sends[0].instanceId, 'B'); assert.equal(sends[0].state, 'sent');
});
