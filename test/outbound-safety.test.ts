import assert from 'node:assert/strict';
import Ajv from 'ajv';
import { settingsSchema } from '../src/validate/settings.schema';
import { textMessageSchema } from '../src/validate/message.schema';
import { presenceSchema } from '../src/validate/chat.schema';
import { boundedTypingDuration } from '../src/utils/typing-duration';

import {
  applyNumberOutreachLimit,
  calculateTypingDelay,
  CHECKED_MANUAL_CAMPAIGN_REPLY,
  createSimilarityFingerprint,
  extractOutboundText,
  fingerprintSimilarityPercent,
  isQuietHours,
  migrateLegacyAutomationSafety,
  normalizeDuplicateText,
  normalizeAutomationSafety,
  OutboundSafetyService,
} from '../src/api/services/outbound-safety.service';

async function main() {
  const migrated = migrateLegacyAutomationSafety({
    enabled: false,
    typing: { enabled: false, minMs: 1200, maxMs: 1800 },
    rateLimit: { instancePerHour: 7 },
    outreach: { enabled: true, newOrDormantRecipientsPerDay: 12 },
    duplicate: { enabled: true, windowSeconds: 90 },
    suppression: { recipients: ['+1 (555) 000-0000'] },
    failurePause: { enabled: true, threshold: 3 },
  });
  assert.equal('enabled' in migrated, false);
  assert.deepEqual([migrated.typing.enabled, migrated.typing.minMs, migrated.typing.maxMs], [true, 1200, 1800]);
  assert.equal(migrated.rateLimit.instancePerHour, 7);
  assert.equal(migrated.outreach.newOrDormantRecipientsPerDay, 12);
  assert.equal(migrated.duplicate.windowSeconds, 90);
  assert.deepEqual(migrated.suppression.recipients, ['15550000000']);
  assert.equal(migrated.failurePause.threshold, 3);
  assert.equal(migrated.audit.retentionDays, 90);
  const emptyMigration = migrateLegacyAutomationSafety({ enabled: false });
  assert.deepEqual([emptyMigration.typing.enabled, emptyMigration.typing.minMs, emptyMigration.typing.maxMs], [false, 0, 0]);
  assert.equal(emptyMigration.duplicate.enabled, true);
  assert.equal(emptyMigration.outreach.enabled, true);
  const ajv = new Ajv({ strict: false });
  const settings = ajv.compile(settingsSchema.properties!.automationSafety as any);
  assert.equal(settings({ enabled: false }), false, 'New payloads cannot contain the retired master switch');
  assert.equal(settings({ typing: { enabled: false, minMs: 1200, maxMs: 1800 } }), true, 'Legacy typing flag is accepted but not authoritative');
  assert.equal(calculateTypingDelay(40, migrateLegacyAutomationSafety({ typing: { enabled: false, minMs: 1200, maxMs: 1200 } }), () => 0.5), 1200);
  assert.equal(calculateTypingDelay(40, migrateLegacyAutomationSafety({}), () => 0.5), 0);
  const messageSchema = ajv.compile(textMessageSchema);
  const presence = ajv.compile(presenceSchema);
  for (const ms of [40000, 40001]) {
    const valid = ms === 40000;
    assert.equal(settings({ typing: { minMs: ms, maxMs: ms } }), valid);
    assert.equal(messageSchema({ number: '15551234567', text: 'Synthetic', delay: ms }), valid);
    assert.equal(presence({ number: '15551234567', presence: 'composing', delay: ms }), valid);
  }
  assert.equal(boundedTypingDuration(40000), 40000);
  assert.equal(boundedTypingDuration(40001), 40000);
  const message = {
    conversation: 'Keep https://example.com/A1 and code ZX-42 exactly unchanged.',
  };
  assert.equal(extractOutboundText(message), message.conversation);
  assert.equal(extractOutboundText({ interactive: { body: 'Native interactive body' } }), 'Native interactive body');
  assert.equal(extractOutboundText({ list: { title: 'Menu', body: 'Choose an option' } }), 'Menu\nChoose an option');
  assert.equal(normalizeDuplicateText('  HELLO\tWorld  '), 'hello world');
  const normalizedFingerprint = createSimilarityFingerprint('  HELLO\tWorld  ');
  assert.equal(normalizedFingerprint, createSimilarityFingerprint('hello world'));
  assert.equal(normalizedFingerprint?.length, 16);
  assert.equal(fingerprintSimilarityPercent(normalizedFingerprint!, normalizedFingerprint!), 100);
  assert.equal(fingerprintSimilarityPercent('invalid', normalizedFingerprint!), 0);

  const policy = normalizeAutomationSafety({
    enabled: true,
    typing: { minMs: 500, maxMs: 5000, charactersPerSecond: 10, jitterPercent: 10 },
  });
  assert.equal(calculateTypingDelay(20, policy, () => 0.5), 2000);
  assert.equal(calculateTypingDelay(1, policy, () => 0), 500);
  assert.equal(calculateTypingDelay(1000, policy, () => 1), 5000);

  const overnight = normalizeAutomationSafety({
    enabled: true,
    quietHours: { enabled: true, start: '22:00', end: '08:00', timeZone: 'UTC' },
  });
  assert.equal(isQuietHours(overnight, new Date('2026-09-14T23:00:00Z')), true);
  assert.equal(isQuietHours(overnight, new Date('2026-09-14T12:00:00Z')), false);

  const rows: any[] = [];
  const repository = {
    recipientEngagement: { findUnique: async () => null, count: async () => 0, upsert: async () => ({}) },
    outboundMessageAudit: {
      count: async () => 0,
      findFirst: async () => null,
      findMany: async () => [],
      create: async ({ data }: any) => {
        const row = { id: `audit-${rows.length + 1}`, requestedAt: new Date(), sentAt: null, ...data };
        rows.push(row);
        return row;
      },
      deleteMany: async () => ({ count: 0 }),
      update: async ({ where, data }: any) => {
        const row = rows.find(candidate => candidate.id === where.id);
        assert.ok(row);
        Object.assign(row, data);
        return row;
      },
    },
  } as any;
  const service = new OutboundSafetyService(repository);
  assert.equal(
    service.preflightBlockCode('15550000000@s.whatsapp.net', {
      enabled: true,
      suppression: { allowlistEnabled: true, allowedRecipients: ['15551111111'] },
    }),
    'recipient_not_allowed',
  );
  const blocked = await service.begin('instance-1', '15551234567@s.whatsapp.net', message, {
    enabled: true,
    suppression: { recipients: ['15551234567'] },
  });
  assert.deepEqual(blocked, { allowed: false, code: 'recipient_suppressed', retryAfterSeconds: undefined });
  assert.equal(rows[0].status, 'BLOCKED');
  assert.equal(rows[0].reason, 'recipient_suppressed');

  const notAllowed = await service.begin('instance-allowlist', '15550000000@s.whatsapp.net', message, {
    enabled: true,
    suppression: { allowlistEnabled: true, allowedRecipients: ['15551111111'] },
  });
  assert.deepEqual(notAllowed, { allowed: false, code: 'recipient_not_allowed', retryAfterSeconds: undefined });
  assert.equal(rows[1].reason, 'recipient_not_allowed');

  const disabled = await service.begin('instance-disabled', '15550000000@s.whatsapp.net', message, { enabled: false });
  assert.equal(disabled.allowed, true);
  assert.equal(rows.at(-1).status, 'PENDING');
  const legacyWait = await service.begin('instance-wait', '15550000000@s.whatsapp.net', message, {
    enabled: false,
    typing: { enabled: false, minMs: 1200, maxMs: 1200 },
  });
  assert.equal(legacyWait.allowed && legacyWait.delayMs, 1200);
  const legacyZero = await service.begin('instance-zero', '15550000000@s.whatsapp.net', message, {
    enabled: false,
    typing: { minMs: 0, maxMs: 0 },
  });
  assert.equal(legacyZero.allowed && legacyZero.delayMs, 0);
  const senderHold = new OutboundSafetyService(repository, async () => 'paused');
  assert.deepEqual(await senderHold.begin('instance-1', '15550000000@s.whatsapp.net', message, { enabled: false }),
    { allowed: false, code: 'sender_protection_hold' });
  assert.equal(rows.filter(row => row.status === 'PENDING').length, 3);
  const order: string[] = [];
  const transactional = { $transaction: async (action: any) => action({ $queryRawUnsafe: async () => { order.push('lock'); } }) } as any;
  const checked = new OutboundSafetyService(transactional, async (_id, tx) => { assert.ok(tx); order.push('protection'); return 'paused'; });
  assert.deepEqual(await checked.begin('locked-instance', '15550000000@s.whatsapp.net', message, { enabled: true }),
    { allowed: false, code: 'sender_protection_hold' });
  assert.deepEqual(order, ['lock', 'protection']);

  // Only the checked internal manual-reply capability exempts the campaign
  // sender state. Both hold and pause leave ordinary messages blocked, while
  // a manual reply still uses the normal audit, recipient policy and pacing.
  for (const protection of ['hold', 'paused'] as const) {
    let protectionChecks = 0;
    const manual = new OutboundSafetyService(repository, async () => { protectionChecks++; return protection; });
    const instanceId = 'manual-' + protection;
    const target = '15550000000@s.whatsapp.net';
    const typingPolicy = { typing: { minMs: 1500, maxMs: 1500 } };
    assert.deepEqual(await manual.begin(instanceId, target, message, typingPolicy),
      { allowed: false, code: 'sender_protection_hold' });
    const admitted = await manual.begin(instanceId, target, message, typingPolicy,
      undefined, undefined, CHECKED_MANUAL_CAMPAIGN_REPLY);
    assert.equal(admitted.allowed, true);
    assert.equal(admitted.allowed && admitted.delayMs, 1500);
    assert.equal(rows.at(-1).status, 'PENDING');
    assert.equal(rows.at(-1).instanceId, instanceId);
    if (admitted.allowed) await manual.sent(instanceId, admitted.auditId, 'manual-ack-' + protection);
    assert.equal(rows.at(-1).status, 'SENT');
    assert.equal(rows.at(-1).providerMessageId, 'manual-ack-' + protection);
    assert.equal(protectionChecks, 1, 'only ordinary admission reads the campaign sender protection');
    const suppressed = await manual.begin(instanceId, target, message, { suppression: { recipients: ['15550000000'] } },
      undefined, undefined, CHECKED_MANUAL_CAMPAIGN_REPLY);
    assert.deepEqual(suppressed, { allowed: false, code: 'recipient_suppressed', retryAfterSeconds: undefined });
    assert.equal(rows.at(-1).status, 'BLOCKED');
    assert.equal(protectionChecks, 1);
  }

  // The actual PostgreSQL admission branch keeps the same advisory lock and
  // still evaluates all ordinary safety/audit rules when the manual exception applies.
  const manualOrder: string[] = [];
  const manualTx = {
    ...repository,
    recipientEngagement: { ...repository.recipientEngagement, findUnique: async () => ({ lastInboundAt: new Date() }) },
    $queryRawUnsafe: async (sql: string) => {
      if (sql === "SELECT to_regclass('campaigns.media_audit_provenance') IS NOT NULL AS available")
        return [{ available: false }];
      assert.ok(sql.includes('pg_advisory_xact_lock'));
      manualOrder.push('lock');
      return [];
    },
  };
  const manualPg = new OutboundSafetyService({
    ...manualTx,
    $transaction: async (action: any) => action(manualTx),
  } as any, async (_id, tx) => {
    assert.equal(tx, manualTx);
    manualOrder.push('protection');
    return 'paused';
  });
  assert.deepEqual(await manualPg.begin('manual-pg', '15550000001@s.whatsapp.net', message),
    { allowed: false, code: 'sender_protection_hold' });
  assert.deepEqual(manualOrder, ['lock', 'protection']);
  const pgAdmission = await manualPg.begin('manual-pg', '15550000001@s.whatsapp.net', message,
    undefined, undefined, undefined, CHECKED_MANUAL_CAMPAIGN_REPLY);
  assert.equal(pgAdmission.allowed, true);
  assert.deepEqual(manualOrder, ['lock', 'protection', 'lock']);
  assert.equal(rows.at(-1).status, 'PENDING');
  if (pgAdmission.allowed) await manualPg.sent('manual-pg', pgAdmission.auditId, 'manual-pg-ack');
  assert.equal(rows.at(-1).status, 'SENT');

  const numberPolicy = { enabled: true, rateLimit: { instancePerHour: 2 }, outreach: { enabled: true } };
  const scopedPolicy = { enabled: true, rateLimit: { instancePerHour: 8 }, outreach: { enabled: true } };
  assert.equal(applyNumberOutreachLimit(scopedPolicy, numberPolicy, undefined, 50)?.rateLimit?.instancePerHour, 2);
  assert.equal(applyNumberOutreachLimit(scopedPolicy, numberPolicy, undefined, 50, 1)?.rateLimit?.instancePerHour, 1);
  assert.equal(applyNumberOutreachLimit(scopedPolicy, numberPolicy, undefined, 50, 20)?.rateLimit?.instancePerHour, 2);
  assert.equal(applyNumberOutreachLimit({ ...scopedPolicy, rateLimit: { instancePerHour: 1 } }, numberPolicy, undefined, 50)?.rateLimit?.instancePerHour, 1);
  // A scoped legacy switch-off must never relax an enabled number's limits.
  const inherited = normalizeAutomationSafety(applyNumberOutreachLimit(
    { enabled: false, rateLimit: { instancePerHour: 99 } },
    { enabled: true, rateLimit: { instancePerHour: 2 }, duplicate: { enabled: true, windowSeconds: 90 } },
    undefined,
    50,
  ));
  assert.equal(inherited.rateLimit.instancePerHour, 2);
  assert.equal(inherited.duplicate.enabled, true);
  assert.equal(inherited.duplicate.windowSeconds, 90);
  const legacyScopedWait = normalizeAutomationSafety(applyNumberOutreachLimit(
    { enabled: false, typing: { minMs: 1200, maxMs: 9000 } },
    { enabled: true, rateLimit: { instancePerHour: 2 } }, undefined, 50,
  ));
  assert.equal(legacyScopedWait.typing.minMs, 1200);
  assert.equal(legacyScopedWait.typing.maxMs, 9000);
  assert.equal(legacyScopedWait.rateLimit.instancePerHour, 2);
  const inheritedWait = normalizeAutomationSafety(applyNumberOutreachLimit(
    { enabled: false, typing: { enabled: false, minMs: 0, maxMs: 0 }, rateLimit: { minimumIntervalMs: 0 } },
    { enabled: false, typing: { enabled: false, minMs: 1500, maxMs: 1500 }, rateLimit: { minimumIntervalMs: 900 } },
    undefined, 50,
  ));
  assert.equal(calculateTypingDelay(40, inheritedWait, () => 0.5), 1500);
  assert.equal(inheritedWait.rateLimit.minimumIntervalMs, 900);
  const requestedAt = new Date(Date.now() - 5 * 60_000);
  const auditRows: any[] = [
    { instanceId: 'hour-fixture', recipient: 'a', status: 'SENT', requestedAt, sentAt: requestedAt },
    { instanceId: 'hour-fixture', recipient: 'b', status: 'PENDING', requestedAt },
  ];
  const hourlyRepository = {
    settingsTemplateBinding: { findUnique: async () => ({ Template: { settings: { automationSafety: numberPolicy, campaigns: { allowed: true, warmup: { startedAt: "2026-01-01T00:00:00Z", dailyCaps: [1000] } } } } }) },
    recipientEngagement: { findUnique: async () => null, count: async () => 0 },
    outboundMessageAudit: {
      deleteMany: async () => ({ count: 0 }),
      count: async ({ where }: any) => where.OR ? auditRows.filter(row => row.instanceId === where.instanceId && (row.status === 'PENDING' || (row.status === 'SENT' && row.sentAt >= where.OR[1].sentAt.gte) || (row.status === 'FAILED' && row.reason === 'delivery_unknown'))).length : auditRows.filter(row => row.instanceId === where.instanceId && (!where.recipient || row.recipient === where.recipient) && row.requestedAt >= where.requestedAt.gte && where.status.in.includes(row.status)).length,
      findFirst: async ({ where }: any) => where.sentAt ? auditRows.find(row => row.status === 'SENT' && row.sentAt >= where.sentAt.gte) : null,
      findMany: async () => [],
      create: async ({ data }: any) => { auditRows.push({ ...data, requestedAt: new Date() }); return { id: 'blocked-audit' }; },
    },
  } as any;
  const limited = await new OutboundSafetyService(hourlyRepository).begin('hour-fixture', '15550000001@s.whatsapp.net', message, scopedPolicy, 50);
  assert.equal(limited.allowed, false);
  if (!limited.allowed) { assert.equal(limited.code, 'instance_hourly_limit'); assert.ok(limited.retryAfterSeconds! > 0 && limited.retryAfterSeconds! <= 3600); }
  const manualNumberLimits = new OutboundSafetyService(hourlyRepository, async () => 'paused');
  const limitedManual = await manualNumberLimits.begin('hour-fixture', '15550000001@s.whatsapp.net', message, scopedPolicy,
    undefined, undefined, CHECKED_MANUAL_CAMPAIGN_REPLY);
  assert.equal(limitedManual.allowed, false);
  if (!limitedManual.allowed) assert.equal(limitedManual.code, 'instance_hourly_limit');
  // Even an internal misuse of the capability cannot exempt a campaign with its cap arguments.
  assert.deepEqual(await manualNumberLimits.begin('hour-fixture', '15550000001@s.whatsapp.net', message, scopedPolicy,
    50, 1, CHECKED_MANUAL_CAMPAIGN_REPLY), { allowed: false, code: 'sender_protection_hold' });
  auditRows[1].status = 'FAILED';
  auditRows[1].reason = 'delivery_unknown';
  const uncertain = await new OutboundSafetyService(hourlyRepository).begin('hour-fixture', '15550000002@s.whatsapp.net', message, scopedPolicy, 50);
  assert.equal(uncertain.allowed, false);
  if (!uncertain.allowed) assert.equal(uncertain.code, 'instance_hourly_limit');
  auditRows.splice(1);
  const campaignLimited = await new OutboundSafetyService(hourlyRepository).begin('hour-fixture', '15550000003@s.whatsapp.net', message, scopedPolicy, 50, 1);
  assert.equal(campaignLimited.allowed, false);
  if (!campaignLimited.allowed) assert.equal(campaignLimited.code, 'instance_hourly_limit');
  console.log('outbound-safety-tests-pass');
}

void main();
