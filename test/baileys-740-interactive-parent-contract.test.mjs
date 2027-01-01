import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import YAML from 'yaml';
import { baileysEvidenceOperations, loadBaileysEvidenceSchemas } from '../scripts/baileys-evidence-docs.mjs';
import { readGeneratedMethodMetadata, readReviewedRequestPolicy, requestFingerprint } from '../scripts/baileys-request-compat.mjs';

// Static contract and existing closed outer validator only. No archive,
// provider, campaign, recipient, reply label or send operation.
test('stored interactive response optionally exposes only a verified outgoing archive parent ID for selected choices', async () => {
  const schemas = loadBaileysEvidenceSchemas();
  const native = fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.generated.ts','utf8');
  const metadata = readGeneratedMethodMetadata(native);
  assert.equal(Object.keys(metadata).length,135);
  assert.equal(requestFingerprint(metadata),readReviewedRequestPolicy(process.cwd()).requestSha256);
  assert.equal(Object.hasOwn(metadata,'getInteractiveResponse'),false);
  const openapi = YAML.parse(fs.readFileSync('docs/openapi.yaml','utf8'),{maxAliasCount:-1});
  assert.equal(Object.keys(openapi.paths).length,174);
  const path = '/baileys/messages/getInteractiveResponse/{instanceName}';
  const actual = openapi.paths[path].post;
  const expected = baileysEvidenceOperations(schemas,{})[path].post;
  assert.deepEqual(actual.requestBody,expected.requestBody);
  assert.deepEqual(actual.responses,expected.responses);
  assert.deepEqual(actual.parameters.map(parameter=>[parameter.name,parameter.in]),[['instanceName','path']]);
  assert.equal(actual.responses[200].headers['X-Evolution-Data-Source'].schema.const,'local');
  const schema = actual.responses[200].content['application/json'].schema.properties.result;
  assert.deepEqual(schema,schemas.interactiveResult);
  assert.deepEqual(schema.required,['messageId','response']);
  assert.equal(schema.additionalProperties,false);
  assert.deepEqual(schema.if,{required:['parentMessageId']});
  assert.deepEqual(schema.then,{properties:{response:{type:'object',required:['id']}}});
  assert.equal(Object.hasOwn(schema.properties.parentMessageId,'default'),false);

  // The entire established operation (including request and other success/error
  // shape) is identical after excluding this exact optional response enrichment.
  const baseline = structuredClone(actual);
  const oldResult = baseline.responses[200].content['application/json'].schema.properties.result;
  delete oldResult.properties.parentMessageId;
  delete oldResult.if;
  delete oldResult.then;
  assert.equal(createHash('sha256').update(JSON.stringify(baseline)).digest('hex'),
    '3b8494331ab598d716c30d5bb39919b394fdfd61deb13f856154e43b591c5d95');

  const messageId='synthetic-incoming-row', parentMessageId='synthetic-outgoing-row';
  const choices=[
    {type:'buttons',id:'button-selected'}, {type:'template',id:'template-selected'}, {type:'list',id:'row-selected'},
    {type:'native_flow',name:'quick_reply',id:'quick-selected',version:3},
    {type:'native_flow',name:'single_select',id:'single-selected'},
  ];
  const nonChoices=[null,{type:'native_flow',name:'form_message',hasParsedResponse:true},
    {type:'native_flow',name:'galaxy_message',hasParsedResponse:false}];
  for (const response of [...choices,...nonChoices])
    assert.ok(validate({messageId,response},schema).valid);
  for (const response of choices)
    assert.ok(validate({messageId,response,parentMessageId},schema).valid);
  for (const badParent of [null,'','space here',' trailing','line\nbreak','a'.repeat(129),{id:'raw'}])
    assert.equal(validate({messageId,response:choices[0],parentMessageId:badParent},schema).valid,false);
  for (const response of nonChoices)
    assert.equal(validate({messageId,response,parentMessageId},schema).valid,false);
  for (const field of ['quotedId','quotedParticipant','participant','quotedMessage','choiceLabel','optionMembership','campaignId','delivery','raw'])
    assert.equal(validate({messageId,response:choices[0],parentMessageId,[field]:null},schema).valid,false);
  const validator=await import('../src/validate/baileys.schema.ts');
  const exported={...validator.default,...validator};
  const check=exported.checkedBaileysStoredInteractiveResult;
  const valid={messageId,response:choices[0],parentMessageId};
  assert.deepEqual(check(valid,messageId),valid);
  const neutralError=error=>error?.status===500&&error.message?.[0]==='Stored message evidence unavailable.';
  assert.throws(()=>check({...valid,parentMessageId:messageId},messageId),neutralError);
  for (const response of nonChoices)
    assert.throws(()=>check({...valid,response},messageId),neutralError);
  for (const response of nonChoices)
    assert.deepEqual(check({messageId,response},messageId),{messageId,response});
  const asyncapi=YAML.parse(fs.readFileSync('docs/asyncapi.yaml','utf8'));
  assert.equal(Object.keys(asyncapi.components.messages).length,49);
  assert.equal(JSON.stringify(asyncapi).includes('"parentMessageId"'),false);
  const runtime=JSON.parse(fs.readFileSync('docs/runtime-routes.json','utf8'));
  assert.equal(runtime.length,209);
  assert.equal(runtime.some(route=>route.path===path),false);
  const guide=fs.readFileSync('docs/baileys/messages.md','utf8');
  assert.ok(guide.includes(`POST ${path}`));
  assert.ok(guide.includes('"parentMessageId"'));
});
