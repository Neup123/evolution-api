import assert from 'node:assert/strict';
import { test } from 'node:test';

import { dispatchHistoryOnce, prepareHistoryImport, requireHistoryMembership, validateHistoryImport, validateHistoryPolicy } from '../src/utils/group-history-control.ts';
import { selectGroupHistoryRows, validateHistorySelection } from '../src/utils/group-history-selection.ts';
import { fixtureClass } from './helpers/production-method-fixture.ts';

const request = { groupJid: '12@g.us', recipient: '456@lid', messageIds: ['local'], confirm: true };
const selection = { groupJid: '12@g.us', messageId: 'bundle-local', confirm: true };
const self = { id: '123@lid', admin: 'admin' };
const recipient = { id: '456@lid' };

function fixture() {
  const calls: string[] = [];
  const timestamp = Math.floor(Date.now() / 1000) - 60;
  const bytes = new Uint8Array(32);
  const rows = [{
    id: 'local', instanceId: 'i', key: { id: 'wa', fromMe: false, participant: '456@lid', remoteJid: '12@g.us' },
    messageType: 'conversation', message: { conversation: 'fixture' }, messageTimestamp: timestamp,
  }];
  const bundle = {
    id: 'bundle-local', instanceId: 'i', key: { id: 'bundle', fromMe: false, participant: '456@lid', remoteJid: '12@g.us' },
    messageTimestamp: timestamp,
    message: { messageHistoryBundle: { directPath: '/fixture', mediaKey: bytes, fileSha256: bytes, fileEncSha256: bytes,
      messageHistoryMetadata: { historyReceivers: ['123@lid'], messageCount: 1 } } },
  };
  let participants = [self, recipient];
  let bundleAvailable = true;
  let bundleReads = 0;
  let historyEnabled = true;
  let status = 'open';
  let afterMetadata: (() => void) | undefined;
  let onPresence: (() => void) | undefined;
  let afterClaim: (() => void) | undefined;
  let record: { state: string; count: number | null } | null = null;
  let sentPayload: unknown;
  const ledger = {
    claim: async () => { if (record) return false; record = { state: 'CLAIMED', count: null }; afterClaim?.(); return true; },
    read: async () => record,
    finish: async (_key: unknown, state: string, count: number | null) => { record = { state, count }; },
  };
  const socket = {
    user: { id: self.id },
    getStatus: () => status,
    groupMetadata: async (id: string) => {
      const current = { id, participants };
      afterMetadata?.();
      return current;
    },
    sendGroupHistory: async (_group: string, _receivers: string[], payload: unknown) => {
      calls.push('share'); sentPayload = payload; return { accepted: true };
    },
    importGroupHistoryBundle: async () => { calls.push('import'); return [{}]; },
    groupMemberShareHistoryMode: async () => { calls.push('policy'); },
    chatModify: async () => { calls.push('policy'); },
  };
  const Fixture = fixtureClass(
    'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts',
    'BaileysStartupService',
    ['checkHistoryControlEnabled', 'historyMembership', 'importSelectedGroupHistory', 'setGroupHistoryPolicy', 'shareSelectedGroupHistory'],
    {
      process: { env: { EVOLUTION_NATIVE_GROUP_HISTORY: 'true', EVOLUTION_NATIVE_GROUP_HISTORY_CONTROL: 'true' } },
      BAILEYS_VERSION: '7.2.4', TARGET_NATIVE_BAILEYS_VERSION: '7.2.4', BadRequestException: Error, TooManyRequestsException: Error,
      dispatchHistoryOnce, prepareHistoryImport, requireHistoryMembership, validateHistoryImport, validateHistoryPolicy,
      selectGroupHistoryRows, validateHistorySelection, groupHistoryImportLedger: () => ledger,
      hydrateMediaBytes: (value: Uint8Array) => value, proto: { WebMessageInfo: { fromObject: (value: unknown) => value } },
      boundedMediaRead: (invoke: () => Promise<unknown>) => invoke(),
    },
  );
  const service = Object.assign(new Fixture(), {
    client: socket, instanceId: 'i', endSession: false, nativeStopping: false, localSettings: { groupsIgnore: false },
    configService: { get: () => ({ SAVE_DATA: { HISTORIC: historyEnabled } }) },
    prismaRepository: { message: {
      findMany: async ({ where }: any) => {
        assert.equal(where.instanceId, 'i');
        return rows.filter((row) => where.id.in.includes(row.id));
      },
      findFirst: async ({ where }: any) => {
        assert.equal(where.instanceId, 'i'); assert.equal(where.id, 'bundle-local');
        bundleReads++;
        return bundleAvailable ? bundle : null;
      },
    } },
    settingsTemplates: { resolve: async () => undefined },
    outboundSafety: {
      begin: async () => ({ allowed: true, auditId: 'audit', delayMs: 0 }),
      sent: async () => { calls.push('sent'); },
      uncertain: async () => { calls.push('uncertain'); },
    },
    applyOutboundPresence: async () => { onPresence?.(); },
    nativeSendGate: { run: (invoke: () => Promise<unknown>) => invoke() },
    sendDeadlineMs: () => 10_000, instanceMinimumGapMs: () => 0,
    serializeBaileysApiValue: (value: unknown) => value,
    logger: { warn: () => {} },
  });
  return { service, calls, rows, socket,
    removeRecipient: () => { participants = [self]; },
    removeAdmin: () => { participants = [{ id: self.id }, recipient] as typeof participants; },
    purgeBundle: () => { bundleAvailable = false; },
    disableHistory: () => { historyEnabled = false; },
    close: () => { status = 'closed'; },
    onPresence: (fn: () => void) => { onPresence = fn; },
    afterClaim: (fn: () => void) => { afterClaim = fn; },
    afterMetadata: (fn: () => void) => { afterMetadata = fn; },
    get record() { return record; }, get sentPayload() { return sentPayload; }, get bundleReads() { return bundleReads; },
  };
}

test('share sends only selected current records through the safety path', async () => {
  const f = fixture();
  f.rows.push({ ...f.rows[0], id: 'other', message: { conversation: 'unselected' } });
  await f.service.shareSelectedGroupHistory(request);
  assert.deepEqual(f.calls, ['share', 'sent']);
  assert.deepEqual(f.sentPayload, [{ key: f.rows[0].key, message: f.rows[0].message, messageTimestamp: f.rows[0].messageTimestamp }]);
});

test('share refuses initially unauthorized caller and recipient without native dispatch', async () => {
  for (const change of [(f: ReturnType<typeof fixture>) => f.removeAdmin(), (f: ReturnType<typeof fixture>) => f.removeRecipient()]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.service.shareSelectedGroupHistory(request));
    assert.deepEqual(f.calls, []);
  }
});

test('purged selection, changed membership or closed socket during pacing cannot dispatch', async () => {
  for (const change of [
    (f: ReturnType<typeof fixture>) => { f.rows.length = 0; },
    (f: ReturnType<typeof fixture>) => f.removeRecipient(),
    (f: ReturnType<typeof fixture>) => f.close(),
    (f: ReturnType<typeof fixture>) => { f.service.nativeStopping = true; },
  ]) {
    const f = fixture();
    f.onPresence(() => change(f));
    await assert.rejects(f.service.shareSelectedGroupHistory(request), /reconcile/);
    assert.deepEqual(f.calls, ['uncertain']);
  }
});

test('import dispatches once, re-reads stored bundle and refuses purge after claim', async () => {
  const good = fixture();
  const first = await good.service.importSelectedGroupHistory(selection);
  const repeat = await good.service.importSelectedGroupHistory(selection);
  assert.equal(first.repeated, false);
  assert.equal(repeat.repeated, true);
  assert.deepEqual(good.calls, ['import']);
  assert.equal(good.bundleReads, 3);
  const purged = fixture();
  purged.afterClaim(purged.purgeBundle);
  await assert.rejects(purged.service.importSelectedGroupHistory(selection), /reconcile/);
  assert.deepEqual(purged.calls, []);
  assert.equal(purged.record?.state, 'UNCERTAIN');
  const disabled = fixture();
  disabled.afterClaim(disabled.disableHistory);
  await assert.rejects(disabled.service.importSelectedGroupHistory(selection), /reconcile/);
  assert.deepEqual(disabled.calls, []);
});

test('policy mutation refuses membership change and socket retirement after metadata read', async () => {
  for (const change of [
    (f: ReturnType<typeof fixture>) => f.removeAdmin(),
    (f: ReturnType<typeof fixture>) => { f.service.nativeStopping = true; },
  ]) {
    const f = fixture();
    let reads = 0;
    f.afterMetadata(() => { if (++reads === 1) change(f); });
    await assert.rejects(f.service.setGroupHistoryPolicy({ groupJid: '12@g.us', kind: 'default-share', enabled: false, confirm: true }), /reconcile/);
    assert.deepEqual(f.calls, []);
  }
  const f = fixture();
  for (const enabled of [true, false])
    assert.deepEqual(await f.service.setGroupHistoryPolicy({ groupJid: '12@g.us', kind: 'default-share', enabled, confirm: true }), { accepted: true, remoteStateVerified: false });
  assert.deepEqual(f.calls, ['policy', 'policy']);
});
