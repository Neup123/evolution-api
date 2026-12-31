import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { PrismaClient } from '@prisma/client';

import { OutboundMessageQueueService } from '../src/api/services/outbound-message-queue.service';
import { OutboundSafetyService } from '../src/api/services/outbound-safety.service';
import { CampaignDispatchWorker, createCoreCampaignTransport } from '../src/campaigns/production-dispatch';
import { CampaignDefinition, CampaignRecipient } from '../src/campaigns/model';
import { PostgresCampaignStorage } from '../src/campaigns/postgres-storage';
import { campaignQueueAdmission } from '../src/campaigns/queue-admission';
import { reconcileCampaignQueue } from '../src/campaigns/queue-reconciliation';
import { isShabbatBlocked } from '../src/campaigns/shabbat-calendar';

async function main() {
  if (!process.env.DATABASE_CONNECTION_URI) throw new Error('DATABASE_CONNECTION_URI is required');
  const prisma = new PrismaClient();
  const instance = await prisma.instance.create({ data: { name: `outbound-queue-test-${Date.now()}` } });
  try {
    const service = new OutboundMessageQueueService(prisma as any);
    const queued = await service.enqueueText(
      instance.id,
      '15551234567@s.whatsapp.net',
      { number: '15551234567', text: 'Persist this exact queued text.' },
      'outreach_recipient_limit',
      60,
      {
        enabled: true,
        rateLimit: { instancePerDay: 10, recipientPerDay: 5, minimumIntervalMs: 0 },
      },
    );
    assert.equal(queued.queued, true);
    assert.equal(queued.messageWasSent, false);
    assert.equal(queued.deliveryStatus, 'PENDING');
    assert.equal(queued.final, false);

    const stored = await prisma.outboundMessageQueue.findUnique({ where: { id: queued.queueId } });
    assert.deepEqual(stored?.payload, {
      data: { number: '15551234567', text: 'Persist this exact queued text.' },
      isIntegration: false,
    });

    await prisma.outboundMessageQueue.update({
      where: { id: queued.queueId },
      data: { scheduledAt: new Date(Date.now() - 1000) },
    });
    const claimed = await service.claimNext(instance.id);
    assert.equal(claimed?.id, queued.queueId);
    assert.equal(claimed?.status, 'PROCESSING');
    assert.equal(claimed?.attempts, 1);

    const retry = await service.rescheduleOrReject(queued.queueId, 'minimum_interval', 30);
    assert.equal(retry.rescheduled, true);
    assert.equal((await service.snapshot(instance.id)).pendingCount, 1);

    // Simulate process loss after claiming work. Its delivery outcome cannot be
    // inferred from the lock timestamp, so the next worker must not replay it.
    await prisma.outboundMessageQueue.update({
      where: { id: queued.queueId },
      data: { status: 'PROCESSING', lockedAt: new Date(Date.now() - 301_000) },
    });
    const restarted = new OutboundMessageQueueService(prisma as any);
    assert.equal(await restarted.claimNext(instance.id), null);
    const abandoned = await prisma.outboundMessageQueue.findUnique({ where: { id: queued.queueId } });
    assert.equal(abandoned?.status, 'FAILED');
    assert.equal(abandoned?.reason, 'delivery_unknown');
    assert.equal(abandoned?.lockedAt, null);
    assert.equal(abandoned?.attempts, 1);
    assert.equal(await service.complete(queued.queueId), false);
    assert.equal(await service.fail(queued.queueId, 'late error', 'delivery_failed'), false);
    assert.deepEqual(await service.rescheduleOrReject(queued.queueId, 'minimum_interval', 1), {
      rescheduled: false,
      claimLost: true,
    });
    assert.equal(await restarted.claimNext(instance.id), null);
    assert.equal((await restarted.snapshot(instance.id)).failedCount, 1);
    assert.equal((await prisma.outboundMessageQueue.findUnique({ where: { id: queued.queueId } }))?.reason, 'delivery_unknown');

    const cleared = await service.clear(instance.id);
    assert.equal(cleared.deletedCount, 1);
    assert.equal(await prisma.outboundMessageQueue.count({ where: { instanceId: instance.id } }), 0);

    if ((process.env.DATABASE_PROVIDER ?? 'postgresql') === 'postgresql') {
    // Exercise the real dispatcher, admission callback, queue and reconciliation against
    // separate PostgreSQL connections. The transport is synthetic and never contacts WhatsApp.
    const observer = new PrismaClient();
    const campaignId = randomUUID();
    const store = new PostgresCampaignStorage(prisma);
    const observedStore = new PostgresCampaignStorage(observer);
    const worker = new OutboundMessageQueueService(observer as any);
    const phone = '+12025550123';
    const definition: CampaignDefinition = {
      id: campaignId, name: 'Synthetic queue race', audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
      participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {},
    };
    const target: CampaignRecipient = {
      campaignId, phone, sources: ['imported'], variables: {}, timezone: 'Asia/Jerusalem',
      location: { latitude: 31.8, longitude: 35.2 },
    };
    let admissionEntered!: (id: string) => void;
    const entered = new Promise<string>(resolve => { admissionEntered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let activeDispatch: Promise<void> | undefined;
    try {
      await store.saveCampaign(definition);
      await store.upsertRecipient(target);
      assert.equal(await store.transitionLifecycle(campaignId, 'draft', 'start', [instance.id]), true);
      const transport = createCoreCampaignTransport(async instanceId => ({
        connected: true,
        sendCampaignMessage: async (recipientPhone, template, sendId, campaignDailyCap) => {
          const receipt = await service.enqueueText(
            instanceId, recipientPhone.slice(1) + '@s.whatsapp.net',
            { number: recipientPhone.slice(1), text: template.text }, 'minimum_interval', 1,
            undefined, false, async (tx, queueId) => {
              await campaignQueueAdmission(sendId)(tx, queueId);
              const staged = await tx.outboundMessageQueue.findUnique({ where: { id: queueId } });
              assert.equal((staged?.payload as any).campaignDailyCap, definition.defaultDailyCap);
              await tx.outboundMessageQueue.update({
                where: { id: queueId }, data: { scheduledAt: new Date(Date.now() - 1000) },
              });
              admissionEntered(queueId);
              await gate;
            }, campaignDailyCap,
          );
          // Reconcile before returning the admission receipt to exercise the original race.
          const claim = await worker.claimNext(instanceId);
          assert.ok(claim);
          assert.equal(claim.id, receipt.queueId);
          assert.equal(await worker.complete(claim.id, claim, async tx => {
            assert.equal(await reconcileCampaignQueue(
              new PostgresCampaignStorage(tx), instanceId, claim.id,
              { kind: 'sent', messageId: 'synthetic-ack' }, new Date().toISOString(),
            ), true);
          }), true);
          return { queued: true, queueId: receipt.queueId, correlated: true };
        },
      }));
      const sender = { id: instance.id, connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
      const dispatchWorker = new CampaignDispatchWorker(store, {
        snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [sender] }),
        contextFor: async () => ({ region: '+1', previousInstanceId: instance.id }),
      }, transport, {
        startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0,
        failureThreshold: 1, breakerPauseMs: 1000, isShabbat: isShabbatBlocked,
      }, () => new Date('2026-01-05T12:00:00Z'));
      const dispatch = dispatchWorker.tick();
      activeDispatch = dispatch;
      const queueId = await Promise.race([
        entered,
        dispatch.then(() => { throw new Error('Dispatcher returned before queue admission'); }),
      ]);
      try {
        assert.equal(await observer.outboundMessageQueue.findUnique({ where: { id: queueId } }), null);
        assert.equal(await observedStore.findQueuedSend(instance.id, queueId), undefined);
        assert.equal(await worker.claimNext(instance.id), null);
      } finally {
        release();
      }
      await dispatch;
      const [send] = await observedStore.listSends(campaignId);
      assert.equal(send.state, 'sent');
      assert.equal(send.queueId, queueId);
      assert.equal(send.messageId, 'synthetic-ack');
      assert.equal(await observer.outboundMessageQueue.findUnique({ where: { id: queueId } }), null);
      const failedTarget = { ...target, phone: '+12025550125' };
      await store.upsertRecipient(failedTarget);
      let failedQueueId = '';
      let transportCalls = 0;
      const failingTransport = createCoreCampaignTransport(async instanceId => ({
        connected: true,
        sendCampaignMessage: async (recipientPhone, template, sendId, campaignDailyCap) => {
          transportCalls++;
          const receipt = await service.enqueueText(
            instanceId, recipientPhone.slice(1) + '@s.whatsapp.net',
            { number: recipientPhone.slice(1), text: template.text }, 'minimum_interval', 1,
            undefined, false, async (tx, queueId) => {
              failedQueueId = queueId;
              await campaignQueueAdmission(sendId)(tx, queueId);
              throw new Error('forced end-to-end rollback');
            }, campaignDailyCap,
          );
          return { queued: true, queueId: receipt.queueId, correlated: true };
        },
      }));
      const rollbackWorker = new CampaignDispatchWorker(store, {
        snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [sender] }),
        contextFor: async () => ({ region: '+1', previousInstanceId: instance.id }),
      }, failingTransport, {
        startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0,
        failureThreshold: 1, breakerPauseMs: 1000, isShabbat: isShabbatBlocked,
      }, () => new Date('2026-01-05T12:00:00Z'));
      await rollbackWorker.tick();
      assert.ok(failedQueueId);
      assert.equal(await observer.outboundMessageQueue.findUnique({ where: { id: failedQueueId } }), null);
      assert.equal(await observedStore.findQueuedSend(instance.id, failedQueueId), undefined);
      const failedSend = (await observedStore.listSends(campaignId)).find(row => row.phone === failedTarget.phone);
      assert.equal(failedSend?.state, 'uncertain');
      assert.equal(failedSend?.queueId, undefined);
      await rollbackWorker.tick();
      assert.equal(transportCalls, 1);
      console.log('campaign-dispatch-end-to-end-rollback-tests-pass');

      const rollbackPhone = '+12025550124';
      const rollbackId = randomUUID();
      const at = new Date().toISOString();
      await store.upsertRecipient({ ...target, phone: rollbackPhone });
      assert.equal(await store.reserve({
        id: rollbackId, campaignId, phone: rollbackPhone, instanceId: instance.id,
        language: 'en', state: 'reserved', createdAt: at, updatedAt: at,
      }), true);
      assert.equal(await store.transition(rollbackId, 'reserved', 'dispatching', at), true);
      let abortedQueueId = '';
      await assert.rejects(service.enqueueText(
        instance.id, rollbackPhone.slice(1) + '@s.whatsapp.net',
        { number: rollbackPhone.slice(1), text: 'Synthetic rollback' }, 'minimum_interval', 1,
        undefined, false, async (tx, queueId) => {
          abortedQueueId = queueId;
          await campaignQueueAdmission(rollbackId)(tx, queueId);
          throw new Error('forced admission rollback');
        },
      ), /forced admission rollback/);
      assert.ok(abortedQueueId);
      assert.equal(await observer.outboundMessageQueue.findUnique({ where: { id: abortedQueueId } }), null);
      assert.equal(await observedStore.findQueuedSend(instance.id, abortedQueueId), undefined);
      assert.equal((await observedStore.listSends(campaignId)).find(row => row.id === rollbackId)?.state, 'dispatching');
      console.log('campaign-queue-postgres-race-tests-pass');
    } finally {
      release();
      await activeDispatch?.catch(() => undefined);
      await prisma.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id = ${campaignId}`;
      await prisma.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id = ${campaignId}`;
      await prisma.$executeRaw`DELETE FROM campaigns.definitions WHERE id = ${campaignId}`;
      await observer.$disconnect();
    }
    } else {
      console.log('campaign-queue-postgres-only: skipped for MySQL');
    }
    const safetyService = new OutboundSafetyService(prisma as any);
    const outreachPolicy = {
      enabled: true, typing: { enabled: false }, rateLimit: { minimumIntervalMs: 0 },
      duplicate: { enabled: false }, outreach: { enabled: true, newOrDormantRecipientsPerDay: 1, dormantAfterDays: 180 },
    };
    // A contact/request policy cannot turn off the number's private outreach cap.
    const hardInstance = await prisma.instance.create({ data: { name: `outreach-hard-${Date.now()}` } });
    const hardTemplate = await prisma.settingsTemplate.create({ data: {
      name: `outreach-hard-template-${Date.now()}`,
      settings: { campaigns: { allowed: true, region: '+1', languages: ['en'], dailyCap: 1 },
        automationSafety: { enabled: true, typing: { enabled: false }, rateLimit: { minimumIntervalMs: 0 },
          duplicate: { enabled: false }, suppression: { recipients: ['15550002004@s.whatsapp.net'] },
          outreach: { enabled: true, newOrDormantRecipientsPerDay: 20, dormantAfterDays: 180 } } },
    } });
    try {
      await prisma.settingsTemplateBinding.create({ data: { instanceId: hardInstance.id, templateId: hardTemplate.id, scope: 'instance', target: '' } });
      const first = await safetyService.begin(hardInstance.id, '15550002001@s.whatsapp.net', { conversation: 'Synthetic' }, { enabled: false });
      assert.equal(first.allowed, true);
      if (first.allowed) await safetyService.sent(hardInstance.id, first.auditId);
      const second = await safetyService.begin(hardInstance.id, '15550002002@s.whatsapp.net', { conversation: 'Synthetic' }, { enabled: false });
      assert.equal(second.allowed, false);
      if (!second.allowed) assert.equal(second.code, 'outreach_recipient_limit');
      const suppressed = await safetyService.begin(hardInstance.id, '15550002004@s.whatsapp.net', { conversation: 'Synthetic' }, { enabled: true, suppression: { recipients: [] } });
      assert.equal(suppressed.allowed, false);
      if (!suppressed.allowed) assert.equal(suppressed.code, 'recipient_suppressed');
      await safetyService.recordActivity(hardInstance.id, '15550002003@s.whatsapp.net', false, new Date());
      const reply = await safetyService.begin(hardInstance.id, '15550002003@s.whatsapp.net', { conversation: 'Synthetic reply' }, { enabled: false });
      assert.equal(reply.allowed, true);
      if (reply.allowed) await safetyService.sent(hardInstance.id, reply.auditId);
      console.log('outbound-outreach-hard-policy-tests-pass');
    } finally {
      await prisma.instance.delete({ where: { id: hardInstance.id } });
      await prisma.settingsTemplate.delete({ where: { id: hardTemplate.id } });
    }

    // A lower campaign cap rechecks the private opening under the shared lock.
    const lowerInstance = await prisma.instance.create({ data: { name: `outreach-lower-${Date.now()}` } });
    const lowerTemplate = await prisma.settingsTemplate.create({ data: {
      name: `outreach-lower-template-${Date.now()}`,
      settings: { campaigns: { allowed: true, region: '+1', languages: ['en'], dailyCap: 4, warmup: { startedAt: '2025-01-01T00:00:00Z', dailyCaps: [100000] } },
        automationSafety: { enabled: true, typing: { enabled: false }, rateLimit: { minimumIntervalMs: 0 },
          duplicate: { enabled: false }, outreach: { enabled: true, newOrDormantRecipientsPerDay: 20, dormantAfterDays: 180 } } },
    } });
    try {
      await prisma.settingsTemplateBinding.create({ data: { instanceId: lowerInstance.id, templateId: lowerTemplate.id, scope: 'instance', target: '' } });
      const first = await safetyService.begin(lowerInstance.id, '15550003001@s.whatsapp.net', { conversation: 'Synthetic' }, { enabled: false });
      assert.equal(first.allowed, true);
      if (first.allowed) await safetyService.sent(lowerInstance.id, first.auditId);
      const blocked = await safetyService.begin(lowerInstance.id, '15550003009@s.whatsapp.net', { conversation: 'Synthetic' }, { enabled: false }, 1);
      assert.equal(blocked.allowed, false);
      if (!blocked.allowed) { assert.equal(blocked.code, 'outreach_recipient_limit'); assert.ok(blocked.retryAfterSeconds); }
      const second = await safetyService.begin(lowerInstance.id, '15550003002@s.whatsapp.net', { conversation: 'Synthetic' }, outreachPolicy, 1);
      assert.equal(second.allowed, false);
      if (!second.allowed) assert.equal(second.code, 'outreach_recipient_limit');
      await safetyService.recordActivity(lowerInstance.id, '15550003003@s.whatsapp.net', false, new Date());
      const reply = await safetyService.begin(lowerInstance.id, '15550003003@s.whatsapp.net', { conversation: 'Synthetic reply' }, outreachPolicy, 1);
      assert.equal(reply.allowed, true);
      if (reply.allowed) await safetyService.sent(lowerInstance.id, reply.auditId);
      console.log('campaign-outreach-cap-shared-tests-pass');
    } finally {
      await prisma.instance.delete({ where: { id: lowerInstance.id } });
      await prisma.settingsTemplate.delete({ where: { id: lowerTemplate.id } });
    }

    if ((process.env.DATABASE_PROVIDER ?? 'postgresql') === 'postgresql') {
    // A definite failure releases its reservation; an uncertain outcome retains it.
    const outcomesInstance = await prisma.instance.create({ data: { name: `outreach-outcomes-${Date.now()}` } });
    try {
      const failed = await safetyService.begin(outcomesInstance.id, '15550004001@s.whatsapp.net', { conversation: 'Synthetic' }, outreachPolicy);
      assert.equal(failed.allowed, true);
      if (!failed.allowed) throw new Error('Synthetic send was blocked');
      await safetyService.failed(outcomesInstance.id, failed.auditId, undefined, true);
      const failedEngagement = await prisma.recipientEngagement.findUnique({ where: { instanceId_recipient: {
        instanceId: outcomesInstance.id, recipient: '15550004001@s.whatsapp.net',
      } } });
      assert.equal(failedEngagement?.lastOutreachAt, null);
      const uncertain = await safetyService.begin(outcomesInstance.id, '15550004002@s.whatsapp.net', { conversation: 'Synthetic' }, outreachPolicy);
      assert.equal(uncertain.allowed, true);
      if (!uncertain.allowed) throw new Error('Synthetic uncertain send was blocked');
      await safetyService.uncertain(outcomesInstance.id, uncertain.auditId);
      const blocked = await safetyService.begin(outcomesInstance.id, '15550004003@s.whatsapp.net', { conversation: 'Synthetic' }, outreachPolicy);
      assert.equal(blocked.allowed, false);
      if (!blocked.allowed) assert.equal(blocked.code, 'outreach_recipient_limit');
      console.log('outbound-outreach-definite-failure-rollback-tests-pass');
    } finally {
      await prisma.instance.delete({ where: { id: outcomesInstance.id } });
    }

    // If two processes share one cold recipient, releasing the first claim must
    // transfer ownership until the second outcome is known.
    const sameInstance = await prisma.instance.create({ data: { name: `outreach-shared-${Date.now()}` } });
    try {
      const run = promisify(execFile);
      const target = '15550005001@s.whatsapp.net';
      const execute = async () => {
        const result = await run(process.execPath, ['--import', 'tsx', 'test/fixtures/outbound-safety-concurrent-worker.ts', sameInstance.id, target]);
        return JSON.parse(result.stdout.trim().split('\n').slice(-1)[0]);
      };
      const decisions = await Promise.all([execute(), execute()]);
      assert.equal(decisions.filter(result => result.allowed).length, 2);
      const claims = await prisma.$queryRawUnsafe<Array<{ auditId: string }>>(
        'SELECT "auditId" FROM "OutboundOutreachClaim" WHERE "instanceId"=$1', sameInstance.id,
      );
      assert.equal(claims.length, 1);
      const firstId = claims[0].auditId;
      const secondId = decisions.find(result => result.auditId !== firstId).auditId;
      await safetyService.failed(sameInstance.id, firstId, undefined, true);
      const transferred = await prisma.$queryRawUnsafe<Array<{ auditId: string }>>(
        'SELECT "auditId" FROM "OutboundOutreachClaim" WHERE "instanceId"=$1', sameInstance.id,
      );
      assert.equal(transferred[0]?.auditId, secondId);
      assert.ok((await prisma.recipientEngagement.findUnique({ where: { instanceId_recipient: {
        instanceId: sameInstance.id, recipient: target,
      } } }))?.lastOutreachAt);
      await safetyService.failed(sameInstance.id, secondId, undefined, true);
      assert.equal((await prisma.recipientEngagement.findUnique({ where: { instanceId_recipient: {
        instanceId: sameInstance.id, recipient: target,
      } } }))?.lastOutreachAt, null);
      console.log('outbound-outreach-shared-claim-rollback-tests-pass');
    } finally {
      await prisma.instance.delete({ where: { id: sameInstance.id } });
    }

    // Force the audit write to fail after the cold counter is claimed: both writes
    // must roll back together, without retaining quota for a message never admitted.
    const rollbackInstance = await prisma.instance.create({ data: { name: `outreach-rollback-${Date.now()}` } });
    const rollbackRecipient = '15550001999@s.whatsapp.net';
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION public.test_reject_outbound_audit() RETURNS trigger AS $$
      BEGIN IF NEW."recipient" = '15550001999@s.whatsapp.net' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF;
      RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER test_reject_outbound_audit BEFORE INSERT ON "OutboundMessageAudit"
      FOR EACH ROW EXECUTE FUNCTION public.test_reject_outbound_audit()`);
    try {
      await assert.rejects(safetyService.begin(rollbackInstance.id, rollbackRecipient, { conversation: 'Synthetic' }, outreachPolicy));
      assert.equal(await prisma.recipientEngagement.findUnique({
        where: { instanceId_recipient: { instanceId: rollbackInstance.id, recipient: rollbackRecipient } },
      }), null);
      assert.equal(await prisma.outboundMessageAudit.count({ where: { instanceId: rollbackInstance.id } }), 0);
      console.log('outbound-outreach-transaction-rollback-tests-pass');
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_reject_outbound_audit ON "OutboundMessageAudit"');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS public.test_reject_outbound_audit()');
      await prisma.instance.delete({ where: { id: rollbackInstance.id } });
    }

    // Separate Node processes cannot share the in-memory begin lock.
    const concurrentInstance = await prisma.instance.create({ data: { name: `outreach-concurrent-${Date.now()}` } });
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION public.test_slow_outreach() RETURNS trigger AS $$
      BEGIN IF NEW."recipient" IN ('15550001001@s.whatsapp.net', '15550001002@s.whatsapp.net') THEN
        PERFORM pg_sleep(2); END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER test_slow_outreach BEFORE INSERT ON "RecipientEngagement"
      FOR EACH ROW EXECUTE FUNCTION public.test_slow_outreach()`);
    try {
      const run = promisify(execFile);
      const recipientA = '15550001001@s.whatsapp.net';
      const recipientB = '15550001002@s.whatsapp.net';
      const execute = async (recipient: string) => {
        const result = await run(process.execPath, ['--import', 'tsx', 'test/fixtures/outbound-safety-concurrent-worker.ts', concurrentInstance.id, recipient]);
        return JSON.parse(result.stdout.trim().split('\n').slice(-1)[0]);
      };
      const decisions = await Promise.all([execute(recipientA), execute(recipientB)]);
      assert.equal(decisions.filter(result => result.allowed).length, 1);
      assert.equal(decisions.filter(result => !result.allowed && result.code === 'outreach_recipient_limit').length, 1);
      assert.equal(await prisma.recipientEngagement.count({ where: { instanceId: concurrentInstance.id, lastOutreachAt: { not: null } } }), 1);
      console.log('outbound-outreach-cross-process-tests-pass');
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_slow_outreach ON "RecipientEngagement"');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS public.test_slow_outreach()');
      await prisma.instance.delete({ where: { id: concurrentInstance.id } });
    }
    } else {
      // MySQL cannot safely transfer or release durable outreach claims yet.
      // A known pre-send failure therefore retains its quota conservatively.
      const conservative = await prisma.instance.create({ data: { name: `outreach-mysql-retain-${Date.now()}` } });
      try {
        const failed = await safetyService.begin(conservative.id, '15550004001@s.whatsapp.net', { conversation: 'Synthetic' }, outreachPolicy);
        assert.equal(failed.allowed, true);
        if (!failed.allowed) throw new Error('Synthetic send was blocked');
        await safetyService.failed(conservative.id, failed.auditId, undefined, true);
        const engagement = await prisma.recipientEngagement.findUnique({ where: { instanceId_recipient: {
          instanceId: conservative.id, recipient: '15550004001@s.whatsapp.net',
        } } });
        assert.ok(engagement?.lastOutreachAt);
        const next = await safetyService.begin(conservative.id, '15550004002@s.whatsapp.net', { conversation: 'Synthetic' }, outreachPolicy);
        assert.equal(next.allowed, false);
        if (!next.allowed) assert.equal(next.code, 'outreach_recipient_limit');
        console.log('mysql-outreach-conservative-retention-tests-pass');
      } finally {
        await prisma.instance.delete({ where: { id: conservative.id } });
      }
      console.log('postgres-only-outreach-claim-and-lock-fixtures: skipped for MySQL');
    }
  } finally {
    await prisma.instance.delete({ where: { id: instance.id } });
    assert.equal(await prisma.outboundMessageQueue.count({ where: { instanceId: instance.id } }), 0);
    await prisma.$disconnect();
  }
  console.log('outbound-message-queue-postgres-tests-pass');
}

void main();
