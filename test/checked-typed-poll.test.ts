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
  UnauthorizedException,
} from '../src/exceptions';
import { coerceFormValue } from '../src/utils/coerceFormBody';
import { instanceCollectionOperation } from '../src/utils/instance-route-context';
import { hasLegacyImagePoll } from '../src/utils/linked-media';
import { projectObservedMessageKey } from '../src/utils/native-message-evidence';
import {
  buildTypedTextPollContent,
  hasTypedPollOptions,
  hasTypedPollRequestFields,
  parseTypedEventRequest,
  parseTypedTextPollRequest,
  validateTypedPollRequest,
} from '../src/utils/typed-poll-event';
import * as messageSchemas from '../src/validate/message.schema';
import { fixtureModule } from './helpers/production-method-fixture';

const pn = '15550001001@s.whatsapp.net';
const group = '120363000000000001@g.us';
const input = { number: pn, name: 'Synthetic poll', selectableCount: 0, values: ['Πρώτο', ' שני '] };
function accepted(number: string) {
  return {
    key: { id: 'fixture-native-poll', remoteJid: number, fromMe: true, device: 0 },
    accepted: true,
    deliveryVerified: false,
  };
}

/** Actual registered route/guards/broker/controller, synthetic service only.
 * No HTTP listener, original archive, network, provider or dispatch.
 */
function routeFixture() {
  const calls: { owner: string; method: string; input: any }[] = [];
  const legacyResult = { key: { id: 'legacy-id' }, message: { pollCreationMessage: { name: 'legacy response' } } };
  let override: unknown;
  let providerError: unknown;
  let changeOwner = false;
  const makeService = (owner: string, integration = Integration.WHATSAPP_BAILEYS) => ({
    integration,
    async pollMessage(value: any) {
      calls.push({ owner, method: 'legacy-poll', input: value });
      return legacyResult;
    },
    async typedPollMessage(value: any) {
      calls.push({ owner, method: 'checked-poll', input: value });
      if (changeOwner) waMonitor.waInstances.a = replacement;
      if (providerError) throw providerError;
      return override ?? { ...accepted(value.number), message: { messageSecret: 'private-provider-field' } };
    },
  });
  const a = makeService('a');
  const replacement = makeService('replacement');
  const waMonitor = {
    waInstances: {
      a,
      b: makeService('b'),
      business: makeService('business', Integration.WHATSAPP_BUSINESS),
      unsupported: { integration: Integration.WHATSAPP_BAILEYS },
    },
  };
  const names = ['a', 'b', 'business', 'unsupported'];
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
  const { SendMessageController } = fixtureModule('src/api/controllers/sendMessage.controller.ts', {
    emojiRegex: () => /./,
    Integration,
    BadRequestException,
    hasLegacyImagePoll,
    projectObservedMessageKey,
    hasTypedPollOptions,
    parseTypedEventRequest,
    parseTypedTextPollRequest,
    validateTypedPollRequest,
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
      assert.equal(routes.has(path), false, path);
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
    hasTypedPollRequestFields,
    parseTypedEventRequest,
    parseTypedTextPollRequest,
    validateTypedPollRequest,
  });
  new MessageRouter(...guards);
  for (const route of ['/sendPoll/:instanceName', '/sendTypedPoll/:instanceName', '/sendEvent/:instanceName']) {
    assert.equal(routes.get(route)?.length, 4);
    assert.deepEqual(routes.get(route)?.slice(0, -1), guards);
  }
  async function post(
    action: 'sendPoll' | 'sendTypedPoll',
    body: unknown,
    key: string | null = 'fixture-a',
    instanceName = 'a',
    query = {},
    contentType = 'application/json',
  ) {
    const route = '/' + action + '/:instanceName';
    const handlers = routes.get(route);
    assert.ok(handlers, route);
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
    legacyResult,
    result(value: unknown) {
      override = value;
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

test('checked text poll route keeps legacy poll behavior and exact accepted proof', async () => {
  const snapshot = parseTypedTextPollRequest(input);
  assert.deepEqual(snapshot, input);
  assert.notStrictEqual(snapshot, input);
  assert.notStrictEqual(snapshot.values, input.values);
  assert.ok(Object.isFrozen(snapshot));
  assert.ok(Object.isFrozen(snapshot.values));
  assert.equal(Object.prototype.hasOwnProperty.call(snapshot, 'allowAddOption'), false);
  assert.deepEqual(buildTypedTextPollContent(snapshot), {
    poll: { name: input.name, selectableCount: 0, values: input.values },
  });
  assert.deepEqual(buildTypedTextPollContent({ ...input, allowAddOption: false }), buildTypedTextPollContent(input));
  assert.deepEqual(buildTypedTextPollContent({ ...input, number: group, allowAddOption: true, selectableCount: 2 }), {
    poll: { name: input.name, selectableCount: 2, values: input.values, allowAddOption: true },
  });
  assert.deepEqual(parseTypedTextPollRequest({ ...input, values: ['😀', '😃'] }).values, ['😀', '😃']);
  assert.ok(validate(input, messageSchemas.typedPollMessageSchema).valid);
  assert.ok(validate({ ...input, allowAddOption: false }, messageSchemas.typedPollMessageSchema).valid);
  assert.equal(validate({ ...input, correctAnswer: input.values[0] }, messageSchemas.typedPollMessageSchema).valid, false);

  const invalid = [
    null,
    [],
    {},
    { ...input, number: '15550001001' },
    { ...input, number: '123456@lid' },
    { ...input, number: '123456@newsletter' },
    { ...input, number: pn + '\n' },
    { ...input, selectableCount: undefined },
    { ...input, selectableCount: 3 },
    { ...input, values: ['same', ' same '] },
    { ...input, values: ['A', '😀'.repeat(51)] },
    { ...input, values: ['\ud800', '\ud801'] },
    { ...input, name: 'bad\udc00' },
    { ...input, settingsTemplateId: '\ud800' },
    { ...input, allowAddOption: 'false' },
    { ...input, allowAddOption: undefined },
    { ...input, allowAddOption: false, delay: -1 },
    { ...input, settingsTemplateId: '  ' },
    { ...input, correctAnswer: input.values[0] },
    { ...input, allowAddOption: false, contentType: 'TEXT' },
    { ...input, contentType: 'IMAGE', optionImageHashes: ['hash1', 'hash2'] },
    { ...input, messageId: 'linked-parent' },
    { ...input, quoted: { key: { id: 'raw' }, message: {} } },
    { ...input, mentioned: ['15550001001'] },
    { ...input, messageSecret: 'raw-secret' },
    { ...input, additionalNodes: [] },
    { ...input, instanceName: 'b' },
    JSON.parse(JSON.stringify(input).slice(0, -1) + ',"__proto__":{} }'),
  ];
  for (const body of invalid) assert.throws(() => parseTypedTextPollRequest(body), /Invalid typed poll request/);
  const hidden = ['A', 'B'];
  Object.defineProperty(hidden, 'extra', { value: 'data' });
  assert.throws(() => parseTypedTextPollRequest({ ...input, values: hidden }), /Invalid typed poll request/);
  const accessor = ['A', 'B'];
  Object.defineProperty(accessor, '0', {
    enumerable: true,
    get() {
      throw new Error('Untrusted getter must not run');
    },
  });
  assert.throws(() => parseTypedTextPollRequest({ ...input, values: accessor }), /Invalid typed poll request/);

  const f = routeFixture();
  assert.equal((await f.post('sendTypedPoll', input, null)).status, 401);
  assert.equal((await f.post('sendTypedPoll', input, 'fixture-a', 'b')).status, 401);
  assert.equal((await f.post('sendTypedPoll', input, 'fixture-a', 'missing')).status, 404);
  assert.equal((await f.post('sendTypedPoll', input, 'fixture-business', 'business')).status, 400);
  assert.equal((await f.post('sendTypedPoll', input, 'fixture-unsupported', 'unsupported')).status, 400);
  for (const body of invalid) {
    const result = await f.post('sendTypedPoll', body);
    assert.equal(result.status, 400);
    assert.deepEqual((result.body as any).message, ['Invalid typed poll request']);
  }
  assert.equal((await f.post('sendTypedPoll', input, 'fixture-a', 'a', { instanceName: 'b' })).status, 400);
  assert.equal((await f.post('sendTypedPoll', input, 'fixture-a', 'a', {}, 'application/x-www-form-urlencoded')).status, 400);
  assert.equal(f.calls.length, 0);

  // The old sendPoll route stays separate, including its legacy response and
  // explicit false path. Checked standard creation never calls it.
  const legacyInput = { ...input, number: '15550001001' };
  const old = await f.post('sendPoll', legacyInput);
  assert.deepEqual(old, { status: 201, body: f.legacyResult });
  assert.deepEqual(await f.post('sendPoll', { ...legacyInput, allowAddOption: false }), old);
  assert.deepEqual(await f.post('sendTypedPoll', input), { status: 201, body: accepted(pn) });
  assert.deepEqual(await f.post('sendTypedPoll', { ...input, allowAddOption: false }), { status: 201, body: accepted(pn) });
  assert.deepEqual(await f.post('sendTypedPoll', { ...input, number: group, allowAddOption: true }), {
    status: 201,
    body: accepted(group),
  });
  assert.deepEqual(f.calls.map(({ owner, method }) => [owner, method]), [
    ['a', 'legacy-poll'],
    ['a', 'legacy-poll'],
    ['a', 'checked-poll'],
    ['a', 'checked-poll'],
    ['a', 'checked-poll'],
  ]);
  assert.deepEqual(f.calls[2].input, input);
  assert.ok(Object.isFrozen(f.calls[2].input));
  assert.ok(Object.isFrozen(f.calls[2].input.values));
  assert.equal(f.calls[3].input.allowAddOption, false);
  assert.equal(f.calls[4].input.allowAddOption, true);

  for (const result of [
    accepted(group),
    { ...accepted(pn), key: { ...accepted(pn).key, fromMe: false } },
    { ...accepted(pn), key: { ...accepted(pn).key, id: 'a'.repeat(101) } },
    { ...accepted(pn), key: { ...accepted(pn).key, id: 'native id' } },
    { ...accepted(pn), key: { ...accepted(pn).key, id: '😀'.repeat(51) } },
    { ...accepted(pn), deliveryVerified: true },
    { key: accepted(pn).key, accepted: true },
  ]) {
    const before = f.calls.length;
    f.result(result);
    const response = await f.post('sendTypedPoll', input);
    assert.equal(response.status, 400);
    assert.equal((response.body as any).message[0].code, 'post_acceptance_failed');
    assert.equal((response.body as any).message[0].retryable, false);
    assert.equal(f.calls.length, before + 1);
  }

  f.result(accepted(pn));
  f.replace(true);
  const before = f.calls.length;
  const stale = await f.post('sendTypedPoll', input);
  assert.equal(stale.status, 400);
  assert.equal((stale.body as any).message[0].retryable, false);
  assert.equal(f.calls.length, before + 1);
  assert.equal(f.calls[f.calls.length - 1].owner, 'a');
  f.replace(false);

  // Existing native error semantics pass through without another send.
  f.refuse({ status: 400, message: [{ code: 'delivery_unknown', retryable: false }] });
  const failure = await f.post('sendTypedPoll', input);
  assert.equal(failure.status, 400);
  assert.equal((failure.body as any).message[0].code, 'delivery_unknown');
  assert.equal((failure.body as any).message[0].retryable, false);
});
