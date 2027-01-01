import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import YAML from 'yaml';
import { readGeneratedMethodMetadata, readReviewedRequestPolicy, requestFingerprint } from '../scripts/baileys-request-compat.mjs';

// Contract-only: import the actual pure validation module through the existing
// TSX loader, not a router/controller/provider. The API's current connection,
// safety, native conversion and ACK invariants are separate service fixtures.
const clean = value => Array.isArray(value) ? value.map(clean) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== '$id').map(([key, child]) => [key, clean(child)])) : value;

test('Baileys 7.4 typed poll and event contracts preserve generic requests and existing event evidence', async () => {
  const metadata = readGeneratedMethodMetadata(fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.generated.ts', 'utf8'));
  assert.equal(Object.keys(metadata).length, 135);
  assert.equal(requestFingerprint(metadata), readReviewedRequestPolicy(process.cwd()).requestSha256);
  assert.equal(Object.hasOwn(metadata, 'sendEvent'), false);
  assert.equal(Object.hasOwn(metadata, 'pollVoteStored'), false);
  const runtime = JSON.parse(fs.readFileSync('docs/runtime-routes.json', 'utf8'));
  const schemaModule = await import('../src/validate/message.schema.ts');
  const schemaExports = { ...schemaModule.default, ...schemaModule };
  const router = fs.readFileSync('src/api/routes/sendMessage.router.ts', 'utf8');
  const [pollRoute, eventRoute] = ['sendPoll','sendEvent'].map(name => {
    const path = `/message/${name}/{instanceName}`;
    const route = runtime.find(route => route.method === 'post' && route.path === path);
    assert.ok(route, path);
    assert.ok(router.includes(`this.routerPath('${name}')`));
    assert.ok(schemaExports[route.schemaName], route.schemaName);
    assert.deepEqual(route.schema, clean(schemaExports[route.schemaName]));
    assert.deepEqual(route.operation.requestBody.content['application/json'].schema, route.schema);
    assert.ok(route.operation.responses[201]);
    return route;
  });

  const poll = pollRoute.schema;
  assert.deepEqual(poll.required, ['number','name','selectableCount','values']);
  assert.equal(poll.properties.allowAddOption.type, 'boolean');
  assert.equal(poll.properties.correctAnswer.type, 'string');
  assert.equal(poll.properties.values.minItems, 2);
  assert.equal(poll.properties.values.maxItems, 10);
  assert.equal(poll.properties.values.uniqueItems, true);
  assert.ok(!poll.required.includes('allowAddOption') && !poll.required.includes('correctAnswer'));
  const form = pollRoute.operation.requestBody.content['application/x-www-form-urlencoded'].schema;
  assert.equal(Object.hasOwn(form.properties, 'allowAddOption'), false);
  assert.equal(Object.hasOwn(form.properties, 'correctAnswer'), false);
  const ordinary = { number: '120363000000000001@g.us', name: 'Synthetic poll', values: ['A', 'B'], selectableCount: 1 };
  assert.ok(validate(ordinary, form).valid);
  assert.equal(validate({ ...ordinary, allowAddOption: false }, form).valid, false);
  assert.equal(validate({ ...ordinary, correctAnswer: 'A' }, form).valid, false);
  assert.ok(validate(ordinary, poll).valid);
  assert.ok(validate({ ...ordinary, allowAddOption: true }, poll).valid);
  assert.equal(validate({ ...ordinary, allowAddOption: 'true' }, poll).valid, false);
  assert.equal(validate({ ...ordinary, correctAnswer: ['A'] }, poll).valid, false);
  assert.equal(validate({ ...ordinary, values: ['A', 'A'] }, poll).valid, false);

  const event = eventRoute.schema;
  assert.deepEqual(Object.keys(eventRoute.operation.requestBody.content), ['application/json']);
  const receipt = eventRoute.operation.responses[201].content['application/json'].schema;
  assert.deepEqual(receipt.required, ['key','accepted','deliveryVerified']);
  assert.equal(receipt.additionalProperties, false);
  assert.equal(receipt.properties.accepted.const, true);
  assert.equal(receipt.properties.deliveryVerified.const, false);
  assert.deepEqual(receipt.properties.key.required, ['id','remoteJid','fromMe']);
  assert.equal(receipt.properties.key.additionalProperties, false);
  assert.equal(receipt.properties.key.properties.fromMe.const, true);
  assert.deepEqual(pollRoute.operation.responses[201].content['application/json'].schema.anyOf[0], receipt);
  assert.equal(event.additionalProperties, false);
  for (const field of ['number','name','startDate']) assert.ok(event.required.includes(field));
  for (const field of ['location','call','joinLink','isCancelled','isScheduleCall','messageSecret','key','raw','additionalNodes','additionalAttributes'])
    assert.equal(Object.hasOwn(event.properties, field), false);
  const eventInput = { number: '120363000000000001@g.us', name: 'Synthetic meeting', startDate: '2027-01-02T10:00:00+02:00' };
  assert.ok(validate(eventInput, event).valid);
  assert.ok(validate({ ...eventInput, endDate: '2027-01-02T11:00:00+02:00' }, event).valid);
  assert.equal(validate({ ...eventInput, location: {} }, event).valid, false);
  assert.equal(validate({ ...eventInput, raw: {} }, event).valid, false);
  assert.equal(validate({ ...eventInput, number: '123456789@lid' }, event).valid, false);
  assert.equal(validate({ ...eventInput, number: '0123456789@s.whatsapp.net' }, event).valid, false);
  assert.ok(validate({ ...eventInput, number: '15550001001@s.whatsapp.net' }, event).valid);
  assert.equal(validate({ ...eventInput, startDate: 1798884000000 }, event).valid, false);
  assert.equal(validate({ ...eventInput, startDate: '2027-01-02T10:00:00' }, event).valid, false);
  // Cross-field quiz membership and exact Date/calendar/owner checks are
  // runtime gates, not inferred capability from accepting JSON shape alone.

  const asyncapi = YAML.parse(fs.readFileSync('docs/asyncapi.yaml', 'utf8'));
  assert.equal(Object.keys(asyncapi.components.messages).length, 49);
  const content = asyncapi.components.schemas.MessageContent;
  for (const variant of ['pollCreationMessageV3','pollCreationMessageV6','eventMessage']) {
    assert.ok(content.properties[variant]);
    assert.ok(!content.required?.includes(variant));
    assert.equal(content.properties[variant].additionalProperties, true);
    for (const privateField of ['messageSecret','encKey','raw','participant','participants','answers'])
      assert.equal(Object.hasOwn(content.properties[variant].properties ?? {}, privateField), false);
  }
  assert.equal(content.properties.pollCreationMessageV6.properties.allowAddOption.type.includes('boolean'), true);
  assert.ok(content.properties.pollCreationMessageV3.properties.correctAnswer);
  assert.ok(content.properties.eventMessage.properties.startTime);
  assert.ok(content.properties.eventMessage.properties.reminderOffsetSec);
  // The authoritative YAML describes observed native content, not a new veto
  // or delivery event. The standalone viewer refresh remains a separate gate.
});
