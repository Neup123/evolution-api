import 'express-async-errors';

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express, { Router } from 'express';
import { validate } from 'jsonschema';

import { BaileysNamedInvokeDto } from '../src/api/dto/baileys.dto';
import { HttpStatus } from '../src/api/routes/http-status';
import {
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from '../src/exceptions';
import { coerceFormValue } from '../src/utils/coerceFormBody';
import { instanceCollectionOperation } from '../src/utils/instance-route-context';
import {
  baileysGroupBatchErrorDetail,
  checkedBaileysGroupMetadataBatchResponse,
  parseBaileysGroupMetadataBatch,
} from '../src/validate/baileys.schema';
import { fixtureModule } from './helpers/production-method-fixture';

const routerPath = 'src/api/integrations/channel/whatsapp/baileys.router.ts';
const controllerPath = 'src/api/integrations/channel/whatsapp/baileys.controller.ts';
const jids = ['120363000000000001@g.us', '120363000000000002@g.us', '120363000000000003@g.us', '120363000000000004@g.us'];
const extra = '120363000000000005@g.us';

test('guarded group metadata batch is bounded and returns one exact minimized category per requested group', { timeout: 10000 }, async (t) => {
  const calls: unknown[][] = [];
  const secret = 'fixture-raw-provider-field';
  const partitions = {
    method: 'groupMetadataBatch',
    result: {
      groups: [{ id: jids[0], subject: 'Synthetic group', size: 3, addressingMode: 'lid', announce: true, joinApprovalMode: false }],
      errors: [{ jid: jids[1] }],
      truncated: [{ jid: jids[2] }],
      missing: [jids[3]],
    },
  };
  let providerResult: any = partitions;
  let providerError: unknown;
  let replaceOwner = false;
  const makeService = (owner: string) => ({
    async baileysGroupMetadataBatch(data: any) {
      calls.push([owner, 'batch', data]);
      if (replaceOwner) waMonitor.waInstances.a = b;
      if (providerError) throw providerError;
      return providerResult;
    },
    async baileysInvoke(method: string, args: unknown[]) {
      calls.push([owner, 'legacy', method, args]);
      return { method, result: { id: jids[0] } };
    },
  });
  const a = makeService('a');
  const b = makeService('b');
  const waMonitor = { waInstances: { a, b, legacy: {} } };
  const rows = {
    a: { name: 'a', token: 'fixture-a' },
    b: { name: 'b', token: 'fixture-b' },
    legacy: { name: 'legacy', token: 'fixture-legacy' },
  };
  const prismaRepository = {
    instance: {
      findUnique: async ({ where }: any) => rows[where.name as keyof typeof rows],
      findMany: async ({ where }: any) =>
        rows[where.name as keyof typeof rows] ? [rows[where.name as keyof typeof rows]] : [],
    },
  };
  const configService = { get: (name: string) => ({
    AUTHENTICATION: { API_KEY: { KEY: 'fixture-global' } },
    DATABASE: { SAVE_DATA: { INSTANCE: true } },
    CACHE: { REDIS: { ENABLED: false, SAVE_INSTANCES: false } },
  })[name] };
  class Logger {
    error() {}
    warn() {}
  }
  const { RouterBroker } = fixtureModule('src/api/abstract/abstract.router.ts', {
    Logger, BadRequestException, coerceFormValue, instanceCollectionOperation, validate,
  });
  const { BaileysController } = fixtureModule(controllerPath, {
    Logger, BadRequestException, NotFoundException, InternalServerErrorException,
    baileysGroupBatchErrorDetail, checkedBaileysGroupMetadataBatchResponse,
    supportsLocalRead: () => false,
  });
  const baileysController = new BaileysController(waMonitor, {
    execute: async ({ callLive }: any) => ({ value: await callLive(), source: 'live' }),
  });
  const { authGuard } = fixtureModule('src/api/guards/auth.guard.ts', {
    prismaRepository, configService, Logger, UnauthorizedException, instanceCollectionOperation,
  });
  const { instanceExistsGuard, instanceLoggedGuard } = fixtureModule('src/api/guards/instance.guard.ts', {
    cache: {}, prismaRepository, waMonitor, configService, BadRequestException, ForbiddenException,
    InternalServerErrorException, NotFoundException, instanceCollectionOperation,
  });
  const { BaileysRouter } = fixtureModule(routerPath, {
    RouterBroker, Router, HttpStatus, baileysController, BadRequestException,
    BaileysNamedInvokeDto, InstanceDto: class {}, instanceSchema: null,
    baileysGroupBatchErrorDetail, parseBaileysGroupMetadataBatch,
    BAILEYS_METHOD_GROUPS: { groups: ['groupMetadata'] },
    getBaileysNamedBodySchema: () => ({ type: 'object' }),
    mapBaileysNamedBodyToArgs: (_method: string, body: unknown) => [body],
    mapBaileysNamedQueryToBody: () => ({}),
  });
  const app = express();
  app.use(express.json());
  app.use('/baileys', new BaileysRouter(instanceExistsGuard, instanceLoggedGuard, authGuard.apikey).router);
  app.use((error: any, _req: any, res: any, _next: any) => res.status(error.status || 500).json(error));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}/baileys/groups/`;
  async function post(route: string, body: unknown, key?: string) {
    const response = await fetch(base + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { apikey: key } : {}) },
      body: JSON.stringify(body),
    });
    return { status: response.status, source: response.headers.get('x-evolution-data-source'), body: await response.json() as any };
  }
  assert.equal((await post('groupMetadataBatch/a', { jids })).status, 401);
  assert.equal((await post('groupMetadataBatch/b', { jids }, 'fixture-a')).status, 401);
  assert.equal((await post('groupMetadataBatch/missing', { jids }, 'fixture-a')).status, 404);
  assert.deepEqual(calls, []);

  for (const body of [
    {}, [], { jids: [] }, { jids: [jids[0], jids[0]] }, { jids: ['120363000000000001'] },
    { jids: ['120363000000000001@lid'] }, { jids: [jids[0] + '\n'] }, { jids: ['https://chat.whatsapp.com/token'] },
    { jids: [jids[0]], instanceName: 'b' }, { jids: [jids[0]], live: true },
    { jids: Array.from({ length: 21 }, (_, i) => `12036300000000${i}@g.us`) },
    JSON.parse('{"jids":["120363000000000001@g.us"],"constructor":"unsafe"}'),
  ]) {
    const invalid = await post('groupMetadataBatch/a', body, 'fixture-a');
    assert.equal(invalid.status, 400);
    assert.deepEqual(invalid.body.message, [baileysGroupBatchErrorDetail('group_batch_invalid_request')]);
    assert.equal(invalid.source, null);
  }
  assert.equal((await post('groupMetadataBatch/a?instanceName=b&live=true', { jids }, 'fixture-a')).status, 400);
  assert.deepEqual(calls, []);

  const result = await post('groupMetadataBatch/a', { jids }, 'fixture-a');
  assert.deepEqual(result, { status: 200, source: 'live', body: partitions });
  assert.deepEqual(calls, [['a', 'batch', { jids }]]);

  const corruptResults = [
    { ...partitions, result: { ...partitions.result, groups: [{ id: extra }] } },
    { ...partitions, result: { ...partitions.result, missing: [jids[0]] } },
    { ...partitions, result: { ...partitions.result, missing: [] } },
    { ...partitions, result: { groups: [{ id: jids[1] }, { id: jids[0] }], errors: [], truncated: [{ jid: jids[2] }], missing: [jids[3]] } },
    { ...partitions, result: { ...partitions.result, groups: [{ id: jids[0], participants: [secret] }] } },
    { ...partitions, result: { ...partitions.result, groups: [{ id: jids[0], addressingMode: 'pn' }] } },
    { ...partitions, result: { ...partitions.result, groups: [{ id: jids[0], size: 0 }] } },
    { ...partitions, result: { ...partitions.result, errors: [{ jid: jids[1], status: secret }] } },
    { ...partitions, result: { ...partitions.result, truncated: [{ jid: jids[2], size: 99 }] } },
    { ...partitions, method: 'unexpected' },
    { ...partitions, raw: secret },
  ];
  for (const malformed of corruptResults) {
    providerResult = malformed;
    const invalid = await post('groupMetadataBatch/a', { jids }, 'fixture-a');
    assert.equal(invalid.status, 400);
    assert.deepEqual(invalid.body.message, [baileysGroupBatchErrorDetail('group_batch_unverified')]);
    assert.equal(invalid.source, null);
    assert.ok(!JSON.stringify(invalid.body).includes(secret));
  }
  providerResult = partitions;
  replaceOwner = true;
  const replaced = await post('groupMetadataBatch/a', { jids }, 'fixture-a');
  assert.equal(replaced.status, 400);
  assert.deepEqual(replaced.body.message, [baileysGroupBatchErrorDetail('group_batch_unverified')]);
  assert.equal(replaced.source, null);
  replaceOwner = false;
  waMonitor.waInstances.a = a;

  providerError = { status: 409, error: 'Conflict', message: [{ code: 'group_membership_unproven', raw: secret }] };
  const unproven = await post('groupMetadataBatch/a', { jids }, 'fixture-a');
  assert.equal(unproven.status, 409);
  assert.deepEqual(unproven.body.message, [baileysGroupBatchErrorDetail('group_membership_unproven')]);
  assert.equal(unproven.source, null);
  providerError = new Error(secret);
  const unavailable = await post('groupMetadataBatch/a', { jids }, 'fixture-a');
  assert.equal(unavailable.status, 400);
  assert.deepEqual(unavailable.body.message, [baileysGroupBatchErrorDetail('group_batch_unavailable')]);
  assert.ok(!JSON.stringify(unavailable.body).includes(secret));
  providerError = undefined;
  assert.equal((await post('groupMetadataBatch/legacy', { jids }, 'fixture-legacy')).status, 400);

  const legacy = await post('groupMetadata/a', { jid: jids[0] }, 'fixture-a');
  assert.deepEqual(legacy.body, { method: 'groupMetadata', result: { id: jids[0] } });
  assert.equal(calls.at(-1)?.[1], 'legacy');
  assert.ok(!calls.some((call) => call[0] === 'b'));
});
