import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const hasBlockers = readFileSync('./src/campaigns/distribution.ts', 'utf8').includes('function senderBlockers(');
import * as distribution from '../src/campaigns/distribution';
import { test } from 'node:test';

import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { planCampaign, RecipientContext, selectAudience, SenderSnapshot } from '../src/campaigns/distribution';
import { CampaignDefinition, CampaignRecipient } from '../src/campaigns/model';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// Issue #168, acceptance criteria 1–4. No network or real transport.
// Run: npx tsx --test test/campaigns-acceptance.test.ts
const campaign: CampaignDefinition = {
  id: 'acceptance', name: 'Synthetic acceptance',
  audience: { sources: ['imported', 'contacts'], combine: 'OR' },
  templates: { en: { text: 'Synthetic message' } },
  variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all',
  defaultDailyCap: 10, routingRules: [], cooldownDays: 2, optOutKeywords: { en: ['STOP'] },
};
const a: SenderSnapshot = {
  id: 'A', connected: true, campaignsAllowed: true, region: '+30', languages: ['en'], usedToday: 0,
};
const b: SenderSnapshot = { ...a, id: 'B', region: '+1' };
const now = new Date('2026-01-05T12:00:00Z');
const person = (suffix: string, source: 'imported' | 'contacts'): CampaignRecipient => ({
  campaignId: campaign.id, phone: '+120255501' + suffix, sources: [source], variables: {}, timezone: 'UTC',
});
const target = person('23', 'imported');
const context: RecipientContext = { region: '+1' };

async function harness() {
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  // The stacked base introduced lifecycle storage after this branch was cut.
  // Start through the real storage transition when available.
  const lifecycle = store as MemoryCampaignStorage & {
    transitionLifecycle?: (id: string, expected: 'draft', command: 'start') => Promise<boolean>;
  };
  if (lifecycle.transitionLifecycle) {
    assert.equal(await lifecycle.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  }
  const calls: { sender: string; phone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, {
    send: async (sender, phone) => {
      calls.push({ sender, phone });
      return { messageId: 'synthetic-' + calls.length };
    },
  }, {
    startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false,
  }, () => now, () => 0);
  return { store, calls, dispatcher };
}

test('168.1 duplicate imported and contact rows produce exactly one transport send', async () => {
  const { store, calls, dispatcher } = await harness();
  const rows = [target, { ...target }, person('23', 'contacts')];
  const audience = selectAudience(campaign, rows);
  assert.deepEqual(audience.map(row => row.phone), [target.phone]);
  for (const row of audience) {
    assert.equal(await dispatcher.dispatch(campaign, row, context, [a, b]), 'sent');
  }
  assert.equal(await dispatcher.dispatch(campaign, target, context, [a]), 'not_reserved');
  assert.deepEqual(calls, [{ sender: 'B', phone: target.phone }]);
  assert.equal((await store.listSends(campaign.id)).length, 1);
});

test.todo('168.1 HTTP import of duplicate/normalized phones followed by start sends once: pending recipient import endpoint POST /campaigns/:id/recipients/import (proposed path; issue specifies operation, not URL) and start-to-dispatch worker wiring');

test('168.2 AND is exact intersection; OR is exact union, excluding another campaign', () => {
  const importedOnly = person('24', 'imported');
  const contactOnly = person('25', 'contacts');
  const rows = [target, person('23', 'contacts'), importedOnly, contactOnly,
    { ...person('26', 'imported'), campaignId: 'other' }];
  const phones = (combine: 'AND' | 'OR') => selectAudience({
    ...campaign, audience: { ...campaign.audience, combine },
  }, rows).map(row => row.phone).sort();
  assert.deepEqual(phones('AND'), [target.phone]);
  assert.deepEqual(phones('OR'), [target.phone, importedOnly.phone, contactOnly.phone].sort());
});

test('168.3 sticky sender beats better region and does not silently switch when unavailable', async () => {
  const { dispatcher, calls } = await harness();
  const sticky = { ...context, previousInstanceId: 'A' };
  assert.equal(await dispatcher.dispatch(campaign, target, sticky, [b, a]), 'sent');
  assert.equal(await dispatcher.dispatch(campaign, person('24', 'imported'), sticky,
    [{ ...a, connected: false }, b]), 'sticky_sender_unavailable');
  assert.deepEqual(calls, [{ sender: 'A', phone: target.phone }]);
});

test('168.4 mandatory plus-one never falls back; preferred falls back only if match ineligible', async () => {
  for (const enforcement of ['mandatory', 'prefer'] as const) {
    const definition: CampaignDefinition = {
      ...campaign, routingRules: [{ dimension: 'region', recipientValue: '+1', senderValue: '+1', enforcement }],
    };
    const { dispatcher, calls } = await harness();
    assert.equal(await dispatcher.dispatch(definition, target, context, [a, b]), 'sent');
    assert.deepEqual(calls, [{ sender: 'B', phone: target.phone }]);
    for (const unavailable of [{ ...b, connected: false }, { ...b, campaignsAllowed: false },
      { ...b, usedToday: campaign.defaultDailyCap }]) {
      const row = person(String(24 + calls.length), 'imported');
      const plan = planCampaign(definition, [row], new Map([[row.phone, context]]), [a, unavailable], now);
      assert.equal(plan.length, 1);
      const expected = enforcement === 'mandatory' ? 'no_eligible_sender' : 'sent';
      assert.equal(await dispatcher.dispatch(definition, row, context, [a, unavailable]), expected);
      if (enforcement === 'mandatory') assert.deepEqual(plan[0], { phone: row.phone, excluded: expected,
        ...('planCampaignWithQuota' in distribution ? { capBlocks:
          unavailable.connected && unavailable.campaignsAllowed && unavailable.usedToday >= campaign.defaultDailyCap
            ? [{ instanceId: 'B', category: 'NEW', tiers: ['campaign'] }] : [] } : {}), ...(hasBlockers ? { blockers: [ { tier: 'campaign', reason: 'mandatory_routing', instanceId: 'A', dimension: 'region' }, ...(!unavailable.connected ? [{ tier: 'availability', reason: 'disconnected', instanceId: 'B' }] : []), ...(!unavailable.campaignsAllowed ? [{ tier: 'number', reason: 'campaigns_forbidden', instanceId: 'B' }] : []), ...(unavailable.usedToday >= campaign.defaultDailyCap ? [{ tier: 'campaign', reason: 'cold_opening_cap', instanceId: 'B' }] : []) ] } : {}) });
      else {
        assert.ok('instanceId' in plan[0]);
        assert.equal(plan[0].instanceId, 'A');
        assert.equal(calls.at(-1)?.sender, 'A');
      }
    }
    assert.equal(calls.length, enforcement === 'mandatory' ? 1 : 4);
  }
});
