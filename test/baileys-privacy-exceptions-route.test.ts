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
  baileysPrivacyExceptionReadErrorDetail,
  checkedBaileysPrivacyExceptionsResponse,
  parseBaileysPrivacyExceptions,
} from '../src/validate/baileys.schema';
import { fixtureModule } from './helpers/production-method-fixture';

const request = { category: 'status' as const };
const pn = '15550001001@s.whatsapp.net';
const lid = '123456789@lid';
const result = {
  method: 'fetchPrivacyExceptions',
  result: { category: 'status', observedExceptionIds: [pn, lid] },
};
const empty = { method: 'fetchPrivacyExceptions', result: { category: 'status', observedExceptionIds: [] } };
const detail = baileysPrivacyExceptionReadErrorDetail;
const rejected = (code: Parameters<typeof detail>[0]) => (error: any) =>
  error?.status === 400 && error?.message?.[0]?.code === code && error?.message?.[0]?.retryable === false;

/** Actual registered router, guard, broker and controller bodies. Only
 * in-memory requests and service responses are synthetic. Native owner,
 * version-marker and log-patch proof are tested separately by their owner.
 * No HTTP listener, actual account read, database or provider operation.
 */
function routeFixture() {
  const calls: { owner: string; input: unknown }[] = [];
  let providerResult: unknown = result;
  let providerError: unknown;
  let replaceOwner = false;
  let localReads = 0;
  let unexpectedGenericCalls = 0;
  const makeService = (owner: string, integration = Integration.WHATSAPP_BAILEYS) => ({
    integration,
    async baileysFetchPrivacyExceptions(input: unknown) {
      calls.push({ owner, input });
      if (replaceOwner) waMonitor.waInstances.a = replacement;
      if (providerError) throw providerError;
      return providerResult;
    },
    async baileysInvoke() {
      unexpectedGenericCalls++;
      throw new Error('Unexpected generic native query');
    },
  });
  const a = makeService('a');
  const replacement = makeService('replacement');
  const waMonitor = {
    waInstances: {
      a,
      b: makeService('b'),
      legacy: { integration: Integration.WHATSAPP_BAILEYS },
      business: makeService('business', Integration.WHATSAPP_BUSINESS),
    },
  };
  const names = ['a', 'b', 'legacy', 'business'];
  const rows = Object.fromEntries(names.map((name) => [name, { name, token: 'fixture-' + name }]));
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
  const genericMethods = { messages: ['fetchPrivacySettings'] };
  const legacyResult = { method: 'fetchPrivacySettings', result: { status: 'contacts' } };
  const { BaileysController } = fixtureModule('src/api/integrations/channel/whatsapp/baileys.controller.ts', {
    Logger,
    Integration,
    BadRequestException,
    InternalServerErrorException,
    NotFoundException,
    baileysPrivacyExceptionReadErrorDetail,
    checkedBaileysPrivacyExceptionsResponse,
    parseBaileysPrivacyExceptions,
    supportsLocalRead: (method: string) => method === 'fetchPrivacySettings',
    LOCALIZABLE_BAILEYS_METHODS: ['fetchPrivacySettings'],
    LOCALIZABLE_EVOLUTION_METHODS: [],
    BAILEYS_API_METHODS: ['fetchPrivacySettings'],
    BAILEYS_EXISTING_API_METHODS: [],
    BAILEYS_METHOD_GROUPS: genericMethods,
    BAILEYS_UNSUPPORTED_API_METHODS: [],
    BAILEYS_VERSION: '7.4.0',
    listBaileysMethodMetadata: () => ({ fetchPrivacySettings: { parameters: [] } }),
  });
  const baileysController = new BaileysController(waMonitor, {
    execute: async ({ method }: any) => {
      localReads++;
      assert.equal(method, 'fetchPrivacySettings');
      return { value: legacyResult, source: 'local', ageSeconds: 5 };
    },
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
      assert.equal(routes.has('POST ' + path), false, path);
      routes.set('POST ' + path, handlers);
      return this;
    },
    get(path: string, ...handlers: Function[]) {
      assert.equal(routes.has('GET ' + path), false, path);
      routes.set('GET ' + path, handlers);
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
    baileysPrivacyExceptionReadErrorDetail,
    parseBaileysPrivacyExceptions,
    BAILEYS_METHOD_GROUPS: genericMethods,
    getBaileysNamedBodySchema: () => ({ type: 'object' }),
    mapBaileysNamedBodyToArgs: () => [],
    mapBaileysNamedQueryToBody: () => ({}),
  });
  new BaileysRouter(...guards);
  const ownRoute = routes.get('POST /account/fetchPrivacyExceptions/:instanceName');
  assert.equal(ownRoute?.length, 4);
  assert.deepEqual(ownRoute?.slice(0, -1), guards);
  assert.equal(routes.has('POST /account/updatePrivacyExceptions/:instanceName'), false);

  async function invoke(
    path: string,
    body: unknown,
    key: string | null = 'fixture-a',
    instanceName = 'a',
    query = {},
    contentType = 'application/json',
    method = 'POST',
  ) {
    const handlers = routes.get(method + ' ' + path);
    assert.ok(handlers, path);
    const req = {
      params: { instanceName },
      query,
      method,
      baseUrl: '/baileys',
      route: { path },
      body,
      get: (header: string) => (header === 'apikey' ? key : undefined),
      is: (type: string) => (type === contentType ? contentType : false),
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
    read: (body: unknown, key: string | null = 'fixture-a', instanceName = 'a', query = {}, contentType = 'application/json') =>
      invoke('/account/fetchPrivacyExceptions/:instanceName', body, key, instanceName, query, contentType),
    methods: () => invoke('/methods/:instanceName', undefined, 'fixture-a', 'a', {}, 'application/json', 'GET'),
    legacy: () => invoke('/messages/fetchPrivacySettings/:instanceName', {}),
    legacyResult,
    counts: () => [localReads, unexpectedGenericCalls],
    result(value: unknown) {
      providerResult = value;
      providerError = undefined;
    },
    refuse(value: unknown) {
      providerError = value;
    },
    replace(value: boolean) {
      replaceOwner = value;
      if (!value) waMonitor.waInstances.a = a;
    },
  };
}

test('privacy exception read binds only the selected self category and version-backed observed IDs', async () => {
  for (const category of ['last', 'profile', 'status', 'groupadd'] as const) {
    const body = { category };
    const snapshot = parseBaileysPrivacyExceptions(body);
    assert.deepEqual(snapshot, body);
    assert.notStrictEqual(snapshot, body);
    assert.ok(Object.isFrozen(snapshot));
  }
  const invalidBodies = [
    null,
    [],
    {},
    { category: '' },
    { category: null },
    { category: 'Status' },
    { category: 'statusAudience' },
    { category: 'all' },
    { category: 'status\n' },
    { ...request, jid: pn },
    { ...request, ids: [pn] },
    { ...request, user: { id: pn } },
    { ...request, dhash: 'private-version' },
    { ...request, addressingMode: 'pn' },
    { ...request, live: false },
    { ...request, instanceName: 'b' },
    { ...request, args: [] },
    JSON.parse('{"category":"status","__proto__":{}}'),
    JSON.parse('{"category":"status","constructor":{}}'),
  ];
  for (const body of [undefined, ...invalidBodies])
    assert.throws(() => parseBaileysPrivacyExceptions(body), rejected('privacy_exception_read_invalid_request'));
  assert.throws(
    () => parseBaileysPrivacyExceptions(Object.create(request)),
    rejected('privacy_exception_read_invalid_request'),
  );
  const hidden = { ...request };
  Object.defineProperty(hidden, 'live', { value: false });
  assert.throws(() => parseBaileysPrivacyExceptions(hidden), rejected('privacy_exception_read_invalid_request'));

  const checked = checkedBaileysPrivacyExceptionsResponse(result, 'status');
  assert.deepEqual(checked, result);
  assert.deepEqual(checkedBaileysPrivacyExceptionsResponse(empty, 'status'), empty);
  const maxRows = Array.from({ length: 100 }, (_, i) => '654321' + i + '@lid');
  const withIds = (observedExceptionIds: unknown[]) => ({ ...result, result: { category: 'status', observedExceptionIds } });
  assert.deepEqual(checkedBaileysPrivacyExceptionsResponse(withIds(maxRows), 'status'), withIds(maxRows));
  const invalidResults = [
    null,
    { ...result, method: 'fetchPrivacySettings' },
    { ...result, result: { ...result.result, category: 'profile' } },
    { ...result, result: { category: 'status' } },
    { ...result, result: { category: 'status', observedExceptionIds: null } },
    { ...result, result: { ...result.result, users: [{ id: pn }] } },
    { ...result, result: { ...result.result, dhash: 'private-version' } },
    { ...result, result: { ...result.result, phoneNumber: pn } },
    { ...result, result: { ...result.result, addressingMode: 'pn' } },
    { ...result, result: { ...result.result, active: true } },
    { ...result, result: { ...result.result, complete: true } },
    { ...result, result: { ...result.result, count: 2 } },
    { ...result, rawProvider: 'private' },
    withIds([{ id: pn }]),
    withIds([pn, pn]),
    withIds([pn + '\n']),
    withIds(['015550001001@s.whatsapp.net']),
    withIds(['15550001001:2@s.whatsapp.net']),
    withIds(['15550001001@hosted']),
    withIds(['15550001001@c.us']),
    withIds(['0@lid']),
    withIds(['0123@lid']),
    withIds(['1'.repeat(81) + '@lid']),
    withIds(['123@hosted.lid']),
    withIds(['123:1@lid']),
    withIds(['123@g.us']),
    withIds(['15550001001']),
    withIds([...maxRows, pn]),
  ];
  for (const value of invalidResults)
    assert.throws(() => checkedBaileysPrivacyExceptionsResponse(value, 'status'), rejected('privacy_exception_read_unverified'));
  assert.throws(
    () => checkedBaileysPrivacyExceptionsResponse(withIds(Array(1)), 'status'),
    rejected('privacy_exception_read_unverified'),
  );

  const f = routeFixture();
  assert.equal((await f.read(request, null)).status, 401);
  assert.equal((await f.read(request, 'fixture-a', 'b')).status, 401);
  assert.equal((await f.read(request, 'fixture-a', 'missing')).status, 404);
  for (const name of ['legacy', 'business']) {
    const unavailable = await f.read(request, 'fixture-' + name, name);
    assert.equal(unavailable.status, 400);
    assert.deepEqual((unavailable.body as any).message, [detail('privacy_exception_read_unavailable')]);
  }
  for (const body of invalidBodies) {
    const bad = await f.read(body);
    assert.equal(bad.status, 400);
    assert.deepEqual((bad.body as any).message, [detail('privacy_exception_read_invalid_request')]);
    assert.deepEqual(bad.headers, {});
  }
  for (const query of [{ live: 'true' }, { live: 'false' }, { category: 'profile' }, { instanceName: 'b' }, { jid: pn }])
    assert.equal((await f.read(request, 'fixture-a', 'a', query)).status, 400);
  assert.equal((await f.read(request, 'fixture-a', 'a', {}, 'application/x-www-form-urlencoded')).status, 400);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.counts(), [0, 0]);

  const live = (body: unknown) => ({ status: 200, body, headers: { 'X-Evolution-Data-Source': 'live' } });
  assert.deepEqual(await f.read(request), live(result));
  f.result(empty);
  assert.deepEqual(await f.read(request), live(empty));
  assert.deepEqual(f.calls, [
    { owner: 'a', input: request },
    { owner: 'a', input: request },
  ]);
  assert.ok(Object.isFrozen(f.calls[0].input));
  assert.deepEqual(f.counts(), [0, 0]);

  for (const value of invalidResults) {
    const before = f.calls.length;
    f.result(value);
    const response = await f.read(request);
    assert.equal(response.status, 400);
    assert.deepEqual((response.body as any).message, [detail('privacy_exception_read_unverified')]);
    assert.deepEqual(response.headers, {});
    assert.equal(f.calls.length, before + 1);
    assert.equal(JSON.stringify(response.body).includes('private-version'), false);
  }
  for (const [status, code] of [
    [400, 'privacy_exception_read_invalid_request'],
    [400, 'privacy_exception_read_unavailable'],
    [400, 'privacy_exception_read_unverified'],
    [409, 'privacy_exception_read_owner_changed'],
  ] as const) {
    f.refuse({ status, message: [{ code, message: 'private provider detail', retryable: true, dhash: 'private-version' }] });
    const response = await f.read(request);
    assert.equal(response.status, status);
    assert.deepEqual((response.body as any).message, [detail(code)]);
    assert.deepEqual(response.headers, {});
  }
  f.refuse({ status: 502, message: 'private provider detail' });
  const unavailable = await f.read(request);
  assert.equal(unavailable.status, 400);
  assert.deepEqual((unavailable.body as any).message, [detail('privacy_exception_read_unavailable')]);

  f.result(result);
  f.replace(true);
  const before = f.calls.length;
  const changed = await f.read(request);
  assert.equal(changed.status, 409);
  assert.deepEqual((changed.body as any).message, [detail('privacy_exception_read_owner_changed')]);
  assert.deepEqual(changed.headers, {});
  assert.equal(f.calls.length, before + 1);
  assert.equal(f.calls[f.calls.length - 1].owner, 'a');
  f.replace(false);
  assert.deepEqual(f.counts(), [0, 0]);

  const methods = await f.methods();
  assert.equal(methods.status, 200);
  assert.equal((methods.body as any).manualRoutes.fetchPrivacyExceptions, '/baileys/account/fetchPrivacyExceptions/:instanceName');
  assert.equal(Object.prototype.hasOwnProperty.call((methods.body as any).manualRoutes, 'updatePrivacyExceptions'), false);
  assert.deepEqual((methods.body as any).methods, ['fetchPrivacySettings']);
  assert.deepEqual(await f.legacy(), {
    status: 200,
    body: f.legacyResult,
    headers: { 'X-Evolution-Data-Source': 'local', 'X-Evolution-Data-Age': '5' },
  });
  assert.deepEqual(f.counts(), [1, 0]);
});
