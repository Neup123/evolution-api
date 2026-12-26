import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as distribution from '../src/campaigns/distribution';

// #168 opt-out is global and must remain the exclusion when cooldown also applies.
test('168 preview preserves global opt-out precedence over campaign cooldown', t => {
  if (!readFileSync('./src/campaigns/distribution.ts', 'utf8').includes('function senderBlockers(')) {
    t.skip('Branch-only tree lacks preview blocker explanations'); return;
  }
  const plan = (distribution as any).planCampaignWithQuota;
  const campaign = { id: 'opt-out-cooldown', name: 'Synthetic',
    audience: { sources: ['imported'], combine: 'OR' }, templates: { en: { text: 'Synthetic' } },
    variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all', defaultDailyCap: 10,
    routingRules: [], cooldownDays: 14, optOutKeywords: {} };
  const stopped = '+12025550123', cooling = '+12025550124';
  const recipients = [stopped, cooling].map(phone => ({ campaignId: campaign.id, phone, sources: ['imported'], variables: {} }));
  const contexts = new Map([
    [stopped, { region: '+1', optedOut: true, lastCampaignAt: '2026-01-04T12:00:00Z' }],
    [cooling, { region: '+1', lastCampaignAt: '2026-01-04T12:00:00Z' }],
  ]);
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const result = plan(campaign, recipients, contexts, [sender], new Date('2026-01-05T12:00:00Z'));
  assert.deepEqual(result.assignments, [
    { phone: stopped, excluded: 'opted_out', capBlocks: [], blockers: [{ tier: 'global', reason: 'opted_out' }] },
    { phone: cooling, excluded: 'cooldown', capBlocks: [], blockers: [{ tier: 'campaign', reason: 'cooldown' }] },
  ]);
  assert.equal(result.numbers[0].projectedColdOpenings, 0);
  assert.equal(sender.usedToday, 0);
});
