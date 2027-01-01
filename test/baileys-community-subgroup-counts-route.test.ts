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
  baileysCommunityAdminReadErrorDetail,
  checkedBaileysCommunitySubgroupCountsResponse,
  parseBaileysCommunitySubgroupCounts,
} from '../src/validate/baileys.schema';
import { fixtureModule } from './helpers/production-method-fixture';

const parentJid = '120363000000000001@g.us';
const child1 = '120363000000000002@g.us';
const child2 = '120363000000000003@g.us';
const foreign = '120363000000000004@g.us';
const request = { parentJid };
const result = {
  method: 'communitySubgroupCounts',
  result: {
    parentJid,
    counts: [
      { id: child1, participantCount: 0 },
      { id: child2, participantCount: 17 },
    ],
  },
};
const empty = { method: 'communitySubgroupCounts', result: { parentJid, counts: [] } };
const detail = baileysCommunityAdminReadErrorDetail;

const rejected = (code: Parameters<typeof detail>[0]) => (error: any) =>
  error?.status === 400 && error?.message?.[0]?.code === code && error?.message?.[0]?.retryable === false;

/** Actual registered router, guards, broker and controller; only service
 * responses and in-memory request dispatch are synthetic. No network,
 * current community lookup, native query, provider action or database.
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
    async baileysCommunitySubgroupCounts(input: unknown) {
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
  const genericMethods = { communities: ['communityFetchLinkedGroups'] };
  const legacyResult = {
    method: 'communityFetchLinkedGroups',
    result: { communityJid: parentJid, isCommunity: true, linkedGroups: [] },
  };
  const { BaileysController } = fixtureModule('src/api/integrations/channel/whatsapp/baileys.controller.ts', {
    Logger,
    Integration,
    BadRequestException,
    InternalServerErrorException,
    NotFoundException,
    baileysCommunityAdminReadErrorDetail,
    checkedBaileysCommunitySubgroupCountsResponse,
    parseBaileysCommunitySubgroupCounts,
    supportsLocalRead: (method: string) => method === 'communityFetchLinkedGroups',
    LOCALIZABLE_BAILEYS_METHODS: ['communityFetchLinkedGroups'],
    LOCALIZABLE_EVOLUTION_METHODS: [],
    BAILEYS_API_METHODS: ['communityFetchLinkedGroups'],
    BAILEYS_EXISTING_API_METHODS: [],
    BAILEYS_METHOD_GROUPS: genericMethods,
    BAILEYS_UNSUPPORTED_API_METHODS: [],
    BAILEYS_VERSION: '7.4.0',
    listBaileysMethodMetadata: () => ({ communityFetchLinkedGroups: { parameters: [] } }),
  });
  const baileysController = new BaileysController(waMonitor, {
    execute: async ({ method }: any) => {
      localReads++;
      assert.equal(method, 'communityFetchLinkedGroups');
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
    baileysCommunityAdminReadErrorDetail,
    parseBaileysCommunitySubgroupCounts,
    BAILEYS_METHOD_GROUPS: genericMethods,
    getBaileysNamedBodySchema: () => ({ type: 'object' }),
    mapBaileysNamedBodyToArgs: (_method: string, body: any) => [body.jid],
    mapBaileysNamedQueryToBody: () => ({}),
  });
  new BaileysRouter(...guards);
  const ownRoute = routes.get('POST /communities/communitySubgroupCounts/:instanceName');
  assert.equal(ownRoute?.length, 4);
  assert.deepEqual(ownRoute?.slice(0, -1), guards);
  assert.equal(routes.has('POST /communities/communitySubgroups/:instanceName'), false);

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
      invoke('/communities/communitySubgroupCounts/:instanceName', body, key, instanceName, query, contentType),
    methods: () => invoke('/methods/:instanceName', undefined, 'fixture-a', 'a', {}, 'application/json', 'GET'),
    legacy: () => invoke('/communities/communityFetchLinkedGroups/:instanceName', { jid: parentJid }),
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

test('community subgroup counts route binds exact parent and current authorized provider evidence', async () => {
  const snapshot = parseBaileysCommunitySubgroupCounts(request);
  assert.deepEqual(snapshot, request);
  assert.notStrictEqual(snapshot, request);
  assert.ok(Object.isFrozen(snapshot));
  assert.deepEqual(parseBaileysCommunitySubgroupCounts({ parentJid: '123-456@g.us' }), { parentJid: '123-456@g.us' });
  const invalidBodies = [
    null,
    [],
    {},
    { parentJid: '' },
    { parentJid: '123456' },
    { parentJid: '123456@lid' },
    { parentJid: '123456@s.whatsapp.net' },
    { parentJid: parentJid + '\n' },
    { parentJid: '1'.repeat(100) + '@g.us' },
    { parentJid: 'https://chat.whatsapp.com/token' },
    { parentJid, hint: child1 },
    { parentJid, child: child1 },
    { parentJid, instanceName: 'b' },
    { parentJid, live: false },
    { parentJid, args: [] },
    JSON.parse('{"parentJid":"' + parentJid + '","__proto__":{}}'),
    JSON.parse('{"parentJid":"' + parentJid + '","constructor":{}}'),
  ];
  for (const body of [undefined, ...invalidBodies])
    assert.throws(() => parseBaileysCommunitySubgroupCounts(body), rejected('community_admin_read_invalid_request'));
  assert.throws(
    () => parseBaileysCommunitySubgroupCounts(Object.create({ parentJid })),
    rejected('community_admin_read_invalid_request'),
  );
  const hidden = { parentJid };
  Object.defineProperty(hidden, 'hint', { value: child1 });
  assert.throws(() => parseBaileysCommunitySubgroupCounts(hidden), rejected('community_admin_read_invalid_request'));

  assert.deepEqual(checkedBaileysCommunitySubgroupCountsResponse(result, parentJid), result);
  assert.deepEqual(checkedBaileysCommunitySubgroupCountsResponse(empty, parentJid), empty);
  const maxRows = Array.from({ length: 100 }, (_, i) => ({ id: '654321' + i + '@g.us', participantCount: i }));
  const withCounts = (counts: unknown[]) => ({ ...result, result: { parentJid, counts } });
  assert.deepEqual(checkedBaileysCommunitySubgroupCountsResponse(withCounts(maxRows), parentJid), withCounts(maxRows));

  const invalidResults = [
    null,
    { ...result, method: 'communitySubgroups' },
    { ...result, result: { ...result.result, parentJid: foreign } },
    { ...result, result: { parentJid } },
    { ...result, result: { parentJid, counts: null } },
    { ...result, result: { parentJid, subgroups: [] } },
    { ...result, result: { ...result.result, total: 17 } },
    { ...result, result: { ...result.result, complete: true } },
    { ...result, rawProvider: 'private' },
    withCounts([{ id: parentJid, participantCount: 1 }]),
    withCounts([{ id: child1, participantCount: 0 }, { id: child1, participantCount: 0 }]),
    withCounts([{ id: child1, participantCount: 0 }, { id: child1, participantCount: 1 }]),
    withCounts([{ id: child1 + '\n', participantCount: 1 }]),
    withCounts([{ id: '123@lid', participantCount: 1 }]),
    withCounts([{ id: child1, participantCount: -1 }]),
    withCounts([{ id: child1, participantCount: 1.5 }]),
    withCounts([{ id: child1, participantCount: '1' }]),
    withCounts([{ id: child1, participantCount: Number.MAX_SAFE_INTEGER + 1 }]),
    withCounts([{ id: child1, participantCount: 1, subject: 'private' }]),
    withCounts([{ id: child1, participantCount: 1, owner: 'raw' }]),
    withCounts([...maxRows, { id: child1, participantCount: 1 }]),
  ];
  for (const value of invalidResults)
    assert.throws(
      () => checkedBaileysCommunitySubgroupCountsResponse(value, parentJid),
      rejected('community_admin_read_unverified'),
    );
  const sparse = Array(1);
  assert.throws(
    () => checkedBaileysCommunitySubgroupCountsResponse(withCounts(sparse), parentJid),
    rejected('community_admin_read_unverified'),
  );

  const f = routeFixture();
  assert.equal((await f.read(request, null)).status, 401);
  assert.equal((await f.read(request, 'fixture-a', 'b')).status, 401);
  assert.equal((await f.read(request, 'fixture-a', 'missing')).status, 404);
  for (const name of ['legacy', 'business']) {
    const unavailable = await f.read(request, 'fixture-' + name, name);
    assert.equal(unavailable.status, 400);
    assert.deepEqual((unavailable.body as any).message, [detail('community_admin_read_unavailable')]);
  }
  for (const body of invalidBodies) {
    const bad = await f.read(body);
    assert.equal(bad.status, 400);
    assert.deepEqual((bad.body as any).message, [detail('community_admin_read_invalid_request')]);
    assert.deepEqual(bad.headers, {});
  }
  for (const query of [{ hint: child1 }, { live: 'true' }, { instanceName: 'b' }, { parentJid: foreign }])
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
    assert.deepEqual((response.body as any).message, [detail('community_admin_read_unverified')]);
    assert.deepEqual(response.headers, {});
    assert.equal(f.calls.length, before + 1);
    assert.equal(JSON.stringify(response.body).includes('private'), false);
  }
  for (const [status, code] of [
    [400, 'community_admin_read_invalid_request'],
    [400, 'community_admin_read_unavailable'],
    [400, 'community_admin_read_unverified'],
    [409, 'community_admin_authority_unproven'],
  ] as const) {
    f.refuse({ status, message: [{ code, message: 'private provider detail', retryable: true, secret: 'raw' }] });
    const response = await f.read(request);
    assert.equal(response.status, status);
    assert.deepEqual((response.body as any).message, [detail(code)]);
    assert.deepEqual(response.headers, {});
  }
  f.refuse({ status: 502, message: 'private provider detail' });
  const unavailable = await f.read(request);
  assert.equal(unavailable.status, 400);
  assert.deepEqual((unavailable.body as any).message, [detail('community_admin_read_unavailable')]);

  f.result(result);
  f.replace(true);
  const before = f.calls.length;
  const changed = await f.read(request);
  assert.equal(changed.status, 409);
  assert.deepEqual((changed.body as any).message, [detail('community_admin_authority_unproven')]);
  assert.deepEqual(changed.headers, {});
  assert.equal(f.calls.length, before + 1);
  assert.equal(f.calls[f.calls.length - 1].owner, 'a');
  f.replace(false);
  assert.deepEqual(f.counts(), [0, 0]);

  const methods = await f.methods();
  assert.equal(methods.status, 200);
  assert.equal((methods.body as any).manualRoutes.communitySubgroupCounts, '/baileys/communities/communitySubgroupCounts/:instanceName');
  assert.equal(Object.prototype.hasOwnProperty.call((methods.body as any).manualRoutes, 'communitySubgroups'), false);
  assert.deepEqual((methods.body as any).methods, ['communityFetchLinkedGroups']);
  assert.deepEqual(await f.legacy(), {
    status: 200,
    body: f.legacyResult,
    headers: { 'X-Evolution-Data-Source': 'local', 'X-Evolution-Data-Age': '5' },
  });
  assert.deepEqual(f.counts(), [1, 0]);
});
