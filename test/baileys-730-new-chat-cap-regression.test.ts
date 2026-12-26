import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';

class BadRequestException extends Error {
  constructor(public readonly detail: any) {
    super(typeof detail === 'string' ? detail : detail.message);
  }
}

function fixture(response: unknown) {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async fetchNewChatMessageCap(...args: unknown[]) {
      calls.push(args);
      if (failure) throw failure;
      return response;
    },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], { isBaileysApiMethod, isGatedApiTransport, BadRequestException, DeliveryUnknownError, SendBusyError, queryFailureCode });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    prismaRepository: { instance: { update: async (...args: unknown[]) => { storageCalls.push(args); } } },
  });
  return { service, socket, calls, storageCalls, failWith: (error: unknown) => { failure = error; } };
}

test('named cap read preserves zero quota and capped status without arguments', async () => {
  const response = {
    total_quota: 0, used_quota: 0, cycle_start_timestamp: '1800000000',
    cycle_end_timestamp: '1800086400', capping_status: 'CAPPED', ote_status: 'EXHAUSTED',
  };
  const f = fixture(response);
  const body = {};
  assert.equal(validate(body, getBaileysNamedBodySchema('fetchNewChatMessageCap')).valid, true);
  const result = await f.service.baileysInvoke('fetchNewChatMessageCap',
    mapBaileysNamedBodyToArgs('fetchNewChatMessageCap', body));
  assert.deepEqual(result, { method: 'fetchNewChatMessageCap', result: response });
  assert.deepEqual(f.calls, [[]]);
  assert.deepEqual(f.storageCalls, []);
});

test('partial native quota response remains partial rather than inventing a limit', async () => {
  const response = { used_quota: 3, capping_status: 'FIRST_WARNING' };
  const f = fixture(response);
  const result = await f.service.baileysInvoke('fetchNewChatMessageCap', []);
  assert.deepEqual(result, { method: 'fetchNewChatMessageCap', result: response });
  assert.equal('total_quota' in result.result, false);
  assert.deepEqual(f.calls, [[]]);
  assert.deepEqual(f.storageCalls, []);
});

test('native query timeout returns a distinct error without replaying the read', async () => {
  const f = fixture(null);
  f.failWith(Object.assign(new Error('synthetic timeout'), { output: { statusCode: 408 } }));
  await assert.rejects(f.service.baileysInvoke('fetchNewChatMessageCap', []),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_timeout' &&
      error.detail.method === 'fetchNewChatMessageCap' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable cap method fails before socket or storage work', async () => {
  const f = fixture(null);
  (f.socket as any).fetchNewChatMessageCap = undefined;
  await assert.rejects(f.service.baileysInvoke('fetchNewChatMessageCap', []),
    /Baileys method is unavailable on this connection: fetchNewChatMessageCap/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not test native limits, cache invalidation,
// delivery decisions or a connected WhatsApp account.
