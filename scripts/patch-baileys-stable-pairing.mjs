import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const STABLE = '7.4.0';
const BASELINE = '7.3.1';
function supportedVersion(version) {
  if (version !== STABLE && version !== BASELINE) throw new Error('Unsupported Baileys version: ' + version);
}
function replaceExact(source, before, after, label) {
  if (source.split(after).length === 2) return source;
  if (source.split(before).length !== 2) throw new Error('Unexpected stable ' + label + ' anchor');
  return source.replace(before, after);
}
const anchor = "if (linkCodeCompanionReg?.attrs.stage !== 'primary_hello')\n                    break;";
const guard = "if (!linkCodeCompanionReg || !getBinaryNodeChildBuffer(linkCodeCompanionReg, 'primary_identity_pub') || !getBinaryNodeChildBuffer(linkCodeCompanionReg, 'link_code_pairing_ref') || !getBinaryNodeChildBuffer(linkCodeCompanionReg, 'link_code_pairing_wrapped_primary_ephemeral_pub')) { break; }";

export function patchStablePairing(receiveSource, socketSource, version = STABLE) {
  supportedVersion(version);
  // Native upstream fixes replace local RC14 patches, but fail closed if the
  // published artifact does not contain the expected behavior.
  // 7.4 dispatches the same status handler through processNode rather
  // than the former handler table. Verify the actual new route, not a stale token.
  const statusRoute = version === STABLE
    ? "ws.on('CB:status', async (node) => {\n        await processNode('status', node, 'processing status', handleStatus);"
    : "['status', handleStatus]";
  for (const token of ["buildAckStanza(node, errorCode, authState.creds.me?.id)", statusRoute, "ws.on('CB:status'"]) {
    if (!receiveSource.includes(token)) throw new Error('Stable Baileys missing expected native receive guard: ' + token);
  }
  for (const token of ["CB:notification,type:companion_reg_refresh", "'pair-device-rotate-qr'"]) {
    if (!socketSource.includes(token)) throw new Error('Stable Baileys missing expected native pairing guard: ' + token);
  }
  if (receiveSource.split(anchor).length !== 2) throw new Error('Unexpected stable pairing source anchor');
  const index = receiveSource.indexOf(anchor) + anchor.length;
  const patchedAnchor = anchor + '\n                ' + guard;
  if (receiveSource.includes(patchedAnchor)) return receiveSource;
  const next = receiveSource.slice(index);
  if (!/^\r?\n\s*const ref = toRequiredBuffer\(getBinaryNodeChildBuffer\(linkCodeCompanionReg, 'link_code_pairing_ref'\)\);/.test(next)) {
    throw new Error('Unexpected stable pairing branch; manual inspection required');
  }
  return receiveSource.replace(anchor, patchedAnchor);
}

// In Node 24, upstream streams uploads through https.request, whose agent
// must implement the Node Agent interface, not Undici's fetch dispatcher.
// Evolution already configures both on the same socket. Keep fetch transport
// unchanged and retain the configured dispatcher as a fail-closed fallback
// if a standalone caller supplied no Node agent.
export function patchStableMediaTransport(source) {
  const start = source.indexOf('export const getWAUploadToServer = ');
  const end = source.indexOf('const getMediaRetryKey = ', start);
  if (start < 0 || end < 0) throw new Error('Unsupported stable media upload source');
  const body = source.slice(start, end);
  // 7.3.0 supports both dispatchers and Node agents natively. Preserve the
  // socket's top-level agent when no fetch dispatcher was supplied.
  const upstream730 = 'const agent = fetchAgent ?? options?.agent;';
  const guarded730 = 'const uploadAgent = fetchAgent ?? agent ?? options?.agent;';
  if (body.includes(upstream730) || body.includes(guarded730)) {
    for (const token of ['isFetchDispatcher(params.agent)', 'return uploadWithDispatcher(params)',
      'return uploadWithNodeHttp(params)', 'return uploadWithFetch(params)']) {
      if (!source.includes(token)) throw new Error('Unsupported stable media upload transport');
    }
    const config730 = '{ customUploadHosts, agent, fetchAgent, logger, options }';
    if (body.includes(guarded730)) {
      if (!source.slice(start, end).includes(config730) || !body.includes('assertUsableAgent(uploadAgent)') ||
          !body.includes('agent: uploadAgent')) throw new Error('Incomplete stable upload agent guard');
      return source;
    }
    if (body.split(upstream730).length !== 2 || body.split('assertUsableAgent(agent)').length !== 2 ||
        !/\n\s+agent\s*\n\s+\}, logger\)/.test(body)) throw new Error('Unexpected stable upload agent anchor');
    const patched = body.replace('{ customUploadHosts, fetchAgent, logger, options }', config730)
      .replace(upstream730, guarded730)
      .replace('assertUsableAgent(agent)', 'assertUsableAgent(uploadAgent)')
      .replace(/\n(\s+)agent(\s*\n\s+\}, logger\))/, '\n$1agent: uploadAgent$2');
    if (!patched.includes(config730) || !patched.includes('agent: uploadAgent')) throw new Error('Unexpected stable upload agent anchor');
    return source.slice(0, start) + patched + source.slice(end);
  }
  // Supported stable packages (7.3.1 and 7.4.0) use the dispatcher-aware
  // uploader above. An older or unexpectedly changed layout is not a
  // supported fallback; fail closed rather than silently patching it.
  throw new Error('Unsupported stable media upload agent layout');
}

// The native secret-store revoke already resolves the original author.
// Use that same canonical target for the emitted update instead of the
// admin/revoker's sender key. Retain the revoker in update.key.
export function patchStableRevokeTarget(source, version = STABLE) {
  supportedVersion(version);
  const start = source.indexOf('case proto.Message.ProtocolMessage.Type.REVOKE:');
  const end = source.indexOf('case proto.Message.ProtocolMessage.Type.EPHEMERAL_SETTING:', start);
  if (start < 0 || end < 0 || !source.includes('const getRevokedMessageKey ='))
    throw new Error('Unsupported stable revoke source');
  const body = source.slice(start, end);
  // 7.4 already strips the device from changed keys, but the generic
  // changed-key helper still identifies the revoker (not an admin's target).
  // REVOKE and MESSAGE_UNSCHEDULE share the native secret-store resolver.
  if (version === STABLE && !body.includes('case proto.Message.ProtocolMessage.Type.MESSAGE_UNSCHEDULE:'))
    throw new Error('Missing native scheduled-message revoke branch');
  const old = version === STABLE
    ? /key:\s*getChangedMessageKey\(message\.key, protocolMsg\.key\.id\)/
    : /key:\s*\{\s*\.\.\.message\.key,\s*id:\s*protocolMsg\.key\.id\s*,?\s*\}/;
  const replacement = 'key: getRevokedMessageKey(message.key, protocolMsg.key, creds)';
  if (!body.includes('messageSecretStore.forget([getRevokedMessageKey(message.key, protocolMsg.key, creds)])'))
    throw new Error('Missing native revoke identity helper');
  if (body.includes(replacement) && !old.test(body)) return source;
  if (!old.test(body)) throw new Error('Unexpected stable revoke event anchor');
  return source.slice(0, start) + body.replace(old, replacement) + source.slice(end);
}

// Preserve the join-request author's optional display name separately from
// the server-supplied PN/LID/username. Never use a display name as identity.
export function patchStableJoinRequestPushName(source) {
  const start = source.indexOf('const emitGroupRequestJoin = (participant, action, method) => {');
  const end = source.indexOf('const participantsIncludesMe =', start);
  if (start < 0 || end < 0) throw new Error('Unsupported stable join-request event source');
  const body = source.slice(start, end);
  const before = 'authorUsername: message.key.participantUsername,';
  const after = before + '\n                    authorPushName: typeof message.pushName === \'string\' && message.pushName.trim() ? message.pushName : undefined,';
  if (!body.includes("ev.emit('group.join-request'") || !body.includes('participant: participant.lid'))
    throw new Error('Unexpected stable join-request event structure');
  if (body.split(after).length === 2) return source;
  if (body.split(before).length !== 2 || body.includes('authorPushName:'))
    throw new Error('Unexpected stable join-request push-name anchor');
  return source.slice(0, start) + body.replace(before, after) + source.slice(end);
}

// A timed-out caller must not release the physical upload owner while native
// storage/query work is still running. A confirmed late ACK may commit, but an
// expired operation must not start another query or retry.
function patchBaselinePreKeyDeadline(source) {
  const start = source.indexOf('const uploadPreKeys = async (count = INITIAL_PREKEY_COUNT)');
  const end = source.indexOf('const verifyCurrentPreKeyExists =', start);
  if (start < 0 || end < 0) throw new Error('Unsupported stable prekey upload source');
  let body = source.slice(start, end);
  const marker = '// Evolution: retain prekey upload ownership until native settlement.';
  if (body.includes(marker)) {
    if (!body.includes('void work.then(release, release)') || !body.includes('!deadlineExpired && retryCount < 3') ||
        !body.includes('if (deadlineExpired)')) throw new Error('Incomplete stable prekey deadline guard');
    return source;
  }
  const pending = /let pendingCommit;/;
  const beforeQuery = /if \(!ws\.isOpen\) \{/;
  const retry = /if \(retryCount < 3\) \{/;
  const race = /\/\/ Add timeout protection[\s\S]*?finally\s*\{\s*uploadPreKeysPromise = null;\s*\}\s*\};/;
  if (![pending,beforeQuery,retry,race].every(pattern => pattern.test(body)))
    throw new Error('Unexpected stable prekey deadline anchor');
  body = body.replace(pending, 'let pendingCommit;\n        let deadlineExpired = false;')
    .replace(beforeQuery, "if (deadlineExpired) throw new Boom('Pre-key upload timeout', { statusCode: 408 });\n            if (!ws.isOpen) {")
    .replace(retry, 'if (!deadlineExpired && retryCount < 3) {')
    .replace(race, `// Evolution: retain prekey upload ownership until native settlement.
        let timer;
        const work = uploadLogic(0);
        const deadline = new Promise((_, reject) => {
            timer = setTimeout(() => {
                deadlineExpired = true;
                reject(new Boom('Pre-key upload timeout', { statusCode: 408 }));
            }, UPLOAD_TIMEOUT);
        });
        const result = Promise.race([work, deadline]);
        uploadPreKeysPromise = result;
        const release = () => {
            clearTimeout(timer);
            if (uploadPreKeysPromise === result) uploadPreKeysPromise = null;
        };
        void work.then(release, release);
        await result;
    };`);
  return source.slice(0,start) + body + source.slice(end);
}

// 7.4 owns pre-key uploads by physical work and connection generation.
// Upstream's joinable check excludes timed-out work and can start a second
// same-connection upload while the original is still settling. Its timeout
// also deliberately allows a slow store to issue the initial query later.
// Keep its new durable allocation/confirmed-ACK implementation, but preserve
// Evolution's stricter owner and pre-query deadline boundaries.
function patch74PreKeyDeadline(source) {
  const start = source.indexOf('const joinablePreKeyUpload = () =>');
  const end = source.indexOf('const digestKeyBundle = ', start);
  if (start < 0 || end < 0) throw new Error('Unsupported 7.4 pre-key upload source');
  let body = source.slice(start, end);
  for (const token of [
    'const uploadPreKeys = async (count = INITIAL_PREKEY_COUNT)',
    'const upload = { connection, promise: Promise.resolve(), timedOut: false };',
    'const isCurrent = () => preKeyUpload === upload && connection !== undefined && connection === currentConnection();',
    'const work = makeAndSend()',
    'if (preKeyUpload === upload)\n                preKeyUpload = undefined;',
    'upload.timedOut = true;',
    'upload.promise = Promise.race([work, timeout]);',
    'retryCount >= 3 || upload.timedOut',
  ]) {
    if (!body.includes(token)) throw new Error('Missing 7.4 native pre-key ownership guard: ' + token);
  }
  const replacements = [
    [
      'const joinablePreKeyUpload = () => preKeyUpload?.connection === currentConnection() && !preKeyUpload?.timedOut ? preKeyUpload : undefined;',
      'const joinablePreKeyUpload = () => preKeyUpload?.connection !== undefined && preKeyUpload.connection === currentConnection() ? preKeyUpload : undefined;',
    ],
    [
      '        const runOutside = captureContext();',
      `        // Evolution: keep native allocation settlement, but never start an expired query or retry.
        const assertCanSend = () => {
            assertCurrent();
            if (upload.timedOut) throw new Boom('Pre-key upload timeout', { statusCode: 408 });
        };
        const runOutside = captureContext();`,
    ],
    [
      'for (let retryCount = 0;; retryCount++) {\n                assertCurrent();',
      'for (let retryCount = 0;; retryCount++) {\n                assertCanSend();',
    ],
    [
      "                assertCurrent();\n                logger.info({ count, retryCount }, 'uploading pre-keys');",
      "                assertCanSend();\n                logger.info({ count, retryCount }, 'uploading pre-keys');",
    ],
    [
      '                    const uploadPending = query({',
      '                    assertCanSend();\n                    const uploadPending = query({',
    ],
    [
      '                    if (preKeyUpload === upload) {\n                        clearTimeout(preKeyCheckTimer);',
      '                    if (isCurrent()) {\n                        clearTimeout(preKeyCheckTimer);',
    ],
    [
      '        for (let running; (running = joinablePreKeyUpload());)\n            await running.promise.catch(() => { });',
      `        for (let running; (running = joinablePreKeyUpload());) {
            await running.promise.catch(() => { });
            // A timed-out owner may still have physical storage or an IQ in
            // progress. Do not spin on its already rejected promise or start a repair.
            if (preKeyUpload === running && running.timedOut)
                throw new Boom('Pre-key upload still settling after timeout', { statusCode: 408 });
        }`,
    ],
    [
      '        // Add timeout protection. It ends the wait and the retries, but when the store is slow, the keys are still sent\n        // once it is done.',
      '        // Timeout ends the wait and retries without releasing the physical owner; an expired upload cannot start a query.',
    ],
  ];
  for (const [before, after] of replacements)
    body = replaceExact(body, before, after, '7.4 pre-key deadline');
  return source.slice(0, start) + body + source.slice(end);
}

export function patchStablePreKeyDeadline(source, version = STABLE) {
  supportedVersion(version);
  return version === STABLE ? patch74PreKeyDeadline(source) : patchBaselinePreKeyDeadline(source);
}

// The guarded channel route needs the publish ACK/server_id before it
// archives the post. Upstream waits only for mutations; opt in for a
// publication without marking it as a mutation in the receive ACK handler.
export function patchStableNewsletterAck(source, version = STABLE) {
  supportedVersion(version);
  if (version === STABLE) {
    // 7.4's fourth/fifth parameters belong to distribution tracking. The
    // publication wait is a separate sixth parameter, never a mutation flag.
    const replacements = [
      ['sendWithAckTracking(stanza, !!newsletterMutation, trackParentAck)',
        'sendWithAckTracking(stanza, !!newsletterMutation, trackParentAck, undefined, undefined, awaitServerAck === true)'],
      ['const sendWithAckTracking = async (stanza, mutation, trackParentAck, distributionHash, onOtherDevices) => {',
        'const sendWithAckTracking = async (stanza, mutation, trackParentAck, distributionHash, onOtherDevices, waitForPublicationAck = false) => {'],
      ['await (mutation ? Promise.all([sending, waitForAck(entry)]) : sending);',
        'await (mutation || waitForPublicationAck ? Promise.all([sending, waitForAck(entry)]) : sending);'],
      ['newsletterMessage: fullMsg,',
        'newsletterMessage: fullMsg,\n                        awaitServerAck: isJidNewsletter(jid) && options.awaitServerAck === true,'],
    ];
    // These are the new non-newsletter ACK/distribution path and scheduled
    // message override; the patch must never rewrite either.
    for (const token of [
      'sendWithAckTracking(stanza, !!awaitServerAck, true, distributionHash, onOtherDevices)',
      '...(scheduled ? { awaitServerAck: true, encMediaType } : {})',
      'const entry = { mutation, result, finish, cancelExpiry: () => clearTimeout(expiry) };',
    ]) {
      if (!source.includes(token)) throw new Error('Missing 7.4 native ACK guard: ' + token);
    }
    for (const [before, after] of replacements)
      source = replaceExact(source, before, after, '7.4 newsletter ACK');
    return source;
  }
  const replacements = [
    ['sendWithAckTracking(stanza, !!newsletterMutation, trackParentAck)', 'sendWithAckTracking(stanza, !!newsletterMutation, trackParentAck, awaitServerAck === true)'],
    ['const sendWithAckTracking = async (stanza, mutation, trackParentAck) => {', 'const sendWithAckTracking = async (stanza, mutation, trackParentAck, waitForPublicationAck = false) => {'],
    ['await (mutation ? Promise.all([sending, waitForAck(entry)]) : sending);', 'await (mutation || waitForPublicationAck ? Promise.all([sending, waitForAck(entry)]) : sending);'],
    ['newsletterMessage: fullMsg', 'newsletterMessage: fullMsg,\n                    awaitServerAck: isJidNewsletter(jid) && options.awaitServerAck === true'],
  ];
  let patched = source;
  for (const [before, after] of replacements) {
    if (patched.split(after).length === 2) continue;
    if (patched.split(before).length !== 2) throw new Error('Unexpected stable newsletter ACK anchor: ' + before);
    patched = patched.replace(before, after);
  }
  return patched;
}

// Pending history notifications can contain credential/session material. Keep
// existing fixed diagnostics and message correlation, never serialize thrown
// objects or their message/stack (describeError retains both in 7.4).
export function patchStablePendingHistoryLogs(source, version = STABLE) {
  supportedVersion(version);
  if (version === BASELINE) return source;
  const replacements = [
    ["import { describeError } from './describe-error.js';",
      '// Pending-history diagnostics do not serialize errors.'],
    ["logger.error({ err, msgId: key.id }, 'shouldSyncHistoryMessage failed, the history is not processed');",
      "logger.error({ msgId: key.id }, 'shouldSyncHistoryMessage failed, the history is not processed');"],
    ["await this.process(msg, 'append', true).catch(err => logger.error({ err: describeError(err), msgId: id }, 'failed to process a history chunk again'));",
      "await this.process(msg, 'append', true).catch(() => logger.error({ msgId: id }, 'failed to process a history chunk again'));"],
    ["logger.warn({ err: describeError(err), msgId: id }, 'dropped a history notification');",
      "logger.warn({ msgId: id }, 'dropped a history notification');"],
    ["(await sendReceipt(msg).then(() => true, error => logger.error({ error, msgId: id }, 'failed to send history sync receipt')));",
      "(await sendReceipt(msg).then(() => true, () => logger.error({ msgId: id }, 'failed to send history sync receipt')));"],
    ["this.context.logger.error({ err }, 'a listener failed on the credentials');",
      "this.context.logger.error('a listener failed on the credentials');"],
  ];
  for (const [before, after] of replacements)
    source = replaceExact(source, before, after, '7.4 pending-history log');
  // Do not change resumable history, receipt, or credential event behavior.
  for (const token of ['this.context.ev.emit(\'creds.update\', update);', 'if (isConfirmed)', 'await Promise.all([whenEventSent(ev), secrets.whenSaved()]);']) {
    if (!source.includes(token)) throw new Error('Missing 7.4 pending-history lifecycle guard');
  }
  return source;
}

// These 7.4 listener catches intentionally continue login/flush processing.
// Keep that behavior, but never serialize thrown listener errors containing
// credentials or buffered event payloads.
export function patchStableListenerLog(source, target, version = STABLE) {
  supportedVersion(version);
  if (version === BASELINE) return source;
  const replacements = {
    flush: [
      "logger.error({ err }, 'a listener failed on held events');",
      "logger.error('a listener failed on held events');",
    ],
    receive: [
      "logger.error({ err }, 'a listener failed on buffered events');",
      "logger.error('a listener failed on buffered events');",
    ],
    socket: [
      "logger.error({ error: describeError(error) }, 'a listener failed on creds update during login');",
      "logger.error('a listener failed on creds update during login');",
    ],
  };
  if (!Object.hasOwn(replacements, target)) throw new Error('Unsupported stable listener log target');
  const [before, after] = replacements[target];
  return replaceExact(source, before, after, '7.4 listener log ' + target);
}

// Exact published 7.4 chats.js, not an upstream merge or a generalized
// logging rewrite. The checked self-read supplies the private synchronous
// scope guard; native one-argument callers keep fallback and learning.
export const stablePrivacyExceptionsOriginalBlock = `    const fetchPrivacyExceptions = async (category) => {
        const fetchList = (addressingMode) => query({
            tag: 'iq',
            attrs: { xmlns: 'privacy', to: S_WHATSAPP_NET, type: 'get' },
            content: [buildPrivacyExceptionsQuery(category, addressingMode)]
        });
        // WA Web asks by phone number when the LID form is refused (WAWebQueryPrivacyDisallowedListUtil)
        const reply = await fetchList('lid').catch(err => {
            const code = refusalCode(err);
            if (code === undefined || code === 429)
                throw err;
            logger.debug({ err, category }, 'privacy exceptions refused by LID, asking by phone number');
            return fetchList('pn');
        });
        const { exceptions, pairs } = parsePrivacyExceptions(reply, category);
        learnUsernames(exceptions.users.map(({ lid, username }) => ({ id: lid, username })));
        await learnLIDMappings(pairs).catch(err => logger.warn({ err: describeError(err), pairs: pairs.length }, 'failed to store the LID mappings of the privacy exceptions'));
        return exceptions;
    };
`;
export const stablePrivacyExceptionsPatchedBlock = `    const fetchPrivacyExceptions = async (category, requireCurrent) => {
        const fetchList = (addressingMode) => {
            requireCurrent?.();
            return query({
                tag: 'iq',
                attrs: { xmlns: 'privacy', to: S_WHATSAPP_NET, type: 'get' },
                content: [buildPrivacyExceptionsQuery(category, addressingMode)]
            });
        };
        // WA Web asks by phone number when the LID form is refused (WAWebQueryPrivacyDisallowedListUtil)
        const reply = await fetchList('lid').catch(err => {
            const code = refusalCode(err);
            if (code === undefined || code === 429)
                throw err;
            logger.debug('privacy exceptions refused by LID, asking by phone number');
            return fetchList('pn');
        });
        requireCurrent?.();
        if (requireCurrent) {
            const privacy = getBinaryNodeChildren(reply, 'privacy');
            const lists = privacy.length === 1 ? getBinaryNodeChildren(privacy[0], 'list') : [];
            const name = lists[0]?.attrs?.name;
            if (lists.length !== 1 || !lists[0]?.attrs || (name !== undefined && name !== category))
                throw new Boom('Invalid verified privacy exceptions response', { statusCode: 502 });
        }
        const { exceptions, pairs } = parsePrivacyExceptions(reply, category);
        // Evolution's private guarded self-read does not deliver learned
        // identities to contact/mapping listeners. Native one-argument callers
        // keep the established local learning behavior.
        if (!requireCurrent) {
            learnUsernames(exceptions.users.map(({ lid, username }) => ({ id: lid, username })));
            await learnLIDMappings(pairs).catch(() => logger.warn('failed to store the LID mappings of the privacy exceptions'));
        }
        requireCurrent?.();
        return exceptions;
    };
`;
export const stablePrivacyExceptionsOriginalFileSha256 = '476230fd5b0b192ca108b0f1e925d5a5b257cfa58ae8b3d36b41df1119fbc117';
export const stablePrivacyExceptionsPatchedFileSha256 = 'f4951bad4c82559d2f941d00938847c4cdee0fd8c43db4c5d6fc3ba3eb3847a0';
export const stablePrivacyExceptionsPatchedFunctionSha256 = 'fdb402411952f135d5c7a8171d56c091e2d2b2ffc52113876946990db723d9d1';

export function patchStablePrivacyExceptions(source, version = STABLE) {
  supportedVersion(version);
  if (version === BASELINE) return source;
  const sha256 = value => createHash('sha256').update(value).digest('hex');
  const hash = sha256(source);
  if (
    hash === stablePrivacyExceptionsPatchedFileSha256 &&
    source.split(stablePrivacyExceptionsPatchedBlock).length === 2 &&
    !source.includes(stablePrivacyExceptionsOriginalBlock)
  ) return source;
  if (
    hash !== stablePrivacyExceptionsOriginalFileSha256 ||
    source.split(stablePrivacyExceptionsOriginalBlock).length !== 2 ||
    source.includes(stablePrivacyExceptionsPatchedBlock)
  ) throw new Error('Unexpected reviewed 7.4 privacy exceptions source');
  const patched = source.replace(stablePrivacyExceptionsOriginalBlock, stablePrivacyExceptionsPatchedBlock);
  if (sha256(patched) !== stablePrivacyExceptionsPatchedFileSha256)
    throw new Error('Unexpected reviewed 7.4 privacy exceptions patch result');
  return patched;
}

export async function installBaileysGuards(root = process.cwd()) {
  const pkg = JSON.parse(await readFile(join(root, 'node_modules/baileys/package.json'), 'utf8'));
  supportedVersion(pkg.version);
  const receive = join(root, 'node_modules/baileys/lib/Socket/messages-recv.js');
  const socket = join(root, 'node_modules/baileys/lib/Socket/socket.js');
  const original = await readFile(receive, 'utf8');
  const socketOriginal = await readFile(socket, 'utf8');
  const patched = patchStableListenerLog(patchStablePairing(original, socketOriginal, pkg.version), 'receive', pkg.version);
  const socketPatched = patchStableListenerLog(patchStablePreKeyDeadline(socketOriginal, pkg.version), 'socket', pkg.version);
  if (socketPatched !== socketOriginal) await writeFile(socket, socketPatched);
  if (patched !== original) await writeFile(receive, patched);
  const media = join(root, 'node_modules/baileys/lib/Utils/messages-media.js');
  const mediaOriginal = await readFile(media, 'utf8');
  const mediaPatched = patchStableMediaTransport(mediaOriginal);
  if (mediaPatched !== mediaOriginal) await writeFile(media, mediaPatched);
  const send = join(root, 'node_modules/baileys/lib/Socket/messages-send.js');
  const sendOriginal = await readFile(send, 'utf8');
  const sendPatched = patchStableNewsletterAck(sendOriginal, pkg.version);
  if (sendPatched !== sendOriginal) await writeFile(send, sendPatched);
  const processMessage = join(root, 'node_modules/baileys/lib/Utils/process-message.js');
  const processOriginal = await readFile(processMessage, 'utf8');
  const processPatched = patchStableJoinRequestPushName(patchStableRevokeTarget(processOriginal, pkg.version));
  if (processPatched !== processOriginal) await writeFile(processMessage, processPatched);
  if (pkg.version === STABLE) {
    const flush = join(root, 'node_modules/baileys/lib/Utils/flush-events.js');
    const flushOriginal = await readFile(flush, 'utf8');
    const flushPatched = patchStableListenerLog(flushOriginal, 'flush', pkg.version);
    if (flushPatched !== flushOriginal) await writeFile(flush, flushPatched);
    const history = join(root, 'node_modules/baileys/lib/Utils/pending-history.js');
    const historyOriginal = await readFile(history, 'utf8');
    const historyPatched = patchStablePendingHistoryLogs(historyOriginal, pkg.version);
    if (historyPatched !== historyOriginal) await writeFile(history, historyPatched);
    const chats = join(root, 'node_modules/baileys/lib/Socket/chats.js');
    const chatsOriginal = await readFile(chats, 'utf8');
    const chatsPatched = patchStablePrivacyExceptions(chatsOriginal, pkg.version);
    if (chatsPatched !== chatsOriginal) await writeFile(chats, chatsPatched);
  }
  console.log('Stable Baileys native status, pairing, media transport, prekey deadline, newsletter ACK, revoke target, join-request push-name, pending-history and listener log guards verified');
  if (pkg.version === STABLE) console.log('Stable Baileys checked privacy exception guard verified');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await installBaileysGuards();
