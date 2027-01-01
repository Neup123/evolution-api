import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import YAML from 'yaml';
import { loadBaileysEvidenceSchemas } from '../scripts/baileys-evidence-docs.mjs';
import { readGeneratedMethodMetadata, readReviewedRequestPolicy, requestFingerprint } from '../scripts/baileys-request-compat.mjs';

// Contract-only: no service/controller, socket, network or provider. The
// actual checked routing, implementation support and native send guards have
// separate focused synthetic source fixtures.
const clean = value => Array.isArray(value) ? value.map(clean) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== '$id').map(([key, child]) => [key, clean(child)])) : value;
const own = (value, key) => Object.hasOwn(value, key);

test('Baileys 7.4 checked text poll and publication support preserve legacy and generic contracts', async () => {
  const schemas = loadBaileysEvidenceSchemas();
  const metadata = readGeneratedMethodMetadata(fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.generated.ts', 'utf8'));
  assert.equal(Object.keys(metadata).length, 135);
  assert.equal(requestFingerprint(metadata), readReviewedRequestPolicy(process.cwd()).requestSha256);
  assert.equal(own(metadata, 'sendTypedPoll'), false);
  assert.equal(own(metadata, 'baileysPublications'), false);
  const runtime = JSON.parse(fs.readFileSync('docs/runtime-routes.json', 'utf8'));
  const find = (method, path) => runtime.find(route => route.method === method && route.path === path);
  const legacy = find('post', '/message/sendPoll/{instanceName}');
  // Exact reviewed #206 legacy route. Changing it is not part of this slice;
  // an intentional future compatibility change must separately review this digest.
  assert.equal(createHash('sha256').update(JSON.stringify(legacy)).digest('hex'), '128f6a2e492e894453ca480e1d42a9cf058c386c216a59445d9501dfae178023');
  const route = find('post', '/message/sendTypedPoll/{instanceName}');
  assert.ok(route);
  assert.equal(route.schemaName, 'typedPollMessageSchema');
  const schemaModule = await import('../src/validate/message.schema.ts');
  const schemaExports = { ...schemaModule.default, ...schemaModule };
  assert.deepEqual(route.schema, clean(schemaExports.typedPollMessageSchema));
  const router = fs.readFileSync('src/api/routes/sendMessage.router.ts', 'utf8');
  assert.ok(router.includes("this.routerPath('sendTypedPoll')"));
  assert.deepEqual(route.operation.parameters.map(parameter => [parameter.name, parameter.in]), [['instanceName','path']]);
  assert.deepEqual(Object.keys(route.operation.requestBody.content), ['application/json']);
  assert.deepEqual(route.operation.requestBody.content['application/json'].schema, route.schema);
  const schema = route.schema;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual([...schema.required].sort(), ['name','number','selectableCount','values']);
  assert.deepEqual(Object.keys(schema.properties).sort(), ['allowAddOption','delay','name','number','selectableCount','settingsTemplateId','values']);
  assert.equal(schema.properties.allowAddOption.type, 'boolean');
  assert.equal(schema.properties.allowAddOption.default, false);
  assert.equal(schema.properties.values.minItems, 2);
  assert.equal(schema.properties.values.maxItems, 10);
  assert.equal(schema.properties.values.uniqueItems, true);
  const valid = { number: '120363000000000001@g.us', name: 'Synthetic question', selectableCount: 1, values: ['A','B'] };
  for (const body of [valid, { ...valid, allowAddOption: false }, { ...valid, allowAddOption: true }, { ...valid, number: '12025550123@s.whatsapp.net' }])
    assert.ok(validate(body, schema).valid);
  for (const body of [{ ...valid, number: '12025550123@lid' }, { ...valid, number: '120363000000000001@newsletter' },
    { ...valid, number: '12025550123' }, { ...valid, allowAddOption: 'false' }, { ...valid, values: ['A','A'] },
    { ...valid, values: ['A'] }, { ...valid, values: Array.from({length:11}, (_,i)=>`Choice ${i}`) },
    { ...valid, correctAnswer:'A' }, { ...valid, contentType:'TEXT' }, { ...valid, raw:{} }, { ...valid, key:{} },
    { ...valid, messageSecret:'not-admitted' }, { ...valid, quoted:{} }, { ...valid, mentions:['not-admitted'] }])
    assert.equal(validate(body, schema).valid, false);
  const receipt = route.operation.responses[201].content['application/json'].schema;
  const oldEventReceipt = find('post', '/message/sendEvent/{instanceName}').operation.responses[201].content['application/json'].schema;
  const expectedReceipt = structuredClone(oldEventReceipt);
  assert.equal(oldEventReceipt.properties.key.properties.id.maxLength, 256);
  expectedReceipt.properties.key.properties.id = {
    ...expectedReceipt.properties.key.properties.id,
    maxLength: 100,
    not: { pattern: '[\\s\\u0000-\\u001f\\u007f]' },
    description: 'Actual native outgoing message ID without whitespace or control characters. Runtime also enforces at most 100 UTF-16 code units (stricter than JSON Schema code-point length).',
  };
  assert.deepEqual(receipt, expectedReceipt);
  const accepted = { key: { id: 'synthetic-poll-id', remoteJid: valid.number, fromMe: true }, accepted: true, deliveryVerified: false };
  assert.ok(validate(accepted, receipt).valid);
  for (const id of ['with whitespace', 'a'.repeat(101), 'line\nbreak'])
    assert.equal(validate({ ...accepted, key: { ...accepted.key, id } }, receipt).valid, false);
  assert.equal(receipt.additionalProperties, false);
  assert.equal(receipt.properties.accepted.const, true);
  assert.equal(receipt.properties.deliveryVerified.const, false);
  assert.equal(receipt.properties.key.properties.fromMe.const, true);
  for (const status of [400,401,404,422,429,500]) assert.ok(route.operation.responses[status]);

  const connection = find('get', '/instance/connectionState/{instanceName}').operation.responses[200].content['application/json'].schema;
  const instance = connection.properties.instance;
  assert.deepEqual(instance.properties.baileys, schemas.connectionEvidence);
  assert.ok(!instance.required.includes('baileysPublications'));
  assert.equal(own(instance.properties.baileys.properties, 'baileysPublications'), false);
  const support = instance.properties.baileysPublications;
  assert.deepEqual(support, schemas.publicationCapabilities);
  assert.equal(support.additionalProperties, false);
  const names = ['checkedEvent','checkedTextPoll','pollAddOption'];
  assert.deepEqual([...support.required].sort(), names);
  assert.deepEqual(Object.keys(support.properties).sort(), names);
  for (const name of names) assert.equal(support.properties[name].type, 'boolean');
  const capability = { checkedTextPoll:true, checkedEvent:true, pollAddOption:true };
  assert.ok(validate(capability, support).valid);
  for (const body of [{checkedTextPoll:true,checkedEvent:true}, {...capability,pollAddOption:'true'}, {...capability,sendReady:true}])
    assert.equal(validate(body, support).valid, false);
  assert.equal(own(support.properties, 'sendReady'), false);
  // Availability implications and real current implementation/owner selection
  // are runtime gates, not inferred capability from JSON shape alone.
  const asyncapi = YAML.parse(fs.readFileSync('docs/asyncapi.yaml','utf8'));
  assert.equal(Object.keys(asyncapi.components.messages).length,49);
  assert.equal(own(asyncapi.components.schemas.MessageContent.properties,'sendTypedPoll'),false);
  assert.equal(own(asyncapi.components.schemas.MessageContent.properties,'baileysPublications'),false);
});
