import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sameStoredReceiptScope } from '../src/api/services/stored-message-receipt.service';
import {
  projectBaileysDefaultDisappearingMode,
  projectBaileysNewChatThreadCap,
} from '../src/utils/baileys-account-diagnostics';
import { boundedRead } from '../src/utils/bounded-read';
import { baileysAccountSelfDiagnosticErrorDetail } from '../src/validate/baileys.schema';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const owner = '15550000001@s.whatsapp.net';
const changedOwner = '15550000002@s.whatsapp.net';
const selfLid = '900001@lid';

function fixture(version = '7.4.0') {
  const calls: string[] = [];
  const flags = {
    nativeStatus: 'open',
    changeOwnerBeforeQuery: false,
    changeOwnerDuringQuery: false,
    changeInstanceDuringQuery: false,
    sameOwnerReconnect: false,
    sameOwnerSocketReplacement: false,
    timeout: false,
    nativeError: undefined as unknown,
    timer: { duration: 0, timestamp: 0 } as unknown,
    thread: {
      total_quota: -1,
      used_quota: 0,
      cycle_start_timestamp: '000123',
      server_sent_timestamp: '18446744073709551615',
      capping_status: 'NONE',
      ote_status: 'ELIGIBLE',
      mv_status: 'NOT_ACTIVE',
      ignored: 'unreviewed fixture value',
      get subscription_status() {
        throw new Error('Unreviewed subscription metadata must never be read');
      },
    } as unknown,
  };
  let service: any;
  let resolveLate: ((value: unknown) => void) | undefined;
  const observeNative = async (method: string, value: unknown) => {
    calls.push(method);
    if (flags.changeOwnerDuringQuery) {
      socket.user.id = changedOwner.replace('@', ':1@');
      service.instance.wuid = changedOwner;
    }
    if (flags.changeInstanceDuringQuery) service.instanceId = 'different-fixture-instance';
    if (flags.sameOwnerReconnect) {
      flags.nativeStatus = 'connecting';
      service.sendReadinessGeneration++;
    }
    if (flags.sameOwnerSocketReplacement) service.client = { ...socket };
    if (flags.nativeError !== undefined) throw flags.nativeError;
    if (flags.timeout)
      return new Promise<unknown>((resolve) => {
        resolveLate = resolve;
      });
    return value;
  };
  const socket = {
    user: { id: owner.replace('@', ':1@'), lid: selfLid },
    getStatus: () => flags.nativeStatus,
    async fetchDefaultDisappearingMode() {
      assert.equal(this, socket);
      return observeNative('fetchDefaultDisappearingMode', flags.timer);
    },
    async fetchNewChatThreadCap() {
      assert.equal(this, socket);
      return observeNative('fetchNewChatThreadCap', flags.thread);
    },
  };
  const Fixture = fixtureClass(
    path,
    'BaileysStartupService',
    [
      'storedReceiptScope',
      'failBaileysAccountDiagnostic',
      'readBaileysAccountDiagnostic',
      'baileysFetchDefaultDisappearingMode',
      'baileysFetchNewChatThreadCap',
    ],
    {
      BAILEYS_VERSION: version,
      TARGET_NATIVE_BAILEYS_VERSION: '7.4.0',
      sameStoredReceiptScope,
      projectBaileysDefaultDisappearingMode,
      projectBaileysNewChatThreadCap,
      baileysAccountSelfDiagnosticErrorDetail,
      // Actual bounded helper; only shorten the simulated timeout so this
      // fixture never waits 60 seconds. Assert the production deadline.
      boundedRead: (operation: (signal: AbortSignal) => Promise<unknown>, ms: number, message: string) => {
        assert.equal(ms, 60_000);
        if (flags.changeOwnerBeforeQuery) {
          socket.user.id = changedOwner.replace('@', ':1@');
          service.instance.wuid = changedOwner;
        }
        return boundedRead(operation, flags.timeout ? 5 : ms, message);
      },
    },
  );
  service = Object.assign(new Fixture(), {
    client: socket,
    instance: { wuid: owner },
    instanceId: 'synthetic-instance',
    sendReadinessGeneration: 7,
    endSession: false,
    nativeStopping: false,
    // These are current-account READS, not send eligibility checks or
    // alternate local-cache/DB reads. None may execute in this fixture.
    isSendReady: () => {
      throw new Error('Send readiness is not account-read authority');
    },
    localSettings: {
      get() {
        throw new Error('No local fallback');
      },
    },
    prismaRepository: {
      get accountSettings() {
        throw new Error('No archive/cache fallback');
      },
    },
  });
  return { service, socket, flags, calls, finishLate: (value: unknown) => resolveLate?.(value) };
}

const refusal =
  (code: string, status = 400) =>
  (error: any) =>
    error?.status === status &&
    error?.message?.[0]?.code === code &&
    error?.message?.[0]?.retryable === false &&
    !JSON.stringify(error).includes('private provider');

test('7.4 account self diagnostics use one current-owner native read and minimize observed values', async () => {
  const f = fixture();
  assert.deepEqual(await f.service.baileysFetchDefaultDisappearingMode(), {
    method: 'fetchDefaultDisappearingMode',
    result: { duration: 0, timestamp: 0 },
  });
  assert.deepEqual(await f.service.baileysFetchNewChatThreadCap(), {
    method: 'fetchNewChatThreadCap',
    result: {
      total_quota: -1,
      used_quota: 0,
      cycle_start_timestamp: '000123',
      server_sent_timestamp: '18446744073709551615',
      capping_status: 'NONE',
      ote_status: 'ELIGIBLE',
      mv_status: 'NOT_ACTIVE',
    },
  });
  assert.deepEqual(f.calls, ['fetchDefaultDisappearingMode', 'fetchNewChatThreadCap']);

  const empty = fixture();
  empty.flags.timer = { duration: 0 }; // timestamp missing: never infer a disabled timer
  empty.flags.thread = { total_quota: null, subscription_status: { status: 'private provider' } };
  await assert.rejects(
    empty.service.baileysFetchDefaultDisappearingMode(),
    refusal('account_self_diagnostic_unverified'),
  );
  await assert.rejects(empty.service.baileysFetchNewChatThreadCap(), refusal('account_self_diagnostic_unverified'));
  assert.deepEqual(empty.calls, ['fetchDefaultDisappearingMode', 'fetchNewChatThreadCap']);

  // Exact reviewed native absent-result exceptions are unverified, not off,
  // unlimited, or a retry signal; other raw query failure is unavailable.
  const nativeMissing = fixture();
  nativeMissing.flags.nativeError = Object.assign(new Error('missing the disappearing mode in query response'), {
    output: { statusCode: 502 },
  });
  await assert.rejects(
    nativeMissing.service.baileysFetchDefaultDisappearingMode(),
    refusal('account_self_diagnostic_unverified'),
  );
  nativeMissing.flags.nativeError = Object.assign(new Error('WhatsApp gave no limit of new chats'), {
    output: { statusCode: 502 },
  });
  await assert.rejects(
    nativeMissing.service.baileysFetchNewChatThreadCap(),
    refusal('account_self_diagnostic_unverified'),
  );
  const error = fixture();
  error.flags.nativeError = Object.assign(new Error('private provider payload and account identifier'), {
    output: { statusCode: 403, data: 'private provider response' },
  });
  await assert.rejects(error.service.baileysFetchNewChatThreadCap(), refusal('account_self_diagnostic_unavailable'));
  assert.equal(error.calls.length, 1);

  const old = fixture('7.3.1');
  await assert.rejects(
    old.service.baileysFetchDefaultDisappearingMode(),
    refusal('account_self_diagnostic_unavailable'),
  );
  assert.deepEqual(old.calls, []);
  const closed = fixture();
  closed.flags.nativeStatus = 'close';
  await assert.rejects(closed.service.baileysFetchNewChatThreadCap(), refusal('account_self_diagnostic_unavailable'));
  assert.deepEqual(closed.calls, []);
  const unsupported = fixture();
  delete unsupported.socket.fetchDefaultDisappearingMode;
  await assert.rejects(
    unsupported.service.baileysFetchDefaultDisappearingMode(),
    refusal('account_self_diagnostic_unavailable'),
  );
  assert.deepEqual(unsupported.calls, []);

  const changedBefore = fixture();
  changedBefore.flags.changeOwnerBeforeQuery = true;
  await assert.rejects(
    changedBefore.service.baileysFetchDefaultDisappearingMode(),
    refusal('account_self_diagnostic_owner_changed', 409),
  );
  assert.deepEqual(changedBefore.calls, []);
  const changedDuring = fixture();
  changedDuring.flags.changeOwnerDuringQuery = true;
  await assert.rejects(
    changedDuring.service.baileysFetchNewChatThreadCap(),
    refusal('account_self_diagnostic_owner_changed', 409),
  );
  assert.equal(changedDuring.calls.length, 1);
  const changedInstance = fixture();
  changedInstance.flags.changeInstanceDuringQuery = true;
  await assert.rejects(
    changedInstance.service.baileysFetchDefaultDisappearingMode(),
    refusal('account_self_diagnostic_owner_changed', 409),
  );
  assert.equal(changedInstance.calls.length, 1);

  for (const kind of ['sameOwnerReconnect', 'sameOwnerSocketReplacement'] as const) {
    const reconnect = fixture();
    reconnect.flags[kind] = true;
    await assert.rejects(
      reconnect.service.baileysFetchNewChatThreadCap(),
      refusal('account_self_diagnostic_unavailable'),
    );
    assert.equal(reconnect.calls.length, 1);
  }

  const timeout = fixture();
  timeout.flags.timeout = true;
  await assert.rejects(
    timeout.service.baileysFetchDefaultDisappearingMode(),
    refusal('account_self_diagnostic_unavailable'),
  );
  assert.equal(timeout.calls.length, 1);
  timeout.finishLate({ duration: 60, timestamp: 1 });
  await Promise.resolve();
  assert.equal(timeout.calls.length, 1);
});
