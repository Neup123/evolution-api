import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import type { AutomationSafetySettings } from '../src/api/dto/settings.dto';
import type { PrismaRepository } from '../src/api/repository/repository.service';
import {
  CHECKED_STORED_LOCATION_REQUEST,
  CHECKED_MANUAL_CAMPAIGN_REPLY,
  OutboundSafetyService,
  type StoredLocationRequestAdmission,
  type OutboundSafetyDecision,
} from '../src/api/services/outbound-safety.service';

const DAY = 86_400_000;
const target = '15550009991@s.whatsapp.net';
const otherTarget = '15550009992@s.whatsapp.net';
const request = { requestLocation: true };
const requestHash = createHash('sha256')
  .update(Buffer.from([0xff, 0x00]))
  .update('evolution:outbound:stored-location-request:v1')
  .digest('hex');

type AuditRow = {
  id: string;
  instanceId: string;
  recipient: string;
  messageType: string;
  messageHash: string | null;
  messageFingerprint: string | null;
  status: string;
  requestedAt: Date;
  sentAt: Date | null;
  reason?: string | null;
  recipientCategory?: string;
  providerMessageId?: string;
  delayMs?: number;
};

type Where = Record<string, unknown>;

/** Evaluate the real Prisma predicates rather than return predetermined
 * duplicates or zero counters. This is a mock of the repository, not a live
 * database or a proof of cross-process lock implementation. */
function matches(row: Record<string, unknown>, where: Where): boolean {
  const values = (value: unknown) => Array.isArray(value) ? value : [value];
  const comparable = (value: unknown) => value instanceof Date ? value.getTime() : value;
  const eq = (left: unknown, right: unknown) => comparable(left ?? null) === comparable(right ?? null);
  const compare = (left: unknown, right: unknown, op: string): boolean => {
    const a = comparable(left);
    const b = comparable(right);
    if (typeof a !== 'number' || typeof b !== 'number') return false;
    return op === 'lt' ? a < b : op === 'lte' ? a <= b : op === 'gt' ? a > b : a >= b;
  };
  return Object.entries(where).every(([field, condition]) => {
    if (field === 'AND') return values(condition).every((part) => matches(row, part as Where));
    if (field === 'OR') return values(condition).some((part) => matches(row, part as Where));
    if (field === 'NOT') return values(condition).every((part) => !matches(row, part as Where));
    const actual = row[field] ?? null;
    if (condition && typeof condition === 'object' && !(condition instanceof Date) && !Array.isArray(condition)) {
      return Object.entries(condition).every(([operator, expected]) => {
        if (operator === 'in') return Array.isArray(expected) && expected.some((value) => eq(actual, value));
        if (operator === 'notIn') return actual !== null && Array.isArray(expected) && !expected.some((value) => eq(actual, value));
        if (operator === 'not') {
          return expected === null ? actual !== null : actual !== null && !eq(actual, expected);
        }
        if (operator === 'equals') return eq(actual, expected);
        if (['lt', 'lte', 'gt', 'gte'].includes(operator)) return compare(actual, expected, operator);
        assert.fail(`Unsupported fixture predicate: ${operator}`);
      });
    }
    return eq(actual, condition);
  });
}

let serial = 0;
function fixture(duplicateWindow = 1, dormantAfterDays = 2) {
  const instanceId = `stored-location-safety-${++serial}`;
  const base = Date.now();
  const providerSeconds = Math.floor(base / 1000) - 30;
  const rows: AuditRow[] = [];
  const deleted: string[] = [];
  const trace: string[] = [];
  const duplicateQueries: Where[] = [];
  let lastInboundAt: Date | null = new Date(base - 1000);
  let numberPolicy: AutomationSafetySettings = {
    outreach: { enabled: false, dormantAfterDays },
    duplicate: { enabled: false, windowSeconds: duplicateWindow },
    failurePause: { enabled: false },
    audit: { retentionDays: 90 },
  };
  let protection: 'allowed' | 'paused' | 'hold' = 'allowed';
  let inTransaction = false;
  let locked = false;
  let beginning = false;
  let auditSerial = 0;
  let transactionCount = 0;
  const record = (row: AuditRow) => row as unknown as Record<string, unknown>;
  const requireLock = () => {
    assert.equal(inTransaction && locked, true, 'admission reads/writes must use the existing PG advisory lock');
  };
  const requireOutsideBegin = () => assert.equal(beginning, false, 'admission must not use nontransactional repository');
  const snapshot = ({ where }: { where: Where }) => rows.filter((row) => matches(record(row), where));
  const order = (result: AuditRow[], orderBy?: Record<string, string>) => {
    const [field, direction] = Object.entries(orderBy ?? {})[0] ?? [];
    if (!field) return result;
    return [...result].sort((a, b) => {
      const current = record(a)[field];
      const next = record(b)[field];
      const av = current instanceof Date ? current.getTime() : 0;
      const bv = next instanceof Date ? next.getTime() : 0;
      return direction === 'desc' ? bv - av : av - bv;
    });
  };
  const audit = (guard: () => void) => ({
    count: async (args: { where: Where }) => { guard(); return snapshot(args).length; },
    findFirst: async (args: { where: Where; orderBy?: Record<string, string> }) => {
      guard();
      if (args.where.messageType === 'request_location') duplicateQueries.push(args.where);
      return order(snapshot(args), args.orderBy)[0] ?? null;
    },
    findMany: async (args: { where: Where; orderBy?: Record<string, string>; take?: number }) => {
      guard();
      if (args.where.messageType === 'request_location') duplicateQueries.push(args.where);
      return order(snapshot(args), args.orderBy).slice(0, args.take ?? rows.length);
    },
    findUnique: async ({ where }: { where: Where }) => {
      guard();
      return rows.find((row) => matches(record(row), where)) ?? null;
    },
    create: async ({ data }: { data: Omit<AuditRow, 'id' | 'requestedAt' | 'sentAt'> }) => {
      guard();
      trace.push(`audit:${data.status}`);
      const row = { ...data, id: `audit-${++auditSerial}`, requestedAt: new Date(), sentAt: null };
      rows.push(row);
      return row;
    },
    update: async ({ where, data }: { where: Where; data: Partial<AuditRow> }) => {
      guard();
      const row = rows.find((candidate) => matches(record(candidate), where));
      assert.ok(row);
      Object.assign(row, data);
      return row;
    },
    updateMany: async ({ where, data }: { where: Where; data: Partial<AuditRow> }) => {
      guard();
      const selected = rows.filter((row) => matches(record(row), where));
      for (const row of selected) Object.assign(row, data);
      return { count: selected.length };
    },
    deleteMany: async (args: { where: Where }) => {
      guard();
      const removed = snapshot(args);
      for (const row of removed) {
        rows.splice(rows.indexOf(row), 1);
        deleted.push(row.id);
      }
      return { count: removed.length };
    },
  });
  const engagement = (guard: () => void) => ({
    findUnique: async ({ where }: { where: Where }) => {
      guard();
      assert.deepEqual(where, { instanceId_recipient: { instanceId, recipient: target } });
      trace.push('engagement');
      return lastInboundAt ? { lastInboundAt, lastOutreachAt: null } : null;
    },
    count: async () => assert.fail('location request must not count or reserve new outreach'),
    upsert: async () => assert.fail('location request must not create an outreach claim'),
    updateMany: async () => assert.fail('location request must not rewrite relationship activity'),
  });
  const settings = {
    findUnique: async ({ where }: { where: Where }) => {
      assert.deepEqual(where, { instanceId_scope_target: { instanceId, scope: 'instance', target: '' } });
      return { Template: { settings: { automationSafety: numberPolicy } } };
    },
  };
  const transaction = {
    settingsTemplateBinding: settings,
    recipientEngagement: engagement(requireLock),
    outboundMessageAudit: audit(requireLock),
    $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
      assert.equal(inTransaction, true);
      if (sql === 'SELECT pg_advisory_xact_lock(hashtextextended($1, 1689002))::text') {
        assert.deepEqual(args, [instanceId]);
        assert.equal(locked, false);
        locked = true;
        trace.push('lock');
        return [];
      }
      requireLock();
      if (sql.includes("to_regclass('campaigns.media_audit_provenance')")) return [{ available: false }];
      if (sql.includes('FROM "OutboundOutreachClaim"')) return [];
      assert.fail('Unexpected SQL in stored location fixture');
    },
    $executeRawUnsafe: async () => assert.fail('location request must not write an outreach claim'),
  };
  const repository = {
    settingsTemplateBinding: settings,
    recipientEngagement: engagement(requireOutsideBegin),
    outboundMessageAudit: audit(requireOutsideBegin),
    $transaction: async (action: (tx: typeof transaction) => Promise<unknown>, options: { timeout: number }) => {
      assert.equal(inTransaction, false);
      assert.equal(options.timeout, 15000);
      inTransaction = true;
      locked = false;
      transactionCount++;
      const originalRows = rows.map((row) => ({ row, before: { ...row } }));
      const originalDeleted = [...deleted];
      try {
        const result = await action(transaction);
        assert.equal(locked, true);
        return result;
      } catch (error) {
        // Model atomic rollback for this repository double: no simulated
        // PENDING reservation becomes SENT when the transaction rejected.
        rows.splice(0, rows.length, ...originalRows.map(({ row, before }) => {
          for (const key of Object.keys(row)) if (!Object.hasOwn(before, key)) delete record(row)[key];
          Object.assign(row, before);
          return row;
        }));
        deleted.splice(0, deleted.length, ...originalDeleted);
        trace.push('rollback');
        throw error;
      } finally {
        inTransaction = false;
        locked = false;
      }
    },
  };
  const service = new OutboundSafetyService(repository as unknown as PrismaRepository, async (id, repo) => {
    requireLock();
    assert.equal(id, instanceId);
    assert.equal(repo, transaction);
    trace.push('protection');
    return protection;
  });
  const admission = (timestamp = providerSeconds): StoredLocationRequestAdmission => ({
    marker: CHECKED_STORED_LOCATION_REQUEST,
    inboundTimestamp: timestamp,
  });
  const begin = async (
    proof: StoredLocationRequestAdmission | undefined = admission(),
    options: { content?: unknown; rawPolicy?: AutomationSafetySettings; recipient?: string; service?: OutboundSafetyService } = {},
  ) => {
    beginning = true;
    try {
      return await (options.service ?? service).begin(instanceId, options.recipient ?? target, options.content ?? request,
        options.rawPolicy ?? numberPolicy, undefined, undefined, undefined, proof);
    } finally {
      beginning = false;
    }
  };
  const seed = (patch: Partial<AuditRow>) => {
    const row: AuditRow = {
      id: `seed-${++auditSerial}`, instanceId, recipient: target, messageType: 'request_location',
      messageHash: requestHash, messageFingerprint: null, requestedAt: new Date(base - 1000),
      sentAt: null, status: 'PENDING', ...patch,
    };
    rows.push(row);
    return row;
  };
  return {
    instanceId, base, providerSeconds, rows, deleted, trace, duplicateQueries, service, repository, admission, begin, seed,
    numberPolicy: () => numberPolicy,
    setNumberPolicy: (next: AutomationSafetySettings) => { numberPolicy = next; },
    setInbound: (next: Date | null) => { lastInboundAt = next; },
    setProtection: (next: 'allowed' | 'paused' | 'hold') => { protection = next; },
    transactionCount: () => transactionCount,
  };
}

function denied(decision: OutboundSafetyDecision, code: string) {
  assert.ok(!decision.allowed, 'the request must not be admitted');
  assert.equal(decision.code, code);
  return decision;
}

test('stored location request safety retains warm-only, semantic duplicate and unresolved reservation', async () => {
  const previousProvider = process.env.DATABASE_PROVIDER;
  process.env.DATABASE_PROVIDER = 'postgresql';
  try {
    const misuse = fixture();
    for (const content of [{ requestLocation: false }, { requestLocation: true, text: 'extra' }]) {
      denied(await misuse.begin(misuse.admission(), { content }), 'stored_location_request_unavailable');
    }
    for (const recipient of ['15550009991@lid', '123456@g.us', '+15550009991@s.whatsapp.net']) {
      denied(await misuse.begin(misuse.admission(), { recipient }), 'stored_location_request_unavailable');
    }
    denied(await misuse.begin({ marker: Symbol('not-the-private-marker'), inboundTimestamp: misuse.providerSeconds } as unknown as StoredLocationRequestAdmission),
      'stored_location_request_unavailable');
    denied(await misuse.service.begin(misuse.instanceId, target, request, misuse.numberPolicy(), 50,
      undefined, undefined, misuse.admission()), 'stored_location_request_unavailable');
    denied(await misuse.service.begin(misuse.instanceId, target, request, misuse.numberPolicy(), undefined,
      undefined, CHECKED_MANUAL_CAMPAIGN_REPLY, misuse.admission()), 'stored_location_request_unavailable');
    assert.equal(misuse.transactionCount(), 0);
    assert.equal(misuse.rows.length, 0);

    const cold = fixture();
    cold.setInbound(null);
    denied(await cold.begin(), 'stored_location_request_engagement_unproven');
    assert.equal(cold.rows.some((row) => row.status === 'PENDING'), false);
    assert.equal(cold.transactionCount(), 1);
    assert.deepEqual(cold.trace.slice(0, 3), ['lock', 'protection', 'engagement']);

    const old = fixture();
    denied(await old.begin(old.admission(Math.floor(old.base / 1000) - 3 * DAY / 1000)), 'stored_location_request_engagement_unproven');
    denied(await old.begin(old.admission(Math.floor(old.base / 1000) + 3600)), 'stored_location_request_engagement_unproven');
    old.setInbound(new Date(old.base + DAY));
    denied(await old.begin(), 'stored_location_request_engagement_unproven');
    old.setInbound(new Date(old.base - 60_000));
    denied(await old.begin(), 'stored_location_request_engagement_unproven');
    assert.equal(old.rows.some((row) => row.status === 'PENDING'), false);

    const paused = fixture();
    paused.setProtection('paused');
    denied(await paused.begin(), 'sender_protection_hold');
    assert.equal(paused.rows.length, 0);
    const suppressed = fixture();
    denied(await suppressed.begin(suppressed.admission(), {
      rawPolicy: { ...suppressed.numberPolicy(), suppression: { recipients: [target] } },
    }), 'recipient_suppressed');
    assert.equal(suppressed.rows.some((row) => row.status === 'PENDING'), false);

    const warm = fixture();
    warm.setNumberPolicy({ ...warm.numberPolicy(), typing: { minMs: 1200, maxMs: 1200 } });
    const admitted = await warm.begin();
    assert.ok(admitted.allowed);
    const deadline = admitted.storedLocationEngagementDeadline;
    assert.ok(typeof deadline === 'number');
    assert.equal(deadline, warm.providerSeconds * 1000 + 2 * DAY);
    assert.equal(admitted.delayMs, 0);
    const pending = warm.rows.find((row) => row.id === admitted.auditId);
    assert.ok(pending);
    assert.equal(pending.status, 'PENDING');
    assert.equal(pending.recipientCategory, 'ENGAGED');
    assert.equal(pending.messageType, 'request_location');
    assert.equal(pending.messageHash, requestHash);
    assert.equal(pending.messageFingerprint, null);
    assert.equal(Object.keys(pending).some((key) => /body|content|text|parent|proof|inboundTimestamp/i.test(key)), false);
    assert.ok(warm.trace.indexOf('lock') < warm.trace.indexOf('audit:PENDING'));
    assert.equal(await warm.service.verifyStoredLocationRequestEngagement(warm.instanceId, target, warm.admission(),
      deadline, warm.numberPolicy()), deadline);
    await warm.service.finalizeStoredLocationRequest(warm.instanceId, target, admitted.auditId, 'SYNTHETIC-LOCATION-ACK', () => {});
    assert.equal(pending.status, 'SENT');
    assert.equal(pending.providerMessageId, 'SYNTHETIC-LOCATION-ACK');
    const recent = denied(await warm.begin(warm.admission(warm.providerSeconds + 1)), 'duplicate_message');
    assert.equal(recent.retryAfterSeconds, 30);
    // A changed proof timestamp (another warm incoming parent) never changes
    // the semantic reservation. New request permitted only after the floor.
    pending.requestedAt = new Date(warm.base - 50_000);
    pending.sentAt = new Date(warm.base - 45_000);
    const later = await warm.begin(warm.admission(warm.providerSeconds + 2));
    assert.ok(later.allowed);
    const laterAudit = warm.rows.find((row) => row.id === later.auditId);
    assert.equal(laterAudit?.messageHash, pending.messageHash);
    await warm.service.uncertain(warm.instanceId, later.auditId);
    denied(await warm.begin(), 'stored_location_request_reconciliation_required');
    assert.equal(laterAudit?.reason, 'delivery_unknown');

    // The location-specific terminal transition must keep the actual PENDING
    // reservation if owner proof disappears after the conditional SENT write
    // but before the advisory transaction commits.
    const rolledBack = fixture();
    const beforeFinalize = await rolledBack.begin();
    assert.ok(beforeFinalize.allowed);
    const rollbackRow = rolledBack.rows.find((row) => row.id === beforeFinalize.auditId);
    assert.ok(rollbackRow);
    let observedTentativeSent = false;
    await assert.rejects(rolledBack.service.finalizeStoredLocationRequest(
      rolledBack.instanceId, target, beforeFinalize.auditId, 'SYNTHETIC-ROLLBACK-ACK', () => {
        if (rollbackRow.status === 'SENT') {
          observedTentativeSent = true;
          throw new Error('Synthetic owner changed before transaction commit');
        }
      },
    ));
    assert.equal(observedTentativeSent, true);
    assert.equal(rollbackRow.status, 'PENDING');
    assert.equal(rollbackRow.sentAt, null);
    assert.equal(rollbackRow.providerMessageId, undefined);
    assert.ok(rolledBack.trace.includes('rollback'));
    denied(await rolledBack.begin(), 'stored_location_request_reconciliation_required');
    const unrelated = await rolledBack.service.begin(rolledBack.instanceId, target, { conversation: 'Synthetic ordinary text after hold' },
      rolledBack.numberPolicy());
    assert.ok(unrelated.allowed, 'the terminal path must release its process-local reservation once');
    await rolledBack.service.sent(rolledBack.instanceId, unrelated.auditId, 'SYNTHETIC-TEXT-AFTER-HOLD');

    const stricter = fixture(90);
    stricter.seed({ status: 'SENT', requestedAt: new Date(stricter.base - 130_000), sentAt: new Date(stricter.base - 60_000) });
    assert.equal(denied(await stricter.begin(), 'duplicate_message').retryAfterSeconds, 90);
    const existing = stricter.rows.filter((row) => row.status === 'SENT')[0];
    existing.sentAt = new Date(stricter.base - 120_000);
    stricter.seed({ recipient: otherTarget, status: 'PENDING' });
    stricter.seed({ messageType: 'text', status: 'PENDING', messageHash: requestHash });
    const outsideEffectiveWindow = await stricter.begin();
    assert.ok(outsideEffectiveWindow.allowed);
    await stricter.service.failed(stricter.instanceId, outsideEffectiveWindow.auditId, undefined, true);
    assert.ok(stricter.duplicateQueries.length >= 2);
    for (const where of stricter.duplicateQueries) {
      assert.equal(where.instanceId, stricter.instanceId);
      assert.equal(where.recipient, target);
      assert.equal(where.messageHash, requestHash);
    }

    const oldPending = fixture();
    const oldAt = new Date(oldPending.base - 100 * DAY);
    const pendingRow = oldPending.seed({ requestedAt: oldAt, status: 'PENDING' });
    const oldText = oldPending.seed({ requestedAt: oldAt, messageType: 'text', status: 'FAILED', reason: 'delivery_unknown' });
    const oldSent = oldPending.seed({ requestedAt: oldAt, status: 'SENT', sentAt: oldAt });
    const oldFailed = oldPending.seed({ requestedAt: oldAt, status: 'FAILED', reason: 'send_failed' });
    denied(await oldPending.begin(), 'stored_location_request_reconciliation_required');
    assert.ok(oldPending.rows.includes(pendingRow), 'old unresolved request cannot be removed by routine retention');
    assert.ok(oldPending.deleted.includes(oldText.id), 'the prior audit-retention behavior for non-request types is unchanged');
    assert.ok(oldPending.deleted.includes(oldSent.id));
    assert.ok(oldPending.deleted.includes(oldFailed.id));

    // An accepted send must survive from its actual sentAt through the max
    // supported one-day window, even if requestedAt crossed audit retention.
    const shortRetention = fixture(86_400);
    shortRetention.setNumberPolicy({ ...shortRetention.numberPolicy(), audit: { retentionDays: 1 } });
    const stillRecent = shortRetention.seed({
      requestedAt: new Date(shortRetention.base - 2 * DAY), status: 'SENT',
      sentAt: new Date(shortRetention.base - 20 * 3600_000),
    });
    assert.equal(denied(await shortRetention.begin(), 'duplicate_message').retryAfterSeconds, 86_400);
    assert.ok(shortRetention.rows.includes(stillRecent));

    for (const prior of [
      { status: 'FAILED', reason: 'delivery_unknown' },
      { status: 'FAILED', reason: null },
      { status: 'SENT', sentAt: null },
      { status: 'UNRECOGNIZED' },
    ]) {
      const unresolved = fixture();
      const row = unresolved.seed({ requestedAt: oldAt, ...prior });
      denied(await unresolved.begin(), 'stored_location_request_reconciliation_required');
      assert.ok(unresolved.rows.includes(row), 'unknown request outcome survives retention');
    }

    const final = fixture();
    const olderProof = final.admission(Math.floor(final.base / 1000) - 36 * 3600);
    const initial = await final.begin(olderProof);
    assert.ok(initial.allowed);
    const initialDeadline = initial.storedLocationEngagementDeadline;
    assert.ok(typeof initialDeadline === 'number');
    assert.equal(await final.service.verifyStoredLocationRequestEngagement(final.instanceId, target, olderProof, initialDeadline,
      final.numberPolicy()), initialDeadline);
    final.setNumberPolicy({ ...final.numberPolicy(), outreach: { enabled: false, dormantAfterDays: 1 } });
    assert.equal(await final.service.verifyStoredLocationRequestEngagement(final.instanceId, target, olderProof, initialDeadline,
      final.numberPolicy()), undefined);
    final.setNumberPolicy({ ...final.numberPolicy(), outreach: { enabled: false, dormantAfterDays: 3 } });
    assert.equal(await final.service.verifyStoredLocationRequestEngagement(final.instanceId, target, olderProof, initialDeadline,
      final.numberPolicy()), initialDeadline, 'a later looser policy cannot extend the admitted deadline');
    assert.equal(await final.service.verifyStoredLocationRequestEngagement(final.instanceId, target, olderProof, final.base - 1,
      final.numberPolicy()), undefined);
    final.setInbound(null);
    assert.equal(await final.service.verifyStoredLocationRequestEngagement(final.instanceId, target, olderProof, initialDeadline,
      final.numberPolicy()), undefined);
    await final.service.failed(final.instanceId, initial.auditId, undefined, true);

    const notPg = fixture();
    process.env.DATABASE_PROVIDER = 'mysql';
    denied(await notPg.begin(), 'stored_location_request_unavailable');
    assert.equal(notPg.transactionCount(), 0);
    assert.equal(notPg.rows.length, 0);
    process.env.DATABASE_PROVIDER = 'postgresql';
    const noTransaction = new OutboundSafetyService({
      ...notPg.repository, $transaction: undefined,
    } as unknown as PrismaRepository);
    denied(await notPg.begin(notPg.admission(), { service: noTransaction }), 'stored_location_request_unavailable');
    assert.equal(notPg.rows.length, 0);
    const noLock = new OutboundSafetyService({
      ...notPg.repository, $transaction: async (action: (tx: object) => Promise<unknown>) => action({}),
    } as unknown as PrismaRepository);
    denied(await notPg.begin(notPg.admission(), { service: noLock }), 'stored_location_request_unavailable');
    assert.equal(notPg.rows.length, 0);

    // Ordinary text remains the existing path, not a semantic location
    // request (no synthetic hidden text/hash/fingerprint or policy exemption).
    const ordinary = fixture();
    ordinary.setInbound(null);
    const plain = await ordinary.service.begin(ordinary.instanceId, target, { conversation: 'evolution:outbound:stored-location-request:v1' },
      ordinary.numberPolicy());
    assert.ok(plain.allowed);
    assert.equal(ordinary.rows.at(-1)?.messageType, 'text');
    assert.equal(ordinary.rows.at(-1)?.recipientCategory, 'NEW');
    assert.equal(ordinary.rows.at(-1)?.messageHash, createHash('sha256').update('evolution:outbound:stored-location-request:v1').digest('hex'));
    assert.notEqual(ordinary.rows.at(-1)?.messageHash, requestHash);
    assert.match(ordinary.rows.at(-1)?.messageFingerprint ?? '', /^[0-9a-f]{16}$/);
    await ordinary.service.sent(ordinary.instanceId, plain.auditId, 'SYNTHETIC-TEXT-ACK');
  } finally {
    if (previousProvider === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = previousProvider;
  }
});
