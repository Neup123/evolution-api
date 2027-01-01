import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

import { getBinaryNodeChild, getBinaryNodeChildren, S_WHATSAPP_NET } from 'baileys';
import {
  buildPrivacyExceptionsQuery,
  parsePrivacyExceptions,
  refusalCode,
} from 'baileys/lib/Utils/privacy-exceptions.js';

import { sameStoredReceiptScope } from '../src/api/services/stored-message-receipt.service';
import { projectBaileysPrivacyExceptions } from '../src/utils/baileys-privacy-exceptions';
import { boundedRead } from '../src/utils/bounded-read';
import {
  isReviewedNativePrivacyExceptionReader,
  reviewedNativePrivacyExceptionReaderSha256,
} from '../src/utils/native-privacy-exception-guard';
import { baileysPrivacyExceptionReadErrorDetail, parseBaileysPrivacyExceptions } from '../src/validate/baileys.schema';
import { fixtureClass } from './helpers/production-method-fixture';

// The root project uses Boom 10; the native package is pinned to Boom 9.
// Use the exact native dependency so its refusalCode instanceof check is real.
const { Boom } = createRequire(join(process.cwd(), 'node_modules/baileys/package.json'))(
  '@hapi/boom',
) as typeof import('@hapi/boom');

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const owner = '15550000001@s.whatsapp.net';
const nextOwner = '15550000002@s.whatsapp.net';
const selfLid = '900001@lid';
const primaryLid = '900002@lid';
const primaryPn = '15550000003@s.whatsapp.net';
const rawAlias = '15550000004@s.whatsapp.net';
const privateMarker = 'synthetic-private-log-value';
const versionToken = 'synthetic-version-not-public';

async function exactNativeArrows() {
  // Native patch script has a guarded CLI entry point. Import it without
  // executing an installation or writing node_modules.
  const patch = await import(pathToFileURL(join(process.cwd(), 'scripts/patch-baileys-stable-pairing.mjs')).href);
  const bytes = readFileSync(join(process.cwd(), 'node_modules/baileys/lib/Socket/chats.js'), 'utf8');
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const originalBlock = patch.stablePrivacyExceptionsOriginalBlock as string;
  const patchedBlock = patch.stablePrivacyExceptionsPatchedBlock as string;
  const original = bytes.includes(patchedBlock) ? bytes.replace(patchedBlock, originalBlock) : bytes;
  // Exact official 7.4 emitted file, whether this isolated test tree is
  // before or after postinstall. No guessed snippets or partial patch proof.
  assert.equal(hash(original), patch.stablePrivacyExceptionsOriginalFileSha256);
  const patched = patch.patchStablePrivacyExceptions(original, '7.4.0');
  assert.equal(hash(patched), patch.stablePrivacyExceptionsPatchedFileSha256);
  assert.equal(patched, original.replace(originalBlock, patchedBlock));
  assert.equal(patch.patchStablePrivacyExceptions(patched, '7.4.0'), patched);
  assert.equal(patch.patchStablePrivacyExceptions(original, '7.3.1'), original);
  assert.throws(() => patch.patchStablePrivacyExceptions(original + '\n// unknown source', '7.4.0'));
  assert.throws(() =>
    patch.patchStablePrivacyExceptions(original.replace(originalBlock, patchedBlock + originalBlock), '7.4.0'),
  );
  if (bytes.includes(patchedBlock)) assert.equal(bytes, patched);
  const arrow = (block: string) => block.slice('    const fetchPrivacyExceptions = '.length).trim().replace(/;$/, '');
  assert.equal(hash(arrow(patchedBlock)), reviewedNativePrivacyExceptionReaderSha256);
  assert.equal(patch.stablePrivacyExceptionsPatchedFunctionSha256, reviewedNativePrivacyExceptionReaderSha256);
  return { patched: arrow(patchedBlock), original: arrow(originalBlock) };
}

function fixture(arrow: string, version = '7.4.0') {
  const calls: string[] = [];
  const learned: string[] = [];
  const logs: unknown[][] = [];
  const actualLogger = { level: 'fatal' };
  let service: any;
  let lateReject: ((reason: unknown) => void) | undefined;
  const flags = {
    refuseLid: false,
    refusalCode: 403,
    ownerChangeBeforeFallback: false,
    loggerChangeBeforeFallback: false,
    ownerChangeAfterReply: false,
    timeout: false,
    rejectMapping: false,
    response: 'valid' as
      | 'valid'
      | 'no-name'
      | 'wrong-name'
      | 'duplicates'
      | 'no-list'
      | 'no-version'
      | 'empty'
      | 'no-privacy',
  };

  const answer = (category: string) => {
    const list = {
      tag: 'list',
      attrs: {
        ...(flags.response !== 'no-name' ? { name: flags.response === 'wrong-name' ? 'other' : category } : {}),
        ...(flags.response !== 'no-version' ? { dhash: versionToken } : {}),
      },
      content:
        flags.response === 'empty'
          ? []
          : [
              { tag: 'user', attrs: { jid: primaryLid, pn_jid: rawAlias, username: privateMarker } },
              { tag: 'user', attrs: { jid: primaryPn } },
            ],
    };
    return {
      tag: 'iq',
      attrs: { type: 'result' },
      content:
        flags.response === 'no-privacy'
          ? []
          : [
              {
                tag: 'privacy',
                attrs: { addressing_mode: 'lid' },
                content: flags.response === 'duplicates' ? [list, list] : flags.response === 'no-list' ? [] : [list],
              },
            ],
    };
  };
  const changeOwner = () => {
    socket.user.id = nextOwner.replace('@', ':1@');
    service.instance.wuid = nextOwner;
  };
  const query = async (node: any) => {
    const privacy = getBinaryNodeChild(node, 'privacy');
    const list = getBinaryNodeChild(privacy, 'list');
    const category = list.attrs.name;
    assert.equal(node.attrs.xmlns, 'privacy');
    assert.equal(node.attrs.type, 'get');
    assert.equal(list.attrs.value, 'contact_blacklist');
    const mode = privacy.attrs.addressing_mode === 'lid' ? 'lid' : 'pn';
    calls.push(mode + ':' + category);
    if (flags.timeout)
      return new Promise<never>((_resolve, reject) => {
        lateReject = reject;
      });
    if (mode === 'lid' && flags.refuseLid) {
      if (flags.ownerChangeBeforeFallback) changeOwner();
      if (flags.loggerChangeBeforeFallback) actualLogger.level = 'error';
      throw new Boom(privateMarker, { statusCode: flags.refusalCode, data: flags.refusalCode });
    }
    const result = answer(category);
    if (flags.ownerChangeAfterReply) changeOwner();
    return result;
  };
  // Exact installed native function body, wholly synthetic wire query and
  // learning sinks. No connected socket, real data or provider test.
  const fetchPrivacyExceptions = new Function(
    'query',
    'S_WHATSAPP_NET',
    'buildPrivacyExceptionsQuery',
    'refusalCode',
    'logger',
    'getBinaryNodeChildren',
    'Boom',
    'parsePrivacyExceptions',
    'learnUsernames',
    'learnLIDMappings',
    'return (' + arrow + ');',
  )(
    query,
    S_WHATSAPP_NET,
    buildPrivacyExceptionsQuery,
    refusalCode,
    {
      debug: (...args: unknown[]) => logs.push(args),
      warn: (...args: unknown[]) => logs.push(args),
    },
    getBinaryNodeChildren,
    Boom,
    parsePrivacyExceptions,
    () => learned.push('usernames'),
    async () => {
      learned.push('mappings');
      if (flags.rejectMapping) throw new Error(privateMarker);
    },
  );

  const socket = {
    user: { id: owner.replace('@', ':1@'), lid: selfLid },
    getStatus: () => 'open',
    fetchPrivacyExceptions,
  };
  const Fixture = fixtureClass(
    path,
    'BaileysStartupService',
    ['storedReceiptScope', 'failBaileysPrivacyExceptionRead', 'baileysFetchPrivacyExceptions'],
    {
      BAILEYS_VERSION: version,
      TARGET_NATIVE_BAILEYS_VERSION: '7.4.0',
      sameStoredReceiptScope,
      isReviewedNativePrivacyExceptionReader,
      projectBaileysPrivacyExceptions,
      parseBaileysPrivacyExceptions,
      baileysPrivacyExceptionReadErrorDetail,
      boundedRead: (operation: (signal: AbortSignal) => Promise<unknown>, ms: number, message: string) => {
        assert.equal(ms, 60_000);
        return boundedRead(operation, flags.timeout ? 5 : ms, message);
      },
    },
  );
  service = Object.assign(new Fixture(), {
    client: socket,
    instance: { wuid: owner, name: 'synthetic' },
    instanceId: 'synthetic-instance',
    sendReadinessGeneration: 7,
    endSession: false,
    nativeStopping: false,
    selectedProviderSocket: {
      socket,
      instanceId: 'synthetic-instance',
      nativeLogger: actualLogger,
      authStore: 'database',
      nativeLifecycleEnabled: true,
    },
    logBaileys: 'error', // Never infer eligibility from configured level.
    isSendReady: () => {
      throw new Error('Send readiness is not read authority');
    },
  });
  return {
    service,
    socket,
    flags,
    calls,
    learned,
    logs,
    actualLogger,
    rejectLate: (error: unknown) => lateReject?.(error),
  };
}

const input = { category: 'status' };
const refusal =
  (code: string, status = 400) =>
  (error: any) =>
    error?.status === status &&
    error?.message?.[0]?.code === code &&
    error?.message?.[0]?.retryable === false &&
    !JSON.stringify(error).includes(privateMarker) &&
    !JSON.stringify(error).includes(versionToken);

test('7.4 checked privacy exceptions attest the exact patch, fence native fallback and omit private learning', async () => {
  const arrows = await exactNativeArrows();
  const f = fixture(arrows.patched);
  assert.equal(isReviewedNativePrivacyExceptionReader(f.socket.fetchPrivacyExceptions), true);
  assert.deepEqual(await f.service.baileysFetchPrivacyExceptions(input), {
    method: 'fetchPrivacyExceptions',
    result: { category: 'status', observedExceptionIds: [primaryLid, primaryPn] },
  });
  assert.deepEqual(f.calls, ['lid:status']);
  assert.deepEqual(f.learned, []);
  assert.deepEqual(f.logs, []);

  const legacy = fixture(arrows.patched);
  legacy.flags.refuseLid = true;
  legacy.flags.rejectMapping = true;
  const raw = await legacy.socket.fetchPrivacyExceptions('profile');
  assert.deepEqual(legacy.calls, ['lid:profile', 'pn:profile']);
  assert.deepEqual(legacy.learned, ['usernames', 'mappings']);
  assert.equal(raw.dhash, versionToken);
  assert.equal(raw.users[0].phoneNumber, rawAlias);
  assert.deepEqual(legacy.logs, [
    ['privacy exceptions refused by LID, asking by phone number'],
    ['failed to store the LID mappings of the privacy exceptions'],
  ]);

  const fallback = fixture(arrows.patched);
  fallback.actualLogger.level = 'silent';
  fallback.flags.refuseLid = true;
  assert.deepEqual(await fallback.service.baileysFetchPrivacyExceptions({ category: 'last' }), {
    method: 'fetchPrivacyExceptions',
    result: { category: 'last', observedExceptionIds: [primaryLid, primaryPn] },
  });
  assert.deepEqual(fallback.calls, ['lid:last', 'pn:last']);
  assert.deepEqual(fallback.learned, []);
  assert.deepEqual(fallback.logs, [['privacy exceptions refused by LID, asking by phone number']]);

  const refused = fixture(arrows.patched);
  refused.flags.refuseLid = true;
  refused.flags.refusalCode = 429;
  await assert.rejects(
    refused.service.baileysFetchPrivacyExceptions(input),
    refusal('privacy_exception_read_unavailable'),
  );
  assert.deepEqual(refused.calls, ['lid:status']);
  assert.deepEqual(refused.learned, []);

  for (const kind of ['ownerChangeBeforeFallback', 'loggerChangeBeforeFallback', 'ownerChangeAfterReply'] as const) {
    const changed = fixture(arrows.patched);
    changed.flags[kind] = true;
    changed.flags.refuseLid = kind !== 'ownerChangeAfterReply';
    const ownerChanged = kind !== 'loggerChangeBeforeFallback';
    await assert.rejects(
      changed.service.baileysFetchPrivacyExceptions(input),
      refusal(
        ownerChanged ? 'privacy_exception_read_owner_changed' : 'privacy_exception_read_unavailable',
        ownerChanged ? 409 : 400,
      ),
    );
    assert.deepEqual(changed.calls, ['lid:status'], kind);
    assert.deepEqual(changed.learned, [], kind);
  }

  for (const kind of ['wrong-name', 'duplicates', 'no-list', 'no-version', 'no-privacy'] as const) {
    const unverified = fixture(arrows.patched);
    unverified.flags.response = kind;
    await assert.rejects(
      unverified.service.baileysFetchPrivacyExceptions(input),
      refusal('privacy_exception_read_unverified'),
    );
    assert.deepEqual(unverified.calls, ['lid:status'], kind);
    assert.deepEqual(unverified.learned, [], kind);
  }
  const contextual = fixture(arrows.patched);
  contextual.flags.response = 'no-name';
  assert.deepEqual(await contextual.service.baileysFetchPrivacyExceptions(input), {
    method: 'fetchPrivacyExceptions',
    result: { category: 'status', observedExceptionIds: [primaryLid, primaryPn] },
  });
  const empty = fixture(arrows.patched);
  empty.flags.response = 'empty';
  assert.deepEqual(await empty.service.baileysFetchPrivacyExceptions(input), {
    method: 'fetchPrivacyExceptions',
    result: { category: 'status', observedExceptionIds: [] },
  });
  assert.deepEqual(empty.learned, []);

  // The actual selected native logger, not an environment/config assertion,
  // and the exact patched callable must be proved before any privacy query.
  for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'unknown']) {
    const unsafe = fixture(arrows.patched);
    unsafe.actualLogger.level = level;
    unsafe.service.logBaileys = 'fatal';
    await assert.rejects(
      unsafe.service.baileysFetchPrivacyExceptions(input),
      refusal('privacy_exception_read_unavailable'),
    );
    assert.deepEqual(unsafe.calls, []);
  }
  const noLoggerProof = fixture(arrows.patched);
  delete noLoggerProof.service.selectedProviderSocket.nativeLogger;
  await assert.rejects(
    noLoggerProof.service.baileysFetchPrivacyExceptions(input),
    refusal('privacy_exception_read_unavailable'),
  );
  assert.deepEqual(noLoggerProof.calls, []);
  const unpatched = fixture(arrows.original);
  assert.equal(isReviewedNativePrivacyExceptionReader(unpatched.socket.fetchPrivacyExceptions), false);
  await assert.rejects(
    unpatched.service.baileysFetchPrivacyExceptions(input),
    refusal('privacy_exception_read_unavailable'),
  );
  assert.deepEqual(unpatched.calls, []);
  const old = fixture(arrows.patched, '7.3.1');
  await assert.rejects(old.service.baileysFetchPrivacyExceptions(input), refusal('privacy_exception_read_unavailable'));
  assert.deepEqual(old.calls, []);

  const timeout = fixture(arrows.patched);
  timeout.flags.timeout = true;
  await assert.rejects(
    timeout.service.baileysFetchPrivacyExceptions(input),
    refusal('privacy_exception_read_unavailable'),
  );
  timeout.rejectLate(new Boom(privateMarker, { statusCode: 403, data: 403 }));
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(timeout.calls, ['lid:status']);
  assert.deepEqual(timeout.learned, []);

  const invalid = fixture(arrows.patched);
  await assert.rejects(invalid.service.baileysFetchPrivacyExceptions({ ...input, jid: owner }));
  assert.deepEqual(invalid.calls, []);
});
