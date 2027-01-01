import assert from 'node:assert/strict';
import { test } from 'node:test';

import { assignRecipient, effectiveColdCap, planCampaign, planCampaignWithQuota, selectAudience, SenderSnapshot } from '../src/campaigns/distribution';
import { CampaignDefinition, CampaignRecipient } from '../src/campaigns/model';
import { forecastCampaignDuration } from '../src/campaigns/duration';
import { readOutreachSnapshot } from '../src/campaigns/outreach-adapter';
import { applyNumberOutreachLimit, normalizeAutomationSafety } from '../src/api/services/outbound-safety.service';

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
  assert.deepEqual(route(campaign, context), { instanceId: 'a', language: 'en', template: { text: 'Hello friend\nTo opt out, reply STOP.', optOutLine: 'To opt out, reply STOP.' } });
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
    { instanceId: 'b', language: 'en', template: { text: 'Hello friend\nTo opt out, reply STOP.', optOutLine: 'To opt out, reply STOP.' } });
  assert.deepEqual(route(campaign, { region: '+1', previousLanguage: 'el', countryLanguage: 'en' }),
    { instanceId: 'b', language: 'el', template: { text: 'Hi\nΓια εξαίρεση, απαντήστε παύση.', optOutLine: 'Για εξαίρεση, απαντήστε παύση.', buttons: [{ id: 'yes', label: 'Yes' }] } });
});

test('quick replies use native validation before dispatch and after variables are rendered', async () => {
  const { validCampaignQuickReplies } = await import('../src/campaigns/interactive-template');
  const text = 'Synthetic message';
  assert.equal(validCampaignQuickReplies({ text }), true);
  assert.equal(validCampaignQuickReplies({ text, buttons: [] }), true);
  assert.equal(validCampaignQuickReplies({ text, buttons: [{ id: 'one', label: 'Yes' }] }), true);
  assert.equal(validCampaignQuickReplies({ text, buttons: [{ id: 'one', label: 'Yes' }, { id: 'one', label: 'No' }] }), false);
  assert.equal(validCampaignQuickReplies({ text, buttons: Array.from({ length: 11 }, (_, i) => ({ id: String(i), label: 'Yes' })) }), false);
  assert.equal(validCampaignQuickReplies({ text, buttons: [{ id: 'one', label: 'x'.repeat(257) }] }), false);
  const definition = { ...campaign, templates: { en: { text, buttons: [{ id: 'one', label: '{{name}}' }] } }, variableDefaults: {} };
  assert.deepEqual(route(definition, { region: '+1' }, [b]), { excluded: 'invalid_quick_replies' });
  const valid = route(definition, { region: '+1' }, [b], { ...recipient, variables: { name: 'Yes' } });
  assert.ok('instanceId' in valid);
});

test('rendering retains an explicit link-preview choice in plain-text templates', () => {
  for (const linkPreview of [true, false]) {
    const definition = { ...campaign, templates: { en: { text: 'See https://example.com', linkPreview } } };
    const result = route(definition, { region: '+1' }, [b]);
    assert.ok('template' in result);
    if ('template' in result) {
      assert.equal(result.template.linkPreview, linkPreview);
      assert.ok(result.template.text.includes('https://example.com'));
    }
  }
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

test('preview explains every exclusion tier using the same rules as sender selection', () => {
  const explain = (definition: CampaignDefinition, context: any, senders: SenderSnapshot[], processed = false) => {
    const plan = planCampaignWithQuota(definition, [recipient], new Map([[recipient.phone, context]]), senders, now,
      processed ? new Set([recipient.phone]) : new Set());
    return plan.assignments[0];
  };
  assert.deepEqual(explain(campaign, { region: '+1', optedOut: true }, [b]).blockers,
    [{ tier: 'global', reason: 'opted_out' }]);
  assert.deepEqual(explain(campaign, { region: '+1', lastCampaignAt: '2026-01-02T00:00:00Z' }, [b]).blockers,
    [{ tier: 'campaign', reason: 'cooldown' }]);
  assert.deepEqual(explain({ ...campaign, templates: {} }, { region: '+1' }, [b]).blockers,
    [{ tier: 'campaign', reason: 'missing_template' }]);
  assert.deepEqual(explain(campaign, { region: '+1' }, [b], true).blockers,
    [{ tier: 'campaign', reason: 'already_processed' }]);
  assert.deepEqual(explain(campaign, { region: '+1', previousInstanceId: 'missing' }, [b]).blockers,
    [{ tier: 'availability', reason: 'sticky_sender_unavailable', instanceId: 'missing' }]);
  assert.deepEqual(explain(campaign, { region: '+1' }, []).blockers,
    [{ tier: 'availability', reason: 'no_senders' }]);
  assert.deepEqual(explain(campaign, { region: '+1' }, [{ ...b, senderPaused: true }]).blockers,
    [{ tier: 'number', reason: 'sender_opt_out_paused', instanceId: 'b' }]);
  const blocked = { ...b, connected: false, campaignsAllowed: false, privateDailyCap: 1, usedToday: 1, region: '+30' };
  const definition: CampaignDefinition = { ...campaign, participatingInstances: ['other'], routingRules: [
    { dimension: 'region', recipientValue: '+1', senderValue: '+1', enforcement: 'mandatory' },
  ] };
  assert.deepEqual(explain(definition, { region: '+1', previousInstanceId: 'b' }, [blocked]).blockers, [
    { tier: 'availability', reason: 'disconnected', instanceId: 'b' },
    { tier: 'number', reason: 'campaigns_forbidden', instanceId: 'b' },
    { tier: 'campaign', reason: 'number_not_selected', instanceId: 'b' },
    { tier: 'number', reason: 'cold_opening_cap', instanceId: 'b' },
    { tier: 'campaign', reason: 'cold_opening_cap', instanceId: 'b' },
    { tier: 'campaign', reason: 'mandatory_routing', instanceId: 'b', dimension: 'region' },
  ]);
  assert.equal('instanceId' in route(definition, { region: '+1', previousInstanceId: 'b' }, [blocked]), false);
  const engaged = { region: '+1', previousInstanceId: 'b', engagementByInstance: { b: { lastInboundAt: '2026-01-02T00:00:00Z' } } };
  assert.equal('instanceId' in explain(campaign, engaged, [{ ...b, privateDailyCap: 1, usedToday: 1 }]), true);
});

test('cold-opening caps exempt engaged replies and recipients already counted in the rolling day', () => {
  const full = { ...b, privateDailyCap: 1, usedToday: 1, dormantAfterDays: 180 };
  const engaged = { region: '+1', previousInstanceId: 'b', engagementByInstance: {
    b: { lastInboundAt: '2026-01-02T00:00:00Z' },
  } };
  const dormant = { region: '+1', previousInstanceId: 'b', engagementByInstance: {
    b: { lastInboundAt: '2025-01-01T00:00:00Z' },
  } };
  assert.equal('instanceId' in route(campaign, engaged, [full]), true);
  assert.equal('excluded' in route(campaign, dormant, [full]), true);
  assert.equal('excluded' in route(campaign, { region: '+1', previousInstanceId: 'b' }, [full]), true);
  const alreadyCounted = { ...dormant, engagementByInstance: { b: {
    ...dormant.engagementByInstance.b, lastOutreachAt: '2026-01-02T12:00:00Z',
  } } };
  assert.equal('instanceId' in route(campaign, alreadyCounted, [full]), true);
  const alreadyQueued = { ...dormant, engagementByInstance: { b: { ...dormant.engagementByInstance.b, pendingCold: true } } };
  assert.equal('instanceId' in route(campaign, alreadyQueued, [full]), true);
  assert.equal('excluded' in route(campaign, engaged, [{ ...full, campaignsAllowed: false }]), true);
});

test('preview does not spend a cold slot on an engaged reply', () => {
  const active = { ...recipient, phone: '+12025550124' };
  const contexts = new Map([[active.phone, { region: '+1', engagementByInstance: {
    b: { lastInboundAt: '2026-01-02T00:00:00Z' },
  } }]]);
  const result = planCampaign(campaign, [active, recipient], contexts, [b], now);
  assert.equal(result.filter(row => 'instanceId' in row).length, 2);
  assert.equal(b.usedToday, 0);
});

test('quota preview explains hard and campaign caps and projects cold openings without writes', () => {
  const active = { ...recipient, phone: '+12025550124' };
  const cold = { ...recipient, phone: '+12025550125' };
  const blocked = { ...recipient, phone: '+12025550126' };
  const contexts = new Map([
    [active.phone, { region: '+1', previousInstanceId: 'b', engagementByInstance: { b: { lastInboundAt: '2026-01-02T00:00:00Z' } } }],
    [cold.phone, { region: '+1', previousInstanceId: 'b' }],
    [blocked.phone, { region: '+1', previousInstanceId: 'b' }],
  ]);
  const sender = { ...b, privateDailyCap: 2, usedToday: 1 };
  const definition = { ...campaign, defaultDailyCap: 3 };
  const result = planCampaignWithQuota(definition, [active, cold, blocked], contexts, [sender], now);
  assert.deepEqual(result.numbers, [{ instanceId: 'b', privateDailyCap: 2, campaignDailyCap: 3, campaignWarmupDailyCap: null, numberHourlyCap: null, campaignHourlyCap: null, effectiveHourlyCap: null, hourlyUsed: null,
    effectiveCap: 2, coldOpeningsUsed: 1, remaining: 1, projectedColdOpenings: 1, projectedRemaining: 0,
    plannedRecipients: 2, breakdown: [{ language: 'en', region: '+1', recipients: 2 }] }]);
  assert.equal('instanceId' in result.assignments[0], true);
  assert.equal(result.assignments[0].outreachCategory, 'ENGAGED');
  assert.equal('instanceId' in result.assignments[1], true);
  assert.equal(result.assignments[1].outreachCategory, 'NEW');
  assert.deepEqual(result.assignments[2].capBlocks, [{ instanceId: 'b', category: 'NEW', tiers: ['number'] }]);
  const campaignLimited = planCampaignWithQuota({ ...definition, defaultDailyCap: 1 }, [cold], contexts, [sender], now);
  assert.deepEqual(campaignLimited.assignments[0].capBlocks, [{ instanceId: 'b', category: 'NEW', tiers: ['campaign'] }]);
  assert.equal(sender.usedToday, 1);
  assert.deepEqual(planCampaignWithQuota(definition, [active, cold, blocked], contexts, [sender], now), result);
});

test('preview breakdown uses actual deduplicated assignments, region hints and resolved languages', () => {
  const first = { ...recipient, sources: ['imported', 'contacts'] as CampaignRecipient['sources'] };
  const second = { ...recipient, phone: '+12025550124', explicitLanguage: 'el' };
  const unknown = { ...recipient, phone: '+12025550125' };
  const excluded = { ...recipient, phone: '+12025550126' };
  const processed = { ...recipient, phone: '+12025550127' };
  const contexts = new Map([
    [first.phone, { region: '+1', previousInstanceId: 'b' }],
    [second.phone, { region: '+30', previousInstanceId: 'a' }],
    [unknown.phone, { region: '', previousInstanceId: 'b' }],
    [excluded.phone, { region: '+1', optedOut: true }],
    [processed.phone, { region: '+1', previousInstanceId: 'b' }],
  ]);
  const rows: CampaignRecipient[] = [first, { ...first, sources: ['contacts'] }, second, unknown, excluded, processed];
  const senders = [{ ...a, privateDailyCap: 5 }, { ...b, privateDailyCap: 5 }, { ...a, id: 'offline', connected: false }];
  const definition = { ...campaign, defaultDailyCap: 5 };
  const plan = planCampaignWithQuota(definition, rows, contexts, senders, now, new Set([processed.phone]));
  assert.equal(plan.assignments.length, 5);
  assert.equal(plan.assignments.find(row => row.phone === processed.phone)?.excluded, 'already_processed');
  assert.equal(plan.assignments.find(row => row.phone === excluded.phone)?.excluded, 'opted_out');
  assert.deepEqual(plan.numbers.map(({ instanceId, plannedRecipients, breakdown }) => ({ instanceId, plannedRecipients, breakdown })), [
    { instanceId: 'a', plannedRecipients: 1, breakdown: [{ language: 'el', region: '+30', recipients: 1 }] },
    { instanceId: 'b', plannedRecipients: 2, breakdown: [
      { language: 'en', region: null, recipients: 1 }, { language: 'en', region: '+1', recipients: 1 },
    ] },
    { instanceId: 'offline', plannedRecipients: 0, breakdown: [] },
  ]);
  assert.equal(plan.numbers.reduce((sum, number) => sum + number.plannedRecipients, 0),
    plan.assignments.filter(row => 'instanceId' in row).length);
  assert.ok(senders.every(sender => sender.usedToday === 0));
  const andPlan = planCampaignWithQuota({ ...definition, audience: { ...definition.audience, combine: 'AND' } }, rows, contexts, senders, now);
  assert.equal(andPlan.assignments.length, 1);
  assert.equal(andPlan.numbers.find(number => number.instanceId === 'b')?.plannedRecipients, 1);
});

const adapterNow = new Date('2026-01-03T12:00:00Z');
const queued = ['counted', 'cold', 'active', '123@g.us'].map(recipient => ({ recipient }));
const engagement = [
  { recipient: 'counted', lastOutreachAt: new Date('2026-01-03T01:00:00Z'), lastInboundAt: null },
  { recipient: 'active', lastOutreachAt: null, lastInboundAt: new Date('2026-01-03T10:00:00Z') },
].map(row => ({ ...row, recipient: row.recipient.includes('@') ? row.recipient : row.recipient + '@s.whatsapp.net' }));
const prisma = {
  outboundMessageQueue: { findMany: async () => queued.map(row => ({ recipient: row.recipient.includes('@') ? row.recipient : row.recipient + '@s.whatsapp.net' })) },
  recipientEngagement: { findMany: async () => engagement },
} as any;

test('outreach snapshot counts unique cold private and queued recipients, not active replies', async () => {
  const result = await readOutreachSnapshot(prisma, 'synthetic', {
    enabled: true, outreach: { enabled: true, newOrDormantRecipientsPerDay: 4, dormantAfterDays: 180 },
  }, 8, adapterNow);
  assert.deepEqual(result, { usedToday: 2, privateDailyCap: 4, dormantAfterDays: 180 });
  assert.deepEqual(await readOutreachSnapshot(prisma, 'synthetic', {
    enabled: true, outreach: { enabled: true, newOrDormantRecipientsPerDay: 4, dormantAfterDays: 180 },
  }, 2, adapterNow), { usedToday: 2, privateDailyCap: 2, dormantAfterDays: 180 });
  assert.deepEqual(await readOutreachSnapshot(prisma, 'synthetic', { enabled: false }, 4, adapterNow), { usedToday: 2, privateDailyCap: 4, dormantAfterDays: 180 });
  assert.equal(await readOutreachSnapshot(prisma, 'synthetic', { outreach: { enabled: false } }, 4, adapterNow), undefined);
});


test('scoped and campaign settings cannot disable or raise a number cold-opening limit', () => {
  const hard = { enabled: true, rateLimit: { instancePerDay: 5, minimumIntervalMs: 2000 },
    outreach: { enabled: true, newOrDormantRecipientsPerDay: 4, dormantAfterDays: 180 } };
  const disabled = normalizeAutomationSafety(applyNumberOutreachLimit({ enabled: false }, hard, 3));
  assert.equal(disabled.rateLimit.instancePerDay, 5);
  assert.equal(disabled.outreach.enabled, true);
  assert.equal(disabled.outreach.newOrDormantRecipientsPerDay, 3);
  const tighter = normalizeAutomationSafety(applyNumberOutreachLimit({ enabled: true,
    rateLimit: { instancePerDay: 100, minimumIntervalMs: 0 }, outreach: {
    enabled: true, newOrDormantRecipientsPerDay: 2, dormantAfterDays: 90,
  } }, hard, 3));
  assert.equal(tighter.outreach.newOrDormantRecipientsPerDay, 2);
  assert.equal(tighter.outreach.dormantAfterDays, 90);
  assert.equal(tighter.rateLimit.instancePerDay, 5);
  assert.equal(tighter.rateLimit.minimumIntervalMs, 2000);
  const campaign = normalizeAutomationSafety(applyNumberOutreachLimit({ enabled: true, outreach: {
    enabled: true, newOrDormantRecipientsPerDay: 20, dormantAfterDays: 365,
  } }, undefined, undefined, 1));
  assert.equal(campaign.outreach.newOrDormantRecipientsPerDay, 1);
  assert.equal(campaign.outreach.dormantAfterDays, 365);
  assert.throws(() => applyNumberOutreachLimit(undefined, hard, -1), /Invalid number outreach cap/);
});


test('capacity duration includes later rolling days without reservations or switching sticky senders', () => {
  const definition = { ...campaign, defaultDailyCap: 2 };
  const rows = Array.from({ length: 5 }, (_, i) => ({ ...recipient, phone: '+1202555000' + i }));
  const blocked = { ...recipient, phone: '+12025550199' };
  const contexts = new Map([[blocked.phone, { region: '+1', previousInstanceId: 'offline' }]]);
  const senders = [{ ...b, privateDailyCap: 2, usedToday: 1 }];
  const selected = [...rows, blocked];
  const plan = planCampaignWithQuota(definition, selected, contexts, senders, now);
  const before = structuredClone({ senders, selected });
  const duration = forecastCampaignDuration(definition, selected, contexts, senders, plan.assignments, now);
  assert.deepEqual(duration, { status: 'estimated', estimatedDays: 3, forecastedRecipients: 5, excludedRecipients: 1, unresolvedRecipients: 0, horizonDays: 366 });
  assert.deepEqual({ senders, selected }, before);
  assert.equal(plan.assignments.filter(row => 'instanceId' in row).length, 1);
  const active = { ...recipient, phone: '+12025550198' };
  const activeContexts = new Map([[active.phone, { region: '+1', engagementByInstance: { b: { lastInboundAt: '2026-01-02T00:00:00Z' } } }]]);
  const full = [{ ...b, privateDailyCap: 1, usedToday: 1 }];
  const activePlan = planCampaignWithQuota(campaign, [active], activeContexts, full, now);
  assert.equal(forecastCampaignDuration(campaign, [active], activeContexts, full, activePlan.assignments, now).estimatedDays, 1);
  const processed = planCampaignWithQuota(campaign, [active], activeContexts, full, now, new Set([active.phone]));
  assert.equal(forecastCampaignDuration(campaign, [active], activeContexts, full, processed.assignments, now).estimatedDays, 0);
  const blockedPlan = planCampaignWithQuota(campaign, [blocked], contexts, senders, now);
  const blockedDuration = forecastCampaignDuration(campaign, [blocked], contexts, senders, blockedPlan.assignments, now);
  assert.equal(blockedDuration.status, 'blocked');
  assert.equal(blockedDuration.estimatedDays, null);
  const longRows = Array.from({ length: 367 }, (_, i) => ({ ...recipient, phone: '+1202' + String(i).padStart(7, '0') }));
  const longPlan = planCampaignWithQuota(campaign, longRows, new Map(), [b], now);
  const bounded = forecastCampaignDuration(campaign, longRows, new Map(), [b], longPlan.assignments, now);
  assert.equal(bounded.status, 'limit');
  assert.equal(bounded.estimatedDays, null);
  assert.equal(bounded.forecastedRecipients + bounded.excludedRecipients + bounded.unresolvedRecipients, 367);
});

test('duration waits for campaign cooldown without mutating preview or reserving capacity', () => {
  const rows = [recipient];
  const contexts = new Map([[recipient.phone, { region: '+1', lastCampaignAt: now.toISOString() }]]);
  const definition = { ...campaign, cooldownDays: 3 };
  const plan = planCampaignWithQuota(definition, rows, contexts, [b], now);
  assert.equal(plan.assignments[0].excluded, 'cooldown');
  const before = structuredClone({ rows, senders: [b] });
  const forecast = forecastCampaignDuration(definition, rows, contexts, [b], plan.assignments, now);
  assert.equal(forecast.estimatedDays, 4);
  assert.equal(forecast.forecastedRecipients, 1);
  assert.deepEqual({ rows, senders: [b] }, before);
  const long = { ...definition, cooldownDays: 400 };
  const longPlan = planCampaignWithQuota(long, rows, contexts, [b], now);
  const bounded = forecastCampaignDuration(long, rows, contexts, [b], longPlan.assignments, now);
  assert.equal(bounded.status, 'limit');
  assert.equal(bounded.unresolvedRecipients, 1);
});

test('warm-up shares number caps, respects active replies and projects increasing daily capacity', async () => {
  const { warmupCap, numberCapWithWarmup, validateOutreachWarmup } = await import('../src/utils/outreach-warmup');
  const { OutboundSafetyService } = await import('../src/api/services/outbound-safety.service');
  const ramp = { startedAt: now.toISOString(), dailyCaps: [0, 1, 2] };
  assert.equal(validateOutreachWarmup(ramp), true);
  assert.equal(validateOutreachWarmup({ ...ramp, startedAt: '2026-02-30T00:00:00Z' }), false);
  assert.equal(validateOutreachWarmup({ ...ramp, dailyCaps: [2, 1] }), false);
  assert.equal(warmupCap(ramp, new Date(now.getTime() - 1)), 0);
  assert.equal(warmupCap(ramp, now), 0);
  assert.equal(warmupCap(ramp, new Date(now.getTime() + 86400000)), 1);
  assert.equal(warmupCap(ramp, new Date(now.getTime() + 3 * 86400000)), undefined);
  assert.equal(numberCapWithWarmup(1, ramp, new Date(now.getTime() + 2 * 86400000)), 1);
  assert.throws(() => warmupCap({ ...ramp, dailyCaps: [2, 1] }, now), /Invalid outreach warm-up/);
  const definition = { ...campaign, defaultDailyCap: 10 };
  const sender = { ...b, privateDailyCap: 5, warmup: ramp };
  const rows = Array.from({ length: 3 }, (_, i) => ({ ...recipient, phone: '+1202555000' + i }));
  const preview = planCampaignWithQuota(definition, rows, new Map(), [sender], now);
  assert.equal(preview.numbers[0].warmupDailyCap, 0);
  assert.equal(preview.numbers[0].effectiveCap, 0);
  assert.equal(preview.assignments.filter(row => 'instanceId' in row).length, 0);
  assert.deepEqual(preview.assignments[0].capBlocks[0].tiers, ['number']);
  assert.equal(forecastCampaignDuration(definition, rows, new Map(), [sender], preview.assignments, now).estimatedDays, 3);
  const active = { region: '+1', previousInstanceId: 'b', engagementByInstance: { b: { lastInboundAt: now.toISOString() } } };
  assert.equal('instanceId' in assignRecipient(definition, recipient, active, [sender], now), true);

  // Exercise the real shared admission path with a synthetic engagement repository.
  const binding: any = { Template: { settings: { campaigns: { allowed: true, dailyCap: 3,
    warmup: { startedAt: new Date(Date.now() - 1000).toISOString(), dailyCaps: [1, 2, 4] } },
    automationSafety: { enabled: true, typing: { enabled: false }, duplicate: { enabled: false },
      failurePause: { enabled: false }, rateLimit: { minimumIntervalMs: 0 },
      outreach: { enabled: true, newOrDormantRecipientsPerDay: 9 } } } } };
  const engagements = new Map<string, any>();
  const audits: any[] = [];
  const repository: any = {
    settingsTemplateBinding: { findUnique: async () => binding },
    outboundMessageAudit: {
      deleteMany: async () => ({ count: 0 }), count: async () => 0, findFirst: async () => null,
      findMany: async () => [], create: async ({ data }: any) => { const row = { ...data, id: String(audits.length + 1) }; audits.push(row); return row; },
      update: async () => ({}),
    },
    recipientEngagement: {
      findUnique: async ({ where }: any) => engagements.get(where.instanceId_recipient.recipient) ?? null,
      count: async () => [...engagements.values()].filter(row => row.lastOutreachAt).length,
      findFirst: async () => [...engagements.values()].find(row => row.lastOutreachAt) ?? null,
      upsert: async ({ where, create, update }: any) => {
        const key = where.instanceId_recipient.recipient;
        engagements.set(key, { ...(engagements.get(key) ?? create), ...update });
      },
    },
  };
  const service = new OutboundSafetyService(repository);
  binding.Template.settings.automationSafety.enabled = false;
  binding.Template.settings.automationSafety.suppression = { recipients: ['15550000009'] };
  assert.deepEqual(await service.begin('number', '15550000009@s.whatsapp.net', {}, { enabled: true }, 45), { allowed: false, code: 'recipient_suppressed', retryAfterSeconds: undefined });
  binding.Template.settings.automationSafety.enabled = true;
  binding.Template.settings.automationSafety.outreach.enabled = false;
  assert.deepEqual(await service.begin('number', '15550000009@s.whatsapp.net', {}, { enabled: true }, 45), { allowed: false, code: 'campaign_safety_disabled' });
  binding.Template.settings.automationSafety.outreach.enabled = true;
  assert.deepEqual(await service.begin('number', '15550000009@s.whatsapp.net', {}, { enabled: false }, 45), { allowed: false, code: 'recipient_suppressed', retryAfterSeconds: undefined });
  delete binding.Template.settings.automationSafety.suppression;
  assert.deepEqual(await service.begin('number', '15550000009@s.whatsapp.net', {}, { enabled: true, outreach: { enabled: false } }, 45), { allowed: false, code: 'campaign_safety_disabled' });
  const first = await service.begin('number', '15550000001@s.whatsapp.net', {});
  assert.equal(first.allowed, true);
  if (first.allowed) await service.sent('number', first.auditId);
  const second = await service.begin('number', '15550000002@s.whatsapp.net', {}, undefined, 2);
  assert.equal(second.allowed, false);
  if (!second.allowed) assert.equal(second.code, 'outreach_recipient_limit');
  engagements.set('15550000003@s.whatsapp.net', { lastInboundAt: new Date() });
  const reply = await service.begin('number', '15550000003@s.whatsapp.net', {}, undefined, 2);
  assert.equal(reply.allowed, true);
  if (reply.allowed) await service.sent('number', reply.auditId);
  binding.Template.settings.campaigns.warmup.startedAt = new Date(Date.now() - 86401000).toISOString();
  const retry = await service.begin('number', '15550000002@s.whatsapp.net', {}, undefined, 2);
  assert.equal(retry.allowed, true);
  if (retry.allowed) await service.sent('number', retry.auditId);
  binding.Template.settings.campaigns.warmup.dailyCaps = [3, 1];
  await assert.rejects(service.begin('number', '15550000004@s.whatsapp.net', {}), /Invalid outreach warm-up/);
});


test('derived recipient values omit digit-only names and retain normalized phone', async () => {
  const { resolveCampaignVariables } = await import('../src/campaigns/variable-fields');
  const definition = { ...campaign, templates: { en: { text: '{{recipient.firstName}} {{recipient.phone}}' } } };
  const named = resolveCampaignVariables(definition, recipient, { 'contact.pushName': 'David Cohen' });
  assert.equal(named.values['recipient.firstName'], 'David'); assert.equal(named.values['recipient.phone'], recipient.phone);
  for (const name of ['12345', '١٢٣٤']) {
    const result = resolveCampaignVariables(definition, recipient, { 'contact.pushName': name });
    assert.equal(result.values['recipient.firstName'], ''); assert.equal(result.sources['recipient.firstName'], 'missing');
  }
});

test('opt-out rate uses only distinct seen recipients through the verified cutoff', async () => {
  const { evaluateOptOutRate } = await import('../src/campaigns/opt-out-rate');
  const recipients = [
    { phone: '+10001', lastReceivedAt: '2026-12-29T10:00:00Z', seen: true, optedOut: true },
    { phone: '+10002', lastReceivedAt: '2026-12-29T10:01:00Z', seen: true, optedOut: false },
    { phone: '+10003', lastReceivedAt: '2026-12-29T10:02:00Z', seen: false, optedOut: false },
    { phone: '+10004', lastReceivedAt: '2026-12-29T10:04:00Z', seen: true, optedOut: false },
  ];
  const cutoff = '2026-12-29T10:02:00Z';
  assert.deepEqual(evaluateOptOutRate(cutoff, recipients, 50),
    { kind: 'evaluated', numerator: 1, denominator: 2, percentage: 50, pause: true });
  assert.equal(evaluateOptOutRate(cutoff, recipients, 51).kind, 'evaluated');
  const under = evaluateOptOutRate(cutoff, recipients, 51);
  assert.equal(under.kind === 'evaluated' && under.pause, false);
  assert.deepEqual(evaluateOptOutRate(undefined, recipients, 50), { kind: 'insufficient_evidence' });
  assert.deepEqual(evaluateOptOutRate(cutoff, [...recipients, recipients[0]], 50), { kind: 'insufficient_evidence' });
  assert.throws(() => evaluateOptOutRate(cutoff, recipients, 0), /Invalid opt-out percentage/);
});

test('campaign-only opt-out cutoff requires the latest opt-out sender receipt and excludes later or unseen recipients', async () => {
  const { reconstructCampaignOptOutRate } = await import('../src/campaigns/opt-out-rate');
  const row = (phone: string, sent: string, delivered: string, read?: string) => ({
    id: phone, campaignId: 'c', phone, instanceId: 'a', language: 'en', state: 'sent' as const,
    messageId: phone, sentAt: sent, deliveredAt: delivered, readAt: read, createdAt: sent, updatedAt: sent,
  });
  const start = '2026-12-29T10:00:00Z';
  const rows = [
    row('+10001', start, '2026-12-29T10:01:00Z'),
    row('+10002', start, '2026-12-29T10:00:30Z', '2026-12-29T10:02:00Z'),
    row('+10003', start, '2026-12-29T10:00:30Z'),
    row('+10004', start, '2026-12-29T10:03:00Z', '2026-12-29T10:03:30Z'),
  ];
  const optOuts = [{ instanceId: 'a', messageId: 'o1', phone: '+10001', optedOutAt: '2026-12-29T10:04:00Z' }];
  assert.deepEqual(reconstructCampaignOptOutRate('a', rows, optOuts, 50),
    { kind: 'evaluated', numerator: 1, denominator: 2, percentage: 50, pause: true });
  assert.deepEqual(reconstructCampaignOptOutRate('b', rows, optOuts, 50), { kind: 'insufficient_evidence' });
  assert.deepEqual(reconstructCampaignOptOutRate('a', rows.slice(1), optOuts, 50), { kind: 'insufficient_evidence' });
  // The latest opt-out belongs to the earlier recipient; use that person’s last receipt.
  const reversedEvents = [
    { instanceId: 'a', messageId: 'o2', phone: '+10004', optedOutAt: '2026-12-29T10:04:00Z' },
    { instanceId: 'a', messageId: 'o1', phone: '+10001', optedOutAt: '2026-12-29T10:05:00Z' },
  ];
  assert.deepEqual(reconstructCampaignOptOutRate('a', rows, reversedEvents, 60),
    { kind: 'evaluated', numerator: 1, denominator: 2, percentage: 50, pause: false });
  assert.deepEqual(reconstructCampaignOptOutRate('a', rows.slice(0, 3), reversedEvents, 60),
    { kind: 'insufficient_evidence' });
  assert.deepEqual(reconstructCampaignOptOutRate('a', rows, reversedEvents.map(entry => ({ ...entry, optedOutAt: '2026-12-29T10:05:00Z' })), 60),
    { kind: 'insufficient_evidence' });
});


test('number-wide opt-out calculation accepts only unambiguous canonical audit evidence', async () => {
  const { reconstructSenderOptOutRate } = await import('../src/campaigns/opt-out-rate');
  const at = '2026-12-29T10:00:00Z';
  const audit = (recipient: string, providerMessageId: string) => ({
    instanceId: 'sender-a', recipient, providerMessageId, status: 'SENT', sentAt: at,
    deliveredAt: '2026-12-29T10:01:00Z', readAt: '2026-12-29T10:02:00Z',
  });
  const audits = [audit('12025550101@s.whatsapp.net', 'one'), audit('12025550102@s.whatsapp.net', 'two')];
  const optOuts = [{ instanceId: 'sender-a', messageId: 'inbound', phone: '+12025550101',
    optedOutAt: '2026-12-29T10:03:00Z' }];
  assert.deepEqual(reconstructSenderOptOutRate('sender-a', audits, optOuts, 50),
    { kind: 'evaluated', numerator: 1, denominator: 2, percentage: 50, pause: true });
  assert.deepEqual(reconstructSenderOptOutRate('sender-b', audits, optOuts, 50), { kind: 'insufficient_evidence' });
  assert.deepEqual(reconstructSenderOptOutRate('sender-a', [...audits, audits[0]], optOuts, 50),
    { kind: 'insufficient_evidence' });
  assert.deepEqual(reconstructSenderOptOutRate('sender-a', [...audits, audit('123456@lid', 'three')], optOuts, 50),
    { kind: 'insufficient_evidence' });
  assert.deepEqual(reconstructSenderOptOutRate('sender-a', [...audits, { ...audits[0], providerMessageId: null }], optOuts, 50),
    { kind: 'insufficient_evidence' });
});

test('number readiness requires a bound ramp and enabled outreach tracking', async () => {
  const { campaignNumberReady } = await import('../src/utils/outreach-warmup');
  const settings = { campaigns: { allowed: true, warmup: { startedAt: '2026-01-05T00:00:00Z', dailyCaps: [17,25,35,50] } },
    automationSafety: { enabled: true, outreach: { enabled: true } } };
  assert.equal(campaignNumberReady(settings), true);
  assert.equal(campaignNumberReady({ ...settings, campaigns: { allowed: true } }), false);
  assert.equal(campaignNumberReady({ ...settings, automationSafety: { enabled: false } }), true);
  assert.equal(campaignNumberReady({ ...settings, automationSafety: { enabled: true, outreach: null } }), false);
});


test('campaign ramps tighten number limits and leave unconfigured limits intact', () => {
  const number = { ...b, privateDailyCap: 20, warmup: { startedAt: '2026-01-03T00:00:00Z', dailyCaps: [12, 16] } };
  const configured = { ...campaign, defaultDailyCap: 30, hourlyCap: 4, warmup: { startedAt: '2026-01-03T00:00:00Z', dailyCaps: [5, 15] } };
  assert.equal(effectiveColdCap(configured, number, now), 5);
  assert.equal(effectiveColdCap(configured, number, new Date(now.getTime() + 86400000)), 15);
  assert.equal(effectiveColdCap({ ...configured, warmup: undefined }, number, now), 12);
  const preview = planCampaignWithQuota(configured, [recipient], new Map(), [{ ...number, numberHourlyCap: 3, hourlyUsed: 2 }], now);
  assert.equal(preview.numbers[0].campaignWarmupDailyCap, 5);
  assert.equal(preview.numbers[0].effectiveHourlyCap, 3);
  assert.equal(preview.numbers[0].hourlyUsed, 2);
});

test('campaign text transport receives the explicit preview setting', async () => {
  const { fixtureClass } = await import('./helpers/production-method-fixture');
  const Sender = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts', 'BaileysStartupService', ['sendCampaignMessage'], { CampaignQueueWindowError: Error });
  const sender = new Sender();
  const sent: any[] = [];
  sender.textMessage = async (data: any) => { sent.push(data); return { key: { id: 'synthetic-id' } }; };
  for (const linkPreview of [true, false, undefined]) {
    await sender.sendCampaignMessage('+12025550123', { text: 'https://example.com\nSTOP', optOutLine: 'STOP', linkPreview }, 'synthetic', 1);
  }
  assert.deepEqual(sent.map(row => row.linkPreview), [true, false, true]);
  assert.ok(sent.every(row => row.text.includes('https://example.com')));
});

test('synthetic Baileys URL preview encodes a card and retains the URL text', async () => {
  const { generateWAMessageContent } = await import('baileys');
  const url = 'https://example.com/synthetic';
  const text = `Visit ${url}\nSTOP`;
  let lookups = 0;
  const options = { getUrlInfo: async () => { lookups++; return { 'matched-text': url, title: 'Synthetic title', description: 'Synthetic description' }; } } as any;
  const preview = await generateWAMessageContent({ text }, options);
  assert.equal(preview.extendedTextMessage?.text, text);
  assert.equal(preview.extendedTextMessage?.matchedText, url);
  assert.equal(preview.extendedTextMessage?.title, 'Synthetic title');
  assert.equal(lookups, 1);
  const disabled = await generateWAMessageContent({ text, linkPreview: false } as any, options);
  assert.equal(disabled.extendedTextMessage?.text, text);
  assert.equal(disabled.extendedTextMessage?.matchedText, undefined);
  assert.equal(lookups, 1);
});


test('campaign preview explicitly resolves metadata and respects disabled control', async () => {
  const { resolveCampaignLinkPreview } = await import('../src/campaigns/link-preview');
  const url = 'https://example.com/synthetic';
  const metadata = { 'matched-text': url, 'canonical-url': url, title: 'Synthetic' };
  let calls = 0;
  const lookup = async () => { calls++; return metadata as any; };
  assert.deepEqual(await resolveCampaignLinkPreview('Visit ' + url, true, lookup), metadata);
  assert.equal(await resolveCampaignLinkPreview('Visit ' + url, false, lookup), false);
  assert.equal(await resolveCampaignLinkPreview('No URL', true, lookup), false);
  assert.equal(await resolveCampaignLinkPreview('Visit ' + url, true, async () => { throw new Error('offline'); }), false);
  assert.equal(calls, 1);
});


test('campaign opt-out canonical footer removes only complete known copies', async () => {
  const { appendOptOutLine, canonicalQueuedOptOutText, defaultOptOutLines, optOutLine } =
    await import('../src/campaigns/opt-out-lines');
  const { applyCampaignContentEdit, campaignFooterAtRevision } = await import('../src/campaigns/content-edit');
  const { renderCampaignTemplate } = await import('../src/campaigns/distribution');
  const variants = {
    en: 'TO OPT OUT; REPLY STOP!',
    he: 'להסרה השיבו הסר!',
    el: 'ΓΙΑ ΕΞΑΙΡΕΣΗ ΑΠΑΝΤΗΣΤΕ ΠΑΥΣΗ!',
  };
  for (const language of ['en', 'he', 'el'] as const) {
    const standard = defaultOptOutLines[language].text;
    const wrapped = standard.replace(' ', '\n');
    const template: CampaignDefinition = {
      ...campaign,
      templates: { [language]: { text: 'Before. ' + variants[language] + ' After.\n' + wrapped + '\n' + standard } },
      fallbackLanguage: language,
      optOutKeywords: {},
    };
    const rendered = renderCampaignTemplate(template, recipient, language);
    assert.equal(rendered.text, 'Before. After.\n' + standard, language);
    assert.equal(rendered.optOutLine, standard, language);
    assert.equal(rendered.text.split(standard).length - 1, 1, language);
    assert.deepEqual(canonicalQueuedOptOutText('Before. ' + standard + '\n' + standard, standard), {
      text: 'Before.\n' + standard, line: standard,
    });
    assert.equal(appendOptOutLine('Before. ' + standard + ' ' + standard + '\nNext paragraph.', standard),
      'Before.\nNext paragraph.\n' + standard);
  }
  const ordinary = 'Please reply STOP if you cannot attend the meeting.';
  assert.equal(appendOptOutLine(ordinary, 'Reply STOP'), ordinary + '\nReply STOP');
  const quoted = 'Do not say To opt out, reply STOP.';
  assert.equal(appendOptOutLine(quoted, defaultOptOutLines.en.text), quoted + '\n' + defaultOptOutLines.en.text);
  assert.equal(appendOptOutLine('STOP is a bus sign.\nSTOP!', 'STOP'), 'STOP is a bus sign.\nSTOP');
  assert.equal(canonicalQueuedOptOutText('missing protected footer', 'Reply STOP'), undefined);
  assert.equal(canonicalQueuedOptOutText('message', ''), undefined);
  assert.equal(canonicalQueuedOptOutText('prefixTo opt out, reply STOP.', 'To opt out, reply STOP.'), undefined);
  assert.equal(canonicalQueuedOptOutText('Before. To opt out, reply STOP.', 'To opt out, reply STOP.'), undefined);
  for (const separator of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
    const multiline = 'Reply STOP' + separator + 'Another line.';
    assert.equal(canonicalQueuedOptOutText('Before.\n' + multiline, multiline), undefined);
    assert.deepEqual(canonicalQueuedOptOutText('Before.' + separator + 'Reply STOP.', 'Reply STOP.'),
      { text: 'Before.\nReply STOP.', line: 'Reply STOP.' });
  }
  assert.deepEqual(canonicalQueuedOptOutText('Reply STOP.', 'Reply STOP.'),
    { text: 'Reply STOP.', line: 'Reply STOP.' });

  // The generic renderer does NOT infer paraphrases. Moving the agreed
  // authored full sentence into the footer is an explicit content edit.
  const authored = 'Not relevant? Reply STOP and we will not message again.';
  const original: CampaignDefinition = {
    ...campaign,
    templates: { en: { text: 'Original body\n' + authored, linkPreview: false } },
    fallbackLanguage: 'en',
  };
  assert.equal(renderCampaignTemplate(original, recipient, 'en').text,
    'Original body\n' + authored + '\n' + defaultOptOutLines.en.text);
  const updated = applyCampaignContentEdit(original, {
    expectedRevision: null,
    templates: { en: 'Original body\n' + authored + '\n' + defaultOptOutLines.en.text },
    optOutLines: { en: authored },
  }, 'revision-test', '2026-01-05T12:00:00.000Z');
  assert.ok(updated);
  assert.equal(renderCampaignTemplate(updated, recipient, 'en').text, 'Original body\n' + authored);
  // A legacy queue without suffix metadata can recover the OLD admitted line,
  // never accidentally substitute the new authored line into an old payload.
  const historical = campaignFooterAtRevision(updated, null, 'en');
  assert.ok(historical);
  assert.equal(historical.line, defaultOptOutLines.en.text);
  assert.equal(historical.proven, false); // revision-zero packaged default still needs the old payload suffix
  const current = campaignFooterAtRevision(updated, 'revision-test', 'en');
  assert.ok(current);
  assert.equal(current.line, authored);
  assert.equal(current.proven, true); // immutable selected raw copy for the new admitted revision
  assert.equal(optOutLine(updated, 'en'), authored);
  assert.equal(campaignFooterAtRevision(updated, 'unproved-version', 'en'), undefined);
  const oldExplicitCopy = { ...original, optOutLines: { en: authored } };
  const replacedExplicit = applyCampaignContentEdit(oldExplicitCopy, {
    expectedRevision: null, templates: { en: 'Later body' },
    optOutLines: { en: 'Please reply STOP.' },
  }, 'other-revision', '2026-01-05T12:00:00.000Z');
  assert.ok(replacedExplicit);
  assert.deepEqual(campaignFooterAtRevision(replacedExplicit, null, 'en'), {
    line: authored, definition: { ...replacedExplicit, optOutLines: { en: authored } }, proven: true,
  });
  assert.equal(updated.templates.en.linkPreview, false);
});
