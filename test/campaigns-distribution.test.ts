import assert from 'node:assert/strict';
import { test } from 'node:test';

import { assignRecipient, planCampaign, selectAudience, SenderSnapshot } from '../src/campaigns/distribution';
import { CampaignDefinition, CampaignRecipient } from '../src/campaigns/model';

const campaign: CampaignDefinition = {
  id: 'c', name: 'Test', audience: { sources: ['imported', 'contacts'], combine: 'OR' },
  templates: { en: { text: 'Hello {{name}}' }, el: { text: 'Hi', buttons: [{ id: 'yes', label: 'Yes' }] } },
  variableDefaults: { name: 'friend' }, fallbackLanguage: 'en', participatingInstances: 'all',
  defaultDailyCap: 1, routingRules: [], cooldownDays: 2, optOutKeywords: { en: ['STOP'] },
};
const recipient: CampaignRecipient = { campaignId: 'c', phone: '+12025550123', sources: ['imported'], variables: {} };
const a: SenderSnapshot = { id: 'a', connected: true, campaignsAllowed: true, region: '+30', languages: ['el'], usedToday: 0 };
const b: SenderSnapshot = { ...a, id: 'b', region: '+1', languages: ['en'] };
const now = new Date('2026-01-03T00:00:00Z');
const route = (definition = campaign, context = { region: '+1' }, senders = [a, b], person = recipient) =>
  assignRecipient(definition, person, context, senders, now);

test('AND/OR deduplicate imported and contact rows', () => {
  const rows: CampaignRecipient[] = [recipient, recipient, { ...recipient, sources: ['contacts'] },
    { ...recipient, phone: '+12025550124' }];
  assert.equal(selectAudience(campaign, rows).length, 2);
  assert.equal(selectAudience({ ...campaign, audience: { ...campaign.audience, combine: 'AND' } }, rows).length, 1);
});

test('stickiness wins over region preference and never falls back when unavailable', () => {
  const context = { region: '+1', previousInstanceId: 'a' };
  assert.deepEqual(route(campaign, context), { instanceId: 'a', language: 'en', template: { text: 'Hello friend' } });
  assert.deepEqual(route(campaign, context, [{ ...a, connected: false }, b]), { excluded: 'sticky_sender_unavailable' });
});

test('mandatory routing blocks fallback; prefer allows it', () => {
  const rule = { dimension: 'region' as const, recipientValue: '+1', senderValue: '+1', enforcement: 'mandatory' as const };
  assert.deepEqual(route({ ...campaign, routingRules: [rule] }, { region: '+1' }, [a]), { excluded: 'no_eligible_sender' });
  assert.equal('instanceId' in route({ ...campaign, routingRules: [{ ...rule, enforcement: 'prefer' }] }, { region: '+1' }, [a]), true);
  assert.equal('excluded' in route({ ...campaign, routingRules: [rule] }, { region: '+1', previousInstanceId: 'a' }), true);
});

test('campaign and private caps both constrain allowance and private veto wins', () => {
  assert.equal('instanceId' in route(campaign, { region: '+1' }, [{ ...b, privateDailyCap: 2, usedToday: 1 }]), false);
  assert.equal('excluded' in route({ ...campaign, defaultDailyCap: 10 }, { region: '+1' }, [{ ...b, privateDailyCap: 1, usedToday: 1 }]), true);
  assert.equal('excluded' in route(campaign, { region: '+1' }, [{ ...b, campaignsAllowed: false }]), true);
});

test('language fallback, default variables and author-selected buttons', () => {
  assert.deepEqual(route(campaign, { region: '+1' }, [b], { ...recipient, variables: { name: ' ' } }),
    { instanceId: 'b', language: 'en', template: { text: 'Hello friend' } });
  assert.deepEqual(route(campaign, { region: '+1', previousLanguage: 'el', countryLanguage: 'en' }),
    { instanceId: 'b', language: 'el', template: campaign.templates.el });
});

test('preview never mutates counters and includes additions on recomputation', () => {
  const rows = [recipient, { ...recipient, phone: '+12025550124' }];
  const first = planCampaign(campaign, rows, new Map(), [a], now);
  assert.equal(first.filter((r) => 'instanceId' in r).length, 1);
  assert.equal(a.usedToday, 0);
  const second = planCampaign(campaign, [...rows, { ...recipient, phone: '+12025550125' }], new Map(), [a, { ...b, privateDailyCap: 2 }], now);
  assert.equal(second.filter((r) => 'instanceId' in r).length, 2);
  const third = planCampaign({ ...campaign, defaultDailyCap: 2 }, [...rows, { ...recipient, phone: '+12025550125' }], new Map(), [a, { ...b, privateDailyCap: 2 }], now);
  assert.equal(third.filter((r) => 'instanceId' in r).length, 3);
});

test('global opt-out and cooldown exclude recipients', () => {
  assert.deepEqual(route(campaign, { region: '+1', optedOut: true }), { excluded: 'opted_out' });
  assert.deepEqual(route(campaign, { region: '+1', lastCampaignAt: '2026-01-02T00:00:00Z' }), { excluded: 'cooldown' });
});
