import assert from 'node:assert/strict';
import test from 'node:test';
import { patchStablePairing, patchStableMediaTransport, patchStableRevokeTarget, patchStableJoinRequestPushName, installBaileysGuards } from '../scripts/patch-baileys-stable-pairing.mjs';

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
  const patched = patchStablePairing(nativeReceive, nativeSocket);
  assert.match(patched, /if \(!linkCodeCompanionReg \|\| !getBinaryNodeChildBuffer\(linkCodeCompanionReg, 'primary_identity_pub'\)/);
  assert.match(patched, /'link_code_pairing_wrapped_primary_ephemeral_pub'\)\) \{ break; \}/);
  assert.equal(patchStablePairing(patched, nativeSocket), patched);
});

test('missing native fixes or unexpected artifact fail closed', () => {
  assert.throws(() => patchStablePairing(nativeReceive.replace("['status', handleStatus]", ''), nativeSocket), /native receive guard/);
  assert.throws(() => patchStablePairing(nativeReceive, ''), /native pairing guard/);
  assert.throws(() => patchStablePairing(nativeReceive.replace('const ref =', 'const different ='), nativeSocket), /Unexpected stable pairing branch/);
});


test('installed 7.2.2 artifact is compatible and install guard is idempotent', async () => { await installBaileysGuards(); await installBaileysGuards(); });

test('stable media transport selects the matching Node agent and remains idempotent', () => {
  const source = [
    'return uploadWithNodeHttp(params);',
    'return uploadWithFetch(params);',
    'export const getWAUploadToServer = ({ customUploadHosts, fetchAgent, logger, options }, refreshMediaConn) => {',
    '  uploadMedia({ agent: fetchAgent });',
    '};',
    'const getMediaRetryKey = (key) => key;',
  ].join('\n');
  const patched = patchStableMediaTransport(source);
  assert.match(patched, /customUploadHosts, agent, fetchAgent/);
  assert.ok(patched.includes('agent: isNodeRuntime() ? (agent ?? fetchAgent) : fetchAgent'));
  assert.equal(patchStableMediaTransport(patched),patched);
  assert.throws(()=>patchStableMediaTransport(source.replace('agent: fetchAgent','agent: undefined')), /anchor/);
  assert.throws(()=>patchStableMediaTransport(source.replace('return uploadWithNodeHttp(params);','')), /transport/);
});

test('stable revoke target shares the existing native secret retention identity resolver', () => {
  const source = [
    'const getRevokedMessageKey = () => {};',
    'case proto.Message.ProtocolMessage.Type.REVOKE:',
    'messageSecretStore.forget([getRevokedMessageKey(message.key, protocolMsg.key, creds)]);',
    'ev.emit("messages.update", [{ key: { ...message.key, id: protocolMsg.key.id }, update: { key: message.key } }]);',
    'case proto.Message.ProtocolMessage.Type.EPHEMERAL_SETTING:',
  ].join('\n');
  const patched = patchStableRevokeTarget(source);
  assert.match(patched, /key: getRevokedMessageKey\(message.key, protocolMsg.key, creds\)/);
  assert.ok(patched.includes('update: { key: message.key }'));
  assert.equal(patchStableRevokeTarget(patched),patched);
  assert.throws(()=>patchStableRevokeTarget(source.replace('...message.key','...other.key')), /anchor/);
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
