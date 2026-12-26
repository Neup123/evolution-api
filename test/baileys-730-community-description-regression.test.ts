import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { BAILEYS_METHOD_METADATA } from '../src/api/integrations/channel/whatsapp/baileys.generated';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const community = '120363000000000001@g.us';
const parent = '120363000000000002@g.us';

class BadRequestException extends Error {
  constructor(public readonly detail: any) {
    super(typeof detail === 'string' ? detail : detail.message);
  }
}

function fixture(metadata: any) {
  const calls: any[] = [], storageCalls: any[] = [];
  let onRead: () => void = () => {};
  const socket = {
    async communityUpdateDescription(...args: unknown[]) { calls.push(['unexpected-native-community', ...args]); },
    async groupMetadata(jid: string) { calls.push(['metadata', jid]); onRead(); return metadata; },
    async groupUpdateDescription(...args: unknown[]) { calls.push(['update', ...args]); },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], {
    isBaileysApiMethod, isGatedApiTransport, BadRequestException, DeliveryUnknownError, SendBusyError,
    queryFailureCode, BAILEYS_METHOD_METADATA,
  });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    prismaRepository: { group: { update: async (...args: unknown[]) => { storageCalls.push(args); } } },
  });
  return { service, socket, calls, storageCalls, onRead: (fn: () => void) => { onRead = fn; } };
}

test('named description update validates the parent and forwards the exact text', async () => {
  const f = fixture({ id: community, isCommunity: true });
  const body = { jid: community, description: 'Community description' };
  assert.equal(validate(body, getBaileysNamedBodySchema('communityUpdateDescription')).valid, true);
  const result = await f.service.baileysInvoke('communityUpdateDescription', mapBaileysNamedBodyToArgs('communityUpdateDescription', body));
  assert.deepEqual(result, { method: 'communityUpdateDescription', result: null });
  assert.deepEqual(f.calls, [['metadata', community], ['update', community, 'Community description']]);
  assert.deepEqual(f.storageCalls, []);
});

test('regular group is rejected before description mutation', async () => {
  const f = fixture({ id: community, isCommunity: false });
  await assert.rejects(f.service.baileysInvoke('communityUpdateDescription', [community, 'Text']),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_operation_failed' &&
      error.message.includes('regular group'));
  assert.deepEqual(f.calls, [['metadata', community]]);
  assert.deepEqual(f.storageCalls, []);
});

test('subgroup rejection identifies its parent and does not mutate', async () => {
  const f = fixture({ id: community, isCommunity: false, linkedParent: parent });
  await assert.rejects(f.service.baileysInvoke('communityUpdateDescription', [community, 'Text']),
    (error: any) => error instanceof BadRequestException && error.message.includes(parent));
  assert.deepEqual(f.calls, [['metadata', community]]);
  assert.deepEqual(f.storageCalls, []);
});

test('socket replacement during metadata read prevents description mutation', async () => {
  const f = fixture({ id: community, isCommunity: true });
  f.onRead(() => { f.service.client = {}; });
  await assert.rejects(f.service.baileysInvoke('communityUpdateDescription', [community, 'Text']),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_connection_unavailable');
  assert.deepEqual(f.calls, [['metadata', community]]);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter with mocked metadata, socket and
// storage. It does not test native community discovery, server-side changes,
// persistent storage or a connected WhatsApp account.
