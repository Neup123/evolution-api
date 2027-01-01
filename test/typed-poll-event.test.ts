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
  buildTypedEventContent,
  buildTypedPollContent,
  hasTypedPollOptions,
  hasTypedPollRequestFields,
  isTypedOrdinaryRecipient,
  parseTypedEventRequest,
  typedEventDate,
  validateTypedPollRequest,
} from '../src/utils/typed-poll-event';
import * as messageSchemas from '../src/validate/message.schema';
import { fixtureModule } from './helpers/production-method-fixture';

const pn = '15550001001@s.whatsapp.net';
const lid = '123456789@lid';
const group = '120363000000000001@g.us';
const newsletter = '120363000000000001@newsletter';
const poll = { number: pn, name: 'Synthetic question', selectableCount: 0, values: ['First', 'Second'] };
const event = {
  number: group,
  name: 'Synthetic event',
  startDate: '2028-02-29T13:00:00+02:00',
  endDate: '2028-02-29T11:30:00Z',
  description: 'First line\nSecond line',
  extraGuestsAllowed: false,
  reminderOffsetSec: 0,
  delay: 0,
};

function accepted(number: string) {
  return {
    key: { id: 'fixture-accepted', remoteJid: number, fromMe: true, device: 0 },
    accepted: true,
    deliveryVerified: false,
  };
}

/** Actual route registration, broker, controller and existing guard bodies
 * with synthetic services and in-memory request/response. No network socket,
 * database or WhatsApp native/provider invocation.
 */
function routeFixture() {
  const calls: { owner: string; method: string; input: any }[] = [];
  const legacyResult = { key: { id: 'fixture-legacy' }, message: { pollCreationMessage: { name: 'old shape' } } };
  let advancedResult: any;
  const makeService = (owner: string, integration = Integration.WHATSAPP_BAILEYS) => ({
    integration,
    async pollMessage(input: any) {
      calls.push({ owner, method: 'poll', input });
      return hasTypedPollOptions(input)
        ? advancedResult ?? { ...accepted(input.number), message: { messageSecret: 'private-provider-field' } }
        : legacyResult;
    },
    async eventMessage(input: any) {
      calls.push({ owner, method: 'event', input });
      return advancedResult ?? { ...accepted(input.number), message: { messageSecret: 'private-provider-field' } };
    },
  });
  const waMonitor = {
    waInstances: {
      a: makeService('a'),
      b: makeService('b'),
      business: makeService('business', Integration.WHATSAPP_BUSINESS),
    },
  };
  const rows: Record<string, { name: string; token: string }> = {
    a: { name: 'a', token: 'fixture-a' },
    b: { name: 'b', token: 'fixture-b' },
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
  const { SendMessageController } = fixtureModule('src/api/controllers/sendMessage.controller.ts', {
    emojiRegex: () => /./,
    Integration,
    BadRequestException,
    hasLegacyImagePoll,
    projectObservedMessageKey,
    hasTypedPollOptions,
    parseTypedEventRequest,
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
    validateTypedPollRequest,
  });
  new MessageRouter(...guards);
  for (const route of ['/sendPoll/:instanceName', '/sendEvent/:instanceName']) {
    assert.equal(routes.get(route)?.length, 4);
    assert.deepEqual(routes.get(route)?.slice(0, -1), guards);
  }

  async function post(
    action: 'sendPoll' | 'sendEvent',
    body: unknown,
    key: string | undefined = 'fixture-a',
    instanceName = 'a',
    contentType = 'application/json',
    query = {},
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
    legacyResult,
    setAdvancedResult(value: unknown) {
      advancedResult = value;
    },
  };
}

test('typed poll and event routes keep legacy behavior and verify bounded explicit creation', async () => {
  // Legacy defaults/count/linked fields remain in the old path; only the two
  // explicit new options enter another native lane.
  assert.deepEqual(buildTypedPollContent(poll), {
    poll: { name: poll.name, selectableCount: 0, values: poll.values },
  });
  assert.deepEqual(buildTypedPollContent({ ...poll, allowAddOption: false }), buildTypedPollContent(poll));
  const image = { ...poll, contentType: 'IMAGE', optionImageHashes: ['hash-one', 'hash-two'] };
  validateTypedPollRequest(image);
  assert.equal(hasTypedPollOptions({ ...image, allowAddOption: false }), false);
  assert.equal(hasTypedPollRequestFields({ ...poll, allowAddOption: false }), true);
  assert.equal(hasTypedPollRequestFields(poll), false);

  const addOption = { ...poll, allowAddOption: true, contentType: 'TEXT' };
  const quiz = {
    ...poll,
    number: newsletter,
    selectableCount: 1,
    correctAnswer: 'Second',
    allowAddOption: false,
  };
  assert.deepEqual(buildTypedPollContent(addOption), {
    poll: { name: poll.name, selectableCount: 0, values: poll.values, allowAddOption: true },
  });
  assert.deepEqual(buildTypedPollContent(quiz), {
    poll: { name: poll.name, selectableCount: 1, values: poll.values, correctAnswer: 'Second' },
  });
  for (const number of [pn, group, '123-456@g.us']) assert.ok(isTypedOrdinaryRecipient(number));
  validateTypedPollRequest({ ...poll, number: lid }); // Legacy path is unchanged.
  for (const number of ['+15550001001', '15550001001', lid, newsletter, 'status@broadcast', '123:1@lid', '0123@s.whatsapp.net', pn + '\n'])
    assert.equal(isTypedOrdinaryRecipient(number), false);

  for (const invalid of [
    { ...poll, name: ' ' },
    { ...poll, name: 'a'.repeat(256) },
    { ...poll, values: ['A', ' A '] },
    { ...poll, values: ['A', 'a'.repeat(101)] },
    { ...poll, values: ['A', ''] },
    { ...poll, values: Array.from({ length: 11 }, (_, i) => String(i)) },
    { ...poll, selectableCount: 3 },
    { ...poll, selectableCount: 1.5 },
    { ...poll, allowAddOption: 'true' },
    { ...poll, allowAddOption: null },
    { ...poll, allowAddOption: true, number: '15550001001' },
    { ...poll, allowAddOption: true, number: newsletter },
    { ...poll, allowAddOption: true, number: lid },
    { ...image, allowAddOption: true },
    { ...addOption, messageSecret: 'raw-secret' },
    { ...addOption, quoted: { key: { id: 'raw' }, message: {} } },
    { ...addOption, extra: true },
    { ...addOption, settingsTemplateId: ' ' },
    { ...addOption, delay: -1 },
    { ...quiz, number: pn },
    { ...quiz, selectableCount: 0 },
    { ...quiz, correctAnswer: ' Second' },
    { ...quiz, allowAddOption: true },
    { ...quiz, contentType: 'IMAGE' },
    { ...quiz, messageId: 'linked-parent' },
    Object.assign(Object.create({ allowAddOption: true }), poll),
  ])
    assert.throws(() => validateTypedPollRequest(invalid), /Invalid typed poll request/);
  const hiddenOptions = ['A', 'B'];
  Object.defineProperty(hiddenOptions, 'hidden', { value: 'extra' });
  assert.throws(() => validateTypedPollRequest({ ...poll, values: hiddenOptions }), /Invalid typed poll request/);
  assert.throws(
    () => hasTypedPollRequestFields(JSON.parse('{"__proto__":{"allowAddOption":true}}')),
    /Invalid typed poll request/,
  );

  const snapshot = parseTypedEventRequest(event);
  assert.ok(Object.isFrozen(snapshot));
  assert.deepEqual(snapshot, event);
  assert.deepEqual(buildTypedEventContent(snapshot), {
    event: {
      name: event.name,
      startDate: new Date('2028-02-29T11:00:00Z'),
      endDate: new Date('2028-02-29T11:30:00Z'),
      description: event.description,
      extraGuestsAllowed: false,
      reminderOffsetSec: 0,
    },
  });
  assert.equal(typedEventDate('2028-02-29T13:00:00.000+02:00')?.toISOString(), '2028-02-29T11:00:00.000Z');
  for (const date of [
    '2027-02-29T13:00:00Z',
    '2028-04-31T13:00:00Z',
    '2028-02-29T24:00:00Z',
    '2028-02-29T13:00:60Z',
    '2028-02-29T13:00:00',
    '2028-02-29T13:00:00.001Z',
    '2028-02-29T13:00:00-00:00',
    '2028-02-29T13:00:00+14:01',
    '2028-02-29T13:00:00+02:60',
    '1969-12-31T13:00:00Z',
    '2028-02-29T13:00:00Z\n',
  ])
    assert.equal(typedEventDate(date), undefined);
  for (const invalid of [
    { ...event, number: newsletter },
    { ...event, number: lid },
    { ...event, number: '15550001001' },
    { ...event, name: 'a'.repeat(101) },
    { ...event, endDate: '2028-02-29T10:59:59Z' },
    { ...event, description: 'a'.repeat(2049) },
    { ...event, reminderOffsetSec: -1 },
    { ...event, reminderOffsetSec: 0.1 },
    { ...event, extraGuestsAllowed: 'false' },
    { ...event, extraGuestsAllowed: undefined },
    { ...event, location: { degreesLatitude: 1, degreesLongitude: 1 } },
    { ...event, call: 'audio' },
    { ...event, messageSecret: 'raw-secret' },
    { ...event, isCancelled: false },
    { ...event, isScheduleCall: false },
    { ...event, edit: { id: 'raw' } },
    { ...event, quoted: {} },
    JSON.parse(JSON.stringify(event).slice(0, -1) + ',"constructor":"unsafe"}'),
  ])
    assert.throws(() => parseTypedEventRequest(invalid), /Invalid typed event request/);

  assert.ok(validate(event, messageSchemas.eventMessageSchema).valid);
  assert.ok(validate(addOption, messageSchemas.pollMessageSchema).valid);
  assert.ok(validate(quiz, messageSchemas.pollMessageSchema).valid);
  assert.equal(validate({ ...event, call: 'audio' }, messageSchemas.eventMessageSchema).valid, false);

  const f = routeFixture();
  assert.equal((await f.post('sendEvent', event, null)).status, 401);
  assert.equal((await f.post('sendPoll', addOption, 'fixture-a', 'b')).status, 401);
  assert.equal((await f.post('sendEvent', event, 'fixture-a', 'unknown')).status, 404);
  assert.equal((await f.post('sendEvent', event, 'fixture-business', 'business')).status, 400);
  assert.equal((await f.post('sendPoll', quiz, 'fixture-business', 'business')).status, 400);
  assert.equal((await f.post('sendEvent', { ...event, call: 'audio' })).status, 400);
  assert.equal((await f.post('sendEvent', { ...event, startDate: '2027-02-29T13:00:00Z' })).status, 400);
  assert.equal((await f.post('sendPoll', { ...quiz, selectableCount: 0 })).status, 400);
  assert.equal((await f.post('sendPoll', { ...addOption, messageSecret: 'raw-secret' })).status, 400);
  assert.equal(
    (await f.post('sendPoll', { ...poll, allowAddOption: 'false' }, 'fixture-a', 'a', 'application/x-www-form-urlencoded')).status,
    400,
  );
  assert.equal((await f.post('sendEvent', event, 'fixture-a', 'a', 'application/x-www-form-urlencoded')).status, 400);
  assert.equal(f.calls.length, 0);

  const old = await f.post('sendPoll', poll);
  assert.deepEqual(old, { status: 201, body: f.legacyResult });
  assert.deepEqual(await f.post('sendPoll', { ...poll, allowAddOption: false }), old);
  assert.deepEqual(
    await f.post(
      'sendPoll',
      { ...poll, selectableCount: '0' },
      'fixture-a',
      'a',
      'application/x-www-form-urlencoded',
    ),
    old,
  );
  assert.deepEqual(await f.post('sendPoll', addOption), { status: 201, body: accepted(pn) });
  assert.deepEqual(await f.post('sendPoll', quiz), { status: 201, body: accepted(newsletter) });
  const created = await f.post('sendEvent', event, 'fixture-a', 'a', 'application/json', { instanceName: 'b' });
  assert.deepEqual(created, { status: 201, body: accepted(group) });
  assert.deepEqual(f.calls.map(({ owner, method }) => [owner, method]), [
    ['a', 'poll'],
    ['a', 'poll'],
    ['a', 'poll'],
    ['a', 'poll'],
    ['a', 'poll'],
    ['a', 'event'],
  ]);
  assert.deepEqual(f.calls[5].input, event);
  assert.ok(Object.isFrozen(f.calls[5].input));
  assert.equal(f.calls[2].input.selectableCount, 0);

  // The provider substitute has accepted a different native key or returned
  // an incomplete acceptance. Neither is represented as success or retried.
  f.setAdvancedResult({ ...accepted(pn), message: { messageSecret: 'private-provider-field' } });
  const wrongKey = await f.post('sendEvent', event);
  assert.equal(wrongKey.status, 400);
  assert.equal((wrongKey.body as any).message[0].code, 'post_acceptance_failed');
  assert.equal((wrongKey.body as any).message[0].retryable, false);
  assert.equal(JSON.stringify(wrongKey.body).includes('private-provider-field'), false);
  f.setAdvancedResult({ key: { id: 'fixture', remoteJid: pn, fromMe: true }, accepted: true });
  const incomplete = await f.post('sendPoll', addOption);
  assert.equal(incomplete.status, 400);
  assert.equal((incomplete.body as any).message[0].retryable, false);
  assert.equal(f.calls.length, 8);
});
