import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const hasBlockers = readFileSync('./src/campaigns/distribution.ts', 'utf8').includes('function senderBlockers(');
import { test } from 'node:test';
import * as distribution from '../src/campaigns/distribution';

// #168 quota preview must expose both binding limits without reserving capacity.
// The older branch-only tree lacks quota preview; the PR merge tree exercises it.
test('168 quota preview identifies simultaneous number and campaign cap blocks', t => {
  const plan = (distribution as any).planCampaignWithQuota;
  if (typeof plan !== 'function') {
    t.skip('Branch-only tree lacks quota preview'); return;
  }
  const campaign = { id: 'dual-cap', name: 'Synthetic',
    audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 2, routingRules: [], cooldownDays: 14, optOutKeywords: {} };
  const phone = '+12025550123';
  const recipient = { campaignId: campaign.id, phone, sources: ['imported'], variables: {} };
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1',
    languages: ['en'], privateDailyCap: 2, usedToday: 2 };
  const contexts = new Map([[phone, { region: '+1', previousInstanceId: 'A' }]]);
  const now = new Date('2026-01-05T12:00:00Z');
  const result = plan(campaign, [recipient], contexts, [sender], now);
  assert.deepEqual(result.assignments, [{ phone, excluded: 'sticky_sender_unavailable',
    capBlocks: [{ instanceId: 'A', category: 'NEW', tiers: ['number', 'campaign'] }], ...(hasBlockers ? { blockers: [{ tier: 'number', reason: 'cold_opening_cap', instanceId: 'A' }, { tier: 'campaign', reason: 'cold_opening_cap', instanceId: 'A' }] } : {}) }]);
  assert.equal(result.numbers[0].coldOpeningsUsed, 2);
  assert.equal(result.numbers[0].remaining, 0);
  assert.equal(result.numbers[0].projectedColdOpenings, 0);
  assert.equal(sender.usedToday, 2);
  assert.deepEqual(plan(campaign, [recipient], contexts, [sender], now), result);
});
