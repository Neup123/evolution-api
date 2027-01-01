import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import { EventController } from '../src/api/integrations/event/event.controller';
import { Events } from '../src/api/types/wa.types';
import { instanceCreateEventSelectionSchema, instanceCreateSchema, instanceSchema } from '../src/validate/instance.schema';
import { validate } from 'jsonschema';
import YAML from 'yaml';

const flat = ['webhookEvents', 'rabbitmqEvents', 'natsEvents', 'sqsEvents'] as const;
const nested = ['webhook', 'websocket', 'rabbitmq', 'nats', 'sqs', 'pusher', 'kafka'] as const;
const sorted = (values: string[]) => [...values].sort();
const clean = (schema: any): any =>
  Array.isArray(schema)
    ? schema.map(clean)
    : schema && typeof schema === 'object'
      ? Object.fromEntries(Object.entries(schema).filter(([key]) => key !== '$id').map(([key, value]) => [key, clean(value)]))
      : schema;

// Static contract + actual JSON-schema validator only. No controller call,
// destination, instance creation, provider, event delivery or network.
test('instance creation uses the existing 49-event catalog for flat and nested effective selections only', () => {
  const events = EventController.events;
  assert.equal(events.length, 49);
  assert.equal(new Set(events).size, 49);
  assert.deepEqual(sorted(events), sorted(Object.keys(Events)));
  const asyncapi = YAML.parse(fs.readFileSync('docs/asyncapi.yaml', 'utf8'));
  assert.deepEqual(sorted(Object.keys(asyncapi.components.messages)), sorted(events));
  assert.ok(events.includes('GROUPS_UPDATE'));
  assert.equal(events.includes('GROUP_UPDATE'), false);

  const actual = instanceCreateSchema.properties as Record<string, any>;
  const old = instanceSchema.properties as Record<string, any>;
  const selection = instanceCreateEventSelectionSchema.properties as Record<string, any>;
  const nestedCreate = (instanceCreateSchema.allOf?.[0] as any)?.properties as Record<string, any>;
  assert.deepEqual(instanceCreateSchema.allOf, [{ properties: Object.fromEntries(nested.map(field => [field, selection[field]])) }]);
  assert.deepEqual(sorted(Object.keys(actual)), sorted(Object.keys(old)));
  const eventList = { type: 'array', minItems: 0, items: { type: 'string', enum: events } };
  assert.deepEqual(sorted(Object.keys(selection)), sorted([...flat, ...nested]));
  for (const field of flat) {
    assert.deepEqual(actual[field], eventList);
    assert.deepEqual(selection[field], eventList);
    assert.equal(old[field].items.enum.length, 26);
    assert.ok(old[field].items.enum.includes('GROUP_UPDATE'));
    assert.equal(old[field].items.enum.includes('GROUPS_UPDATE'), false);
  }
  for (const field of nested) {
    assert.equal(Object.hasOwn(old, field), false);
    assert.equal(Object.hasOwn(actual, field), false); // Keep old guided-form coercion keys.
    assert.deepEqual(nestedCreate[field], { properties: { events: eventList } });
    assert.deepEqual(selection[field], nestedCreate[field]);
  }
  const unaffected = clean(instanceCreateSchema);
  for (const field of flat) unaffected.properties[field] = clean(old[field]);
  delete unaffected.allOf;
  assert.deepEqual(unaffected, clean(instanceSchema));

  const accept = (data: object) => {
    assert.ok(validate({ instanceName: 'synthetic', ...data }, instanceCreateSchema).valid);
    assert.ok(validate(data, instanceCreateEventSelectionSchema).valid);
  };
  const reject = (data: object) => {
    assert.equal(validate({ instanceName: 'synthetic', ...data }, instanceCreateSchema).valid, false);
    assert.equal(validate(data, instanceCreateEventSelectionSchema).valid, false);
  };
  accept({});
  for (const field of flat) {
    accept({ [field]: events });
    accept({ [field]: [] });
    accept({ [field]: [events[0], events[0]] }); // Preserve historical duplicate policy.
    for (const invalid of [['GROUP_UPDATE'], ['groups.update'], ['status-mute.update'], ['STATUS_MUTE_UPDATE'], ['unknown'], [1], null, 'GROUPS_UPDATE'])
      reject({ [field]: invalid });
  }
  for (const field of nested) {
    accept({ [field]: { events, enabled: false, otherExistingField: 'unchanged' } });
    accept({ [field]: { events: [] } });
    accept({ [field]: { events: [events[0], events[0]] } });
    accept({ [field]: { enabled: false } }); // Omission unchanged; not a successful create claim.
    for (const invalid of [['GROUP_UPDATE'], ['groups.update'], ['status-mute.update'], ['STATUS_MUTE_UPDATE'], ['unknown'], [1], null, 'GROUPS_UPDATE'])
      reject({ [field]: { events: invalid } });
  }
  // Existing non-event fields and the separately handled webhooks[] input
  // were not newly mapped or tightened. Validation isn't destination enablement.
  const legacy = { instanceName: 'synthetic', webhooks: [{ events: ['GROUP_UPDATE'] }], webhook: 7 };
  assert.equal(validate(legacy, instanceCreateSchema).valid, validate(legacy, instanceSchema).valid);

  const routes = JSON.parse(fs.readFileSync('docs/runtime-routes.json', 'utf8'));
  assert.equal(routes.length, 208);
  const selected = routes.filter((route: any) => route.schemaName === 'instanceCreateSchema');
  assert.equal(selected.length, 1);
  const route = selected[0];
  assert.equal(route.method, 'post');
  assert.equal(route.path, '/instance/create');
  assert.equal(route.source, 'src/api/routes/instance.router.ts');
  assert.equal(route.operation['x-validation-schema'], 'instanceCreateSchema');
  assert.deepEqual(route.schema, clean(instanceCreateSchema));
  assert.deepEqual(sorted(Object.keys(route.operation.requestBody.content)), ['application/json', 'application/x-www-form-urlencoded']);
  for (const type of ['application/json', 'application/x-www-form-urlencoded'])
    assert.deepEqual(route.operation.requestBody.content[type].schema, route.schema);
  const oldRoutes = routes.filter((route: any) => route.schemaName === 'instanceSchema');
  assert.equal(oldRoutes.length, 50);
  for (const oldRoute of oldRoutes) assert.deepEqual(oldRoute.schema, clean(instanceSchema));
  assert.ok(fs.readFileSync('src/api/routes/instance.router.ts', 'utf8').includes('schema: instanceCreateSchema,'));
});
