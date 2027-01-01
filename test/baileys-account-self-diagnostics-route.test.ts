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
  baileysAccountSelfDiagnosticErrorDetail,
  checkedBaileysDefaultDisappearingModeResponse,
  checkedBaileysNewChatThreadCapResponse,
  parseBaileysAccountSelfDiagnostic,
} from '../src/validate/baileys.schema';
import { fixtureModule } from './helpers/production-method-fixture';

const timer = { method: 'fetchDefaultDisappearingMode', result: { duration: 0, timestamp: 0 } };
const cap = {
  method: 'fetchNewChatThreadCap',
  result: {
    total_quota: -1,
    used_quota: -2,
    cycle_start_timestamp: '000123',
    cycle_end_timestamp: '1800000100',
    server_sent_timestamp: '0',
    capping_status: 'NONE',
    ote_status: 'ELIGIBLE',
    mv_status: 'ACTIVE_UPGRADE_AVAILABLE',
  },
};
const partial = { method: 'fetchNewChatThreadCap', result: { used_quota: 0 } };
const errorDetail = baileysAccountSelfDiagnosticErrorDetail;
const rejected = (code: Parameters<typeof errorDetail>[0]) => (error: any) =>
  error?.status === 400 && error?.message?.[0]?.code === code && error?.message?.[0]?.retryable === false;

/** Actual registered router, guard, broker and controller bodies. Only
 * request/response dispatch and service dependencies are synthetic; no HTTP
 * listener, database, native provider read or local credential mutation.
 */
function routeFixture() {
  const calls: { owner: string; method: string; args: unknown[] }[] = [];
  let providerResult: Record<string, unknown> = {
    fetchDefaultDisappearingMode: timer,
    fetchNewChatThreadCap: cap,
  };
  let providerError: unknown;
  let replaceOwner = false;
  let localReads = 0;
  let unexpectedGenericCalls = 0;
  const makeService = (owner: string, integration = Integration.WHATSAPP_BAILEYS) => {
    const read = async (method: string, args: unknown[]) => {
      calls.push({ owner, method, args });
      if (replaceOwner) waMonitor.waInstances.a = replacement;
      if (providerError) throw providerError;
      return providerResult[method];
    };
    return {
      integration,
      async baileysFetchDefaultDisappearingMode(...args: unknown[]) {
        return read('fetchDefaultDisappearingMode', args);
      },
      async baileysFetchNewChatThreadCap(...args: unknown[]) {
        return read('fetchNewChatThreadCap', args);
      },
      async baileysInvoke() {
        unexpectedGenericCalls++;
        throw new Error('Unexpected generic native query');
      },
    };
  };
  const a = makeService('a');
  const b = makeService('b');
  const replacement = makeService('replacement');
  const waMonitor = { waInstances: { a, b, legacy: {}, business: makeService('business', Integration.WHATSAPP_BUSINESS) } };
  const rows: Record<string, { name: string; token: string }> = {
    a: { name: 'a', token: 'fixture-a' },
    b: { name: 'b', token: 'fixture-b' },
    legacy: { name: 'legacy', token: 'fixture-legacy' },
    business: { name: 'business', token: 'fixture-business' },
  };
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
  const genericMethods = { account: ['fetchNewChatMessageCap'] };
  const legacyResult = { method: 'fetchNewChatMessageCap', result: { total_quota: 42, used_quota: 7 } };
  const { BaileysController } = fixtureModule('src/api/integrations/channel/whatsapp/baileys.controller.ts', {
    Logger,
    Integration,
    BadRequestException,
    InternalServerErrorException,
    NotFoundException,
    baileysAccountSelfDiagnosticErrorDetail,
    checkedBaileysDefaultDisappearingModeResponse,
    checkedBaileysNewChatThreadCapResponse,
    supportsLocalRead: (method: string) => method === 'fetchNewChatMessageCap',
    LOCALIZABLE_BAILEYS_METHODS: ['fetchNewChatMessageCap'],
    LOCALIZABLE_EVOLUTION_METHODS: [],
    BAILEYS_API_METHODS: ['fetchNewChatMessageCap'],
    BAILEYS_EXISTING_API_METHODS: [],
    BAILEYS_METHOD_GROUPS: genericMethods,
    BAILEYS_UNSUPPORTED_API_METHODS: [],
    BAILEYS_VERSION: '7.4.0',
    listBaileysMethodMetadata: () => ({ fetchNewChatMessageCap: { parameters: [] } }),
  });
  const baileysController = new BaileysController(waMonitor, {
    execute: async ({ method }: any) => {
      localReads++;
      assert.equal(method, 'fetchNewChatMessageCap');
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
    baileysAccountSelfDiagnosticErrorDetail,
    parseBaileysAccountSelfDiagnostic,
    BAILEYS_METHOD_GROUPS: genericMethods,
    getBaileysNamedBodySchema: () => ({ type: 'object' }),
    mapBaileysNamedBodyToArgs: () => [],
    mapBaileysNamedQueryToBody: () => ({}),
  });
  new BaileysRouter(...guards);
  for (const route of ['/account/fetchDefaultDisappearingMode/:instanceName', '/account/fetchNewChatThreadCap/:instanceName']) {
    assert.equal(routes.get('POST ' + route)?.length, 4);
    assert.deepEqual(routes.get('POST ' + route)?.slice(0, -1), guards);
  }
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
    read: (
      method: 'fetchDefaultDisappearingMode' | 'fetchNewChatThreadCap',
      body: unknown = {},
      key: string | null = 'fixture-a',
      instanceName = 'a',
      query = {},
      contentType = 'application/json',
    ) => invoke('/account/' + method + '/:instanceName', body, key, instanceName, query, contentType),
    methods: () => invoke('/methods/:instanceName', undefined, 'fixture-a', 'a', {}, 'application/json', 'GET'),
    legacy: () => invoke('/account/fetchNewChatMessageCap/:instanceName', {}),
    legacyResult,
    counts: () => [localReads, unexpectedGenericCalls],
    result(method: string, value: unknown) {
      providerResult = { ...providerResult, [method]: value };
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

test('account self diagnostics use one current scoped live read and only observed closed evidence', async () => {
  const empty = parseBaileysAccountSelfDiagnostic({});
  assert.deepEqual(empty, {});
  assert.ok(Object.isFrozen(empty));
  const invalidBodies = [
    null,
    [],
    'raw',
    { args: [] },
    { live: false },
    { jid: '15550001001@s.whatsapp.net' },
    { instanceName: 'b' },
    { owner: 'other' },
    JSON.parse('{"__proto__":{}}'),
    JSON.parse('{"constructor":{}}'),
  ];
  for (const body of [undefined, ...invalidBodies])
    assert.throws(() => parseBaileysAccountSelfDiagnostic(body), rejected('account_self_diagnostic_invalid_request'));
  assert.throws(
    () => parseBaileysAccountSelfDiagnostic(Object.create({ jid: 'raw' })),
    rejected('account_self_diagnostic_invalid_request'),
  );
  const hidden = {};
  Object.defineProperty(hidden, 'live', { value: true });
  assert.throws(() => parseBaileysAccountSelfDiagnostic(hidden), rejected('account_self_diagnostic_invalid_request'));

  assert.deepEqual(checkedBaileysDefaultDisappearingModeResponse(timer), timer);
  const knownTimer = { ...timer, result: { duration: 86400, timestamp: 1800000000 } };
  assert.deepEqual(checkedBaileysDefaultDisappearingModeResponse(knownTimer), knownTimer);
  assert.deepEqual(checkedBaileysNewChatThreadCapResponse(cap), cap);
  assert.deepEqual(checkedBaileysNewChatThreadCapResponse(partial), partial);
  const maxQuota = { method: 'fetchNewChatThreadCap', result: { total_quota: -Number.MAX_SAFE_INTEGER } };
  assert.deepEqual(checkedBaileysNewChatThreadCapResponse(maxQuota), maxQuota);

  const invalidTimer = [
    null,
    { ...timer, method: 'fetchDisappearingDuration' },
    { ...timer, result: {} },
    { ...timer, result: { duration: 0 } },
    { ...timer, result: { duration: -1, timestamp: 0 } },
    { ...timer, result: { duration: 1.5, timestamp: 0 } },
    { ...timer, result: { duration: 0, timestamp: 0.1 } },
    { ...timer, result: { duration: 0, timestamp: '0' } },
    { ...timer, result: { duration: 0, timestamp: Number.MAX_SAFE_INTEGER + 1 } },
    { ...timer, result: { ...timer.result, accountSettings: 'private' } },
  ];
  const invalidCap = [
    null,
    { ...cap, method: 'fetchNewChatMessageCap' },
    { ...cap, result: {} },
    { ...cap, result: { total_quota: null } },
    { ...cap, result: { total_quota: '1' } },
    { ...cap, result: { used_quota: 1.5 } },
    { ...cap, result: { used_quota: Number.MAX_SAFE_INTEGER + 1 } },
    { ...cap, result: { total_quota: -Number.MAX_SAFE_INTEGER - 1 } },
    { ...cap, result: { cycle_start_timestamp: 123 } },
    { ...cap, result: { cycle_start_timestamp: '123\n' } },
    { ...cap, result: { cycle_end_timestamp: '1e9' } },
    { ...cap, result: { server_sent_timestamp: '1'.repeat(21) } },
    { ...cap, result: { capping_status: 'unknown' } },
    { ...cap, result: { ote_status: 'unknown' } },
    { ...cap, result: { mv_status: 'unknown' } },
    { ...cap, result: { ...cap.result, subscription_status: { name: 'private', status: 'raw' } } },
    { ...cap, result: { ...cap.result, remaining: 100 } },
    { ...cap, result: { ...cap.result, eligible: true } },
    { ...cap, provider: 'raw' },
  ];
  for (const value of invalidTimer)
    assert.throws(() => checkedBaileysDefaultDisappearingModeResponse(value), rejected('account_self_diagnostic_unverified'));
  for (const value of invalidCap)
    assert.throws(() => checkedBaileysNewChatThreadCapResponse(value), rejected('account_self_diagnostic_unverified'));

  const f = routeFixture();
  const timerMethod = 'fetchDefaultDisappearingMode';
  const capMethod = 'fetchNewChatThreadCap';
  assert.equal((await f.read(timerMethod, {}, null)).status, 401);
  assert.equal((await f.read(capMethod, {}, 'fixture-a', 'b')).status, 401);
  assert.equal((await f.read(timerMethod, {}, 'fixture-a', 'missing')).status, 404);
  const unsupported = await f.read(capMethod, {}, 'fixture-legacy', 'legacy');
  const wrongIntegration = await f.read(capMethod, {}, 'fixture-business', 'business');
  assert.equal(wrongIntegration.status, 400);
  assert.deepEqual((wrongIntegration.body as any).message, [errorDetail('account_self_diagnostic_unavailable')]);
  assert.equal(unsupported.status, 400);
  assert.deepEqual((unsupported.body as any).message, [errorDetail('account_self_diagnostic_unavailable')]);
  for (const method of [timerMethod, capMethod] as const) {
    for (const body of invalidBodies) {
      const bad = await f.read(method, body);
      assert.equal(bad.status, 400);
      assert.deepEqual((bad.body as any).message, [errorDetail('account_self_diagnostic_invalid_request')]);
      assert.deepEqual(bad.headers, {});
    }
    for (const query of [{ live: 'true' }, { live: 'false' }, { instanceName: 'b' }, { jid: 'raw' }])
      assert.equal((await f.read(method, {}, 'fixture-a', 'a', query)).status, 400);
    assert.equal((await f.read(method, {}, 'fixture-a', 'a', {}, 'application/x-www-form-urlencoded')).status, 400);
  }
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.counts(), [0, 0]);

  const live = (body: unknown) => ({ status: 200, body, headers: { 'X-Evolution-Data-Source': 'live' } });
  assert.deepEqual(await f.read(timerMethod), live(timer));
  assert.deepEqual(await f.read(capMethod), live(cap));
  f.result(capMethod, partial);
  assert.deepEqual(await f.read(capMethod), live(partial));
  assert.deepEqual(f.calls, [
    { owner: 'a', method: timerMethod, args: [] },
    { owner: 'a', method: capMethod, args: [] },
    { owner: 'a', method: capMethod, args: [] },
  ]);
  assert.deepEqual(f.counts(), [0, 0]);

  for (const [method, values] of [
    [timerMethod, invalidTimer],
    [capMethod, invalidCap],
  ] as const) {
    for (const value of values) {
      const before = f.calls.length;
      f.result(method, value);
      const response = await f.read(method);
      assert.equal(response.status, 400);
      assert.deepEqual((response.body as any).message, [errorDetail('account_self_diagnostic_unverified')]);
      assert.deepEqual(response.headers, {});
      assert.equal(f.calls.length, before + 1);
      assert.equal(JSON.stringify(response.body).includes('private'), false);
    }
  }

  for (const [status, code] of [
    [400, 'account_self_diagnostic_unavailable'],
    [400, 'account_self_diagnostic_unverified'],
    [409, 'account_self_diagnostic_owner_changed'],
  ] as const) {
    f.refuse({ status, message: [{ code, message: 'private provider detail', retryable: true, secret: 'raw' }] });
    const result = await f.read(timerMethod);
    assert.equal(result.status, status);
    assert.deepEqual((result.body as any).message, [errorDetail(code)]);
    assert.deepEqual(result.headers, {});
  }
  f.refuse({ status: 502, message: 'private provider detail' });
  const unavailable = await f.read(capMethod);
  assert.equal(unavailable.status, 400);
  assert.deepEqual((unavailable.body as any).message, [errorDetail('account_self_diagnostic_unavailable')]);
  assert.deepEqual(unavailable.headers, {});

  f.result(timerMethod, knownTimer);
  f.replace(true);
  const before = f.calls.length;
  const changed = await f.read(timerMethod);
  assert.equal(changed.status, 409);
  assert.deepEqual((changed.body as any).message, [errorDetail('account_self_diagnostic_owner_changed')]);
  assert.deepEqual(changed.headers, {});
  assert.equal(f.calls.length, before + 1);
  assert.equal(f.calls[f.calls.length - 1].owner, 'a');
  f.replace(false);
  assert.deepEqual(f.counts(), [0, 0]);

  const methods = await f.methods();
  assert.equal(methods.status, 200);
  assert.equal((methods.body as any).manualRoutes.fetchDefaultDisappearingMode, '/baileys/account/fetchDefaultDisappearingMode/:instanceName');
  assert.equal((methods.body as any).manualRoutes.fetchNewChatThreadCap, '/baileys/account/fetchNewChatThreadCap/:instanceName');
  assert.deepEqual((methods.body as any).methods, ['fetchNewChatMessageCap']);
  assert.deepEqual(await f.legacy(), {
    status: 200,
    body: f.legacyResult,
    headers: { 'X-Evolution-Data-Source': 'local', 'X-Evolution-Data-Age': '5' },
  });
  assert.deepEqual(f.counts(), [1, 0]);
});
