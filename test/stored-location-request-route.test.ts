import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validate } from 'jsonschema';

import * as messageDtos from '../src/api/dto/sendMessage.dto';
import { HttpStatus } from '../src/api/routes/http-status';
import { Integration } from '../src/api/types/wa.types';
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
  baileysStoredLocationRequestAcceptanceSchema,
  baileysStoredLocationRequestErrorDetail,
  baileysStoredLocationRequestSchema,
  checkedBaileysStoredLocationRequestResponse,
  parseBaileysStoredLocationRequest,
} from '../src/validate/baileys.schema';
import * as messageSchemas from '../src/validate/message.schema';
import { fixtureModule } from './helpers/production-method-fixture';

const request = { messageId: 'fixture-archive-incoming-1', confirmRequest: true };
const acceptance = { nativeMessageId: 'fixture-native-request-2', submitted: true, deliveryVerified: false };
const detail = baileysStoredLocationRequestErrorDetail;
const rejected = (code: Parameters<typeof detail>[0]) => (error: any) =>
  error?.status === 400 && error?.message?.[0]?.code === code && error?.message?.[0]?.retryable === false;

/** Actual registered router, guard, broker, controller and bounded schema.
 * The current service and request/response transport are synthetic.
 * Native archived owner/parent, warm and transport proof tests are separate.
 * No HTTP listener, archive writes, native sends or provider calls.
 */
function routeFixture() {
  const calls: { owner: string; method: string; input: unknown }[] = [];
  let serviceResult: unknown = acceptance;
  let serviceError: unknown;
  let replaceOwner = false;
  const legacyPin = { key: { id: 'legacy-pin' }, message: { locationMessage: { degreesLatitude: 30 } } };
  const makeService = (owner: string, integration = Integration.WHATSAPP_BAILEYS) => ({
    integration,
    async requestLocationMessage(input: unknown) {
      calls.push({ owner, method: 'request', input });
      if (replaceOwner) waMonitor.waInstances.a = replacement;
      if (serviceError) throw serviceError;
      return serviceResult;
    },
    async locationMessage(input: unknown) {
      calls.push({ owner, method: 'pin', input });
      return legacyPin;
    },
  });
  const a = makeService('a');
  const replacement = makeService('replacement');
  const waMonitor = {
    waInstances: {
      a,
      b: makeService('b'),
      business: makeService('business', Integration.WHATSAPP_BUSINESS),
      legacy: { integration: Integration.WHATSAPP_BAILEYS },
    },
  };
  const rows = Object.fromEntries(
    ['a', 'b', 'legacy', 'business'].map((name) => [name, { name, token: 'fixture-' + name }]),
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
  const { SendMessageController } = fixtureModule('src/api/controllers/sendMessage.controller.ts', {
    emojiRegex: () => /./,
    Integration,
    BadRequestException,
    NotFoundException,
    TooManyRequestsException,
    baileysStoredLocationRequestErrorDetail,
    checkedBaileysStoredLocationRequestResponse,
    parseBaileysStoredLocationRequest,
  });
  const sendMessageController = new SendMessageController(waMonitor);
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
    delete() {
      return this;
    },
  };
  const multer = Object.assign(
    () => ({
      single: () => () => {
        throw new Error('Unexpected multipart invocation');
      },
    }),
    { memoryStorage: () => ({}) },
  );
  const { MessageRouter } = fixtureModule('src/api/routes/sendMessage.router.ts', {
    ...messageDtos,
    ...messageSchemas,
    RouterBroker,
    Router: () => router,
    HttpStatus,
    multer,
    sendMessageController,
    BadRequestException,
    baileysStoredLocationRequestErrorDetail,
    parseBaileysStoredLocationRequest,
  });
  new MessageRouter(...guards);
  for (const route of ['/requestLocation/:instanceName', '/sendLocation/:instanceName']) {
    assert.equal(routes.get(route)?.length, 4);
    assert.deepEqual(routes.get(route)?.slice(0, -1), guards);
  }

  async function post(
    body: unknown,
    key: string | null = 'fixture-a',
    instanceName = 'a',
    contentType = 'application/json',
    query = {},
    action = 'requestLocation',
  ) {
    const route = '/' + action + '/:instanceName';
    const handlers = routes.get(route);
    assert.ok(handlers);
    const req = {
      params: { instanceName },
      query,
      method: 'POST',
      baseUrl: '/message',
      route: { path: route },
      body,
      get: (header: string) => (header === 'apikey' ? key : undefined),
      is: (type: string) => (type === contentType ? contentType : false),
    };
    let status: number | undefined;
    let response: unknown;
    const res = {
      status(value: number) {
        status = value;
        return this;
      },
      json(value: unknown) {
        response = value;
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
      return { status, body: response };
    } catch (error) {
      if (typeof error?.status !== 'number') throw error;
      return { status: error.status, body: error };
    }
  }

  return {
    calls,
    post,
    legacyPin,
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

test('stored location request route requires explicit archived target and reports only native submission', async () => {
  assert.strictEqual(messageSchemas.requestLocationMessageSchema, baileysStoredLocationRequestSchema);
  assert.equal(validate(request, baileysStoredLocationRequestSchema).valid, true);
  assert.equal(validate(acceptance, baileysStoredLocationRequestAcceptanceSchema).valid, true);
  const snapshot = parseBaileysStoredLocationRequest(request);
  assert.deepEqual(snapshot, request);
  assert.notStrictEqual(snapshot, request);
  assert.ok(Object.isFrozen(snapshot));

  const invalidBodies = [
    null,
    [],
    'raw',
    {},
    { messageId: request.messageId },
    { confirmRequest: true },
    { ...request, confirmRequest: false },
    { ...request, confirmRequest: 'true' },
    { ...request, confirmRequest: 1 },
    { ...request, messageId: '' },
    { ...request, messageId: 'a'.repeat(129) },
    { ...request, messageId: 'fixture\n' },
    { ...request, messageId: '15550001001@s.whatsapp.net' },
    { ...request, number: '15550001001@s.whatsapp.net' },
    { ...request, jid: '123@lid' },
    { ...request, requestLocation: false },
    { ...request, latitude: 30 },
    { ...request, text: 'where are you?' },
    { ...request, delay: 0 },
    { ...request, key: {} },
    { ...request, raw: {} },
    { ...request, settingsTemplateId: 'any' },
    { ...request, instanceName: 'b' },
    JSON.parse('{"messageId":"fixture","confirmRequest":true,"__proto__":{}}'),
  ];
  for (const body of [undefined, ...invalidBodies])
    assert.throws(() => parseBaileysStoredLocationRequest(body), rejected('stored_location_request_invalid_request'));
  assert.throws(
    () => parseBaileysStoredLocationRequest(Object.create(request)),
    rejected('stored_location_request_invalid_request'),
  );
  const hidden = { ...request };
  Object.defineProperty(hidden, 'number', { value: 'private' });
  assert.throws(() => parseBaileysStoredLocationRequest(hidden), rejected('stored_location_request_invalid_request'));
  const accessor = { messageId: request.messageId };
  Object.defineProperty(accessor, 'confirmRequest', { enumerable: true, get: () => true });
  assert.throws(() => parseBaileysStoredLocationRequest(accessor), rejected('stored_location_request_invalid_request'));

  assert.deepEqual(checkedBaileysStoredLocationRequestResponse(acceptance), acceptance);
  assert.deepEqual(checkedBaileysStoredLocationRequestResponse({ ...acceptance, nativeMessageId: 'a'.repeat(100) }), {
    ...acceptance,
    nativeMessageId: 'a'.repeat(100),
  });
  const invalidResults = [
    null,
    [],
    { ...acceptance, nativeMessageId: '' },
    { ...acceptance, nativeMessageId: 'a'.repeat(101) },
    { ...acceptance, nativeMessageId: '😀'.repeat(51) }, // UTF16 units, not only code points
    { ...acceptance, nativeMessageId: '\ud800' },
    { ...acceptance, nativeMessageId: 'fixture\n' },
    { ...acceptance, nativeMessageId: 'bad id' },
    { ...acceptance, nativeMessageId: 'bad\u0081id' },
    { ...acceptance, submitted: false },
    { ...acceptance, deliveryVerified: true },
    { nativeMessageId: acceptance.nativeMessageId, submitted: true },
    { ...acceptance, recipient: 'private' },
    { ...acceptance, location: { latitude: 30 } },
    { ...acceptance, key: { id: 'raw' } },
  ];
  for (const value of invalidResults)
    assert.throws(
      () => checkedBaileysStoredLocationRequestResponse(value),
      rejected('stored_location_request_outcome_unknown'),
    );

  const f = routeFixture();
  assert.equal((await f.post(request, null)).status, 401);
  assert.equal((await f.post(request, 'fixture-a', 'b')).status, 401);
  assert.equal((await f.post(request, 'fixture-a', 'missing')).status, 404);
  for (const name of ['legacy', 'business']) {
    const unavailable = await f.post(request, 'fixture-' + name, name);
    assert.equal(unavailable.status, 400);
    assert.deepEqual((unavailable.body as any).message, [detail('stored_location_request_unavailable')]);
  }
  for (const body of invalidBodies) {
    const response = await f.post(body);
    assert.equal(response.status, 400);
    assert.deepEqual((response.body as any).message, [detail('stored_location_request_invalid_request')]);
  }
  for (const query of [{ instanceName: 'b' }, { number: '15550001001@s.whatsapp.net' }, { live: 'true' }])
    assert.equal((await f.post(request, 'fixture-a', 'a', 'application/json', query)).status, 400);
  assert.equal((await f.post(request, 'fixture-a', 'a', 'application/x-www-form-urlencoded')).status, 400);
  assert.equal(f.calls.length, 0);

  assert.deepEqual(await f.post(request), { status: 201, body: acceptance });
  assert.deepEqual(f.calls, [{ owner: 'a', method: 'request', input: request }]);
  assert.ok(Object.isFrozen(f.calls[0].input));

  for (const value of invalidResults) {
    f.result(value);
    const response = await f.post(request);
    assert.equal(response.status, 400);
    assert.deepEqual((response.body as any).message, [detail('stored_location_request_outcome_unknown')]);
    assert.ok(!JSON.stringify(response.body).includes('private'));
  }
  for (const [status, code] of [
    [400, 'stored_location_request_invalid_request'],
    [400, 'stored_location_request_unavailable'],
    [400, 'stored_location_request_outcome_unknown'],
    [404, 'stored_location_request_target_unverified'],
    [409, 'stored_owner_unproven'],
    [409, 'stored_location_request_parent_changed'],
    [409, 'stored_location_request_engagement_unproven'],
    [409, 'stored_location_request_reconciliation_required'],
  ] as const) {
    f.refuse({
      status,
      message: [{ code, message: 'private provider detail', retryable: true, retryAfterSeconds: 99 }],
    });
    const response = await f.post(request);
    assert.equal(response.status, status);
    assert.deepEqual((response.body as any).message, [detail(code)]);
  }
  f.refuse({
    status: 429,
    error: 'Too Many Requests',
    message: [{ code: 'duplicate_message', retryAfterSeconds: 30, message: 'private provider detail' }],
  });
  const limited = await f.post(request);
  assert.equal(limited.status, 429);
  assert.deepEqual((limited.body as any).message, [
    {
      code: 'duplicate_message',
      retryAfterSeconds: 30,
      message: 'Outbound message blocked by the instance automation safety policy.',
      retryable: false,
    },
  ]);
  f.refuse({
    status: 429,
    error: 'Too Many Requests',
    message: [{ code: 'private_provider_code', message: 'private provider detail' }],
  });
  assert.deepEqual((await f.post(request)).body, {
    status: 400,
    error: 'Bad Request',
    message: [detail('stored_location_request_outcome_unknown')],
  });
  f.result(acceptance);
  f.replace(true);
  const changed = await f.post(request);
  assert.equal(changed.status, 400);
  assert.deepEqual((changed.body as any).message, [detail('stored_location_request_outcome_unknown')]);
  f.replace(false);
  f.refuse({ status: 409, message: [{ code: 'stored_owner_unproven' }] });
  f.replace(true);
  assert.deepEqual((await f.post(request)).body, {
    status: 400,
    error: 'Bad Request',
    message: [detail('stored_location_request_outcome_unknown')],
  });
  f.replace(false);

  // The geographic pin route remains independent and retains its exact
  // historical service response; the request route cannot send a pin.
  const pin = { number: '15550001001', latitude: 30, longitude: 25, name: 'fixture', address: 'fixture address' };
  assert.deepEqual(await f.post(pin, 'fixture-a', 'a', 'application/json', {}, 'sendLocation'), {
    status: 201,
    body: f.legacyPin,
  });
  assert.equal(f.calls.at(-1)?.method, 'pin');
});
