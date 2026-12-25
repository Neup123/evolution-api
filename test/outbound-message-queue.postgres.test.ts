import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@prisma/client';

import { OutboundMessageQueueService } from '../src/api/services/outbound-message-queue.service';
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
      assert.equal(await store.transitionLifecycle(campaignId, 'draft', 'start'), true);
      const transport = createCoreCampaignTransport(async instanceId => ({
        connected: true,
        sendCampaignMessage: async (recipientPhone, template, sendId) => {
          const receipt = await service.enqueueText(
            instanceId, recipientPhone.slice(1) + '@s.whatsapp.net',
            { number: recipientPhone.slice(1), text: template.text }, 'minimum_interval', 1,
            undefined, false, async (tx, queueId) => {
              await campaignQueueAdmission(sendId)(tx, queueId);
              await tx.outboundMessageQueue.update({
                where: { id: queueId }, data: { scheduledAt: new Date(Date.now() - 1000) },
              });
              admissionEntered(queueId);
              await gate;
            },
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
      await dispatchWorker.tick();
      assert.equal((await observedStore.listSends(campaignId)).length, 1);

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
  } finally {
    await prisma.instance.delete({ where: { id: instance.id } });
    assert.equal(await prisma.outboundMessageQueue.count({ where: { instanceId: instance.id } }), 0);
    await prisma.$disconnect();
  }
  console.log('outbound-message-queue-postgres-tests-pass');
}

void main();
