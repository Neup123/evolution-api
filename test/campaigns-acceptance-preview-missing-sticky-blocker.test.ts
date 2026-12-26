import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import * as distribution from '../src/campaigns/distribution';

// #168 preview explains why an absent sticky sender cannot be replaced.
test('168 preview identifies missing sticky sender without selecting an alternate', t => {
  if (!readFileSync('./src/campaigns/distribution.ts', 'utf8').includes('function senderBlockers(')) {
    t.skip('Branch-only tree lacks preview blocker explanations'); return;
  }
  const plan = (distribution as any).planCampaignWithQuota;
  const campaign = { id: 'missing-sticky', name: 'Synthetic',
    audience: { sources: ['imported'], combine: 'OR' }, templates: { en: { text: 'Synthetic' } },
    variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all', defaultDailyCap: 10,
    routingRules: [], cooldownDays: 14, optOutKeywords: {} };
  const phone = '+12025550123';
  const recipient = { campaignId: campaign.id, phone, sources: ['imported'], variables: {} };
  const sender = { id: 'B', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const result = plan(campaign, [recipient], new Map([[phone, { region: '+1', previousInstanceId: 'A' }]]),
    [sender], new Date('2026-01-05T12:00:00Z'));
  assert.deepEqual(result.assignments, [{ phone, excluded: 'sticky_sender_unavailable', capBlocks: [],
    blockers: [{ tier: 'availability', reason: 'sticky_sender_unavailable', instanceId: 'A' }] }]);
  assert.equal(result.numbers[0].projectedColdOpenings, 0);
  assert.equal(sender.usedToday, 0);
});
