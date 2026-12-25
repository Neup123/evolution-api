import assert from 'node:assert/strict';

import {
  OutboundMessageQueueService,
  OutboundQueueCapacityError,
  OutboundQueueDuplicateError,
  OutboundQueueWaitTooLongError,
  QUEUEABLE_OUTBOUND_SAFETY_CODES,
} from '../src/api/services/outbound-message-queue.service';

import { buildLinkedQueuePayload, linkedQueueId } from '../src/utils/linked-publication-queue';

async function main() {
  const rows: any[] = [];
  let recentInstanceMessages = 2;
  let recentRecipientMessages = 1;
  let recentOutreachRecipients = 0;
  const repository = {
    outboundMessageAudit: {
      findMany: async ({ where }: any) =>
        Array.from({ length: where.recipient ? recentRecipientMessages : recentInstanceMessages }, (_, index) => ({
          requestedAt: new Date(Date.now() - 30_000 + index),
        })),
    },
    recipientEngagement: {
      findMany: async () =>
        Array.from({ length: recentOutreachRecipients }, (_, index) => ({
          recipient: `outreach-${index}@s.whatsapp.net`,
          lastOutreachAt: new Date(Date.now() - 30_000 + index),
        })),
    },
    outboundMessageQueue: {
      count: async ({ where }: any) =>
        rows.filter(
          (row) =>
            row.instanceId === where.instanceId &&
            (!where.recipient || row.recipient === where.recipient) &&
            (!where.status ||
              row.status === where.status ||
              (where.status.in && where.status.in.includes(row.status))) &&
            (!where.scheduledAt?.lte || row.scheduledAt <= where.scheduledAt.lte),
        ).length,
      findFirst: async ({ where, orderBy }: any) => {
        const matches = rows.filter(
          (row) =>
            row.instanceId === where.instanceId &&
            (!where.status ||
              row.status === where.status ||
              (where.status.in && where.status.in.includes(row.status))) &&
            (!where.scheduledAt?.lte || row.scheduledAt <= where.scheduledAt.lte),
        );
        const direction = Array.isArray(orderBy) ? orderBy[0].scheduledAt : orderBy.scheduledAt;
        return matches.sort((left, right) =>
          direction === 'desc'
            ? right.scheduledAt.getTime() - left.scheduledAt.getTime()
            : left.scheduledAt.getTime() - right.scheduledAt.getTime(),
        )[0] ?? null;
      },
      findMany: async ({ where, take, distinct, select }: any) => {
        let matches = rows
          .filter((row) => row.instanceId === where.instanceId && where.status.in.includes(row.status))
          .filter((row) => !where.reason || row.reason === where.reason)
          .sort((left, right) => left.scheduledAt.getTime() - right.scheduledAt.getTime());
        if (distinct?.includes('recipient')) {
          matches = matches.filter(
            (row, index) => matches.findIndex((candidate) => candidate.recipient === row.recipient) === index,
          );
        }
        if (take) matches = matches.slice(0, take);
        if (select?.recipient && Object.keys(select).length === 1) {
          return matches.map((row) => ({ recipient: row.recipient }));
        }
        return matches;
      },
      create: async ({ data }: any) => {
        if (data.id && rows.some((row) => row.id === data.id))
          throw Object.assign(new Error('duplicate fixture ID'), { code: 'P2002' });
        const row = {
          id: `queue-${rows.length + 1}`,
          status: 'PENDING',
          attempts: 0,
          requestedAt: new Date(),
          lockedAt: null,
          lastError: null,
          ...data,
        };
        rows.push(row);
        return row;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const row of rows) {
          if (where.id && row.id !== where.id) continue;
          if (where.instanceId && row.instanceId !== where.instanceId) continue;
          if (where.requestedAt instanceof Date && row.requestedAt.getTime() !== where.requestedAt.getTime()) continue;
          if (where.lockedAt instanceof Date && row.lockedAt?.getTime() !== where.lockedAt.getTime()) continue;
          if (where.attempts !== undefined && row.attempts !== where.attempts) continue;
          if (where.status && typeof where.status === 'string' && row.status !== where.status) continue;
          if (where.OR && !where.OR.some((condition: any) => condition.lockedAt === null
            ? row.lockedAt === null
            : row.lockedAt && row.lockedAt < condition.lockedAt.lt)) continue;
          row.status = data.status ?? row.status;
          row.lockedAt = data.lockedAt === undefined ? row.lockedAt : data.lockedAt;
          row.scheduledAt = data.scheduledAt ?? row.scheduledAt;
          row.reason = data.reason ?? row.reason;
          row.lastError = data.lastError ?? row.lastError;
          if (data.attempts?.increment) row.attempts += data.attempts.increment;
          count += 1;
        }
        return { count };
      },
      findUnique: async ({ where }: any) => {
        const row = rows.find((item) => item.id === where.id);
        return row ? { ...row } : null;
      },
      deleteMany: async ({ where }: any) => {
        const before = rows.length;
        for (let index = rows.length - 1; index >= 0; index -= 1) {
          if (
            (!where.id || rows[index].id === where.id) &&
            (!where.instanceId || rows[index].instanceId === where.instanceId) &&
            (!where.status || rows[index].status === where.status) &&
            (!where.requestedAt?.lt || rows[index].requestedAt < where.requestedAt.lt) &&
            (!(where.requestedAt instanceof Date) || rows[index].requestedAt.getTime() === where.requestedAt.getTime()) &&
            (!(where.lockedAt instanceof Date) || rows[index].lockedAt?.getTime() === where.lockedAt.getTime()) &&
            (where.attempts === undefined || rows[index].attempts === where.attempts)
          ) {
            rows.splice(index, 1);
          }
        }
        return { count: before - rows.length };
      },
    },
  } as any;

  const service = new OutboundMessageQueueService(repository);
  assert.equal(QUEUEABLE_OUTBOUND_SAFETY_CODES.has('outreach_recipient_limit'), true);
  assert.equal(QUEUEABLE_OUTBOUND_SAFETY_CODES.has('recipient_suppressed'), false);
  assert.equal(QUEUEABLE_OUTBOUND_SAFETY_CODES.has('duplicate_message'), false);

  const first = await service.enqueueText(
    'instance-1',
    '15551234567@s.whatsapp.net',
    { number: '15551234567', text: 'First queued message' },
    'outreach_recipient_limit',
    60,
    { enabled: true, rateLimit: { instancePerDay: 10, recipientPerDay: 5, minimumIntervalMs: 1000 } },
  );
  assert.equal(first.queued, true);
  assert.equal(first.accepted, true);
  assert.equal(first.messageWasSent, false);
  assert.equal(first.deliveryStatus, 'PENDING');
  assert.equal(first.final, false);
  assert.equal(first.position, 1);

  const second = await service.enqueueText(
    'instance-1',
    '15557654321@s.whatsapp.net',
    { number: '15557654321', text: 'Second queued message' },
    'instance_rate_limit',
    60,
    { enabled: true, rateLimit: { instancePerDay: 10, recipientPerDay: 5, minimumIntervalMs: 1000 } },
  );
  assert.equal(second.position, 2);
  assert.ok(second.scheduledAt.getTime() > first.scheduledAt.getTime());

  const snapshot = await service.snapshot('instance-1');
  assert.equal(snapshot.pendingCount, 2);
  assert.equal(snapshot.processingCount, 0);
  assert.equal(snapshot.nextSendAt?.getTime(), first.scheduledAt.getTime());
  assert.equal(snapshot.estimatedEmptyAt?.getTime(), second.scheduledAt.getTime());

  recentInstanceMessages = 10;
  await assert.rejects(
    () =>
      service.enqueueText(
        'instance-1',
        '15550000000@s.whatsapp.net',
        { number: '15550000000', text: 'Over capacity' },
        'instance_daily_limit',
        60,
        { enabled: true, rateLimit: { instancePerDay: 10, recipientPerDay: 5 } },
      ),
    (error: any) =>
      error instanceof OutboundQueueCapacityError && error.code === 'outbound_queue_instance_daily_capacity',
  );
  recentInstanceMessages = 2;
  recentRecipientMessages = 1;

  await assert.rejects(
    () =>
      service.enqueueText(
        'instance-1',
        '15550000000@s.whatsapp.net',
        { number: '15550000000', text: 'Over minute capacity' },
        'instance_rate_limit',
        30,
        {
          enabled: true,
          rateLimit: { instancePerMinute: 2, instancePerDay: 100, recipientPerMinute: 10, recipientPerDay: 50 },
        },
      ),
    (error: any) =>
      error instanceof OutboundQueueCapacityError &&
      error.code === 'outbound_queue_instance_minute_capacity' &&
      error.details.sent === 2 &&
      error.details.queued === 2 &&
      error.details.limit === 2,
  );

  recentInstanceMessages = 0;
  recentRecipientMessages = 0;
  recentOutreachRecipients = 3;
  await assert.rejects(
    () =>
      service.enqueueText(
        'instance-1',
        '15551112222@s.whatsapp.net',
        { number: '15551112222', text: 'Over outreach capacity' },
        'outreach_recipient_limit',
        30,
        {
          enabled: true,
          rateLimit: { instancePerMinute: 20, instancePerDay: 100, recipientPerMinute: 10, recipientPerDay: 50 },
          outreach: { enabled: true, newOrDormantRecipientsPerDay: 3 },
        },
      ),
    (error: any) =>
      error instanceof OutboundQueueCapacityError && error.code === 'outbound_queue_outreach_daily_capacity',
  );
  recentOutreachRecipients = 0;

  await assert.rejects(
    () =>
      service.enqueueText(
        'instance-1',
        '15553334444@s.whatsapp.net',
        { number: '15553334444', text: 'Too far beyond the queue tail' },
        'instance_rate_limit',
        300,
        {
          enabled: true,
          rateLimit: { instancePerMinute: 20, instancePerDay: 100, recipientPerMinute: 10, recipientPerDay: 50 },
        },
      ),
    (error: any) =>
      error instanceof OutboundQueueWaitTooLongError &&
      error.code === 'outbound_queue_wait_too_long' &&
      error.details.maxGapSeconds === 120 &&
      error.details.gapSeconds > 120,
  );

  assert.equal(await service.claimNext('instance-1'), null, 'future work should not be claimed early');
  rows[0].scheduledAt = new Date(Date.now() - 1000);
  const claimed = await service.claimNext('instance-1');
  assert.equal(claimed?.id, first.queueId);
  const rejectedRetry = await service.rescheduleOrReject(first.queueId, 'outreach_recipient_limit', 300);
  assert.equal(rejectedRetry.rescheduled, false);
  assert.equal(rows[0].status, 'FAILED');
  assert.equal(rows[0].reason, 'outbound_queue_wait_too_long');

  const cleared = await service.clear('instance-1');
  assert.equal(cleared.deletedCount, 2);
  assert.equal((await service.snapshot('instance-1')).pendingCount, 0);

  const recipient = '15551234567@s.whatsapp.net';
  const owner = '123@s.whatsapp.net';
  const linked = buildLinkedQueuePayload(recipient, owner, { messageId: 'album-stable' },
    { album: { expectedImageCount: 2 } }, value => value);
  const policy = { enabled: true, rateLimit: { instancePerMinute: 20, instancePerDay: 100, recipientPerMinute: 10, recipientPerDay: 50 } };
  const duplicateRace = await Promise.allSettled([
    service.enqueueLinked('instance-1', linked, 'minimum_interval', 1, policy),
    service.enqueueLinked('instance-1', linked, 'minimum_interval', 1, policy),
  ]);
  assert.equal(duplicateRace.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(duplicateRace.filter(result => result.status === 'rejected' && result.reason instanceof OutboundQueueDuplicateError).length, 1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, linkedQueueId('instance-1', linked.messageId));
  assert.deepEqual(rows[0].payload, linked);
  await assert.rejects(service.assertLinkedNotQueued('instance-1', linked.messageId), OutboundQueueDuplicateError);
  await service.assertLinkedNotQueued('instance-2', linked.messageId);
  await service.enqueueLinked('instance-2', linked, 'minimum_interval', 1, policy);
  assert.equal(rows.length, 2);
  assert.equal((await service.snapshot('instance-1')).pendingCount, 1);
  assert.equal((await service.snapshot('instance-2')).pendingCount, 1);
  rows[0].scheduledAt = new Date(Date.now() - 1000);
  const linkedClaim = await service.claimNext('instance-1');
  assert.equal(linkedClaim?.id, linkedQueueId('instance-1', linked.messageId));
  assert.deepEqual(linkedClaim?.payload, linked);
  assert.ok(linkedClaim);
  const oldClaim = { ...linkedClaim };
  await service.clear('instance-1');
  await service.enqueueLinked('instance-1', linked, 'minimum_interval', 1, policy);
  const replacement = rows.find(row => row.instanceId === 'instance-1');
  replacement.requestedAt = new Date(oldClaim.requestedAt.getTime() + 1000);
  replacement.scheduledAt = new Date(Date.now() - 1000);
  const newClaim = await service.claimNext('instance-1');
  assert.ok(newClaim);
  assert.equal(newClaim.id, oldClaim.id);
  assert.equal(await service.complete(oldClaim.id, oldClaim), false);
  assert.equal(await service.fail(oldClaim.id, 'stale failure', 'delivery_failed', oldClaim), false);
  assert.equal((await service.rescheduleOrReject(oldClaim.id, 'minimum_interval', 1, undefined, oldClaim)).claimLost, true);
  assert.equal(await service.complete(newClaim.id, newClaim), true);
  assert.equal((await service.snapshot('instance-1')).pendingCount, 0);
  assert.equal((await service.snapshot('instance-2')).pendingCount, 1);

  // A campaign admission must commit with its queue row, before a worker can observe it.
  const visible: any[] = [];
  let correlated: string | undefined;
  const transactionRepository = {
    ...repository,
    outboundMessageQueue: {
      ...repository.outboundMessageQueue,
      count: async () => 0,
      findMany: async () => [],
      findFirst: async () => null,
      deleteMany: async () => ({ count: 0 }),
    },
    $transaction: async (operation: any) => {
      const staged: any[] = [];
      let stagedCorrelation: string | undefined;
      const tx = {
        outboundMessageQueue: {
          create: async ({ data }: any) => {
            const row = { ...data, id: 'atomic-queue', status: 'PENDING' };
            staged.push(row);
            return row;
          },
        },
        correlate: (id: string) => { stagedCorrelation = id; },
      };
      const result = await operation(tx);
      visible.push(...staged);
      correlated = stagedCorrelation;
      return result;
    },
  };
  const atomicService = new OutboundMessageQueueService(transactionRepository as any);
  const params = ['atomic-instance', recipient, { number: '15551234567', text: 'Synthetic' }, 'minimum_interval', 1] as const;
  await assert.rejects(atomicService.enqueueText(...params, undefined, false, async (tx: any, id) => {
    assert.equal(visible.length, 0);
    tx.correlate(id);
    throw new Error('forced admission failure');
  }), /forced admission failure/);
  assert.equal(visible.length, 0);
  assert.equal(correlated, undefined);
  const atomic = await atomicService.enqueueText(...params, undefined, false, async (tx: any, id) => {
    assert.equal(visible.length, 0);
    tx.correlate(id);
  });
  assert.equal(visible.length, 1);
  assert.equal(correlated, atomic.queueId);

  console.log('outbound-message-queue-tests-pass');
}

void main();
