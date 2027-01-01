import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import YAML from 'yaml';
import { baileysStoredPollVoteOperations, loadBaileysEvidenceSchemas } from '../scripts/baileys-evidence-docs.mjs';
import { readGeneratedMethodMetadata, readReviewedRequestPolicy, requestFingerprint } from '../scripts/baileys-request-compat.mjs';

// Contract-only: no provider, socket, database, actual vote, secret or network.
test('Baileys 7.4 stored poll vote has one closed archive route and preserves generic requests', () => {
  const schemas = loadBaileysEvidenceSchemas();
  const metadata = readGeneratedMethodMetadata(fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.generated.ts', 'utf8'));
  assert.equal(Object.keys(metadata).length, 135);
  assert.equal(requestFingerprint(metadata), readReviewedRequestPolicy(process.cwd()).requestSha256);
  assert.equal(Object.hasOwn(metadata, 'pollVoteStored'), false);
  const manifest = JSON.parse(fs.readFileSync('docs/baileys/contract-version.json', 'utf8'));
  assert.equal(manifest.methods.includes('pollVoteStored'), false);
  const route = '/baileys/messages/pollVoteStored/{instanceName}';
  const openapi = YAML.parse(fs.readFileSync('docs/openapi.yaml', 'utf8'), { maxAliasCount: -1 });
  const expected = baileysStoredPollVoteOperations(schemas, {})[route].post;
  const operation = openapi.paths[route].post;
  assert.deepEqual(operation.requestBody, expected.requestBody);
  assert.deepEqual(operation.responses, expected.responses);
  assert.deepEqual(operation.parameters.map(parameter => [parameter.name, parameter.in]), [['instanceName','path']]);
  assert.deepEqual(Object.keys(operation.requestBody.content), ['application/json']);
  assert.deepEqual(operation.requestBody.content['application/json'].schema, schemas.pollVoteStoredRequest);
  assert.deepEqual(operation.responses[200].content['application/json'].schema, schemas.pollVoteStoredResponse);
  const router = fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.router.ts', 'utf8');
  const controller = fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.controller.ts', 'utf8');
  assert.ok(router.includes("'/messages/pollVoteStored/:instanceName'"));
  assert.ok(controller.includes("pollVoteStored: '/baileys/messages/pollVoteStored/:instanceName'"));

  const request = schemas.pollVoteStoredRequest;
  const valid = { messageId: 'stored-poll_1', selectedOptions: ['Option A', 'Option B'] };
  assert.ok(validate(valid, request).valid);
  assert.ok(validate({ ...valid, selectedOptions: [] }, request).valid);
  assert.ok(validate({ ...valid, selectedOptions: Array.from({ length: 12 }, (_, i) => `Option ${i}`) }, request).valid);
  for (const body of [
    {}, { messageId: valid.messageId }, { ...valid, messageId: ' ' }, { ...valid, messageId: 'stored-id\n' },
    { ...valid, selectedOptions: ['same','same'] }, { ...valid, selectedOptions: [' '] },
    { ...valid, selectedOptions: ['line\nbreak'] }, { ...valid, selectedOptions: ['a'.repeat(101)] },
    { ...valid, selectedOptions: Array.from({ length: 13 }, (_, i) => `Option ${i}`) },
    { ...valid, selectedOptions: [[1,2]] }, { ...valid, key: {} }, { ...valid, jid: 'not-admitted' },
    { ...valid, messageSecret: 'not-admitted' }, { ...valid, raw: {} }, { ...valid, live: true },
  ]) assert.equal(validate(body, request).valid, false);
  // Exact labels, single/multi selection rules and parent/account/membership
  // proof are current service invariants rather than JSON schema guesses.
  const response = schemas.pollVoteStoredResponse;
  const submitted = { method: 'pollVoteStored', result: { nativeMessageId: 'synthetic-vote-id', submitted: true, deliveryVerified: false } };
  assert.ok(validate(submitted, response).valid);
  for (const result of [
    { ...submitted.result, nativeMessageId: ' ' }, { ...submitted.result, nativeMessageId: 'x'.repeat(101) },
    { ...submitted.result, submitted: false }, { ...submitted.result, deliveryVerified: true },
    { ...submitted.result, messageId: valid.messageId }, { ...submitted.result, messageSecret: 'not-admitted' },
    { ...submitted.result, selectedOptions: ['not admitted in receipt'] }, { ...submitted.result, key: {} },
  ]) assert.equal(validate({ ...submitted, result }, response).valid, false);
  assert.ok(!operation.responses[200].headers?.['X-Evolution-Data-Source']);
  for (const status of [400, 401, 404, 409, 429, 500]) assert.ok(operation.responses[status]);
  assert.ok(operation.responses[400].description.includes('unknown'));
  const asyncapi = YAML.parse(fs.readFileSync('docs/asyncapi.yaml', 'utf8'));
  assert.equal(Object.keys(asyncapi.components.messages).length, 49);
  assert.ok(asyncapi.components.schemas.MessageContent.properties.pollUpdateMessage);
  assert.equal(Object.hasOwn(asyncapi.components.schemas.MessageContent.properties, 'pollVoteStored'), false);
  // No new webhook name, raw parent secret, vote tally or recipient delivery
  // guarantee arises from this dedicated submission. Viewer refresh separate.
});
