import 'express-async-errors';

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express, { Router } from 'express';
import { validate } from 'jsonschema';

import { BaileysNamedInvokeDto } from '../src/api/dto/baileys.dto';
import { HttpStatus } from '../src/api/routes/http-status';
import { Integration } from '../src/api/types/wa.types';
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
  checkedBaileysConnectionEvidence,
  checkedBaileysMessageEvidence,
  checkedBaileysStoredInteractiveResult,
  parseBaileysMarkPlayed,
  parseBaileysReadStoredMessages,
  parseBaileysStoredMessageRead,
} from '../src/validate/baileys.schema';
import { fixtureClass, fixtureModule } from './helpers/production-method-fixture';

const routerPath = 'src/api/integrations/channel/whatsapp/baileys.router.ts';
const controllerPath = 'src/api/integrations/channel/whatsapp/baileys.controller.ts';
const safeKey = { id: 'WA-fixture', remoteJid: '100@lid', fromMe: false, device: 0 };
const playedAt = '2027-01-01T01:00:00.000Z';
const asObject = (value: unknown) => value as Record<string, any>;

test('stored Baileys evidence and explicit receipts use guarded typed archive routes without raw arguments', { timeout: 10000 }, async (t) => {
  const calls: unknown[][] = [];
  const secret = 'fixture-raw-secret-never-returned';
  const safeEvidence = { messageId: 'archive-a', key: safeKey, playedAt, status: 'EDITED', archiveState: 'PLAYED' };
  const makeService = (owner: string) => ({
    integration: Integration.WHATSAPP_BAILEYS,
    instanceId: 'fixture-instance-' + owner,
    async getInteractiveResponse(messageId: string) {
      calls.push([owner, 'interactive', messageId]);
      if (messageId === 'wrong-result') return { messageId: 'archive-b', response: null };
      if (messageId === 'wrong-discriminator')
        return { messageId, response: { type: 'unreviewed', name: 'form_message', hasParsedResponse: true } };
      if (messageId === 'missing-marker')
        return { messageId, response: { type: 'native_flow', name: 'form_message' } };
      if (messageId === 'unsafe-result')
        return { messageId, response: { type: 'native_flow', name: 'form_message', hasParsedResponse: true, answers: { secret } } };
      if (messageId === `archive-${owner}`)
        return { messageId, response: { type: 'native_flow', name: 'form_message', version: 3, hasParsedResponse: true } };
      if (messageId === 'noninteractive') return { messageId, response: null };
      throw new NotFoundException(secret);
    },
    async getMessageEvidence(messageId: string) {
      calls.push([owner, 'evidence', messageId]);
      if (messageId === 'unsafe-result') return { ...safeEvidence, messageId, key: { ...safeKey, raw: secret } };
      if (messageId === 'archive-a' && owner === 'a') return safeEvidence;
      throw new NotFoundException(secret);
    },
    async baileysMarkPlayedStored(data: any) {
      calls.push([owner, 'played', data]);
      if (data.messageId === 'unproven')
        throw { status: 409, error: 'Conflict', message: [{ code: 'stored_owner_unproven', retryable: false, raw: secret }] };
      if (data.messageId === 'unknown') throw new Error(secret);
      return { method: 'markPlayed', result: null };
    },
    async baileysReadStoredMessages(data: any) {
      calls.push([owner, 'read', data]);
      return { method: 'readMessages', result: null };
    },
    async baileysInvoke(method: string, args: unknown[]) {
      calls.push([owner, 'legacy', method, args]);
      return { method, result: null };
    },
  });
  const a = makeService('a');
  const b = makeService('b');
  const waMonitor = { waInstances: { a, b, legacy: {} } };
  const records = {
    a: { name: 'a', token: 'fixture-a' },
    b: { name: 'b', token: 'fixture-b' },
    legacy: { name: 'legacy', token: 'fixture-legacy' },
  };
  const prismaRepository = {
    instance: {
      findUnique: async ({ where }: any) => records[where.name as keyof typeof records],
      findMany: async ({ where }: any) =>
        records[where.name as keyof typeof records] ? [records[where.name as keyof typeof records]] : [],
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
    Logger, BadRequestException, NotFoundException, InternalServerErrorException, Integration,
    checkedBaileysMessageEvidence, checkedBaileysStoredInteractiveResult,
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
    parseBaileysStoredMessageRead, parseBaileysMarkPlayed, parseBaileysReadStoredMessages,
    BAILEYS_METHOD_GROUPS: { messages: ['readMessages'] },
    getBaileysNamedBodySchema: () => ({ type: 'object' }),
    mapBaileysNamedBodyToArgs: (_method: string, body: unknown) => [body],
    mapBaileysNamedQueryToBody: () => ({}),
  });
  const app = express();
  app.use(express.json(), express.urlencoded({ extended: false }));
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
  const base = `http://127.0.0.1:${addr.port}/baileys/messages/`;
  async function post(route: string, body: unknown, key?: string) {
    const response = await fetch(base + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { apikey: key } : {}) },
      body: JSON.stringify(body),
    });
    return { status: response.status, source: response.headers.get('x-evolution-data-source'), body: await response.json() };
  }
  assert.equal((await post('getMessageEvidence/a', { messageId: 'archive-a' })).status, 401);
  assert.equal((await post('getInteractiveResponse/b', { messageId: 'archive-b' }, 'fixture-a')).status, 401);
  assert.equal((await post('markPlayed/b', { messageId: 'archive-b' }, 'fixture-a')).status, 401);
  assert.deepEqual(calls, []);

  for (const body of [
    {}, [], { messageId: '' }, { messageId: 'bad/id' }, { messageId: 'a'.repeat(129) },
    { messageId: 'archive-a', instanceName: 'b' }, { messageId: 'archive-a', live: true },
    { messageId: 'archive-a', message: { params: secret } },
    JSON.parse('{"messageId":"archive-a","__proto__":{"unsafe":true}}'),
  ]) {
    const invalid = await post('getInteractiveResponse/a', body, 'fixture-a');
    assert.equal(invalid.status, 400);
    assert.ok(!JSON.stringify(invalid.body).includes(secret));
  }
  assert.equal((await post('getMessageEvidence/a?instanceName=b', { messageId: 'archive-a' }, 'fixture-a')).status, 400);
  assert.deepEqual(calls, []);
  let accessorInvoked = false;
  const unsafeBody = Object.defineProperty({}, 'messageId', {
    enumerable: true,
    get: () => { accessorInvoked = true; return 'archive-a'; },
  });
  assert.throws(() => parseBaileysStoredMessageRead(unsafeBody), (error: any) => error?.status === 400);
  assert.equal(accessorInvoked, false);

  const result = await post('getInteractiveResponse/a', { messageId: 'archive-a' }, 'fixture-a');
  assert.deepEqual(result, {
    status: 200,
    source: 'local',
    body: { method: 'getInteractiveResponse', result: { messageId: 'archive-a', response: {
      type: 'native_flow', name: 'form_message', version: 3, hasParsedResponse: true,
    } } },
  });
  const evidence = await post('getMessageEvidence/a', { messageId: 'archive-a' }, 'fixture-a');
  assert.deepEqual(evidence.body, { method: 'getMessageEvidence', result: safeEvidence });
  assert.equal(evidence.source, 'local');
  assert.equal(Object.hasOwn(asObject(evidence.body).result, 'playedTimestamp'), false);
  assert.equal((await post('getInteractiveResponse/a', { messageId: 'noninteractive' }, 'fixture-a')).body.result.response, null);
  const missing = await post('getInteractiveResponse/a', { messageId: 'archive-b' }, 'fixture-a');
  assert.equal(missing.status, 404);
  assert.ok(!JSON.stringify(missing.body).includes(secret));
  assert.equal((await post('getMessageEvidence/legacy', { messageId: 'archive-a' }, 'fixture-legacy')).status, 404);
  for (const [route, messageId] of [
    ['getInteractiveResponse/a', 'unsafe-result'],
    ['getInteractiveResponse/a', 'wrong-result'],
    ['getInteractiveResponse/a', 'wrong-discriminator'],
    ['getInteractiveResponse/a', 'missing-marker'],
    ['getMessageEvidence/a', 'unsafe-result'],
  ]) {
    const invalid = await post(route, { messageId }, 'fixture-a');
    assert.equal(invalid.status, 500);
    assert.ok(!JSON.stringify(invalid.body).includes(secret));
  }

  calls.length = 0;
  for (const body of [
    { messageIds: [] }, { messageIds: ['archive-a', 'archive-a'] }, { messageIds: ['archive-a'], perChat: 'true' },
    { messageIds: ['archive-a'], key: safeKey }, { messageIds: Array.from({ length: 101 }, (_, n) => 'm' + n) },
  ]) {
    const invalid = await post('readStoredMessages/a', body, 'fixture-a');
    assert.equal(invalid.status, 400);
    assert.equal(asObject(invalid.body).message[0].code, 'baileys_receipt_invalid_request');
  }
  assert.deepEqual(calls, []);
  const played = await post('markPlayed/a', { messageId: 'archive-a' }, 'fixture-a');
  assert.deepEqual(played.body, { method: 'markPlayed', result: null });
  const read = await post('readStoredMessages/a', { messageIds: ['archive-a'], perChat: true }, 'fixture-a');
  assert.deepEqual(read.body, { method: 'readMessages', result: null });
  await post('readStoredMessages/a', { messageIds: ['archive-a'] }, 'fixture-a');
  assert.deepEqual(calls, [
    ['a', 'played', { messageId: 'archive-a' }],
    ['a', 'read', { messageIds: ['archive-a'], perChat: true }],
    ['a', 'read', { messageIds: ['archive-a'] }],
  ]);
  const unproven = await post('markPlayed/a', { messageId: 'unproven' }, 'fixture-a');
  assert.equal(unproven.status, 409);
  assert.equal(asObject(unproven.body).message[0].code, 'stored_owner_unproven');
  assert.equal(asObject(unproven.body).message[0].retryable, false);
  assert.ok(!JSON.stringify(unproven.body).includes(secret));
  const unknown = await post('markPlayed/a', { messageId: 'unknown' }, 'fixture-a');
  assert.equal(unknown.status, 400);
  assert.equal(asObject(unknown.body).message[0].code, 'baileys_receipt_outcome_unknown');
  assert.equal(asObject(unknown.body).message[0].retryable, false);
  assert.ok(!JSON.stringify(unknown.body).includes(secret));

  const legacy = await post('readMessages/a', { keys: [safeKey] }, 'fixture-a');
  assert.deepEqual(legacy.body, { method: 'readMessages', result: null });
  assert.equal(calls.at(-1)?.[1], 'legacy');
  assert.ok(!calls.some((call) => call[0] === 'b'));
});

test('instance connection read adds only current closed Baileys evidence and keeps legacy shape on unknown or malformed data', async () => {
  const Controller = fixtureClass('src/api/controllers/instance.controller.ts', 'InstanceController', ['connectionState'], {
    checkedBaileysConnectionEvidence,
  });
  const exact = {
    version: '7.4.0',
    nativeSocketStatus: 'connecting',
    sendReady: false,
    authStore: 'redis',
    nativeLifecycleEnabled: true,
    loginFailure: { kind: 'temporarily-banned', reason: 402, expiresAt: playedAt },
    passkeyRequired: null,
  };
  const service = { connectionStatus: { state: 'connecting' }, getProviderConnectionEvidence: () => exact };
  const controller = Object.assign(new Controller(), {
    waMonitor: { waInstances: { a: service, legacy: { connectionStatus: { state: 'close' } } } },
  });
  assert.deepEqual(await controller.connectionState({ instanceName: 'a' }), {
    instance: { instanceName: 'a', state: 'connecting', baileys: exact },
  });
  assert.deepEqual(await controller.connectionState({ instanceName: 'legacy' }), {
    instance: { instanceName: 'legacy', state: 'close' },
  });
  const unknown = { ...exact, nativeSocketStatus: null, authStore: null, nativeLifecycleEnabled: null, loginFailure: null };
  service.getProviderConnectionEvidence = () => unknown;
  assert.deepEqual(await controller.connectionState({ instanceName: 'a' }), {
    instance: { instanceName: 'a', state: 'connecting', baileys: unknown },
  });
  for (const malformed of [
    { ...exact, sendReady: true },
    { ...exact, loginFailure: { ...exact.loginFailure, noticeText: 'private' } },
    { ...exact, passkeyRequired: false },
    { ...exact, rawCredentials: 'private' },
  ]) {
    service.getProviderConnectionEvidence = () => malformed as any;
    assert.deepEqual(await controller.connectionState({ instanceName: 'a' }), {
      instance: { instanceName: 'a', state: 'connecting' },
    });
  }
});
