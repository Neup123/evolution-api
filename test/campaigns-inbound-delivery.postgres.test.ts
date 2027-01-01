import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Module from 'node:module';
import { test } from 'node:test';

import { PrismaClient } from '@prisma/client';

import type { PrismaRepository } from '../src/api/repository/repository.service';
import { OutboundMessageQueueService } from '../src/api/services/outbound-message-queue.service';
import { OutboundSafetyService } from '../src/api/services/outbound-safety.service';
import { SettingsTemplateService } from '../src/api/services/settings-template.service';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { createCampaignInboundHandler } from '../src/campaigns/inbound-events';
import type { CampaignDefinition } from '../src/campaigns/model';
import { PostgresCampaignStorage } from '../src/campaigns/postgres-storage';
import { bindCampaignService, createCoreCampaignTransport, productionCampaignPolicy } from '../src/campaigns/production-dispatch';
import { queuedCampaignWindowDecision } from '../src/campaigns/queue-window';
import { captureCampaignReceipts } from '../src/campaigns/receipt-correlation';
import { NativeSendGate } from '../src/utils/native-send-gate';

test('inbound STOP pauses only its sender and holds a claimed campaign queue item before delivery', async (t) => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url, 'CAMPAIGNS_TEST_DATABASE_URL is required');
  assert.equal(process.env.DATABASE_CONNECTION_URI, url, 'Only the disposable CI database may be used');
  assert.equal(process.env.DATABASE_PROVIDER, 'postgresql');
  const db = new PrismaClient({ datasourceUrl: url });
  const reader = new PrismaClient({ datasourceUrl: url });
  const repository = db as unknown as PrismaRepository;
  const store = new PostgresCampaignStorage(db);
  const reopened = new PostgresCampaignStorage(reader);
  const originalLoad = (Module as any)._load;

  // As in the existing Baileys queue integration, do not start the server or MinIO.
  (Module as any)._load = function (request: string, ...args: any[]) {
    if (request === 'minio' || request.endsWith('/server.module')) return {};
    return originalLoad.call(this, request, ...args);
  };
  let EventManager: any, BaileysStartupService: any;
  try {
    ({ EventManager } = require('../src/api/integrations/event/event.manager'));
    ({ BaileysStartupService } = require('../src/api/integrations/channel/whatsapp/whatsapp.baileys.service'));
  } finally {
    (Module as any)._load = originalLoad;
  }

  const originalDispatch = process.env.CAMPAIGN_DISPATCH_ENABLED;
  process.env.CAMPAIGN_DISPATCH_ENABLED = 'true'; // Isolated test process only; no worker is started.
  const at = Date.parse('2026-01-05T12:00:00.000Z'); // Monday afternoon in Athens.
  t.mock.timers.enable({ apis: ['Date'], now: at });
  const id = randomUUID();
  const ids: string[] = [];
  let templateId: string | undefined;
  const optOutPhone = '+12025550180';
  const seenPhone = '+12025550181';
  const targetPhone = '+12025550182';
  const controlPhone = '+12025550183';
  const probePhone = '+12025550184';
  const jid = (phone: string) => phone.slice(1) + '@s.whatsapp.net';
  const logErrors: unknown[] = [];
  const definition: CampaignDefinition = {
    id, name: 'Synthetic inbound-to-delivery', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Synthetic fixture' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, optOutPausePercent: 50, routingRules: [], cooldownDays: 0,
    optOutKeywords: { en: ['STOP'] },
  };
  const emitCapture = new Set<string>();
  const pauseRows = (instanceId: string) => reader.$queryRaw<{ threshold: number; numerator: number; denominator: number }[]>`
    SELECT threshold_percent::float8 AS threshold, numerator, denominator FROM campaigns.sender_pauses WHERE instance_id=${instanceId}
  `;

  try {
    const senderA = await db.instance.create({ data: { name: 'inbound-stop-' + id } });
    ids.push(senderA.id);
    const senderB = await db.instance.create({ data: { name: 'inbound-control-' + id } });
    ids.push(senderB.id);
    const template = await db.settingsTemplate.create({ data: {
      name: 'inbound-template-' + id,
      settings: { campaigns: { allowed: true, region: '', languages: [], optOutPausePercent: 50,
        warmup: { startedAt: '2025-01-01T00:00:00Z', dailyCaps: [10] } },
        automationSafety: { outreach: { enabled: true } } },
    } });
    templateId = template.id;
    for (const instanceId of ids)
      await db.settingsTemplateBinding.create({ data: { instanceId, templateId: template.id, scope: 'instance', target: '' } });

    // Establish the two already-seen recipients using the real receipt parser and correlator.
    for (const [index, phone] of [seenPhone, optOutPhone].entries()) {
      const sentAt = new Date(at - 120000 + index * 10000);
      const providerMessageId = 'prior-' + index;
      await db.outboundMessageAudit.create({ data: {
        instanceId: senderA.id, recipient: jid(phone), messageType: 'text', status: 'SENT',
        requestedAt: sentAt, sentAt, providerMessageId,
      } });
      for (const [offset, status] of [[1000, 'DELIVERY_ACK'], [2000, 'READ']] as const)
        await captureCampaignReceipts(store, senderA.id, 'messages.update',
          { instanceId: senderA.id, keyId: providerMessageId, remoteJid: jid(phone), fromMe: true, status },
          new Date(sentAt.getTime() + offset).toISOString());
    }
    const receipts = (await store.listPendingSenderReceipts(1000)).filter((row) => row.instanceId === senderA.id);
    assert.equal(receipts.length, 4);
    for (const receipt of receipts)
      assert.equal(await store.applySenderReceipt(receipt.id, '+' + receipt.jid.split('@')[0]), true);

    await store.saveCampaign(definition);
    const recipients = [targetPhone, controlPhone, probePhone].map((phone) => ({
      campaignId: id, phone, sources: ['imported' as const], variables: {}, timezone: 'Europe/Athens',
      location: { latitude: 37.9838, longitude: 23.7275 },
    }));
    for (const recipient of recipients) await store.upsertRecipient(recipient);
    assert.equal(await store.transitionLifecycle(id, 'draft', 'start', ids), true);
    const campaign = (await store.getCampaign(id))!;
    const eventManager = Object.create(EventManager.prototype);
    const sink = { emit: async () => {} };
    Object.assign(eventManager, {
      campaignInbound: createCampaignInboundHandler({
        storage: store,
        resolveInstanceId: async (name) => (await db.instance.findUnique({ where: { name }, select: { id: true } }))?.id,
        reconcileReceipts: async () => {},
        warn: (message) => logErrors.push(message),
      }),
      websocket: sink, rabbitmq: sink, nats: sink, sqs: sink, webhook: sink, pusher: sink, kafka: sink,
    });

    const sent: { instanceId: string; recipient: string }[] = [];
    let lookupCountA = 0;
    let emitStop: (() => Promise<void>) | undefined;
    function connection(instance: { id: string; name: string }) {
      const service = Object.create(BaileysStartupService.prototype);
      const safety = new OutboundSafetyService(repository, (instanceId, tx) =>
        new PostgresCampaignStorage(tx ?? repository).senderProtection(instanceId));
      Object.assign(service, {
        instance, stateConnection: { state: 'open' }, nativeSendGate: new NativeSendGate(),
        prismaRepository: repository, localSettings: {}, localWebhook: {}, localChatwoot: {},
        configService: { get: (name: string) => name === 'DATABASE' ? { SAVE_DATA: { NEW_MESSAGE: false } } : { ENABLED: false } },
        logger: { info: () => {}, verbose: () => {}, warn: (...args: unknown[]) => logErrors.push(args), error: (...args: unknown[]) => logErrors.push(args) },
        settingsTemplates: new SettingsTemplateService(repository), outboundSafety: safety,
        outboundMessageQueue: new OutboundMessageQueueService(repository),
        whatsappNumber: async ({ numbers: [phone] }: { numbers: string[] }) => {
          if (instance.id === senderA.id) {
            lookupCountA++;
            if (emitStop) await emitStop();
          }
          return [{ exists: true, jid: jid(phone.startsWith('+') ? phone : '+' + phone) }];
        },
        client: { getStatus: () => 'open', sendMessage: async (recipient: string, content: { text: string }) => {
          sent.push({ instanceId: instance.id, recipient });
          return { key: { id: 'synthetic-ack-' + instance.id }, message: { conversation: content.text }, messageTimestamp: 1 };
        } },
        prepareMessage: (message: unknown) => message, sendDataWebhook: () => {},
        startOutboundQueueWorker: () => {}, scheduleNextOutboundQueueRun: () => {},
      });
      // The isolated transport fixture starts after observed offline catch-up.
      Object.assign(service,{sendReadinessGeneration:1,pendingNotificationsSocket:service.client});
      return { service, safety };
    }

    const a = connection(senderA);
    const b = connection(senderB);
    const snapshot = (instanceId: string) => ({ id: instanceId, connected: true, campaignsAllowed: true,
      region: '+30', languages: ['en'], usedToday: 0 });
    const connections = new Map([[senderA.id, a], [senderB.id, b]]);
    const dispatcher = new CampaignDispatcher(
      store,
      createCoreCampaignTransport(async (instanceId) => bindCampaignService(connections.get(instanceId)!.service)),
      productionCampaignPolicy(),
    );
    for (const [instanceId, recipient] of [[senderA.id, recipients[0]], [senderB.id, recipients[1]]] as const) {
      // Hold the normal one-send slot so the real text admission path enqueues and
      // transactionally links this campaign send, rather than mocking queue insertion.
      const safety = connections.get(instanceId)!.safety;
      const existing = await safety.begin(instanceId, jid(probePhone), { conversation: 'Synthetic occupancy' });
      assert.equal(existing.allowed, true);
      if (!existing.allowed) throw new Error('Unable to stage a normal queue admission');
      try {
        assert.equal(await dispatcher.dispatch(campaign, recipient, { region: '+30' }, [snapshot(instanceId)]), 'queued');
      } finally {
        await safety.failed(instanceId, existing.auditId, 'synthetic pre-send occupancy released', true);
      }
    }

    const queueA = await db.outboundMessageQueue.findFirstOrThrow({ where: { instanceId: senderA.id } });
    const queueB = await db.outboundMessageQueue.findFirstOrThrow({ where: { instanceId: senderB.id } });
    t.mock.timers.setTime(Math.max(queueA.scheduledAt.getTime(), queueB.scheduledAt.getTime()));
    for (const queue of [queueA, queueB]) {
      assert.equal(queue.status, 'PENDING');
      assert.equal(queue.reason, 'concurrency_limit');
      assert.deepEqual(await queuedCampaignWindowDecision(store, queue.instanceId, queue.id), { kind: 'allowed' });
    }
    assert.deepEqual(await pauseRows(senderA.id), []);
    const auditsBefore = await db.outboundMessageAudit.count({ where: { instanceId: senderA.id, recipient: jid(targetPhone) } });
    const lookupBefore = lookupCountA;
    emitStop = async () => {
      emitStop = undefined;
      // This callback runs after the queue window passed, but before final admission.
      const messageId = 'inbound-stop-' + id;
      emitCapture.add(messageId);
      await eventManager.emit({
        instanceName: senderA.name, origin: 'baileys', event: 'messages.upsert',
        data: { key: { id: messageId, fromMe: false, remoteJid: jid(optOutPhone) },
          messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: 'STOP' } },
        dateTime: 'not-used-for-evidence', serverUrl: 'https://example.invalid', sender: '',
      });
      assert.equal((await reopened.getOptOut(optOutPhone))?.instanceId, senderA.id);
      assert.equal((await reopened.listOptOutEvidence(senderA.id))[0]?.messageId, messageId);
      // Read the durable row through another connection before any admission can compute it.
      assert.deepEqual(await pauseRows(senderA.id), [{ threshold: 50, numerator: 1, denominator: 2 }]);
    };

    await a.service.processOutboundQueue();
    assert.equal(emitCapture.size, 1, JSON.stringify(logErrors));
    assert.equal(lookupCountA, lookupBefore + 1);
    assert.deepEqual(sent, []);
    assert.deepEqual(logErrors, []);
    const held = await reader.outboundMessageQueue.findUniqueOrThrow({ where: { id: queueA.id } });
    assert.equal(held.status, 'PENDING');
    assert.equal(held.lockedAt, null);
    assert.equal(held.attempts, 1);
    assert.equal(await db.outboundMessageAudit.count({ where: { instanceId: senderA.id, recipient: jid(targetPhone) } }), auditsBefore);
    assert.equal(await reopened.getOptOut(targetPhone), undefined);
    assert.equal(await reopened.getLifecycle(id), 'running');
    assert.equal(await reopened.senderProtection(senderA.id, id), 'paused');
    assert.equal(await reopened.senderProtection(senderB.id, id), 'allowed');

    // Same persisted queue row with only the pause decision removed: no other gate blocks it.
    const withoutPause = new Proxy(reopened, { get(target, property) {
      if (property === 'senderProtection') return async () => 'allowed';
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    assert.deepEqual(await queuedCampaignWindowDecision(withoutPause, senderA.id, queueA.id), { kind: 'allowed' });
    assert.deepEqual(await queuedCampaignWindowDecision(reopened, senderA.id, queueA.id), { kind: 'hold' });
    assert.deepEqual(await a.safety.begin(senderA.id, jid(probePhone), { conversation: 'Another synthetic send' }, null, 10),
      { allowed: false, code: 'sender_protection_hold' });
    assert.equal(await dispatcher.dispatch(campaign, recipients[2], { region: '+30' }, [snapshot(senderA.id)]), 'no_eligible_sender');
    assert.equal(await db.outboundMessageQueue.count({ where: { instanceId: senderA.id } }), 1);

    // Independent sender still reaches the same fake transport and reconciles its real queue row.
    await b.service.processOutboundQueue();
    assert.deepEqual(sent, [{ instanceId: senderB.id, recipient: jid(controlPhone) }], JSON.stringify(logErrors));
    assert.equal(await reader.outboundMessageQueue.findUnique({ where: { id: queueB.id } }), null);
    assert.equal((await reopened.listSends(id)).find((send) => send.phone === controlPhone)?.state, 'sent');

    t.mock.timers.setTime(held.scheduledAt.getTime());
    await connection(senderA).service.processOutboundQueue(); // New service, same durable pause.
    assert.equal(lookupCountA, lookupBefore + 1, 'A paused retry must not reach provider lookup');
    const retried = await reader.outboundMessageQueue.findUniqueOrThrow({ where: { id: queueA.id } });
    assert.equal(retried.status, 'PENDING');
    assert.equal(retried.attempts, 2);
    assert.equal(sent.length, 1);
    assert.equal((await reopened.findQueuedSend(senderA.id, queueA.id))?.state, 'uncertain');
  } finally {
    t.mock.timers.reset();
    if (originalDispatch === undefined) delete process.env.CAMPAIGN_DISPATCH_ENABLED;
    else process.env.CAMPAIGN_DISPATCH_ENABLED = originalDispatch;
    try {
      await db.$executeRaw`DELETE FROM campaigns.suppressions WHERE phone=${optOutPhone}`;
      for (const instanceId of ids) {
        await db.$executeRaw`DELETE FROM campaigns.opt_out_evidence WHERE instance_id=${instanceId}`;
        await db.$executeRaw`DELETE FROM campaigns.sender_pauses WHERE instance_id=${instanceId}`;
        await db.$executeRaw`DELETE FROM campaigns.sender_receipt_inbox WHERE instance_id=${instanceId}`;
        await db.$executeRaw`DELETE FROM campaigns.receipt_inbox WHERE instance_id=${instanceId}`;
      }
      await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${id}`;
      await db.outboundMessageQueue.deleteMany({ where: { instanceId: { in: ids } } });
      await db.outboundMessageAudit.deleteMany({ where: { instanceId: { in: ids } } });
      await db.recipientEngagement.deleteMany({ where: { instanceId: { in: ids } } });
      await db.instance.deleteMany({ where: { id: { in: ids } } });
      if (templateId) await db.settingsTemplate.delete({ where: { id: templateId } });
    } finally {
      await Promise.all([db.$disconnect(), reader.$disconnect()]);
    }
  }
});
