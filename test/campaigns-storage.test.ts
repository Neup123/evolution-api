import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveSenderOptOutThreshold } from '../src/campaigns/opt-out-rate';
import { type CampaignDatabase, PostgresCampaignStorage } from '../src/campaigns/postgres-storage';
import { countUnattributedSuppressions, hasUnattributedSuppression, inspectUnattributedOptOutHolds } from '../src/campaigns/sender-protection-adapter';
import { MemoryCampaignStorage } from '../src/campaigns/storage';
import type { CampaignSendRecord } from '../src/campaigns/model';

const phone = '+12025550123';
const at = '2026-01-01T00:00:00Z';
const reservation = (id: string, instanceId = 'a', campaignId = 'c'): CampaignSendRecord => ({
  id, instanceId, campaignId, phone, language: 'en', state: 'reserved', createdAt: at, updatedAt: at,
});

test('recipient sources merge without duplicate recipients or cross-campaign leakage', async () => {
  const store = new MemoryCampaignStorage();
  await store.upsertRecipient({ campaignId: 'c', phone, sources: ['imported'], variables: { name: 'Test' } });
  await store.upsertRecipient({ campaignId: 'c', phone, sources: ['contacts'], variables: {} });
  await store.upsertRecipient({ campaignId: 'other', phone, sources: ['imported'], variables: {} });
  const rows = await store.listRecipients('c');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].sources, ['imported', 'contacts']);
  assert.equal(rows[0].variables.name, 'Test');
  assert.equal((await store.listRecipients('other')).length, 1);
});

test('concurrent reservations and uncertain sends cannot cause a second send', async () => {
  const store = new MemoryCampaignStorage();
  assert.deepEqual(await Promise.all([store.reserve(reservation('1')), store.reserve(reservation('2', 'b'))]), [true, false]);
  assert.equal(await store.transition('1', 'reserved', 'dispatching', at), true);
  assert.equal(await store.transition('1', 'dispatching', 'uncertain', at), true);
  assert.equal(await store.transition('1', 'uncertain', 'released', at), false);
  assert.equal(await store.reserve(reservation('3', 'b')), false);
  assert.equal(await store.transition('1', 'uncertain', 'sent', at, 'message-1'), true);
  assert.equal((await store.listSends('c'))[0].sentAt, at);
  assert.equal(await store.transition('1', 'sent', 'delivered', at, 'different-message'), false);
  assert.equal((await store.listSends('c'))[0].instanceId, 'a');
});

test('only an undispatched released reservation allows reassignment', async () => {
  const store = new MemoryCampaignStorage();
  assert.equal(await store.reserve(reservation('1')), true);
  assert.equal(await store.transition('1', 'reserved', 'released', at), true);
  assert.equal(await store.reserve(reservation('2', 'b')), true);
});

test('global opt-out blocks a later campaign', async () => {
  const store = new MemoryCampaignStorage();
  await store.optOut({ phone, optedOutAt: at, sourceCampaignId: 'c' });
  assert.equal(await store.reserve(reservation('1', 'a', 'other')), false);
  assert.equal((await store.getOptOut(phone))?.sourceCampaignId, 'c');
});

test('idempotency replays original result and rejects conflicting requests', async () => {
  const store = new MemoryCampaignStorage();
  const request = { campaignId: 'c', operation: 'import' as const, key: 'k', requestFingerprint: 'hash', result: { count: 1 } };
  await store.recordIdempotency(request);
  assert.deepEqual(await store.recordIdempotency({ ...request, result: { count: 2 } }), request);
  await assert.rejects(store.recordIdempotency({ ...request, requestFingerprint: 'different' }), /Idempotency key reused/);
});

test('reply event deduplication and defensive copies', async () => {
  const store = new MemoryCampaignStorage();
  const reply = { id: 'r', campaignId: 'c', phone, instanceId: 'a', messageId: 'm', direction: 'inbound' as const, text: 'test', createdAt: at };
  assert.equal(await store.saveReply(reply), true);
  assert.equal(await store.saveReply({ ...reply, id: 'duplicate' }), false);
  const rows = await store.listReplies('c');
  rows[0].text = 'changed';
  assert.equal((await store.listReplies('c'))[0].text, 'test');
});

test('outcome changes emit one replacement event per change', async () => {
  const store = new MemoryCampaignStorage();
  await store.saveCampaign({ id: 'events', name: 'Synthetic', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all',
    defaultDailyCap: 1, routingRules: [], cooldownDays: 0, optOutKeywords: {},
    webhook: { targetUrl: 'https://example.invalid', signingSecret: 'synthetic' } });
  for (const [id, statusId] of [['1', 'won'], ['2', 'open']])
    await store.appendOutcome({ id, campaignId: 'events', phone: '+12025550123', statusId, markedBy: 'test', markedAt: '2026-01-01T00:00:00Z' });
  const events = await store.listWebhookEvents('events');
  assert.deepEqual(events.map(event => event.event), ['recipient.outcome_changed', 'recipient.outcome_changed']);
  assert.deepEqual(events.map(event => event.data.previousStatusId), [null, 'won']);
});


test('sender opt-out threshold resolver validates missing, strictly lower campaign and nonfinite cold policy', async () => {
  const values = (numberSetting: unknown, campaignSetting?: unknown) => {
    const row = resolveSenderOptOutThreshold(numberSetting, campaignSetting);
    return [row.numberThreshold, row.numberThresholdSource, row.threshold, row.thresholdSource];
  };
  assert.deepEqual(values(undefined), [5, 'default', 5, 'default']);
  assert.deepEqual(values(undefined, 2), [5, 'default', 2, 'campaign']);
  assert.deepEqual(values(undefined, 5), [5, 'default', 5, 'default']);
  assert.deepEqual(values(undefined, 25), [5, 'default', 5, 'default']);
  assert.deepEqual(values(7.5, 25), [7.5, 'number', 7.5, 'number']);
  assert.deepEqual(values(7.5, 7.5), [7.5, 'number', 7.5, 'number']);
  assert.deepEqual(values(7.5, 0.1), [7.5, 'number', 0.1, 'campaign']);
  assert.deepEqual(values(100, 100), [100, 'number', 100, 'number']);
  for (const invalid of [NaN, Infinity, -Infinity, 0, -0.1, 100.1, '5', null, [], {}, false]) {
    assert.deepEqual(values(invalid), [null, null, null, null]);
    assert.deepEqual(values(undefined, invalid), [5, 'default', null, null]);
    // Nonfinite JSON is normally refused or cannot persist, but the actual decision entry must
    // fail closed even if an old/broken settings adapter supplies it. No receipt/history read
    // or durable write happens before this cold invalid-policy refusal.
    let reads = 0;
    const db: CampaignDatabase = {
      async $queryRawUnsafe<T>(sql: string): Promise<T> {
        reads++;
        assert.match(sql, /SettingsTemplateBinding/);
        return [{ settings: { campaigns: { optOutPausePercent: invalid } } }] as unknown as T;
      },
      async $executeRawUnsafe() { throw new Error('invalid cold policy must not write'); },
    };
    assert.equal(await new PostgresCampaignStorage(db).senderProtection('synthetic-cold-number'), 'hold');
    assert.equal(reads, 1);
  }
});

test('sender opt-out evidence assessment rejects malformed database counts', async () => {
  const mockRows = (rows: unknown): CampaignDatabase => ({
    async $queryRawUnsafe<T>(): Promise<T> { return rows as T; },
    async $executeRawUnsafe() { throw new Error('assessment must be read only'); },
  });
  const protectedRow = { instanceId: 'a', legacyUntracked: false, observations: 1n, protectedObservations: 1n };
  assert.deepEqual(await inspectUnattributedOptOutHolds(mockRows([protectedRow]), 'a'), {
    present: true, blocked: false, holdActive: false, globalHoldActive: false,
    observations: 1, unresolvedIdentityObservations: 0,
  });
  assert.equal(await countUnattributedSuppressions(mockRows([{ count: 2n }]), 'a'), 2);
  assert.equal(await hasUnattributedSuppression(mockRows([{ found: true }]), 'a'), true);
  for (const invalid of [null, true, '1', NaN, -1, 0.1, BigInt(Number.MAX_SAFE_INTEGER) + 1n]) {
    assert.equal(await countUnattributedSuppressions(mockRows([{ count: invalid }]), 'a'), undefined);
    await assert.rejects(inspectUnattributedOptOutHolds(mockRows([{ ...protectedRow, observations: invalid }]), 'a'), /Invalid unattributed/);
    await assert.rejects(inspectUnattributedOptOutHolds(mockRows([{ ...protectedRow, protectedObservations: invalid }]), 'a'), /Invalid unattributed/);
  }
  for (const malformed of [[protectedRow, protectedRow], [{ ...protectedRow, instanceId: 'other' }],
    [{ ...protectedRow, legacyUntracked: 'false' }], [{ ...protectedRow, protectedObservations: 2n }]]) {
    await assert.rejects(inspectUnattributedOptOutHolds(mockRows(malformed), 'a'), /Invalid unattributed/);
  }
  for (const malformed of [[], [{ found: null }], [{ found: 0 }], [{ found: 'false' }]])
    await assert.rejects(hasUnattributedSuppression(mockRows(malformed), 'a'), /assessment unavailable/);
});
