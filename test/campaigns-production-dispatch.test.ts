import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CampaignDefinition, CampaignRecipient, CampaignSendRecord } from '../src/campaigns/model';
import { CoreCampaignPlanningSource } from '../src/campaigns/planning-source';
import { CampaignQueueWindowError } from '../src/campaigns/pre-transport-error';
import { bindCampaignService, CampaignDispatchWorker, createCoreCampaignTransport } from '../src/campaigns/production-dispatch';
import { isCampaignSenderReady } from '../src/campaigns/sender-readiness';
import { isShabbatBlocked } from '../src/campaigns/shabbat-calendar';
import { MemoryCampaignStorage } from '../src/campaigns/storage';
import { captureCampaignReceipts, extractCampaignReceipts, reconcileCampaignReceipts } from '../src/campaigns/receipt-correlation';
import { EventManager } from '../src/api/integrations/event/event.manager';
import { resolveCampaignReceiptLid } from '../src/api/services/campaign-receipt-identity';

test('receipt adapter accepts only scoped outbound direct evidence and retries unresolved identities', async () => {
  const at = '2026-01-05T12:00:00Z';
  const base = { keyId: 'message-1', remoteJid: '12025550123@s.whatsapp.net', fromMe: true, instanceId: 'one' };
  assert.deepEqual(extractCampaignReceipts('one', 'MESSAGES_UPDATE', { ...base, status: 'READ' }, at), [
    { instanceId: 'one', jid: base.remoteJid, messageId: base.keyId, kind: 'read', occurredAt: '2026-01-05T12:00:00.000Z' },
  ]);
  for (const bad of [
    { ...base, fromMe: false, status: 'READ' }, { ...base, remoteJid: '12025550123@g.us', status: 'READ' },
    { ...base, instanceId: 'two', status: 'READ' }, { ...base, keyId: '', status: 'READ' },
    { ...base, status: 'SERVER_ACK' },
  ]) assert.deepEqual(extractCampaignReceipts('one', 'messages.update', bad, at), []);
  const seconds = Date.parse(at) / 1000;
  const direct = { key: { id: 'message-2', remoteJid: '55512345@lid', fromMe: true },
    receipt: { receiptTimestamp: seconds, readTimestamp: String(seconds + 10) } };
  const extracted = extractCampaignReceipts('one', 'MESSAGE_RECEIPT_UPDATE', [direct], at);
  assert.deepEqual(extracted.map(row => row.kind), ['delivered', 'read']);
  assert.equal(extracted[1].occurredAt, '2026-01-05T12:00:10.000Z');
  const stored: any[] = [];
  const applied: any[] = [];
  const senderStored: any[] = [];
  const senderApplied: any[] = [];
  const senderEvaluations: string[] = [];
  const store = {
    senderProtection: async (id: string) => { senderEvaluations.push(id); return 'allowed' as const; },
    recordSenderReceipt: async (value: any) => { senderStored.push(value); },
    listPendingSenderReceipts: async () => senderStored.map((value, index) => ({ ...value, id: String(index) })),
    applySenderReceipt: async (id: string, phone?: string) => { senderApplied.push([id, phone]); return Boolean(phone); },
    recordCampaignReceipt: async (value: any) => { stored.push(value); },
    listPendingCampaignReceipts: async () => stored.map((value, index) => ({ ...value, id: String(index) })),
    applyCampaignReceipt: async (id: string, phone?: string) => { applied.push([id, phone]); return Boolean(phone); },
  };
  await captureCampaignReceipts(store, 'one', 'message-receipt.update', [direct], at);
  assert.equal(stored.length, 2);
  assert.deepEqual(senderStored, stored);
  await reconcileCampaignReceipts(store, async () => undefined);
  assert.deepEqual(applied, [['0', undefined], ['1', undefined]]);
  await reconcileCampaignReceipts(store, async (instanceId, jid, messageId) => {
    assert.deepEqual([instanceId, jid, messageId], ['one', '55512345@lid', 'message-2']);
    return '+12025550123';
  });
  assert.deepEqual(applied.slice(-2), [['0', '+12025550123'], ['1', '+12025550123']]);
  assert.deepEqual(senderApplied, applied);
  assert.deepEqual(senderEvaluations, ['one', 'one']);
});

test('existing event manager supplies the instance name to receipt capture', async () => {
  const recorded: any[] = [];
  const store = { recordCampaignReceipt: async (value: any) => recorded.push(value) } as any;
  const manager = Object.create(EventManager.prototype);
  manager.campaignInbound = async (event: string, data: unknown, at: string, name: string) => {
    assert.equal(name, 'synthetic-instance');
    await captureCampaignReceipts(store, 'resolved-instance-id', event, data, at);
  };
  manager.archiveService = { capture: async () => undefined };
  for (const name of ['websocketController', 'rabbitmqController', 'natsController', 'sqsController',
    'webhookController', 'pusherController', 'kafkaController']) manager[name] = { emit: async () => undefined };
  await manager.emit({ instanceName: 'synthetic-instance', origin: 'synthetic', event: 'messages.update',
    data: { keyId: 'message', fromMe: true, remoteJid: '12025550123@s.whatsapp.net', status: 'READ' },
    serverUrl: 'https://example.invalid', dateTime: '2026-01-05T12:00:00Z', sender: 'synthetic' });
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].instanceId, 'resolved-instance-id');
  assert.equal(recorded[0].kind, 'read');
});

test('receipt LID resolution uses instance-scoped archive and rejects ambiguous cache aliases', async () => {
  let archiveRows: any[] = [{ key: { fromMe: true }, remoteJid: '55512345@lid', remoteJidAlt: '12025550123@s.whatsapp.net' }];
  let mappings: any[] = [];
  const prisma = {
    message: { findMany: async (query: any) => {
      assert.equal(query.where.instanceId, 'one');
      assert.equal(query.where.waMessageId, 'message-1');
      return archiveRows;
    } },
    isOnWhatsapp: { findMany: async (query: any) => {
      assert.deepEqual(query.where, { instanceId: 'one', lid: '55512345@lid', exists: true });
      return mappings;
    } },
  } as any;
  const resolve = () => resolveCampaignReceiptLid(prisma, 'one', '55512345@lid', 'message-1');
  assert.equal(await resolve(), '+12025550123');
  archiveRows = [{ ...archiveRows[0], key: { fromMe: false } }];
  mappings = [{ remoteJid: '12025550124@s.whatsapp.net', jidOptions: '55512345@lid,12025550124@s.whatsapp.net' }];
  assert.equal(await resolve(), '+12025550124');
  mappings.push({ remoteJid: '12025550125@s.whatsapp.net', jidOptions: '55512345@lid' });
  assert.equal(await resolve(), undefined);
  mappings = [];
  assert.equal(await resolve(), undefined);
});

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
  await store.saveCampaign({ ...campaign, hourlyCap: 3 });
  await store.upsertRecipient(recipient);
  await store.startIdempotent(campaign.id, 'start', ['original']);
  const calls: string[] = [];
  let ready = false;
  const liveSender = { connectionStatus: { state: 'open' }, isSendReady: () => ready };
  const source = new CoreCampaignPlanningSource(
    { instance: { findMany: async () => [{ id: 'original', name: 'one' }, { id: 'other', name: 'two' }] } } as any,
    () => isCampaignSenderReady(liveSender),
    async id => ({ campaignsAllowed: true, region: id === 'other' ? '+1' : '+2', languages: ['en'], usedToday: 0 }),
    async phone => { calls.push('context:' + phone); return { region: '+1', previousInstanceId: 'original' }; },
  );
  const transport = createCoreCampaignTransport(async id => bindCampaignService({
    ...liveSender,
    sendCampaignMessage: async (phone, template, sendId, campaignCap, hourlyCap) => {
      calls.push([id, phone, template.text, Boolean(sendId), campaignCap, hourlyCap].join(':'));
      return { messageId: 'synthetic-ack' };
    },
  }));
  const worker = new CampaignDispatchWorker(store, source, transport, {
    startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 1, breakerPauseMs: 1000, isShabbat: isShabbatBlocked,
  }, () => new Date('2026-01-05T12:00:00Z'));
  // A sender whose readiness is lost after planning is still known unsent
  // at this adapter boundary; missing/failed resolution stays uncertain.
  await assert.rejects(transport.send('original', recipient.phone, campaign.templates.en, 'synthetic-hold', 10, 3),
    error => error instanceof CampaignQueueWindowError && error.decision.kind === 'hold');
  assert.deepEqual(calls, []);
  const unavailable = createCoreCampaignTransport(async () => undefined);
  await assert.rejects(unavailable.send('original', recipient.phone, campaign.templates.en, 'synthetic-absent', 10, 3),
    error => error instanceof Error && !(error instanceof CampaignQueueWindowError));
  const failedLookup = createCoreCampaignTransport(async () => { throw new Error('lookup failed'); });
  await assert.rejects(failedLookup.send('original', recipient.phone, campaign.templates.en, 'synthetic-error', 10, 3),
    error => error instanceof Error && !(error instanceof CampaignQueueWindowError));
  // Early native open has not drained offline notifications. No recipient is
  // reserved, queued or sent while the actual sender readiness is false.
  await worker.tick();
  assert.deepEqual(await store.listSends(campaign.id), []);
  assert.ok(calls.every(call => call.startsWith('context:')));
  ready = true;
  calls.length = 0;
  await worker.tick();
  await worker.tick();
  assert.deepEqual(calls, ['context:' + recipient.phone, 'original:' + recipient.phone + ':Hello\nTo opt out, reply STOP.:true:10:3']);
  const [send] = await store.listSends(campaign.id);
  assert.equal(send.instanceId, 'original');
  assert.equal(send.state, 'sent');
});

test('preview then add number and duplicate recipient, start and send once', async () => {
  const express = (await import('express')).default;
  const { once } = await import('node:events');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const store = new MemoryCampaignStorage();
  const definition: CampaignDefinition = { ...campaign, audience: { sources: ['imported', 'contacts'], combine: 'AND' } };
  await store.saveCampaign(definition);
  const sender = { id: 'original', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0, warmup: { startedAt: '2026-01-05T00:00:00Z', dailyCaps: [50] } };
  const contact: CampaignRecipient = { ...recipient, sources: ['contacts'] };
  const contacts: CampaignRecipient[] = [];
  const senders: typeof sender[] = [];
  const source = { snapshot: async () => ({ recipients: contacts, contexts: new Map(), senders }),
    contextFor: async () => ({ region: '+1' }) };
  const app = express(); app.use(express.json());
  app.use('/campaigns', createCampaignRouter(store, source, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/campaigns/${campaign.id}`;
    const initial = await fetch(`${base}/preview`); assert.equal(initial.status, 200);
    assert.equal((await initial.json() as { assignments: unknown[] }).assignments.length, 0);
    assert.deepEqual(await store.listSends(campaign.id), []);
    senders.push(sender);
    contacts.push(contact);
    const row = { phone: recipient.phone, timezone: recipient.timezone, location: recipient.location };
    for (let i = 0; i < 2; i++) {
      const response = await fetch(`${base}/recipients/import`, { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipients: [row, row] }) });
      assert.equal(response.status, 200);
    }
    assert.equal((await store.listRecipients(campaign.id)).length, 1);
    const preview = await fetch(`${base}/preview`); assert.equal(preview.status, 200);
    const result = await preview.json() as { assignments: Array<{ phone: string; instanceId?: string }> };
    assert.equal(result.assignments.length, 1);
    assert.equal(result.assignments[0].phone, recipient.phone);
    assert.equal(result.assignments[0].instanceId, sender.id);
    const start = await fetch(`${base}/start`, { method: 'POST', headers: { 'Idempotency-Key': 'synthetic-start' } });
    assert.ok(start.ok);
    const attempts: string[] = [];
    const worker = new CampaignDispatchWorker(store, source, { send: async (_id, phone) => {
      attempts.push(phone); return { messageId: 'synthetic-ack' };
    } }, { startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0,
      failureThreshold: 1, breakerPauseMs: 1000, isShabbat: () => false }, () => new Date('2026-01-05T12:00:00Z'));
    await worker.tick(); await worker.tick();
    assert.deepEqual(attempts, [recipient.phone]);
    const sends = await store.listSends(campaign.id);
    assert.equal(sends.length, 1);
    assert.equal(sends[0].phone, recipient.phone);
    assert.equal(sends[0].state, 'sent');
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test('a later number requires an explicit enrollment and a ready template', async () => {
  const express = (await import('express')).default;
  const { once } = await import('node:events');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  await store.upsertRecipient(recipient);
  const ramp = { startedAt: '2026-01-05T00:00:00Z', dailyCaps: [17,25,35,50] };
  const first = { id: 'first', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0, warmup: ramp };
  const later = { id: 'later', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0, warmup: ramp };
  const senders = [first];
  const source = { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [...senders] }), contextFor: async () => ({ region: '+1' }) };
  const app = express(); app.use('/campaigns', createCampaignRouter(store, source, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/campaigns/${campaign.id}`;
    assert.equal((await fetch(base + '/start', { method: 'POST' })).status, 200);
    assert.deepEqual((await store.getCampaign(campaign.id))?.enrolledInstanceIds, ['first']);
    first.connected = false; senders.push(later);
    const attempts: string[] = [];
    const worker = new CampaignDispatchWorker(store, source, { send: async id => { attempts.push(id); return { messageId: 'ack' }; } },
      { startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0, failureThreshold: 1, breakerPauseMs: 1000, isShabbat: () => false }, () => new Date('2026-01-05T12:00:00Z'));
    await worker.tick(); assert.deepEqual(attempts, []);
    const preview = await (await fetch(base + '/preview')).json() as any;
    assert.ok(preview.assignments[0].blockers.some((b: any) => b.reason === 'sender_enrollment_required'));
    later.campaignsAllowed = false;
    assert.equal((await fetch(base + '/senders/later/enroll', { method: 'POST' })).status, 409);
    later.campaignsAllowed = true;
    later.warmup = undefined as any;
    assert.equal((await fetch(base + '/senders/later/enroll', { method: 'POST' })).status, 409);
    later.warmup = ramp;
    assert.equal((await fetch(base + '/senders/later/enroll', { method: 'POST' })).status, 200);
    await worker.tick(); assert.deepEqual(attempts, ['later']);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test('queued campaign delivery rechecks Shabbat, lifecycle and missing location', async () => {
  const { queuedCampaignWindowBlocked, queuedCampaignLimit } = await import('../src/campaigns/queue-window');
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  await store.upsertRecipient(recipient);
  await store.startIdempotent(campaign.id, 'start', ['original']);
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
  assert.deepEqual(await queuedCampaignLimit(store, 'original', 'queue'), { kind: 'campaign', cap: 10 });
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
  const warmup = { startedAt: '2026-01-05T00:00:00Z', dailyCaps: [1, 2, 4] };
  assert.equal(validate({ name: 'Synthetic', settings: { campaigns: { ...settings.campaigns, warmup } } }), true);
  assert.equal(validate({ name: 'Synthetic', settings: { campaigns: { ...settings.campaigns, warmup: { ...warmup, dailyCaps: [] } } } }), false);
  const { SettingsTemplateService } = await import('../src/api/services/settings-template.service');
  const templates = new SettingsTemplateService({ settingsTemplate: { create: async ({ data }: any) => data } } as any);
  await assert.rejects(templates.create('Synthetic', { campaigns: { ...settings.campaigns, warmup: { ...warmup, dailyCaps: [2, 1] } } }), (error: any) => error.status === 400 && error.message?.[0]?.includes('nondecreasing'));
  await assert.rejects(templates.create('Synthetic', { campaigns: settings.campaigns }), (error: any) => error.status === 400);
  await templates.create('Ready', { campaigns: { ...settings.campaigns, warmup }, automationSafety: { enabled: true, outreach: { enabled: true } } });
  let bound = false;
  const binder = new SettingsTemplateService({
    settingsTemplate: { findUnique: async () => ({ settings }) },
    instance: { findUnique: async () => ({ id: 'number' }) },
    settingsTemplateBinding: { upsert: async () => { bound = true; } },
  } as any);
  await assert.rejects(binder.assignByName('number', 'unready', 'instance'), (error: any) => error.status === 400);
  assert.equal(bound, false);
  assert.equal(validate({ name: 'Synthetic', settings: { campaigns: { ...settings.campaigns, dailyCap: -1 } } }), false);
});

test('inbound trigger schedules once, waits five minutes, rechecks safety, and dispatches on receiving number', async () => {
  const { captureInboundTriggers } = await import('../src/campaigns/inbound-trigger');
  const start = Date.parse('2026-01-05T12:00:00Z');
  let now = start;
  const triggers: any[] = [];
  const store = new MemoryCampaignStorage() as MemoryCampaignStorage & any;
  store.scheduleInboundTrigger = async (event: any) => {
    if (!triggers.some(row => row.phone === event.phone)) triggers.push({ ...event, campaignId: campaign.id,
      dueAt: new Date(Date.parse(event.receivedAt) + 300000).toISOString() });
  };
  store.pendingInboundTriggers = async () => triggers.filter(row => !row.done);
  store.finishInboundTrigger = async (_id: string, phone: string) => { triggers.find(row => row.phone === phone).done = true; };
  const configured = { ...campaign, cooldownDays: 1, inboundTrigger: { delayMinutes: 5, existing: true, newRecipients: false,
    templates: { en: { text: 'Thank you for contacting us' } } } };
  await store.saveCampaign(configured);
  await store.saveCampaign({ ...campaign, id: 'earlier' });
  await store.upsertRecipient({ ...recipient, campaignId: 'earlier' });
  await store.reserve({ id: 'earlier-send', campaignId: 'earlier', phone: recipient.phone, instanceId: 'original',
    language: 'en', state: 'reserved', createdAt: new Date(start).toISOString(), updatedAt: new Date(start).toISOString() });
  await store.transition('earlier-send', 'reserved', 'dispatching', new Date(start).toISOString());
  await store.transition('earlier-send', 'dispatching', 'sent', new Date(start).toISOString(), 'earlier-message');
  await store.upsertRecipient(recipient);
  await store.startIdempotent(campaign.id, 'start', ['original']);
  const msg = { key: { id: 'm1', fromMe: false, remoteJid: recipient.phone.slice(1) + '@s.whatsapp.net' },
    messageTimestamp: start / 1000, message: { conversation: 'Hello' } };
  await captureInboundTriggers(store, 'original', 'messages.upsert', msg, new Date(now));
  await captureInboundTriggers(store, 'original', 'messages.upsert', msg, new Date(now));
  await captureInboundTriggers(store, 'original', 'messages.upsert', { ...msg, key: { ...msg.key, fromMe: true } }, new Date(now));
  await captureInboundTriggers(store, 'original', 'messages.upsert', { ...msg, messageTimestamp: start / 1000 - 120 }, new Date(now));
  await captureInboundTriggers(store, 'original', 'messages.upsert', { ...msg, key: { ...msg.key, remoteJid: 'group@g.us', remoteJidAlt: msg.key.remoteJid } }, new Date(now));
  await captureInboundTriggers(store, 'original', 'messages.upsert', { ...msg, message: { protocolMessage: {} } }, new Date(now));
  assert.equal(triggers.length, 1);
  let eligible = false;
  let count = 0;
  const sender = { id: 'original', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 10, privateDailyCap: 10 };
  const source = { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [sender] }),
    contextFor: async () => ({ region: '+1', optedOut: !eligible,
      engagementByInstance: { original: { lastInboundAt: new Date(start).toISOString() } } }) };
  const worker = new CampaignDispatchWorker(store, source, { send: async (id, _phone, template) => {
    assert.equal(id, 'original'); assert.equal(template.text, 'Thank you for contacting us\nTo opt out, reply STOP.'); count++; return { messageId: 'ack' };
  } }, { startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 1, breakerPauseMs: 1000, isShabbat: () => false }, () => new Date(now));
  now += 299999; await worker.tick(); assert.equal(count, 0);
  now++;
  await store.transitionLifecycle(campaign.id, 'running', 'pause');
  eligible = true; await worker.tick(); assert.equal(count, 0);
  await store.transitionLifecycle(campaign.id, 'paused', 'resume');
  eligible = false; await worker.tick(); assert.equal(count, 0);
  eligible = true; await worker.tick(); assert.equal(count, 0); // prior campaign cooldown
  await store.saveCampaign({ ...configured, cooldownDays: 0 });
  await worker.tick(); await worker.tick(); assert.equal(count, 1);
  const [send] = await store.listSends(campaign.id);
  assert.equal(send.source, 'inbound-trigger');
  assert.equal(send.instanceId, 'original');
  assert.equal(send.state, 'sent');
});

test('none mode retires an already pending trigger without dispatching', async () => {
  const store = new MemoryCampaignStorage() as MemoryCampaignStorage & any;
  const configured = { ...campaign, inboundTrigger: { delayMinutes: 5, existing: true, newRecipients: false, messageMode: 'none' as const } };
  await store.saveCampaign(configured);
  await store.startIdempotent(campaign.id, 'none');
  let finished = false;
  store.pendingInboundTriggers = async () => finished ? [] : [{ campaignId: campaign.id, phone: recipient.phone,
    instanceId: 'original', messageId: 'm', receivedAt: '2026-01-05T12:00:00Z', dueAt: '2026-01-05T12:05:00Z' }];
  store.finishInboundTrigger = async () => { finished = true; };
  const source = { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }), contextFor: async () => ({}) };
  const worker = new CampaignDispatchWorker(store, source, { send: async () => { throw new Error('unexpected send'); } },
    { startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0, failureThreshold: 1, breakerPauseMs: 1000, isShabbat: () => false });
  await worker.tick();
  assert.equal(finished, true);
  assert.equal((await store.listSends(campaign.id)).length, 0);
});

test('new inbound person stays outside the audience until location is supplied and uses the original sender', async () => {
  const express = (await import('express')).default;
  const { once } = await import('node:events');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const now = new Date('2026-01-05T12:05:00Z');
  const trigger = { campaignId: campaign.id, phone: recipient.phone, instanceId: 'original', messageId: 'msg',
    receivedAt: '2026-01-05T12:00:00.000Z', dueAt: now.toISOString() };
  const store = new MemoryCampaignStorage() as MemoryCampaignStorage & any;
  let done = false;
  store.pendingInboundTriggers = async () => done ? [] : [trigger];
  store.finishInboundTrigger = async () => { done = true; };
  await store.saveCampaign({ ...campaign, inboundTrigger: { delayMinutes: 5, existing: false, newRecipients: true } });
  await store.startIdempotent(campaign.id, 'start', ['original']);
  const sender = { id: 'original', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0, warmup: { startedAt: '2026-01-05T00:00:00Z', dailyCaps: [50] } };
  const source = { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [sender] }),
    contextFor: async () => ({ region: '+1', engagementByInstance: { original: { lastInboundAt: trigger.receivedAt } } }) };
  let sends = 0;
  const worker = new CampaignDispatchWorker(store, source, { send: async (id) => {
    assert.equal(id, 'original'); sends++; return { messageId: 'ack' };
  } }, { startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 1, breakerPauseMs: 1000, isShabbat: (_at, _tz, r) => !r?.location }, () => now);
  await worker.tick(); assert.equal(sends, 0);
  const app = express(); app.use(express.json());
  app.use('/campaigns', createCampaignRouter(store, source, (req, res, next) => {
    if (req.get('apikey') !== 'synthetic') { res.sendStatus(401); return; } next();
  }));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}/campaigns/${campaign.id}/inbound-trigger/recipient`;
    const put = (body: unknown, key = 'synthetic') => fetch(url, { method: 'PUT',
      headers: { apikey: key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const pendingUrl = `http://127.0.0.1:${address.port}/campaigns/${campaign.id}/inbound-trigger/pending`;
    assert.equal((await fetch(pendingUrl)).status, 401);
    assert.equal((await (await fetch(pendingUrl, { headers: { apikey: 'synthetic' } })).json()).pending.length, 1);
    const info = { phone: recipient.phone, timezone: 'Asia/Jerusalem', location: { latitude: 31.8, longitude: 35.2 } };
    assert.equal((await put(info, 'wrong')).status, 401);
    assert.equal((await put({ ...info, timezone: 'invalid' })).status, 400);
    assert.equal((await put({ ...info, phone: '+12025550999' })).status, 404);
    assert.equal((await put(info)).status, 204);
    const [stored] = await store.listRecipients(campaign.id);
    assert.deepEqual(stored.sources, ['inbound-trigger']);
    await worker.tick(); await worker.tick(); assert.equal(sends, 1);
    const [sent] = await store.listSends(campaign.id);
    assert.equal(sent.source, 'inbound-trigger');
  } finally { server.close(); }
});


test('active campaign content reservation fence rejects a stale prepared tick', async () => {
  class RaceStorage extends MemoryCampaignStorage {
    beforeReserve?: (value: CampaignSendRecord, expected?: string | null) => Promise<void>;
    override async reserve(value: CampaignSendRecord, expected?: string | null) {
      const action = this.beforeReserve;
      this.beforeReserve = undefined;
      if (action) await action(value, expected);
      return super.reserve(value, expected);
    }
  }
  const store = new RaceStorage();
  const definition: CampaignDefinition = {
    ...campaign, id: 'revision-fence', hourlyCap: 3,
    templates: { en: { text: 'Original approved message', linkPreview: false } },
    optOutKeywords: { en: ['STOP'] },
  };
  const people = ['+12025550131', '+12025550132', '+12025550133'].map((phone) => ({
    ...recipient, campaignId: definition.id, phone,
  }));
  await store.saveCampaign(definition);
  for (const person of people) await store.upsertRecipient(person);
  await store.startIdempotent(definition.id, 'revision-start', ['original']);
  const source = new CoreCampaignPlanningSource(
    { instance: { findMany: async () => [{ id: 'original', name: 'one' }] } } as any,
    () => true,
    async () => ({ campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 }),
    async () => ({ region: '+1', previousInstanceId: 'original' }),
  );
  const at = '2026-01-05T12:00:00.000Z';
  const transport: { phone: string; text: string; cap: number; hourly?: number }[] = [];
  const worker = new CampaignDispatchWorker(store, source, {
    send: async (_, phone, message, sendId, cap, hourly) => {
      transport.push({ phone, text: message.text, cap, hourly });
      if (phone === people[0].phone) {
        assert.equal(await store.recordQueueAdmission(sendId, 'admitted-old-queue', at), true);
        return { queued: true, queueId: 'admitted-old-queue', correlated: true };
      }
      return { messageId: 'ack-' + phone };
    },
  }, {
    startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 1, breakerPauseMs: 1000, isShabbat: isShabbatBlocked,
  }, () => new Date(at));

  await worker.tick();
  assert.equal(transport.length, 1);
  assert.equal(transport[0].text, 'Original approved message\nTo opt out, reply STOP.');
  const [admitted] = await store.listSends(definition.id);
  assert.equal(admitted.state, 'uncertain');
  assert.equal(admitted.queueId, 'admitted-old-queue');
  assert.equal(admitted.contentRevision, undefined);
  let replacementRevision: string | undefined;
  store.beforeReserve = async (value, expected) => {
    assert.equal(value.phone, people[1].phone);
    assert.equal(expected, null);
    const changed = await store.updateContent(definition.id, {
      expectedRevision: null,
      templates: { en: 'Replacement future message' },
      optOutLines: { en: 'For removal reply STOP.' },
    });
    assert.ok(changed?.contentRevision);
    replacementRevision = changed.contentRevision;
  };
  // The old tick has already rendered and performed all preceding planning.
  // Edit commits immediately before reserve; nothing from that stale tick ships.
  await worker.tick();
  assert.equal(transport.length, 1);
  assert.deepEqual(await store.listSends(definition.id), [admitted]);
  assert.ok(replacementRevision);
  await worker.tick();
  await worker.tick();
  assert.deepEqual(transport, [
    { phone: people[0].phone, text: 'Original approved message\nTo opt out, reply STOP.', cap: 10, hourly: 3 },
    { phone: people[1].phone, text: 'Replacement future message\nFor removal reply STOP.', cap: 10, hourly: 3 },
    { phone: people[2].phone, text: 'Replacement future message\nFor removal reply STOP.', cap: 10, hourly: 3 },
  ]);
  const records = await store.listSends(definition.id);
  assert.deepEqual(records.find((value) => value.id === admitted.id), admitted);
  assert.equal(records.find((value) => value.phone === people[1].phone)?.contentRevision, replacementRevision);
  assert.equal(records.find((value) => value.phone === people[2].phone)?.contentRevision, replacementRevision);
  const { queuedCampaignLimit } = await import('../src/campaigns/queue-window');
  assert.deepEqual(await queuedCampaignLimit(store, 'original', 'admitted-old-queue', 10, 3),
    { kind: 'campaign', cap: 10, hourlyCap: 3 });
});
