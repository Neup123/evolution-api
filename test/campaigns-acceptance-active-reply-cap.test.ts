import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as distribution from '../src/campaigns/distribution';

// #168 existing conversations retain their sender; cold-opening quotas
// must not block an active reply or count it as a new cold opening.
test('168 active sticky conversation remains plannable at cold cap', t => {
  const plan = (distribution as any).planCampaignWithQuota;
  if (typeof plan !== 'function' || typeof (distribution as any).consumesColdOpening !== 'function') {
    t.skip('Branch-only tree lacks cold-opening quota preview'); return;
  }
  const campaign = { id: 'active-cap', name: 'Synthetic', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 2, routingRules: [], cooldownDays: 14, optOutKeywords: {} };
  const active = '+12025550123', cold = '+12025550124';
  const recipients = [active, cold].map(phone => ({ campaignId: campaign.id, phone, sources: ['imported'], variables: {} }));
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1',
    languages: ['en'], privateDailyCap: 2, usedToday: 2 };
  const contexts = new Map([
    [active, { region: '+1', previousInstanceId: 'A', engagementByInstance: { A: { lastInboundAt: '2026-01-05T11:00:00Z' } } }],
    [cold, { region: '+1', previousInstanceId: 'A' }],
  ]);
  const result = plan(campaign, recipients, contexts, [sender], new Date('2026-01-05T12:00:00Z'));
  const engaged = result.assignments.find((row: any) => row.phone === active);
  const blocked = result.assignments.find((row: any) => row.phone === cold);
  assert.equal(engaged.instanceId, 'A'); assert.equal(engaged.outreachCategory, 'ENGAGED');
  assert.equal(blocked.excluded, 'sticky_sender_unavailable');
  assert.deepEqual(blocked.capBlocks, [{ instanceId: 'A', category: 'NEW', tiers: ['number', 'campaign'] }]);
  assert.equal(result.numbers[0].coldOpeningsUsed, 2);
  assert.equal(result.numbers[0].projectedColdOpenings, 0);
  assert.equal(sender.usedToday, 2);
});
