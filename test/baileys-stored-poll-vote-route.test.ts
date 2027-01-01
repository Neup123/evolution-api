import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validate } from 'jsonschema';

import { BaileysNamedInvokeDto } from '../src/api/dto/baileys.dto';
import { HttpStatus } from '../src/api/routes/http-status';
import {
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
  TooManyRequestsException,
  UnauthorizedException,
} from '../src/exceptions';
import { coerceFormValue } from '../src/utils/coerceFormBody';
import { instanceCollectionOperation } from '../src/utils/instance-route-context';
import {
  baileysStoredPollVoteErrorDetail,
  checkedBaileysPollVoteStoredResponse,
  parseBaileysPollVoteStored,
} from '../src/validate/baileys.schema';
import { fixtureModule } from './helpers/production-method-fixture';

const request = { messageId: 'fixture-archived-primary-id', selectedOptions: ['Exact Α', ' שלום '] };
const accepted = {
  method: 'pollVoteStored',
  result: { nativeMessageId: 'fixture-native-vote-id', submitted: true, deliveryVerified: false },
};

const codeOf = (error: any) => error?.message?.[0]?.code;
const denied = (status: number, code: string) => (error: any) =>
  error?.status === status && codeOf(error) === code && error?.message?.[0]?.retryable === false;

/** Exact production router, guard, broker and controller bodies. Only
 * registration/dispatch and service dependencies are synthetic; no loopback
 * listener, database access, native/provider operation or external network.
 */
function routeFixture() {
  const calls: { owner: string; method: string; input: any }[] = [];
  let providerResult: unknown = accepted;
  let providerError: unknown;
  let changeOwner = false;
  const makeService = (owner: string) => ({
    async baileysPollVoteStored(input: any) {
      calls.push({ owner, method: 'stored-vote', input });
      if (changeOwner) waMonitor.waInstances.a = replacement;
      if (providerError) throw providerError;
      return providerResult;
    },
    async baileysInvoke(method: string, args: unknown[]) {
      calls.push({ owner, method, input: args });
      return { method, result: null };
    },
  });
  const a = makeService('a');
  const b = makeService('b');
  const replacement = makeService('replacement');
  const waMonitor = { waInstances: { a, b, legacy: {} } };
  const rows: Record<string, { name: string; token: string }> = {
    a: { name: 'a', token: 'fixture-a' },
    b: { name: 'b', token: 'fixture-b' },
    legacy: { name: 'legacy', token: 'fixture-legacy' },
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
  const genericMethods = { messages: ['readMessages'] };
  const { BaileysController } = fixtureModule('src/api/integrations/channel/whatsapp/baileys.controller.ts', {
    Logger,
    BadRequestException,
    InternalServerErrorException,
    NotFoundException,
    TooManyRequestsException,
    baileysStoredPollVoteErrorDetail,
    checkedBaileysPollVoteStoredResponse,
    parseBaileysPollVoteStored,
    supportsLocalRead: () => false,
    LOCALIZABLE_BAILEYS_METHODS: [],
    LOCALIZABLE_EVOLUTION_METHODS: [],
    BAILEYS_API_METHODS: ['readMessages'],
    BAILEYS_EXISTING_API_METHODS: [],
    BAILEYS_METHOD_GROUPS: genericMethods,
    BAILEYS_UNSUPPORTED_API_METHODS: [],
    BAILEYS_VERSION: '7.4.0',
    listBaileysMethodMetadata: () => ({ readMessages: { parameters: [] } }),
  });
  const baileysController = new BaileysController(waMonitor, {
    execute: async ({ callLive }: any) => ({ value: await callLive(), source: 'live' }),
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
    baileysStoredPollVoteErrorDetail,
    parseBaileysPollVoteStored,
    BAILEYS_METHOD_GROUPS: genericMethods,
    getBaileysNamedBodySchema: () => ({ type: 'object' }),
    mapBaileysNamedBodyToArgs: (_method: string, body: any) => [body.keys],
    mapBaileysNamedQueryToBody: () => ({}),
  });
  new BaileysRouter(...guards);
  const ownRoute = routes.get('POST /messages/pollVoteStored/:instanceName');
  assert.equal(ownRoute?.length, 4);
  assert.deepEqual(ownRoute?.slice(0, -1), guards);
  assert.equal(routes.has('POST /messages/readMessages/:instanceName'), true);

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
    vote: (
      body: unknown,
      key: string | null = 'fixture-a',
      instanceName = 'a',
      query = {},
      contentType = 'application/json',
    ) => invoke('/messages/pollVoteStored/:instanceName', body, key, instanceName, query, contentType),
    legacyRead: (keys: unknown[]) => invoke('/messages/readMessages/:instanceName', { keys }),
    methods: () => invoke('/methods/:instanceName', undefined, 'fixture-a', 'a', {}, 'application/json', 'GET'),
    result(value: unknown) {
      providerResult = value;
      providerError = undefined;
    },
    refuse(error: unknown) {
      providerError = error;
    },
    replace(value: boolean) {
      changeOwner = value;
      if (!value) waMonitor.waInstances.a = a;
    },
  };
}

test('stored poll vote route accepts only exact current archive selections and safe submission proof', async () => {
  // Shape validation is not parent eligibility. Preserve exact labels and
  // explicit empty selection; never trim, normalize, sort or infer a vote.
  const snapshot = parseBaileysPollVoteStored(request);
  assert.deepEqual(snapshot, request);
  assert.notStrictEqual(snapshot, request);
  assert.notStrictEqual(snapshot.selectedOptions, request.selectedOptions);
  assert.ok(Object.isFrozen(snapshot));
  assert.ok(Object.isFrozen(snapshot.selectedOptions));
  assert.deepEqual(parseBaileysPollVoteStored({ ...request, selectedOptions: [] }).selectedOptions, []);
  const twelve = Array.from({ length: 12 }, (_, i) => String(i));
  assert.deepEqual(parseBaileysPollVoteStored({ ...request, selectedOptions: twelve }).selectedOptions, twelve);

  const invalid = [
    null,
    [],
    {},
    { messageId: request.messageId },
    { ...request, messageId: '' },
    { ...request, messageId: request.messageId + '\n' },
    { ...request, messageId: 'a'.repeat(129) },
    { ...request, messageId: 'raw key' },
    { ...request, selectedOptions: null },
    { ...request, selectedOptions: 'Exact Α' },
    { ...request, selectedOptions: [42] },
    { ...request, selectedOptions: [''] },
    { ...request, selectedOptions: ['  '] },
    { ...request, selectedOptions: ['bad\nlabel'] },
    { ...request, selectedOptions: ['bad\u007flabel'] },
    { ...request, selectedOptions: ['a'.repeat(101)] },
    { ...request, selectedOptions: ['😀'.repeat(51)] },
    { ...request, selectedOptions: ['same', 'same'] },
    { ...request, selectedOptions: [...twelve, 'extra'] },
    { ...request, instanceName: 'b' },
    { ...request, live: false },
    { ...request, key: { id: 'raw-key', fromMe: false } },
    { ...request, recipient: '123@s.whatsapp.net' },
    { ...request, messageSecret: 'raw-secret' },
    { ...request, pollVote: {} },
    { ...request, args: [] },
    JSON.parse('{"messageId":"fixture","selectedOptions":[],"__proto__":{}}'),
    JSON.parse('{"messageId":"fixture","selectedOptions":[],"constructor":{}}'),
  ];
  for (const body of invalid)
    assert.throws(() => parseBaileysPollVoteStored(body), denied(400, 'stored_poll_vote_invalid_request'));
  const sparse = Array(1);
  const hidden = ['A'];
  Object.defineProperty(hidden, 'extra', { value: 'data' });
  const accessor = ['A'];
  Object.defineProperty(accessor, '0', {
    enumerable: true,
    get() {
      throw new Error('Untrusted getter must not run');
    },
  });
  for (const labels of [sparse, hidden, accessor])
    assert.throws(
      () => parseBaileysPollVoteStored({ ...request, selectedOptions: labels }),
      denied(400, 'stored_poll_vote_invalid_request'),
    );
  assert.throws(
    () => parseBaileysPollVoteStored(Object.assign(Object.create({ messageId: request.messageId }), { selectedOptions: [] })),
    denied(400, 'stored_poll_vote_invalid_request'),
  );
  assert.deepEqual(checkedBaileysPollVoteStoredResponse(accepted), accepted);

  const badResults = [
    null,
    { method: 'pollVoteStored', result: null },
    { ...accepted, method: 'pollVote' },
    { ...accepted, rawKey: { id: 'raw' } },
    { ...accepted, result: { ...accepted.result, messageSecret: 'raw-secret' } },
    { ...accepted, result: { ...accepted.result, submitted: false } },
    { ...accepted, result: { ...accepted.result, deliveryVerified: true } },
    { ...accepted, result: { ...accepted.result, nativeMessageId: ' ' } },
    { ...accepted, result: { ...accepted.result, nativeMessageId: 'id\n' } },
    { ...accepted, result: { ...accepted.result, nativeMessageId: 'a'.repeat(101) } },
    { ...accepted, result: { ...accepted.result, nativeMessageId: '😀'.repeat(51) } },
  ];
  for (const value of badResults)
    assert.throws(() => checkedBaileysPollVoteStoredResponse(value), denied(400, 'stored_poll_vote_outcome_unknown'));

  const f = routeFixture();
  assert.equal((await f.vote(request, null)).status, 401);
  assert.equal((await f.vote(request, 'fixture-a', 'b')).status, 401);
  assert.equal((await f.vote(request, 'fixture-a', 'missing')).status, 404);
  const missingMethod = await f.vote(request, 'fixture-legacy', 'legacy');
  assert.equal(missingMethod.status, 404);
  assert.deepEqual((missingMethod.body as any).message, [baileysStoredPollVoteErrorDetail('stored_poll_vote_target_unverified')]);
  for (const body of invalid) {
    const result = await f.vote(body);
    assert.equal(result.status, 400);
    assert.deepEqual((result.body as any).message, [baileysStoredPollVoteErrorDetail('stored_poll_vote_invalid_request')]);
  }
  for (const query of [{ live: 'true' }, { live: 'false' }, { instanceName: 'b' }, { key: 'raw' }])
    assert.equal((await f.vote(request, 'fixture-a', 'a', query)).status, 400);
  assert.equal((await f.vote(request, 'fixture-a', 'a', {}, 'application/x-www-form-urlencoded')).status, 400);
  assert.equal(f.calls.length, 0);

  assert.deepEqual(await f.vote(request), { status: 200, body: accepted, headers: {} });
  assert.deepEqual(await f.vote({ ...request, selectedOptions: [] }), { status: 200, body: accepted, headers: {} });
  assert.deepEqual(f.calls, [
    { owner: 'a', method: 'stored-vote', input: request },
    { owner: 'a', method: 'stored-vote', input: { ...request, selectedOptions: [] } },
  ]);
  assert.ok(Object.isFrozen(f.calls[0].input));
  assert.ok(Object.isFrozen(f.calls[0].input.selectedOptions));

  // Known pre-native refusals keep their status and fixed safe detail.
  // Provider strings, extra fields and retry hints are never forwarded.
  const known = [
    [400, 'stored_poll_vote_invalid_request'],
    [400, 'stored_poll_vote_unavailable'],
    [400, 'stored_poll_vote_outcome_unknown'],
    [404, 'stored_poll_vote_target_unverified'],
    [409, 'stored_owner_unproven'],
    [409, 'stored_poll_vote_parent_changed'],
    [429, 'stored_poll_vote_safety_blocked'],
  ] as const;
  for (const [status, code] of known) {
    const before = f.calls.length;
    f.refuse({
      status,
      message: [{ code, message: 'private-provider-detail', retryable: true, retryAfterSeconds: 10, secret: 'raw' }],
    });
    const result = await f.vote(request);
    assert.equal(result.status, status);
    assert.deepEqual((result.body as any).message, [baileysStoredPollVoteErrorDetail(code)]);
    assert.equal(f.calls.length, before + 1);
    assert.equal(JSON.stringify(result.body).includes('private-provider-detail'), false);
  }
  f.refuse({ status: 500, message: ['private-provider-detail'] });
  const unknown = await f.vote(request);
  assert.equal(unknown.status, 400);
  assert.deepEqual((unknown.body as any).message, [baileysStoredPollVoteErrorDetail('stored_poll_vote_outcome_unknown')]);

  for (const value of badResults) {
    const before = f.calls.length;
    f.result(value);
    const result = await f.vote(request);
    assert.equal(result.status, 400);
    assert.deepEqual((result.body as any).message, [baileysStoredPollVoteErrorDetail('stored_poll_vote_outcome_unknown')]);
    assert.equal(f.calls.length, before + 1);
    assert.equal(JSON.stringify(result.body).includes('raw-secret'), false);
  }

  f.result(accepted);
  f.replace(true);
  const before = f.calls.length;
  const stale = await f.vote(request);
  assert.equal(stale.status, 400);
  assert.deepEqual((stale.body as any).message, [baileysStoredPollVoteErrorDetail('stored_poll_vote_outcome_unknown')]);
  assert.equal(f.calls.length, before + 1);
  assert.equal(f.calls[f.calls.length - 1].owner, 'a');
  f.replace(false);

  const methods = await f.methods();
  assert.equal(methods.status, 200);
  assert.equal((methods.body as any).manualRoutes.pollVoteStored, '/baileys/messages/pollVoteStored/:instanceName');
  assert.deepEqual((methods.body as any).methods, ['readMessages']);
  const keys = [{ id: 'legacy-native-key', remoteJid: '15550001001@s.whatsapp.net', fromMe: false }];
  assert.deepEqual(await f.legacyRead(keys), {
    status: 200,
    body: { method: 'readMessages', result: null },
    headers: { 'X-Evolution-Data-Source': 'live' },
  });
  assert.deepEqual(f.calls[f.calls.length - 1], { owner: 'a', method: 'readMessages', input: [keys] });
});
