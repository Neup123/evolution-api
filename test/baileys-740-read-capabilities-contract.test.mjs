import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import YAML from 'yaml';
import { baileysGroupBatchOperations, loadBaileysEvidenceSchemas } from '../scripts/baileys-evidence-docs.mjs';
import { readGeneratedMethodMetadata, readReviewedRequestPolicy, requestFingerprint } from '../scripts/baileys-request-compat.mjs';

// Contract-only: no provider, socket, database, packet, history request or live recipient.
test('Baileys 7.4 bounded group batch and About response preserve generic requests', () => {
  const schemas = loadBaileysEvidenceSchemas();
  const metadata = readGeneratedMethodMetadata(fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.generated.ts', 'utf8'));
  const review = readReviewedRequestPolicy(process.cwd());
  assert.equal(Object.keys(metadata).length, 135);
  assert.equal(requestFingerprint(metadata), review.requestSha256);
  assert.deepEqual(metadata.fetchStatus.parameters.map(parameter => [parameter.name, parameter.rest]), [['jids', true]]);
  assert.equal(Object.hasOwn(metadata, 'groupMetadataBatch'), false);
  assert.equal(Object.hasOwn(metadata, 'fetchRecentConversations'), false);
  const openapi = YAML.parse(fs.readFileSync('docs/openapi.yaml', 'utf8'), { maxAliasCount: -1 });
  const legacyAbout = openapi.paths['/baileys/account/fetchStatus/{instanceName}'].post;
  assert.deepEqual(legacyAbout.responses[200].content['application/json'].schema.properties.result, metadata.fetchStatus.response);
  const about = metadata.fetchStatus.response;
  assert.deepEqual(about.type, ['array', 'null']);
  const statusFields = about.items.properties.status;
  assert.deepEqual(Object.keys(statusFields.properties).sort(), ['duration', 'emoji', 'setAt', 'status']);
  assert.equal(statusFields.properties.setAt.format, 'date-time');
  assert.equal(statusFields.properties.duration.type, 'number');
  assert.equal(statusFields.properties.duration.exclusiveMinimum, 0);
  assert.ok(validate(null, about).valid);
  assert.ok(validate([{ id: '15551234567@s.whatsapp.net' }, { id: '15551234567@lid', status: null }], about).valid);
  assert.ok(validate([{ id: '15551234567@lid', pn: '15551234568@s.whatsapp.net', status: { status: '', setAt: '1970-01-01T00:00:00.000Z' } }], about).valid);
  assert.ok(validate([{ id: '15551234567@lid', status: { status: 'Synthetic About', setAt: '2027-01-01T00:00:00.000Z', emoji: '🙂', duration: 3600.5 } }], about).valid);
  assert.equal(validate([{ id: '15551234567@lid', status: { audience: ['private'] } }], about).valid, false);
  assert.equal(validate([{ id: '15551234567@lid', status: { duration: '3600' } }], about).valid, false);

  const route = '/baileys/groups/groupMetadataBatch/{instanceName}';
  const expected = baileysGroupBatchOperations(schemas, {})[route].post;
  const operation = openapi.paths[route].post;
  assert.deepEqual(operation.requestBody, expected.requestBody);
  assert.deepEqual(operation.responses, expected.responses);
  assert.deepEqual(operation.parameters.map(parameter => [parameter.name, parameter.in]), [['instanceName', 'path']]);
  assert.equal(operation.responses[200].headers['X-Evolution-Data-Source'].schema.const, 'live');
  const router = fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.router.ts', 'utf8');
  assert.ok(router.includes("'/groups/groupMetadataBatch/:instanceName'"));
  const manifest = JSON.parse(fs.readFileSync('docs/baileys/contract-version.json', 'utf8'));
  assert.equal(manifest.methods.includes('groupMetadataBatch'), false);
  const req = schemas.groupMetadataBatchRequest;
  const first = '120363000000000001@g.us';
  const second = '120363000000000002@g.us';
  const third = '120363000000000003@g.us';
  const fourth = '120363000000000004@g.us';
  assert.ok(validate({ jids: [first, second, third, fourth] }, req).valid);
  assert.ok(validate({ jids: Array.from({ length: 20 }, (_, i) => `${1000 + i}@g.us`) }, req).valid);
  for (const body of [
    {}, { jids: [] }, { jids: [first, first] }, { jids: ['120363000000000001'] },
    { jids: ['15551234567@s.whatsapp.net'] }, { jids: [`${first}\n`] },
    { jids: Array.from({ length: 21 }, (_, i) => `${1000 + i}@g.us`) },
    { jids: [first], live: true }, { jids: [first], raw: {} }, { jids: [first], includeParticipants: true },
  ]) assert.equal(validate(body, req).valid, false);
  const result = {
    method: 'groupMetadataBatch', result: {
      groups: [{ id: first, subject: 'Synthetic group', size: 2, announce: false, addressingMode: 'lid' }],
      errors: [{ jid: second }], truncated: [{ jid: third }], missing: [fourth],
    },
  };
  const response = schemas.groupMetadataBatchResponse;
  assert.ok(validate(result, response).valid);
  // Cross-request partition and membership proof are service invariants, not
  // something a JSON result schema alone can establish. Private output is closed.
  for (const field of ['participants', 'owner', 'desc', 'inviteCode', 'raw']) {
    const expanded = structuredClone(result);
    expanded.result.groups[0][field] = 'not admitted';
    assert.equal(validate(expanded, response).valid, false);
  }
  const defaultCount = structuredClone(result);
  defaultCount.result.groups[0].size = 0;
  assert.equal(validate(defaultCount, response).valid, false);
  const inferredPn = structuredClone(result);
  inferredPn.result.groups[0].addressingMode = 'pn';
  assert.equal(validate(inferredPn, response).valid, false);
  const rawError = structuredClone(result);
  rawError.result.errors[0].reason = 'not admitted';
  assert.equal(validate(rawError, response).valid, false);
  const partial = structuredClone(result);
  delete partial.result.truncated;
  assert.equal(validate(partial, response).valid, false);
});
