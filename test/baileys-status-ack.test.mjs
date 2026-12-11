import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { patchStatusAck } from '../scripts/patch-baileys-rc14-status-ack.mjs';

// Transpiled shape of rc14 src/Socket/messages-recv.ts. Fixture tests exercise
// the actual patch function without installing dependencies or opening a socket.
// The installed-artifact test below additionally exercises the real offline queue.
const fixture = `    const sendMessageAck = async (node, errorCode) => {
        const stanza = buildAckStanza(node, errorCode, authState.creds.me?.id);
        logger.debug({ recv: { tag: node.tag, attrs: node.attrs }, sent: stanza.attrs }, 'sent ack');
        await sendNode(stanza);
    };
    const offlineNodeProcessor = makeOfflineNodeProcessor(new Map([
        ['message', handleMessage],
        ['call', handleCall],
        ['receipt', handleReceipt],
        ['notification', handleNotification]
    ]), {
        isWsOpen: () => ws.isOpen,
        onUnexpectedError,
        yieldToEventLoop: () => new Promise(resolve => setImmediate(resolve))
    });
    const processNode = async (type, node, identifier, exec) => {
        const from = node.attrs.from;
        let ignoreJid = from;
        if (type === 'receipt' && from) {
            const attrs = node.attrs;
            const isLid = attrs.from.includes('lid');
            const isNodeFromMe = areJidsSameUser(attrs.participant || attrs.from, isLid ? authState.creds.me?.lid : authState.creds.me?.id);
            ignoreJid = !isNodeFromMe || isJidGroup(attrs.from) ? attrs.from : attrs.recipient;
        }
        if (ignoreJid && ignoreJid !== S_WHATSAPP_NET && shouldIgnoreJid(ignoreJid)) {
            await sendMessageAck(node, type === 'message' ? NACK_REASONS.UnhandledError : undefined);
            return;
        }
        const isOffline = !!node.attrs.offline;
        if (isOffline) {
            offlineNodeProcessor.enqueue(type, node);
        }
        else {
            await processNodeWithBuffer(node, identifier, exec);
        }
    };
    ws.on('CB:message', async (node) => {
        await processNode('message', node, 'processing message', handleMessage);
    });
    ws.on('CB:call', async (node) => {
        await processNode('call', node, 'handling call', handleCall);
    });
    ws.on('CB:receipt', async node => {
        await processNode('receipt', node, 'handling receipt', handleReceipt);
    });
    ws.on('CB:notification', async (node) => {
        await processNode('notification', node, 'handling notification', handleNotification);
    });
    ws.on('CB:ack,class:message', (node) => {});
`;

test('fixture: exact anchors, idempotency, and fail-closed changes', () => {
  const patched = patchStatusAck(fixture);
  assert.notEqual(patched, fixture);
  assert.equal(patchStatusAck(patched), patched);
  assert.throws(() => patchStatusAck(fixture.replace("['notification', handleNotification]", "['unknown', handleNotification]")), /unexpected/);
  assert.throws(() => patchStatusAck(fixture + fixture), /unexpected/);
  assert.throws(() => patchStatusAck(patched.replace('creds.me?.id)', 'creds.me.id)')), /pre-pair/);
  assert.throws(() => patchStatusAck(fixture.replace("if (ignoreJid &&", "if (type !== 'status' && ignoreJid &&")), /unexpected/);
});

function fixtureQueue(map) {
  let pending = Promise.resolve();
  return { enqueue(type, node) { pending = pending.then(() => map.get(type)(node)); } };
}

async function exercise(source, makeOfflineNodeProcessor) {
  const callbacks = new Map();
  const acks = [];
  const errors = [];
  const ordinary = [];
  const seenMe = [];
  const start = source.indexOf('    const handleStatus = async (node) => {');
  const end = source.indexOf("    ws.on('CB:ack,class:message',", start);
  const ackStart = source.indexOf('    const sendMessageAck = async (node, errorCode) => {');
  const ackEnd = source.indexOf('\n    };', ackStart) + '\n    };'.length;
  assert.ok(ackStart >= 0 && ackEnd > ackStart && start >= 0 && end > start, 'expected actual socket functions');
  const deps = {
    makeOfflineNodeProcessor,
    ws: { isOpen: true, on(name, callback) { assert.ok(!callbacks.has(name)); callbacks.set(name, callback); } },
    handleMessage: async node => ordinary.push(node.attrs.id),
    handleCall: async () => {},
    handleReceipt: async () => {},
    handleNotification: async () => {},
    authState: { creds: {} },
    buildAckStanza(node, code, me) {
      seenMe.push(me);
      return { attrs: { id: node.attrs.id, class: node.tag, code } };
    },
    logger: { debug() {} },
    sendNode: async node => {
      acks.push(node.attrs);
      if (node.attrs.id === 'reject') throw new Error('simulated ACK rejection');
    },
    onUnexpectedError: (error, reason) => errors.push({ error, reason }),
    processNodeWithBuffer: async (node, _identifier, exec) => exec(node),
    S_WHATSAPP_NET: 's.whatsapp.net',
    shouldIgnoreJid: jid => jid === 'ignored',
    NACK_REASONS: { UnhandledError: 500 },
    areJidsSameUser: () => false,
    isJidGroup: () => false,
  };
  const run = new Function(...Object.keys(deps), source.slice(ackStart, ackEnd) + '\n' + source.slice(start, end));
  run(...Object.values(deps));
  const status = callbacks.get('CB:status');
  const message = callbacks.get('CB:message');
  const node = (id, offline = false, from = 'contact') => ({ tag: 'status', attrs: { id, from, ...(offline ? { offline: '1' } : {}) } });
  await status(node('live'));
  await status(node('ignored-live', false, 'ignored'));
  await status(node('offline', true));
  await status(node('reject', true, 'ignored'));
  await message({ tag: 'message', attrs: { id: 'after-failure', from: 'contact', offline: '1' } });
  const deadline = Date.now() + 2000;
  while (!ordinary.includes('after-failure') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(acks.map(a => a.id), ['live', 'ignored-live', 'offline', 'reject']);
  assert.ok(acks.every(a => a.class === 'status' && a.code === undefined));
  assert.deepEqual(seenMe, [undefined, undefined, undefined, undefined]);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].reason, 'acking status');
  assert.deepEqual(ordinary, ['after-failure']);
}

test('fixture: live and offline ACKs, ignored sender, pre-pair credentials, and recovery after rejection', async () => {
  await exercise(patchStatusAck(fixture), fixtureQueue);
});

test('installed artifact: exact rc14 patch and real offline-node processor', async () => {
  const dir = new URL('../node_modules/baileys/', import.meta.url);
  const pkg = JSON.parse(await readFile(new URL('package.json', dir), 'utf8'));
  assert.equal(pkg.version, '7.0.0-rc14');
  const source = await readFile(new URL('lib/Socket/messages-recv.js', dir), 'utf8');
  assert.equal(patchStatusAck(source), source, 'npm ci must already have applied the patch');
  const { makeOfflineNodeProcessor } = await import(new URL('lib/Utils/offline-node-processor.js', dir));
  await exercise(source, makeOfflineNodeProcessor);
});
