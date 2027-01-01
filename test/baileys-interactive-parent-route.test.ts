import assert from 'node:assert/strict';
import { test } from 'node:test';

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
  baileysStoredInteractiveResultSchema,
  checkedBaileysMessageEvidence,
  checkedBaileysStoredInteractiveResult,
  parseBaileysStoredMessageRead,
} from '../src/validate/baileys.schema';
import { fixtureModule } from './helpers/production-method-fixture';

const messageId = 'archive-current-reply';
const parentMessageId = 'archive-matching-outgoing';
const result = { messageId, response: { type: 'buttons', id: 'choice-id' }, parentMessageId };
const evidence = {
  messageId,
  key: { id: 'native-reply', remoteJid: '15550001001@s.whatsapp.net', fromMe: false },
  playedAt: null,
  status: null,
  archiveState: 'AUTHORITATIVE',
};

/** Exact registered route, guards, broker, controller and bounded schema.
 * Archive parent matching is proved in the native/service tests; the service
 * return below is synthetic. No listener, database, provider or campaign writes.
 */
function fixture() {
  const calls: unknown[][] = [];
  let serviceResult: unknown = result;
  let serviceError: unknown;
  let change: 'monitor' | 'instance' | 'integration' | null = null;
  const makeService = (
    owner: string,
    integration = Integration.WHATSAPP_BAILEYS,
    instanceId = 'fixture-id-' + owner,
  ) => {
    const service = {
      integration,
      instanceId,
      async getInteractiveResponse(id: string) {
        calls.push([owner, 'interactive', id]);
        if (change === 'monitor') waMonitor.waInstances.a = replacement;
        if (change === 'instance') service.instanceId = 'replacement-instance-id';
        if (change === 'integration') service.integration = Integration.WHATSAPP_BUSINESS;
        if (serviceError) throw serviceError;
        return serviceResult;
      },
      async getMessageEvidence(id: string) {
        calls.push([owner, 'evidence', id]);
        return evidence;
      },
    };
    return service;
  };
  const a = makeService('a');
  const replacement = makeService('replacement');
  const waMonitor = {
    waInstances: {
      a,
      b: makeService('b'),
      business: makeService('business', Integration.WHATSAPP_BUSINESS),
      missingId: makeService('missingId', Integration.WHATSAPP_BAILEYS, ''),
      legacy: {},
    },
  };
  const rows = Object.fromEntries(
    Object.keys(waMonitor.waInstances).map((name) => [name, { name, token: 'fixture-' + name }]),
  );
  const prismaRepository = {
    instance: {
      findUnique: async ({ where }: any) => rows[where.name],
      findMany: async ({ where }: any) => (rows[where.name] ? [rows[where.name]] : []),
    },
  };
  const config: Record<string, unknown> = {
    AUTHENTICATION: { API_KEY: { KEY: 'fixture-global' } },
    DATABASE: { SAVE_DATA: { INSTANCE: true } },
    CACHE: { REDIS: { ENABLED: false, SAVE_INSTANCES: false } },
  };
  const configService = { get: (name: string) => config[name] };
  class Logger {
    error() {}
    warn() {}
  }
  const { RouterBroker } = fixtureModule('src/api/abstract/abstract.router.ts', {
    Logger,
    BadRequestException,
    coerceFormValue,
    instanceCollectionOperation,
    validate,
  });
  const { BaileysController } = fixtureModule('src/api/integrations/channel/whatsapp/baileys.controller.ts', {
    Logger,
    Integration,
    BadRequestException,
    InternalServerErrorException,
    NotFoundException,
    checkedBaileysMessageEvidence,
    checkedBaileysStoredInteractiveResult,
    supportsLocalRead: () => false,
  });
  const baileysController = new BaileysController(waMonitor, {
    execute: async () => assert.fail('No cache fallback or native query'),
  });
  const { authGuard } = fixtureModule('src/api/guards/auth.guard.ts', {
    prismaRepository,
    configService,
    Logger,
    UnauthorizedException,
    instanceCollectionOperation,
  });
  const { instanceExistsGuard, instanceLoggedGuard } = fixtureModule('src/api/guards/instance.guard.ts', {
    cache: {},
    prismaRepository,
    waMonitor,
    configService,
    BadRequestException,
    ForbiddenException,
    InternalServerErrorException,
    NotFoundException,
    instanceCollectionOperation,
  });
  const guards = [instanceExistsGuard, instanceLoggedGuard, authGuard.apikey];
  const routes = new Map<string, Function[]>();
  const router = {
    post(path: string, ...handlers: Function[]) {
      routes.set(path, handlers);
      return this;
    },
    get() {
      return this;
    },
  };
  const { BaileysRouter } = fixtureModule('src/api/integrations/channel/whatsapp/baileys.router.ts', {
    RouterBroker,
    Router: () => router,
    HttpStatus,
    baileysController,
    BadRequestException,
    BaileysNamedInvokeDto,
    InstanceDto: class {},
    instanceSchema: null,
    parseBaileysStoredMessageRead,
    BAILEYS_METHOD_GROUPS: { messages: ['readMessages'] },
    getBaileysNamedBodySchema: () => ({ type: 'object' }),
    mapBaileysNamedBodyToArgs: () => [],
    mapBaileysNamedQueryToBody: () => ({}),
  });
  new BaileysRouter(...guards);
  for (const route of [
    '/messages/getInteractiveResponse/:instanceName',
    '/messages/getMessageEvidence/:instanceName',
  ]) {
    assert.equal(routes.get(route)?.length, 4);
    assert.deepEqual(routes.get(route)?.slice(0, -1), guards);
  }

  async function post(
    body: unknown,
    key: string | null = 'fixture-a',
    instanceName = 'a',
    query = {},
    action = 'getInteractiveResponse',
  ) {
    const route = '/messages/' + action + '/:instanceName';
    const handlers = routes.get(route);
    assert.ok(handlers);
    const req = {
      params: { instanceName },
      query,
      method: 'POST',
      baseUrl: '/baileys',
      route: { path: route },
      body,
      get: (header: string) => (header === 'apikey' ? key : undefined),
      is: (type: string) => (type === 'application/json' ? 'application/json' : false),
    };
    let status: number | undefined;
    let response: unknown;
    const headers: Record<string, string> = {};
    const res = {
      status(value: number) {
        status = value;
        return this;
      },
      json(value: unknown) {
        response = value;
        return this;
      },
      setHeader(name: string, value: string) {
        headers[name] = value;
        return this;
      },
    };
    try {
      for (const guard of handlers.slice(0, -1)) {
        let passed = false;
        await guard(req, res, () => {
          passed = true;
        });
        assert.ok(passed, 'A successful guard must call next');
      }
      await handlers[handlers.length - 1](req, res);
      return { status, body: response, headers };
    } catch (error) {
      if (typeof error?.status !== 'number') throw error;
      return { status: error.status, body: error, headers };
    }
  }

  return {
    calls,
    post,
    result(value: unknown) {
      serviceResult = value;
      serviceError = undefined;
    },
    refuse(value: unknown) {
      serviceError = value;
    },
    change(value: typeof change) {
      change = value;
      waMonitor.waInstances.a = a;
      a.instanceId = 'fixture-id-a';
      a.integration = Integration.WHATSAPP_BAILEYS;
    },
  };
}

test('interactive response exposes only a valid optional archived parent within the current authorized instance', async () => {
  const choices = [
    { type: 'buttons', id: 'choice' },
    { type: 'template', id: 'choice' },
    { type: 'list', id: 'row' },
    { type: 'native_flow', name: 'quick_reply', id: 'choice', version: 3 },
    { type: 'native_flow', name: 'single_select', id: 'row' },
  ];
  const baseline = [
    ...choices.map((response) => ({ messageId, response })),
    { messageId, response: null },
    { messageId, response: { type: 'native_flow', name: 'form_message', hasParsedResponse: true, version: 3 } },
    { messageId, response: { type: 'native_flow', name: 'galaxy_message', hasParsedResponse: false } },
  ];
  for (const value of baseline) {
    assert.equal(validate(value, baileysStoredInteractiveResultSchema).valid, true);
    assert.deepEqual(checkedBaileysStoredInteractiveResult(value, messageId), value);
  }
  for (const response of choices) {
    const value = { messageId, response, parentMessageId };
    assert.equal(validate(value, baileysStoredInteractiveResultSchema).valid, true);
    assert.deepEqual(checkedBaileysStoredInteractiveResult(value, messageId), value);
  }
  const invalidParents = [
    { ...result, parentMessageId: null },
    { ...result, parentMessageId: '' },
    { ...result, parentMessageId: 'native/quoted' },
    { ...result, parentMessageId: 'archive-parent\n' },
    { ...result, parentMessageId: 'a'.repeat(129) },
    { ...result, response: null },
    { ...result, response: { type: 'native_flow', name: 'form_message', hasParsedResponse: true } },
    { ...result, response: { type: 'native_flow', name: 'galaxy_message', hasParsedResponse: true } },
    { ...result, response: { type: 'native_flow', name: 'unknown', id: 'choice' } },
    { ...result, response: { type: 'buttons', id: '' } },
    { ...result, quotedId: 'private' },
    { ...result, quotedParticipant: 'private' },
    { ...result, parent: { id: parentMessageId } },
    { ...result, parentMessageId: undefined },
  ];
  // The schema rejects nonselected response branches; equal IDs are an
  // additional exact relationship check at the outer controller boundary.
  for (const value of invalidParents) {
    if (value.parentMessageId !== undefined)
      assert.equal(validate(value, baileysStoredInteractiveResultSchema).valid, false, JSON.stringify(value));
    assert.throws(
      () => checkedBaileysStoredInteractiveResult(value, messageId),
      (error: any) => error?.status === 500,
    );
  }
  const equalParent = { ...result, parentMessageId: messageId };
  assert.throws(
    () => checkedBaileysStoredInteractiveResult(equalParent, messageId),
    (error: any) => error?.status === 500,
  );
  const hidden = { ...result };
  Object.defineProperty(hidden, 'quotedId', { value: 'private' });
  assert.throws(
    () => checkedBaileysStoredInteractiveResult(hidden, messageId),
    (error: any) => error?.status === 500,
  );

  const f = fixture();
  const body = { messageId };
  assert.equal((await f.post(body, null)).status, 401);
  assert.equal((await f.post(body, 'fixture-a', 'b')).status, 401);
  assert.equal((await f.post(body, 'fixture-a', 'missing')).status, 404);
  for (const name of ['business', 'missingId', 'legacy']) {
    const missing = await f.post(body, 'fixture-' + name, name);
    assert.equal(missing.status, 404);
    assert.deepEqual(missing.headers, {});
  }
  for (const request of [
    {},
    { ...body, parentMessageId },
    { ...body, quotedId: 'private' },
    { ...body, instanceName: 'b' },
  ])
    assert.equal((await f.post(request)).status, 400);
  assert.equal((await f.post(body, 'fixture-a', 'a', { instanceName: 'b' })).status, 400);
  assert.equal(f.calls.length, 0);

  const ok = (value: unknown) => ({
    status: 200,
    body: { method: 'getInteractiveResponse', result: value },
    headers: { 'X-Evolution-Data-Source': 'local' },
  });
  assert.deepEqual(await f.post(body), ok(result));
  assert.deepEqual(f.calls, [['a', 'interactive', messageId]]);
  for (const value of baseline) {
    f.result(value);
    assert.deepEqual(await f.post(body), ok(value));
  }
  for (const value of [...invalidParents, equalParent]) {
    f.result(value);
    const response = await f.post(body);
    assert.equal(response.status, 500);
    assert.deepEqual(response.headers, {});
    assert.ok(!JSON.stringify(response.body).includes('private'));
  }
  f.result(result);
  for (const change of ['monitor', 'instance', 'integration'] as const) {
    f.change(change);
    const response = await f.post(body);
    assert.equal(response.status, 404);
    assert.deepEqual(response.headers, {});
    assert.ok(!JSON.stringify(response.body).includes(parentMessageId));
    f.change(null);
  }
  f.refuse({ status: 404, message: ['private'] });
  const missing = await f.post(body);
  assert.equal(missing.status, 404);
  assert.ok(!JSON.stringify(missing.body).includes('private'));

  assert.deepEqual(await f.post(body, 'fixture-a', 'a', {}, 'getMessageEvidence'), {
    status: 200,
    body: { method: 'getMessageEvidence', result: evidence },
    headers: { 'X-Evolution-Data-Source': 'local' },
  });
});
