import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { isGatedApiTransport } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const key = { id: 'OLDEST', remoteJid: '111@lid', fromMe: false };

function fixture() {
  const calls: any[] = [], storageCalls: any[] = [];
  const socket = {
    async fetchMessageHistory(...args: unknown[]) { calls.push(['history', ...args]); return 'history-request-1'; },
    async requestPlaceholderResend(...args: unknown[]) { calls.push(['resend', ...args]); return 'resend-request-1'; },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], { isBaileysApiMethod, isGatedApiTransport, BadRequestException: Error });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    prismaRepository: { message: { findMany: async (...args: unknown[]) => { storageCalls.push(args); return []; } } },
  });
  return { service, socket, calls, storageCalls };
}

test('named history request preserves count, LID key and timestamp at the native socket', async () => {
  const f = fixture();
  const body = { count: 25, oldestMsgKey: key, oldestMsgTimestamp: 1800000000 };
  assert.equal(validate(body, getBaileysNamedBodySchema('fetchMessageHistory')).valid, true);
  const result = await f.service.baileysInvoke('fetchMessageHistory', mapBaileysNamedBodyToArgs('fetchMessageHistory', body));
  assert.deepEqual(result, { method: 'fetchMessageHistory', result: 'history-request-1' });
  assert.deepEqual(f.calls, [['history', 25, key, 1800000000]]);
  assert.deepEqual(f.storageCalls, []);
});

test('named placeholder resend forwards the key and decodes nested binary message data', async () => {
  const f = fixture();
  const body = { messageKey: key, msgData: { message: { imageMessage: { jpegThumbnail: { $base64: 'AQID' } } } } };
  assert.equal(validate(body, getBaileysNamedBodySchema('requestPlaceholderResend')).valid, true);
  const result = await f.service.baileysInvoke('requestPlaceholderResend', mapBaileysNamedBodyToArgs('requestPlaceholderResend', body));
  assert.deepEqual(result, { method: 'requestPlaceholderResend', result: 'resend-request-1' });
  assert.deepEqual(f.calls, [['resend', key, { message: { imageMessage: { jpegThumbnail: Buffer.from([1, 2, 3]) } } }]]);
  assert.deepEqual(f.storageCalls, []);
});

test('history and resend named schemas reject missing required arguments', () => {
  const f = fixture();
  assert.equal(validate({ count: 25, oldestMsgKey: key }, getBaileysNamedBodySchema('fetchMessageHistory')).valid, false);
  assert.equal(validate({}, getBaileysNamedBodySchema('requestPlaceholderResend')).valid, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable history method fails before socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).fetchMessageHistory = undefined;
  await assert.rejects(
    f.service.baileysInvoke('fetchMessageHistory', [25, key, 1800000000]),
    /Baileys method is unavailable on this connection: fetchMessageHistory/,
  );
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// Named schemas and the existing invoke adapter run against a mocked socket and
// storage. This does not test native message retrieval, retries, delivered
// history chunks or a connected WhatsApp account.
