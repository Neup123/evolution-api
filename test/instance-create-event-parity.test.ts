import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validate } from 'jsonschema';

import { InstanceDto, SetPresenceDto } from '../src/api/dto/instance.dto';
import { EventController } from '../src/api/integrations/event/event.controller';
import { HttpStatus } from '../src/api/routes/http-status';
import { Events } from '../src/api/types/wa.types';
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
  instanceCreateEventSelectionSchema,
  instanceCreateSchema,
  instanceSchema,
  presenceOnlySchema,
} from '../src/validate/instance.schema';
import { fixtureModule } from './helpers/production-method-fixture';

const flat = ['webhookEvents', 'rabbitmqEvents', 'natsEvents', 'sqsEvents'];
const nested = ['webhook', 'websocket', 'rabbitmq', 'nats', 'sqs', 'pusher', 'kafka'];
const events = EventController.events;

function routeFixture() {
  const calls: unknown[] = [];
  const prismaRepository = {
    instance: {
      findMany: async () => [],
      findUnique: async () => null,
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
  }
  const { RouterBroker } = fixtureModule('src/api/abstract/abstract.router.ts', {
    Logger,
    BadRequestException,
    coerceFormValue,
    instanceCollectionOperation,
    validate,
  });
  const { authGuard } = fixtureModule('src/api/guards/auth.guard.ts', {
    Logger,
    UnauthorizedException,
    prismaRepository,
    configService,
    instanceCollectionOperation,
  });
  const { instanceExistsGuard, instanceLoggedGuard } = fixtureModule('src/api/guards/instance.guard.ts', {
    cache: {},
    prismaRepository,
    waMonitor: { waInstances: {} },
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
  const { InstanceRouter } = fixtureModule('src/api/routes/instance.router.ts', {
    RouterBroker,
    Router: () => router,
    HttpStatus,
    InstanceDto,
    SetPresenceDto,
    BadRequestException,
    instanceCreateEventSelectionSchema,
    instanceCreateSchema,
    presenceOnlySchema,
    validate,
    instanceController: {
      async createInstance(instance: InstanceDto) {
        calls.push(instance);
        return { accepted: true };
      },
    },
  });
  new InstanceRouter(configService, ...guards);
  const handlers = routes.get('/create');
  assert.ok(handlers);
  assert.deepEqual(handlers.slice(0, -1), guards);

  async function create(
    body: unknown,
    query = {},
    contentType = 'application/json',
    key: string | null = 'fixture-global',
  ) {
    const req = {
      params: {},
      query,
      method: 'POST',
      baseUrl: '/instance',
      route: { path: '/create' },
      body,
      get: (header: string) => (header === 'apikey' ? key : undefined),
      is: (type: string) => (type === contentType ? contentType : false),
    };
    let status: number | undefined;
    const res = {
      status(value: number) {
        status = value;
        return this;
      },
      json() {
        return this;
      },
    };
    try {
      for (const guard of handlers.slice(0, -1)) {
        let passed = false;
        await guard(req, res, () => {
          passed = true;
        });
        assert.ok(passed);
      }
      await handlers[handlers.length - 1](req, res);
      return status;
    } catch (error) {
      if (typeof error?.status !== 'number') throw error;
      return error.status;
    }
  }

  return { calls, create };
}

test('instance creation validates exact canonical event IDs before any create side effect', async () => {
  // The actual existing post-create catalog remains the source of truth
  // (including its order for enabled-empty selection).
  assert.equal(events.length, 49);
  assert.equal(new Set(events).size, 49);
  assert.deepEqual(new Set(events), new Set(Object.keys(Events)));
  assert.ok(events.includes('GROUPS_UPDATE'));
  assert.ok(!events.includes('GROUP_UPDATE'));

  const legacyProperties = instanceSchema.properties!;
  const createProperties = instanceCreateSchema.properties!;
  assert.deepEqual(Object.keys(createProperties), Object.keys(legacyProperties));
  const nestedProperties = (instanceCreateSchema.allOf![0] as any).properties;
  assert.deepEqual(Object.keys(nestedProperties), nested);
  assert.notStrictEqual(instanceCreateSchema, instanceSchema);
  assert.notEqual(instanceCreateSchema.$id, instanceSchema.$id);
  for (const [field, schema] of Object.entries(legacyProperties)) {
    if (!flat.includes(field)) assert.strictEqual(createProperties[field], schema);
  }
  for (const field of flat) {
    const old = legacyProperties[field] as any;
    const selected = createProperties[field] as any;
    assert.equal(old.items.enum.length, 26);
    assert.ok(old.items.enum.includes('GROUP_UPDATE'));
    assert.equal(selected.type, 'array');
    assert.equal(selected.minItems, 0);
    assert.strictEqual(selected.items.enum, events);
    assert.equal(validate({ [field]: events }, instanceCreateSchema).valid, true);
    assert.equal(validate({ [field]: ['GROUPS_UPDATE', 'GROUPS_UPDATE'] }, instanceCreateSchema).valid, true);
    for (const invalid of [
      ['GROUP_UPDATE'],
      ['groups.update'],
      ['UNKNOWN_EVENT'],
      ['STATUS_MUTE_UPDATE'],
      [1],
      'GROUPS_UPDATE',
      null,
    ])
      assert.equal(validate({ [field]: invalid }, instanceCreateSchema).valid, false, field);
  }
  for (const field of nested) {
    assert.equal(legacyProperties[field], undefined);
    assert.equal(createProperties[field], undefined);
    const selected = nestedProperties[field];
    assert.deepEqual(Object.keys(selected), ['properties']);
    assert.strictEqual(selected.properties.events.items.enum, events);
    for (const value of [
      undefined,
      null,
      {},
      { enabled: false },
      { enabled: true, events: [] },
      { enabled: true, events: ['GROUPS_UPDATE', 'GROUPS_UPDATE'] },
      { enabled: false, events, legacySibling: 'unchanged' },
    ]) {
      const body = value === undefined ? {} : { [field]: value };
      assert.equal(validate(body, instanceCreateSchema).valid, true, field);
    }
    for (const invalid of [['GROUP_UPDATE'], ['groups.update'], ['UNKNOWN_EVENT'], ['STATUS_MUTE_UPDATE'], [1], null])
      assert.equal(
        validate({ [field]: { enabled: false, events: invalid } }, instanceCreateSchema).valid,
        false,
        field,
      );
  }

  // The actual route, existing guards and broker are retained. The final
  // controller entry is synthetic: no instance creation, network or storage.
  const f = routeFixture();
  const base = { instanceName: 'fixture-instance', qrcode: false };
  assert.equal(await f.create(base, {}, 'application/json', null), 401);
  assert.equal(f.calls.length, 0);
  for (const field of flat) {
    const invalid = { [field]: ['GROUP_UPDATE'] };
    assert.equal(await f.create({ ...base, ...invalid }), 400);
    assert.equal(await f.create(base, invalid), 400);
  }
  for (const field of nested) {
    const invalid = { [field]: { enabled: false, events: ['GROUP_UPDATE'] } };
    assert.equal(await f.create({ ...base, ...invalid }), 400);
    assert.equal(await f.create(base, invalid), 400);
  }
  assert.equal(f.calls.length, 0);

  const full = {
    ...base,
    ...Object.fromEntries(flat.map((field) => [field, events.slice()])),
    ...Object.fromEntries(nested.map((field) => [field, { enabled: false, events: events.slice(), custom: 'kept' }])),
  };
  assert.equal(await f.create(full), 201);
  assert.deepEqual(f.calls.pop(), full);
  const defaults = {
    ...base,
    webhook: { enabled: false, events: [] },
    websocket: { enabled: false },
    nats: null,
  };
  assert.equal(await f.create(defaults), 201);
  assert.deepEqual(f.calls.pop(), defaults); // no enabling/default population by validation
  assert.equal(await f.create(base), 201);
  assert.deepEqual(f.calls.pop(), base);

  const fromQuery = { webhook: { enabled: true, events: ['GROUPS_UPDATE'] }, natsEvents: ['LID_MAPPING_UPDATE'] };
  assert.equal(await f.create(base, fromQuery), 201);
  assert.deepEqual(f.calls.pop(), { ...fromQuery, ...base });
  const bodyWins = { ...base, webhook: { enabled: false, events: ['GROUPS_UPDATE'] }, rabbitmqEvents: [] };
  assert.equal(
    await f.create(bodyWins, { webhook: { events: ['GROUP_UPDATE'] }, rabbitmqEvents: ['GROUP_UPDATE'] }),
    201,
  );
  assert.deepEqual(f.calls.pop(), bodyWins);
  // Existing URL-encoded flat-field coercion is retained, no new mapping
  // from flat fields to nested integrations or nested JSON-string parsing.
  const formType = 'application/x-www-form-urlencoded';
  const formBody = { ...base, webhookEvents: 'GROUPS_UPDATE' };
  const existingFormShape = (value: unknown) => coerceFormValue(value, instanceSchema) as Record<string, unknown>;
  assert.deepEqual(coerceFormValue(formBody, instanceCreateSchema), existingFormShape(formBody));
  assert.equal(await f.create(formBody, {}, formType), 201);
  assert.deepEqual(f.calls.pop(), existingFormShape(formBody));
  assert.equal(await f.create({ ...base, webhookEvents: 'GROUP_UPDATE' }, {}, formType), 400);
  const formQuery = { webhook: { enabled: true, events: ['GROUPS_UPDATE'] }, nats: { events: [] } };
  assert.equal(await f.create(base, formQuery, formType), 201);
  assert.deepEqual(f.calls.pop(), { ...formQuery, ...existingFormShape(base) });
  const invalidFormQuery = { webhook: { events: ['GROUP_UPDATE'] } };
  assert.equal(await f.create(base, invalidFormQuery, formType), 400);
  const formNestedBody = { ...base, webhook: { enabled: false, events: ['GROUPS_UPDATE'] } };
  assert.equal(await f.create(formNestedBody, invalidFormQuery, formType), 201);
  assert.deepEqual(f.calls.pop(), { ...invalidFormQuery, ...existingFormShape(formNestedBody) });
  assert.equal(f.calls.length, 0);
});
