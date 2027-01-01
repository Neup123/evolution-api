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
  baileysStatusMuteObservationErrorDetail,
  checkedBaileysObservedStatusMutesResponse,
  parseBaileysObservedStatusMutes,
} from '../src/validate/baileys.schema';
import { fixtureModule } from './helpers/production-method-fixture';

const pn = '15550001001@s.whatsapp.net';
const lid = '123456789@lid';
const group = '120363000000000001@g.us';
const observed = {
  method: 'getObservedStatusMutes',
  result: { observations: [{ id: pn, muted: true }, { id: lid, muted: false }, { id: group, muted: true }] },
};
const empty = { method: 'getObservedStatusMutes', result: { observations: [] } };
const detail = baileysStatusMuteObservationErrorDetail;
const rejected = (code: Parameters<typeof detail>[0]) => (error: any) =>
  error?.status === 400 && error?.message?.[0]?.code === code && error?.message?.[0]?.retryable === false;

/** Actual registered router, guard, broker, controller and bounded schema.
 * Only request/response dispatch and the synchronous local observation service
 * are synthetic. Native owner/event-ledger proof is tested by its owner.
 * No HTTP listener, data store, provider query, webhook or account mutation.
 */
function routeFixture() {
  const calls: { owner: string; input: unknown }[] = [];
  let serviceResult: unknown = observed;
  let serviceError: unknown;
  let replaceOwner = false;
  let unexpectedLocalReadCalls = 0;
  let unexpectedNativeCalls = 0;
  const makeService = (owner: string, integration = Integration.WHATSAPP_BAILEYS) => ({
    integration,
    baileysGetObservedStatusMutes(input: unknown) {
      calls.push({ owner, input });
      if (replaceOwner) waMonitor.waInstances.a = replacement;
      if (serviceError) throw serviceError;
      return serviceResult;
    },
    async baileysInvoke() {
      unexpectedNativeCalls++;
      throw new Error('Unexpected generic native invocation');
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
  const genericMethods = { account: ['chatModify'] };
  const { BaileysController } = fixtureModule('src/api/integrations/channel/whatsapp/baileys.controller.ts', {
    Logger,
    Integration,
    BadRequestException,
    InternalServerErrorException,
    NotFoundException,
    baileysStatusMuteObservationErrorDetail,
    checkedBaileysObservedStatusMutesResponse,
    parseBaileysObservedStatusMutes,
    supportsLocalRead: () => false,
    LOCALIZABLE_BAILEYS_METHODS: [],
    LOCALIZABLE_EVOLUTION_METHODS: [],
    BAILEYS_API_METHODS: ['chatModify'],
    BAILEYS_EXISTING_API_METHODS: [],
    BAILEYS_METHOD_GROUPS: genericMethods,
    BAILEYS_UNSUPPORTED_API_METHODS: [],
    BAILEYS_VERSION: '7.4.0',
    listBaileysMethodMetadata: () => ({ chatModify: { parameters: [] } }),
  });
  const baileysController = new BaileysController(waMonitor, {
    execute: async () => {
      unexpectedLocalReadCalls++;
      throw new Error('Unexpected local-read cache/provider invocation');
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
    baileysStatusMuteObservationErrorDetail,
    parseBaileysObservedStatusMutes,
    BAILEYS_METHOD_GROUPS: genericMethods,
    getBaileysNamedBodySchema: () => ({ type: 'object' }),
    mapBaileysNamedBodyToArgs: () => [],
    mapBaileysNamedQueryToBody: () => ({}),
  });
  new BaileysRouter(...guards);
  const ownRoute = routes.get('POST /account/getObservedStatusMutes/:instanceName');
  assert.equal(ownRoute?.length, 4);
  assert.deepEqual(ownRoute?.slice(0, -1), guards);
  assert.equal(routes.has('POST /account/updateStatusMute/:instanceName'), false);
  assert.equal(routes.has('POST /account/chatModify/:instanceName'), true);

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
      const pending = handlers[handlers.length - 1](req, res);
      // The new successful route must project/write its local snapshot in the
      // same call stack, without yielding between owner proof and response.
      const statusBeforeAwait = status;
      await pending;
      if (path === '/account/getObservedStatusMutes/:instanceName' && status === 200)
        assert.equal(statusBeforeAwait, 200);
      return { status, body: response, headers };
    } catch (error) {
      if (typeof error?.status !== 'number') throw error;
      return { status: error.status, body: error, headers };
    }
  }

  return {
    calls,
    read: (body: unknown, key: string | null = 'fixture-a', instanceName = 'a', query = {}, contentType = 'application/json') =>
      invoke('/account/getObservedStatusMutes/:instanceName', body, key, instanceName, query, contentType),
    methods: () => invoke('/methods/:instanceName', undefined, 'fixture-a', 'a', {}, 'application/json', 'GET'),
    unwantedCalls: () => [unexpectedLocalReadCalls, unexpectedNativeCalls],
    result(value: unknown) {
      serviceResult = value;
      serviceError = undefined;
    },
    refuse(value: unknown) {
      serviceError = value;
    },
    replace(value: boolean) {
      replaceOwner = value;
      if (!value) waMonitor.waInstances.a = a;
    },
  };
}

test('status mute observations route returns only bounded current-owner local event evidence', async () => {
  const request = {};
  const snapshot = parseBaileysObservedStatusMutes(request);
  assert.deepEqual(snapshot, {});
  assert.notStrictEqual(snapshot, request);
  assert.ok(Object.isFrozen(snapshot));
  const invalidBodies = [
    null,
    [],
    'raw',
    { live: false },
    { id: pn },
    { jid: pn },
    { idAlt: lid },
    { muted: false },
    { statusMute: true },
    { instanceName: 'b' },
    { args: [] },
    JSON.parse('{"__proto__":{}}'),
    JSON.parse('{"constructor":{}}'),
  ];
  for (const body of [undefined, ...invalidBodies])
    assert.throws(() => parseBaileysObservedStatusMutes(body), rejected('status_mute_observation_invalid_request'));
  assert.throws(
    () => parseBaileysObservedStatusMutes(Object.create({ id: pn })),
    rejected('status_mute_observation_invalid_request'),
  );
  const hidden = {};
  Object.defineProperty(hidden, 'live', { value: false });
  assert.throws(() => parseBaileysObservedStatusMutes(hidden), rejected('status_mute_observation_invalid_request'));

  assert.deepEqual(checkedBaileysObservedStatusMutesResponse(observed), observed);
  assert.deepEqual(checkedBaileysObservedStatusMutesResponse(empty), empty);
  const maxRows = Array.from({ length: 100 }, (_, i) => ({ id: '654321' + i + '@lid', muted: i % 2 === 0 }));
  const withObservations = (observations: unknown[]) => ({ ...observed, result: { observations } });
  assert.deepEqual(checkedBaileysObservedStatusMutesResponse(withObservations(maxRows)), withObservations(maxRows));

  const invalidResults = [
    null,
    Promise.resolve(observed), // the actual service is synchronous; no implicit awaited provider read
    { ...observed, method: 'updateStatusMute' },
    { ...observed, result: {} },
    { ...observed, result: { observations: null } },
    { ...observed, result: { ...observed.result, complete: true } },
    { ...observed, result: { ...observed.result, total: 3 } },
    { ...observed, result: { ...observed.result, current: true } },
    { ...observed, result: { ...observed.result, live: true } },
    { ...observed, raw: 'private' },
    withObservations([{ id: pn, muted: true }, { id: pn, muted: true }]),
    withObservations([{ id: pn, muted: true }, { id: pn, muted: false }]),
    withObservations([{ id: pn }]),
    withObservations([{ id: pn, muted: 'false' }]),
    withObservations([{ id: pn, muted: 0 }]),
    withObservations([{ id: pn, muted: false, idAlt: lid }]),
    withObservations([{ id: pn, muted: false, observedAt: 123 }]),
    withObservations([{ id: pn, muted: false, timestamp: 123 }]),
    withObservations([{ id: pn + '\n', muted: true }]),
    withObservations([{ id: '015550001001@s.whatsapp.net', muted: true }]),
    withObservations([{ id: '15550001001:2@s.whatsapp.net', muted: true }]),
    withObservations([{ id: '0123@lid', muted: true }]),
    withObservations([{ id: '1'.repeat(81) + '@lid', muted: true }]),
    withObservations([{ id: '123@hosted.lid', muted: true }]),
    withObservations([{ id: 'status@broadcast', muted: true }]),
    withObservations([{ id: '123@newsletter', muted: true }]),
    withObservations([...maxRows, { id: pn, muted: true }]),
  ];
  for (const value of invalidResults)
    assert.throws(() => checkedBaileysObservedStatusMutesResponse(value), rejected('status_mute_observation_unavailable'));
  assert.throws(
    () => checkedBaileysObservedStatusMutesResponse(withObservations(Array(1))),
    rejected('status_mute_observation_unavailable'),
  );

  const f = routeFixture();
  assert.equal((await f.read({}, null)).status, 401);
  assert.equal((await f.read({}, 'fixture-a', 'b')).status, 401);
  assert.equal((await f.read({}, 'fixture-a', 'missing')).status, 404);
  for (const name of ['legacy', 'business']) {
    const unavailable = await f.read({}, 'fixture-' + name, name);
    assert.equal(unavailable.status, 400);
    assert.deepEqual((unavailable.body as any).message, [detail('status_mute_observation_unavailable')]);
  }
  for (const body of invalidBodies) {
    const bad = await f.read(body);
    assert.equal(bad.status, 400);
    assert.deepEqual((bad.body as any).message, [detail('status_mute_observation_invalid_request')]);
    assert.deepEqual(bad.headers, {});
  }
  for (const query of [{ live: 'true' }, { live: 'false' }, { instanceName: 'b' }, { id: pn }])
    assert.equal((await f.read({}, 'fixture-a', 'a', query)).status, 400);
  assert.equal((await f.read({}, 'fixture-a', 'a', {}, 'application/x-www-form-urlencoded')).status, 400);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.unwantedCalls(), [0, 0]);

  const local = (body: unknown) => ({ status: 200, body, headers: { 'X-Evolution-Data-Source': 'local' } });
  assert.deepEqual(await f.read({}), local(observed));
  f.result(empty);
  assert.deepEqual(await f.read({}), local(empty));
  assert.deepEqual(f.calls, [
    { owner: 'a', input: {} },
    { owner: 'a', input: {} },
  ]);
  assert.ok(Object.isFrozen(f.calls[0].input));

  for (const value of invalidResults) {
    const before = f.calls.length;
    f.result(value);
    const response = await f.read({});
    assert.equal(response.status, 400);
    assert.deepEqual((response.body as any).message, [detail('status_mute_observation_unavailable')]);
    assert.deepEqual(response.headers, {});
    assert.equal(f.calls.length, before + 1);
    assert.equal(JSON.stringify(response.body).includes('private'), false);
  }
  for (const [status, code] of [
    [400, 'status_mute_observation_invalid_request'],
    [400, 'status_mute_observation_unavailable'],
    [409, 'status_mute_observation_owner_changed'],
  ] as const) {
    f.refuse({ status, message: [{ code, message: 'private provider detail', retryable: true, idAlt: lid }] });
    const response = await f.read({});
    assert.equal(response.status, status);
    assert.deepEqual((response.body as any).message, [detail(code)]);
    assert.deepEqual(response.headers, {});
  }
  f.refuse({ status: 502, message: 'private provider detail' });
  assert.equal((await f.read({})).status, 400);

  f.result(observed);
  f.replace(true);
  const before = f.calls.length;
  const changed = await f.read({});
  assert.equal(changed.status, 409);
  assert.deepEqual((changed.body as any).message, [detail('status_mute_observation_owner_changed')]);
  assert.deepEqual(changed.headers, {});
  assert.equal(f.calls.length, before + 1);
  assert.equal(f.calls[f.calls.length - 1].owner, 'a');
  f.replace(false);

  const methods = await f.methods();
  assert.equal(methods.status, 200);
  assert.equal((methods.body as any).manualRoutes.getObservedStatusMutes, '/baileys/account/getObservedStatusMutes/:instanceName');
  assert.equal(Object.prototype.hasOwnProperty.call((methods.body as any).manualRoutes, 'updateStatusMute'), false);
  assert.deepEqual((methods.body as any).methods, ['chatModify']);
  assert.deepEqual(f.unwantedCalls(), [0, 0]);
});
