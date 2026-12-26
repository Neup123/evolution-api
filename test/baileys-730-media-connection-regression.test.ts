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
    async refreshMediaConn(...args: unknown[]) {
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
    prismaRepository: { media: { create: async (...args: unknown[]) => { storageCalls.push(args); } } },
  });
  return { service, socket, calls, storageCalls, failWith: (error: unknown) => { failure = error; } };
}

test('forced media refresh preserves host ordering and serializes the fetch date', async () => {
  const response = {
    auth: 'synthetic-token', ttl: 300, fetchDate: new Date('2026-01-02T03:04:05.000Z'),
    hosts: [
      { hostname: 'one.example.test', maxContentLengthBytes: 1000 },
      { hostname: 'two.example.test', maxContentLengthBytes: 2000 },
    ],
  };
  const f = fixture(response);
  const body = { forceGet: true };
  assert.equal(validate(body, getBaileysNamedBodySchema('refreshMediaConn')).valid, true);
  const result = await f.service.baileysInvoke('refreshMediaConn', mapBaileysNamedBodyToArgs('refreshMediaConn', body));
  assert.deepEqual(result, { method: 'refreshMediaConn', result: {
    ...response, fetchDate: '2026-01-02T03:04:05.000Z',
  } });
  assert.deepEqual(f.calls, [[true]]);
  assert.deepEqual(f.storageCalls, []);
});

test('false and omitted force values remain distinct socket arguments', async () => {
  const f = fixture({ auth: 'synthetic-token', ttl: 0, hosts: [] });
  for (const body of [{ forceGet: false }, {}]) {
    assert.equal(validate(body, getBaileysNamedBodySchema('refreshMediaConn')).valid, true);
    const result = await f.service.baileysInvoke('refreshMediaConn', mapBaileysNamedBodyToArgs('refreshMediaConn', body));
    assert.deepEqual(result, { method: 'refreshMediaConn', result: { auth: 'synthetic-token', ttl: 0, hosts: [] } });
  }
  assert.deepEqual(f.calls, [[false], [undefined]]);
  assert.deepEqual(f.storageCalls, []);
});

test('native query timeout returns a distinct error without replaying the refresh', async () => {
  const f = fixture(null);
  f.failWith(Object.assign(new Error('synthetic timeout'), { output: { statusCode: 408 } }));
  await assert.rejects(f.service.baileysInvoke('refreshMediaConn', [true]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_timeout' &&
      error.detail.method === 'refreshMediaConn' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[true]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable media refresh fails before socket or storage work', async () => {
  const f = fixture(null);
  (f.socket as any).refreshMediaConn = undefined;
  await assert.rejects(f.service.baileysInvoke('refreshMediaConn', [true]),
    /Baileys method is unavailable on this connection: refreshMediaConn/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and serializer using mocked socket
// and storage. It does not test native media connectivity, uploads, token
// validity, persistent storage or a connected WhatsApp account.
