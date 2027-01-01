import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { STABLE, patchStablePairing, patchStableMediaTransport, patchStableRevokeTarget, patchStableJoinRequestPushName, patchStablePreKeyDeadline, patchStableNewsletterAck, patchStablePendingHistoryLogs, patchStableListenerLog, installBaileysGuards } from '../scripts/patch-baileys-stable-pairing.mjs';
import { installBusinessCatalogPatch, patchCatalogMedia } from '../scripts/patch-baileys-business-catalog.mjs';

const nativeReceive = [
  "buildAckStanza(node, errorCode, authState.creds.me?.id);",
  "['status', handleStatus]",
  "ws.on('CB:status', handler);",
  "const linkCodeCompanionReg = getBinaryNodeChild(node, 'link_code_companion_reg');",
  "if (linkCodeCompanionReg?.attrs.stage !== 'primary_hello')",
  "                    break;",
  "const ref = toRequiredBuffer(getBinaryNodeChildBuffer(linkCodeCompanionReg, 'link_code_pairing_ref'));",
].join('\n');
const nativeSocket = "ws.on('CB:notification,type:companion_reg_refresh', node => getBinaryNodeChild(node, 'pair-device-rotate-qr'));";

test('stable patch only adds the missing guard and is idempotent', () => {
  const patched = patchStablePairing(nativeReceive, nativeSocket, '7.3.1');
  assert.match(patched, /if \(!linkCodeCompanionReg \|\| !getBinaryNodeChildBuffer\(linkCodeCompanionReg, 'primary_identity_pub'\)/);
  assert.match(patched, /'link_code_pairing_wrapped_primary_ephemeral_pub'\)\) \{ break; \}/);
  assert.equal(patchStablePairing(patched, nativeSocket, '7.3.1'), patched);
});

test('missing native fixes or unexpected artifact fail closed', () => {
  assert.throws(() => patchStablePairing(nativeReceive.replace("['status', handleStatus]", ''), nativeSocket, '7.3.1'), /native receive guard/);
  assert.throws(() => patchStablePairing(nativeReceive, '', '7.3.1'), /native pairing guard/);
  assert.throws(() => patchStablePairing(nativeReceive.replace('const ref =', 'const different ='), nativeSocket, '7.3.1'), /Unexpected stable pairing branch/);
});


test('Baileys 7.4 guard smoke: exact installed pairing, pre-key owner, revoke and publication ACK', async () => {
  const pkg = JSON.parse(await readFile('node_modules/baileys/package.json', 'utf8'));
  assert.equal(STABLE, '7.4.0');
  assert.equal(pkg.version, STABLE);
  await installBaileysGuards();
  await installBaileysGuards();
  const receive = await readFile('node_modules/baileys/lib/Socket/messages-recv.js', 'utf8');
  const socket = await readFile('node_modules/baileys/lib/Socket/socket.js', 'utf8');
  assert.equal(patchStablePairing(receive, socket), receive);
  assert.match(receive, /processNode\('status', node, 'processing status', handleStatus\)/);
  assert.match(receive, /!getBinaryNodeChildBuffer\(linkCodeCompanionReg, 'primary_identity_pub'\)/);
  assert.throws(() => patchStablePairing(receive.replace("processNode('status', node, 'processing status', handleStatus)", "unverifiedStatus(node)"), socket), /native receive guard/);

  // The actual compiled physical owner must survive the race timeout; a
  // second same-connection caller joins the rejected race, not new work.
  assert.equal(patchStablePreKeyDeadline(socket), socket);
  assert.match(socket, /joinablePreKeyUpload = \(\) => preKeyUpload\?\.connection !== undefined && preKeyUpload\.connection === currentConnection\(\)/);
  assert.match(socket, /finally\(\(\) => \{[\s\S]*?if \(preKeyUpload === upload\)\s+preKeyUpload = undefined;/);
  assert.match(socket, /const assertCanSend = \(\) => \{\s+assertCurrent\(\);\s+if \(upload\.timedOut\)/);
  assert.match(socket, /assertCanSend\(\);\s+logger\.info\(\{ count, retryCount \}, 'uploading pre-keys'\)/);
  assert.match(socket, /assertCanSend\(\);\s+const uploadPending = query\(/);
  assert.match(socket, /if \(isCurrent\(\)\) \{\s+clearTimeout\(preKeyCheckTimer\)/);
  assert.match(socket, /preKeyUpload === running && running\.timedOut\)\s+throw new Boom\('Pre-key upload still settling after timeout'/);
  assert.throws(() => patchStablePreKeyDeadline(socket.replace('const uploadPending = query({', 'const uploadPending = unknownQuery({')), /7\.4 pre-key deadline anchor/);

  const process = await readFile('node_modules/baileys/lib/Utils/process-message.js', 'utf8');
  assert.equal(patchStableRevokeTarget(process), process);
  assert.match(process, /Type\.REVOKE:[\s\S]*?Type\.MESSAGE_UNSCHEDULE:[\s\S]*?key: getRevokedMessageKey\(message\.key, protocolMsg\.key, creds\)/);
  assert.match(process, /update: \{ message: null, messageStubType: WAMessageStubType\.REVOKE, key: message\.key \}/);
  assert.equal(patchStableJoinRequestPushName(process), process);

  const send = await readFile('node_modules/baileys/lib/Socket/messages-send.js', 'utf8');
  assert.equal(patchStableNewsletterAck(send), send);
  assert.ok(send.includes('sendWithAckTracking(stanza, !!newsletterMutation, trackParentAck, undefined, undefined, awaitServerAck === true)'));
  assert.ok(send.includes('sendWithAckTracking(stanza, !!awaitServerAck, true, distributionHash, onOtherDevices)'));
  assert.ok(send.includes('distributionHash, onOtherDevices, waitForPublicationAck = false)'));
  assert.ok(send.includes('await (mutation || waitForPublicationAck ? Promise.all([sending, waitForAck(entry)]) : sending);'));
  assert.ok(send.includes('const entry = { mutation, result, finish, cancelExpiry: () => clearTimeout(expiry) };'));
  assert.ok(send.includes('...(scheduled ? { awaitServerAck: true, encMediaType } : {})'));
  assert.throws(() => patchStableNewsletterAck(send.replace('sendWithAckTracking(stanza, !!awaitServerAck, true, distributionHash, onOtherDevices)', 'unknownDistribution()')), /native ACK guard/);

  const history = await readFile('node_modules/baileys/lib/Utils/pending-history.js', 'utf8');
  assert.equal(patchStablePendingHistoryLogs(history), history);
  assert.ok(history.includes("logger.error({ msgId: key.id }, 'shouldSyncHistoryMessage failed, the history is not processed');"));
  assert.ok(history.includes("logger.error({ msgId: id }, 'failed to process a history chunk again')"));
  assert.ok(history.includes("logger.warn({ msgId: id }, 'dropped a history notification');"));
  assert.ok(history.includes("logger.error({ msgId: id }, 'failed to send history sync receipt')"));
  assert.ok(history.includes("this.context.logger.error('a listener failed on the credentials');"));
  assert.ok(history.includes("this.context.ev.emit('creds.update', update);"));
  assert.ok(history.includes('await Promise.all([whenEventSent(ev), secrets.whenSaved()]);'));
  assert.doesNotMatch(history, /logger\.(?:error|warn)\(\{\s*(?:err|error)\b/);
  assert.throws(() => patchStablePendingHistoryLogs(history.replace("this.context.logger.error('a listener failed on the credentials');", 'unknownLogger();')), /pending-history log/);

  const flush = await readFile('node_modules/baileys/lib/Utils/flush-events.js', 'utf8');
  assert.equal(patchStableListenerLog(flush, 'flush'), flush);
  assert.equal(patchStableListenerLog(receive, 'receive'), receive);
  assert.equal(patchStableListenerLog(socket, 'socket'), socket);
  assert.match(flush, /ev\.flush\(\);[\s\S]*?logger\.error\('a listener failed on held events'\);/);
  assert.match(receive, /ev\.flush\(\);[\s\S]*?logger\.error\('a listener failed on buffered events'\);[\s\S]*?offlineNodeProcessor\.start\(\);/);
  assert.match(socket, /ev\.emit\('creds\.update', \{ me: \{ \.\.\.authState\.creds\.me, lid: node\.attrs\.lid \} \}\);[\s\S]*?logger\.error\('a listener failed on creds update during login'\);[\s\S]*?if \(currentConnection\(\) !== generation\)/);
  assert.doesNotMatch(flush, /logger\.error\(\{ err \}/);
  assert.throws(() => patchStableListenerLog(receive.replace("logger.error('a listener failed on buffered events');", 'unknownLogger();'), 'receive'), /7\.4 listener log receive/);
});

test('7.4 media and catalog guards retain proxy selection and private completed file writes', async () => {
  await installBusinessCatalogPatch();
  await installBusinessCatalogPatch();
  const media = await readFile('node_modules/baileys/lib/Utils/messages-media.js', 'utf8');
  assert.ok(media.includes('const uploadAgent = fetchAgent ?? agent ?? options?.agent;'));
  assert.ok(media.includes('agent: uploadAgent'));
  assert.equal(patchStableMediaTransport(media), media);
  assert.throws(() => patchStableMediaTransport(media.replace('return uploadWithDispatcher(params)', 'return undefined')), /transport/);
  const catalog = await readFile('node_modules/baileys/lib/Utils/business.js', 'utf8');
  assert.ok(catalog.includes("fs.open(filePath, 'wx', 0o600)"));
  assert.ok(catalog.includes("if (!directPath) throw new Boom('Catalog image upload returned no direct path'"));
  assert.equal(patchCatalogMedia(catalog), catalog);
});

test('stable media transport selects the matching agent and rejects unsupported older layouts', () => {
  const source = [
    'if (isFetchDispatcher(params.agent)) return uploadWithDispatcher(params);',
    'return uploadWithNodeHttp(params);',
    'return uploadWithFetch(params);',
    'export const getWAUploadToServer = ({ customUploadHosts, fetchAgent, logger, options }, refreshMediaConn) => {',
    '  const agent = fetchAgent ?? options?.agent;',
    '  assertUsableAgent(agent);',
    '  uploadMedia({',
    '    agent',
    '  }, logger);',
    '};',
    'const getMediaRetryKey = (key) => key;',
  ].join('\n');
  const patched = patchStableMediaTransport(source);
  assert.match(patched, /customUploadHosts, agent, fetchAgent/);
  assert.ok(patched.includes('const uploadAgent = fetchAgent ?? agent ?? options?.agent;'));
  assert.ok(patched.includes('assertUsableAgent(uploadAgent)'));
  assert.ok(patched.includes('agent: uploadAgent'));
  assert.equal(patchStableMediaTransport(patched),patched);
  assert.throws(()=>patchStableMediaTransport(source.replace('assertUsableAgent(agent)','assertUsableAgent(undefined)')), /anchor/);
  assert.throws(()=>patchStableMediaTransport(source.replace('return uploadWithNodeHttp(params);','')), /transport/);

  const obsoleteLayout = [
    'return uploadWithNodeHttp(params);',
    'return uploadWithFetch(params);',
    'export const getWAUploadToServer = ({ customUploadHosts, fetchAgent, logger, options }, refreshMediaConn) => {',
    '  uploadMedia({ agent: fetchAgent });',
    '};',
    'const getMediaRetryKey = (key) => key;',
  ].join('\n');
  assert.throws(()=>patchStableMediaTransport(obsoleteLayout), /Unsupported stable media upload agent layout/);
});

test('stable revoke target shares the existing native secret retention identity resolver', () => {
  const source = [
    'const getRevokedMessageKey = () => {};',
    'case proto.Message.ProtocolMessage.Type.REVOKE:',
    'messageSecretStore.forget([getRevokedMessageKey(message.key, protocolMsg.key, creds)]);',
    'ev.emit("messages.update", [{ key: { ...message.key, id: protocolMsg.key.id }, update: { key: message.key } }]);',
    'case proto.Message.ProtocolMessage.Type.EPHEMERAL_SETTING:',
  ].join('\n');
  const patched = patchStableRevokeTarget(source, '7.3.1');
  assert.match(patched, /key: getRevokedMessageKey\(message.key, protocolMsg.key, creds\)/);
  assert.ok(patched.includes('update: { key: message.key }'));
  assert.equal(patchStableRevokeTarget(patched, '7.3.1'),patched);
  assert.throws(()=>patchStableRevokeTarget(source.replace('...message.key','...other.key'), '7.3.1'), /anchor/);
});


test('join-request display name patch is scoped, idempotent and fails closed on changed artifact', () => {
  const source = [
    "const emitGroupRequestJoin = (participant, action, method) => {",
    "  ev.emit('group.join-request', {",
    "    authorUsername: message.key.participantUsername,",
    "    participant: participant.lid,",
    "  });",
    "};",
    "const participantsIncludesMe = () => false;",
  ].join('\n');
  const patched = patchStableJoinRequestPushName(source);
  assert.match(patched, /authorPushName: typeof message\.pushName/);
  assert.equal(patchStableJoinRequestPushName(patched), patched);
  assert.throws(() => patchStableJoinRequestPushName(source.replace('participant: participant.lid', 'participant: other')), /structure/);
});
