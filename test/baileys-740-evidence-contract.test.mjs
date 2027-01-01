import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import YAML from 'yaml';
import { baileysEvidenceOperations, baileysWebhookEvidenceFields, loadBaileysEvidenceSchemas } from '../scripts/baileys-evidence-docs.mjs';
import { readGeneratedMethodMetadata, readReviewedRequestPolicy, requestFingerprint } from '../scripts/baileys-request-compat.mjs';

// Contract-only; no provider imports, socket, database or receipt invocation.
test('Baileys 7.4 dedicated evidence contracts preserve generic requests and scoped event fields', () => {
  const schema = loadBaileysEvidenceSchemas();
  const metadata = readGeneratedMethodMetadata(fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.generated.ts', 'utf8'));
  const review = readReviewedRequestPolicy(process.cwd());
  assert.equal(Object.keys(metadata).length, 135);
  assert.equal(requestFingerprint(metadata), review.requestSha256);
  assert.deepEqual(metadata.readMessages.parameters.map(parameter => parameter.name), ['keys']);
  const openapi = YAML.parse(fs.readFileSync('docs/openapi.yaml', 'utf8'), { maxAliasCount: -1 });
  const router = fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.router.ts', 'utf8');
  for (const [route, expected] of Object.entries(baileysEvidenceOperations(schema, {}))) {
    const name = route.split('/')[3];
    assert.equal(Object.hasOwn(metadata, name), false);
    assert.ok(router.includes("'/messages/" + name + "/:instanceName'"));
    const operation = openapi.paths[route].post;
    assert.deepEqual(operation.requestBody, expected.post.requestBody);
    assert.deepEqual(operation.responses, expected.post.responses);
  }
  assert.ok(validate({ messageId: 'stored-id_1' }, schema.storedMessageRead).valid);
  for (const body of [{}, { messageId: ' ' }, { messageId: 'stored-id_1', raw: {} }, { messageId: 'stored-id_1', key: {} }])
    assert.equal(validate(body, schema.storedMessageRead).valid, false);
  assert.ok(validate({ messageIds: ['stored-id_1', 'stored-id_2'], perChat: true }, schema.readStoredMessages).valid);
  assert.ok(validate({ messageIds: ['stored-id_1'] }, schema.readStoredMessages).valid);
  for (const body of [{ messageIds: [] }, { messageIds: ['same','same'] }, { messageIds: ['stored-id_1'], perChat: 'true' }, { messageIds: ['stored-id_1'], keys: [] }])
    assert.equal(validate(body, schema.readStoredMessages).valid, false);
  const formResponse = { messageId: 'stored-id_1', response: { type: 'native_flow', name: 'form_message', hasParsedResponse: false } };
  assert.ok(validate(formResponse, schema.interactiveResult).valid);
  assert.equal(validate({ ...formResponse, response: { ...formResponse.response, answers: ['not admitted'] } }, schema.interactiveResult).valid, false);
  assert.equal(validate({ ...formResponse, response: { type: 'native_flow', name: 'form_message' } }, schema.interactiveResult).valid, false);
  const runtime = JSON.parse(fs.readFileSync('docs/runtime-routes.json', 'utf8'));
  const state = runtime.find(route => route.method === 'get' && route.path === '/instance/connectionState/{instanceName}');
  const instance = state.operation.responses[200].content['application/json'].schema.properties.instance;
  assert.deepEqual(instance.properties.baileys, schema.connectionEvidence);
  assert.ok(!instance.required.includes('baileys'));
  const asyncapi = YAML.parse(fs.readFileSync('docs/asyncapi.yaml', 'utf8'));
  const fields = baileysWebhookEvidenceFields(schema);
  for (const [event, name, expected] of [
    ['MESSAGES_UPSERT', 'MessageUpsert', fields.Message],
    ['MESSAGES_UPDATE', 'MessageUpdate', fields.MessageUpdate],
    ['CONNECTION_UPDATE', 'ConnectionUpdate', fields.Connection],
  ]) {
    const envelope = asyncapi.components.messages[event].payload.$ref.split('/').at(-1);
    assert.equal(asyncapi.components.schemas[envelope].properties.data.$ref, '#/components/schemas/' + name);
    for (const [field, value] of Object.entries(expected)) {
      assert.deepEqual(asyncapi.components.schemas[name].properties[field], value);
      assert.ok(!asyncapi.components.schemas[name].required?.includes(field));
    }
  }
  assert.equal(asyncapi.components.schemas.Message.properties.messageKeyEvidence, undefined);
  assert.equal(asyncapi.components.schemas.Connection.properties.loginFailure, undefined);
  assert.equal(asyncapi.components.schemas.MessageUpdate.properties.editTimestampMs.minimum, 1);
  assert.equal(asyncapi.components.schemas.MessageKey.properties.device.type, 'integer');
  // The downloaded YAML is authoritative. Full vendored HTML renderer refresh
  // is deliberately a separate acceptance gate, not certified by this test.
});
