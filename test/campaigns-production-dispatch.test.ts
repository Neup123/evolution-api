import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CampaignDefinition, CampaignRecipient } from '../src/campaigns/model';
import { CoreCampaignPlanningSource } from '../src/campaigns/planning-source';
import { CampaignDispatchWorker, createCoreCampaignTransport } from '../src/campaigns/production-dispatch';
import { isShabbatBlocked } from '../src/campaigns/shabbat-calendar';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

const campaign: CampaignDefinition = {
  id: 'synthetic', name: 'Synthetic', audience: { sources: ['imported'], combine: 'OR' },
  templates: { en: { text: 'Hello' } }, variableDefaults: {}, fallbackLanguage: 'en',
  participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {},
};
const recipient: CampaignRecipient = {
  campaignId: campaign.id, phone: '+12025550123', sources: ['imported'], variables: {},
  timezone: 'Asia/Jerusalem', location: { latitude: 31.8, longitude: 35.2 },
};

test('start priority is durable across edits, idempotent replays and pause/resume', async () => {
  const store = new MemoryCampaignStorage();
  const first = { ...campaign, id: 'z-first' };
  const second = { ...campaign, id: 'a-second' };
  await store.saveCampaign(second);
  await store.saveCampaign(first);
  await store.startIdempotent(first.id, 'first');
  await store.startIdempotent(second.id, 'second');
  await store.transitionLifecycle(first.id, 'running', 'pause');
  await store.startIdempotent(first.id, 'first');
  await store.saveCampaign({ ...first, name: 'Updated' });
  await store.transitionLifecycle(first.id, 'paused', 'resume');
  assert.deepEqual((await store.listCampaigns()).map(row => row.id), [first.id, second.id]);
});

test('Shabbat calendar blocks missing inputs and conservative Jerusalem boundaries', () => {
  const blocked = (iso: string, person = recipient) => isShabbatBlocked(new Date(iso), person.timezone!, person);
  assert.equal(blocked('2026-01-09T14:30:00Z'), false);
  assert.equal(blocked('2026-01-09T14:40:00Z'), true);
  assert.equal(blocked('2026-01-10T15:40:00Z'), true);
  assert.equal(blocked('2026-01-10T16:10:00Z'), false);
  assert.equal(blocked('2026-01-05T12:00:00Z'), false);
  assert.equal(blocked('2026-01-05T12:00:00Z', { ...recipient, location: undefined }), true);
  assert.equal(blocked('2026-01-05T12:00:00Z', { ...recipient, timezone: 'invalid' }), true);
  assert.equal(blocked('2026-01-05T12:00:00Z', { ...recipient, timezone: 'America/Los_Angeles' }), true);
  assert.equal(blocked('2026-01-05T12:00:00Z', { ...recipient, location: { latitude: 65, longitude: 0 } }), true);
});

test('production worker looks up imported-recipient stickiness and binds campaign transport', async () => {
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  await store.upsertRecipient(recipient);
  await store.startIdempotent(campaign.id, 'start');
  const calls: string[] = [];
  const source = new CoreCampaignPlanningSource(
    { instance: { findMany: async () => [{ id: 'original', name: 'one' }, { id: 'other', name: 'two' }] } } as any,
    () => true,
    async id => ({ campaignsAllowed: true, region: id === 'other' ? '+1' : '+2', languages: ['en'], usedToday: 0 }),
    async phone => { calls.push('context:' + phone); return { region: '+1', previousInstanceId: 'original' }; },
  );
  const transport = createCoreCampaignTransport(async id => ({
    connected: true,
    sendCampaignMessage: async (phone, template, sendId, campaignCap) => {
      calls.push([id, phone, template.text, Boolean(sendId), campaignCap].join(':'));
      return { messageId: 'synthetic-ack' };
    },
  }));
  const worker = new CampaignDispatchWorker(store, source, transport, {
    startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 1, breakerPauseMs: 1000, isShabbat: isShabbatBlocked,
  }, () => new Date('2026-01-05T12:00:00Z'));
  await worker.tick();
  await worker.tick();
  assert.deepEqual(calls, ['context:' + recipient.phone, 'original:' + recipient.phone + ':Hello:true:10']);
  const [send] = await store.listSends(campaign.id);
  assert.equal(send.instanceId, 'original');
  assert.equal(send.state, 'sent');
});

test('queued campaign delivery rechecks Shabbat, lifecycle and missing location', async () => {
  const { queuedCampaignWindowBlocked, queuedCampaignLimit } = await import('../src/campaigns/queue-window');
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  await store.upsertRecipient(recipient);
  await store.startIdempotent(campaign.id, 'start');
  const at = '2026-01-05T12:00:00Z';
  assert.equal(await store.reserve({
    id: 'send', campaignId: campaign.id, phone: recipient.phone, instanceId: 'original',
    language: 'en', state: 'reserved', createdAt: at, updatedAt: at,
  }), true);
  assert.equal(await store.transition('send', 'reserved', 'dispatching', at), true);
  assert.equal(await store.recordQueueAdmission('send', 'queue', at), true);
  assert.deepEqual(await queuedCampaignLimit(store, 'original', 'other', 3), { kind: 'ordinary' });
  assert.deepEqual(await queuedCampaignLimit(store, 'original', 'queue', 3), { kind: 'campaign', cap: 3 });
  assert.deepEqual(await queuedCampaignLimit(store, 'original', 'queue', 20), { kind: 'campaign', cap: 10 });
  assert.deepEqual(await queuedCampaignLimit(store, 'original', 'queue', -1), { kind: 'hold' });
  assert.equal(await queuedCampaignWindowBlocked(store, 'original', 'other', new Date(at), true), false);
  assert.equal(await queuedCampaignWindowBlocked(store, 'original', 'queue', new Date(at), false), true);
  assert.equal(await queuedCampaignWindowBlocked(store, 'original', 'queue', new Date(at), true), false);
  assert.equal(await queuedCampaignWindowBlocked(store, 'original', 'queue', new Date('2026-01-09T14:40:00Z'), true), true);
  assert.equal(await store.transitionLifecycle(campaign.id, 'running', 'pause'), true);
  assert.equal(await queuedCampaignWindowBlocked(store, 'original', 'queue', new Date(at), true), true);
});


test('instance template schema accepts a campaign policy and rejects invalid caps', async () => {
  const { default: Ajv } = await import('ajv');
  const { settingsTemplateCreateSchema } = await import('../src/validate/settingsTemplate.schema');
  const validate = new Ajv({ strict: false }).compile(settingsTemplateCreateSchema);
  const settings = { campaigns: { allowed: true, region: '+1', languages: ['en'], dailyCap: 20 } };
  assert.equal(validate({ name: 'Synthetic', settings }), true);
  assert.equal(validate({ name: 'Synthetic', settings: { campaigns: { ...settings.campaigns, dailyCap: -1 } } }), false);
});
