import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const STABLE = '7.3.0';
const anchor = "if (linkCodeCompanionReg?.attrs.stage !== 'primary_hello')\n                    break;";
const guard = "if (!linkCodeCompanionReg || !getBinaryNodeChildBuffer(linkCodeCompanionReg, 'primary_identity_pub') || !getBinaryNodeChildBuffer(linkCodeCompanionReg, 'link_code_pairing_ref') || !getBinaryNodeChildBuffer(linkCodeCompanionReg, 'link_code_pairing_wrapped_primary_ephemeral_pub')) { break; }";

export function patchStablePairing(receiveSource, socketSource) {
  // Native upstream fixes replace local RC14 patches, but fail closed if the
  // published artifact does not contain the expected behavior.
  for (const token of ["buildAckStanza(node, errorCode, authState.creds.me?.id)", "['status', handleStatus]", "ws.on('CB:status'"]) {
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
  const oldConfig = /\{\s*customUploadHosts,\s*fetchAgent,\s*logger,\s*options\s*\}/;
  const newConfig = /\{\s*customUploadHosts,\s*agent,\s*fetchAgent,\s*logger,\s*options\s*\}/;
  const oldAgent = 'agent: fetchAgent';
  const newAgent = 'agent: isNodeRuntime() ? (agent ?? fetchAgent) : fetchAgent';
  if (!source.includes('return uploadWithNodeHttp(params)') || !source.includes('return uploadWithFetch(params)')) {
    throw new Error('Unsupported stable media upload transport');
  }
  if (newConfig.test(body) && body.split(newAgent).length === 2 && !body.includes(oldAgent)) return source;
  if (!oldConfig.test(body) || body.split(oldAgent).length !== 2 || body.includes(newAgent)) {
    throw new Error('Unexpected stable upload agent anchor');
  }
  return source.slice(0, start) + body.replace(oldConfig, '{ customUploadHosts, agent, fetchAgent, logger, options }')
    .replace(oldAgent, newAgent) + source.slice(end);
}

// The native secret-store revoke already resolves the original author.
// Use that same canonical target for the emitted update instead of the
// admin/revoker's sender key. Retain the revoker in update.key.
export function patchStableRevokeTarget(source) {
  const start = source.indexOf('case proto.Message.ProtocolMessage.Type.REVOKE:');
  const end = source.indexOf('case proto.Message.ProtocolMessage.Type.EPHEMERAL_SETTING:', start);
  if (start < 0 || end < 0 || !source.includes('const getRevokedMessageKey ='))
    throw new Error('Unsupported stable revoke source');
  const body = source.slice(start, end);
  const old = /key:\s*\{\s*\.\.\.message\.key,\s*id:\s*protocolMsg\.key\.id\s*,?\s*\}/;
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
export function patchStablePreKeyDeadline(source) {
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

// The guarded channel route needs the publish ACK/server_id before it
// archives the post. Upstream waits only for mutations; opt in for a
// publication without marking it as a mutation in the receive ACK handler.
export function patchStableNewsletterAck(source) {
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

export async function installBaileysGuards(root = process.cwd()) {
  const pkg = JSON.parse(await readFile(join(root, 'node_modules/baileys/package.json'), 'utf8'));
  if (pkg.version !== STABLE) throw new Error('Unsupported Baileys version: ' + pkg.version);
  const receive = join(root, 'node_modules/baileys/lib/Socket/messages-recv.js');
  const socket = join(root, 'node_modules/baileys/lib/Socket/socket.js');
  const original = await readFile(receive, 'utf8');
  const socketOriginal = await readFile(socket, 'utf8');
  const patched = patchStablePairing(original, socketOriginal);
  const socketPatched = patchStablePreKeyDeadline(socketOriginal);
  if (socketPatched !== socketOriginal) await writeFile(socket, socketPatched);
  if (patched !== original) await writeFile(receive, patched);
  const media = join(root, 'node_modules/baileys/lib/Utils/messages-media.js');
  const mediaOriginal = await readFile(media, 'utf8');
  const mediaPatched = patchStableMediaTransport(mediaOriginal);
  if (mediaPatched !== mediaOriginal) await writeFile(media, mediaPatched);
  const send = join(root, 'node_modules/baileys/lib/Socket/messages-send.js');
  const sendOriginal = await readFile(send, 'utf8');
  const sendPatched = patchStableNewsletterAck(sendOriginal);
  if (sendPatched !== sendOriginal) await writeFile(send, sendPatched);
  const processMessage = join(root, 'node_modules/baileys/lib/Utils/process-message.js');
  const processOriginal = await readFile(processMessage, 'utf8');
  const processPatched = patchStableJoinRequestPushName(patchStableRevokeTarget(processOriginal));
  if (processPatched !== processOriginal) await writeFile(processMessage, processPatched);
  console.log('Stable Baileys native status, pairing, media transport, prekey deadline, newsletter ACK, revoke target and join-request push-name guards verified');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await installBaileysGuards();
