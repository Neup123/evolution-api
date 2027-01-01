import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import YAML from 'yaml';
import { loadBaileysEvidenceSchemas } from '../scripts/baileys-evidence-docs.mjs';
import { readGeneratedMethodMetadata, readReviewedRequestPolicy, requestFingerprint } from '../scripts/baileys-request-compat.mjs';

const clean = value => Array.isArray(value) ? value.map(clean) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== '$id').map(([key, child]) => [key, clean(child)])) : value;

// Static contract + actual emitted validator only. No recipient, archive
// query, send, provider or delivery. Current owner/parent/ENGAGED and actual
// semantic admission are separate synthetic service/safety evidence.
test('Baileys 7.4 checked stored location request has explicit confirmation and no legacy surface expansion', async () => {
  const schemas = loadBaileysEvidenceSchemas();
  const nativeSource = fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.generated.ts','utf8');
  const metadata = readGeneratedMethodMetadata(nativeSource);
  assert.equal(Object.keys(metadata).length,135);
  assert.equal(requestFingerprint(metadata),readReviewedRequestPolicy(process.cwd()).requestSha256);
  assert.equal(Object.hasOwn(metadata,'requestLocation'),false);
  assert.ok(nativeSource.includes('RequestLocation & ViewOnce & AssociableMessage')); // Existing legacy generic branch.
  const runtime = JSON.parse(fs.readFileSync('docs/runtime-routes.json','utf8'));
  assert.equal(runtime.length,209);
  const find = name=>runtime.find(route=>route.method==='post'&&route.path===`/message/${name}/{instanceName}`);
  const legacy = find('sendLocation');
  assert.equal(createHash('sha256').update(JSON.stringify(legacy)).digest('hex'),'bc8e118f66280a61ba4f2b39e417e78e076d6bc43c6c3fb4c355c314cb4811b2');
  assert.equal(createHash('sha256').update(JSON.stringify(find('sendTypedPoll'))).digest('hex'),'c4662c4541bcbdd630906d05ceae549057732417f59966a83e4fa0b4c77470de');
  assert.equal(createHash('sha256').update(JSON.stringify(find('sendEvent'))).digest('hex'),'0607c27d9602ccd8c5bb8c4e690fd240f12e721183fc138fd4ed86f4ff3d82d5');
  const route=find('requestLocation');
  assert.ok(route);
  assert.equal(route.schemaName,'requestLocationMessageSchema');
  const schemaModule=await import('../src/validate/message.schema.ts');
  const schemaExports={...schemaModule.default,...schemaModule};
  assert.deepEqual(route.schema,clean(schemaExports.requestLocationMessageSchema));
  assert.deepEqual(route.schema,schemas.storedLocationRequest);
  assert.ok(fs.readFileSync('src/api/routes/sendMessage.router.ts','utf8').includes("this.routerPath('requestLocation')"));
  assert.deepEqual(route.operation.parameters.map(parameter=>[parameter.name,parameter.in]),[['instanceName','path']]);
  assert.deepEqual(Object.keys(route.operation.requestBody.content),['application/json']);
  assert.equal(route.operation.requestBody.required,true);
  assert.deepEqual(route.operation.requestBody.content['application/json'].schema,route.schema);
  const request=schemas.storedLocationRequest;
  const valid={messageId:'synthetic-archive-id',confirmRequest:true};
  assert.ok(validate(valid,request).valid);
  assert.ok(validate({...valid,messageId:'a'.repeat(128)},request).valid);
  for (const body of [null,[],{}, {messageId:valid.messageId},{confirmRequest:true},
    {...valid,confirmRequest:false},{...valid,confirmRequest:'true'},{...valid,messageId:'a'.repeat(129)},
    {...valid,messageId:' id'},{...valid,messageId:'bad\n'},{...valid,messageId:'12025550123@s.whatsapp.net'},
    {...valid,number:'12025550123@s.whatsapp.net'},{...valid,requestLocation:false},{...valid,requestLocation:true},
    ...['text','latitude','longitude','quoted','key','recipient','raw','delay','settingsTemplateId','campaignId','groupId','alias'].map(field=>({...valid,[field]:null}))])
    assert.equal(validate(body,request).valid,false);
  const response=route.operation.responses[201].content['application/json'].schema;
  assert.deepEqual(response,schemas.storedLocationRequestAcceptance);
  const accepted={nativeMessageId:'synthetic-native-id',submitted:true,deliveryVerified:false};
  assert.ok(validate(accepted,response).valid);
  for (const body of [null,{},[],{...accepted,deliveryVerified:true},{...accepted,submitted:false},
    {...accepted,nativeMessageId:'a'.repeat(101)},{...accepted,nativeMessageId:'with space'},
    {...accepted,nativeMessageId:'line\nbreak'},{...accepted,nativeMessageId:'\u0081'},
    ...['key','recipient','messageId','latitude','longitude','location','consent','receipt','raw'].map(field=>({...accepted,[field]:null}))])
    assert.equal(validate(body,response).valid,false);
  assert.equal(response.additionalProperties,false);
  assert.deepEqual(response.properties.submitted.enum,[true]);
  assert.deepEqual(response.properties.deliveryVerified.enum,[false]);
  for(const status of [400,401,404,409,422,429,500]) assert.ok(route.operation.responses[status]);
  const conflict=route.operation.responses[409].content['application/json'].schema;
  const reconciliation=conflict.properties.response.properties.message.items.oneOf.find(detail=>detail.properties.code.const==='stored_location_request_reconciliation_required');
  assert.ok(reconciliation);
  assert.equal(reconciliation.properties.message.const,'An earlier location request has an unresolved outcome. Reconcile it before another request.');
  assert.equal(reconciliation.properties.retryable.const,false);
  assert.equal(Object.hasOwn(reconciliation.properties,'retryAfterSeconds'),false);
  const openapi=YAML.parse(fs.readFileSync('docs/openapi.yaml','utf8'),{maxAliasCount:-1});
  assert.equal(Object.hasOwn(openapi.paths,'/message/requestLocation/{instanceName}'),false); // Runtime overlay only.
  const asyncapi=YAML.parse(fs.readFileSync('docs/asyncapi.yaml','utf8'));
  assert.equal(Object.keys(asyncapi.components.messages).length,49);
  assert.equal(Object.hasOwn(asyncapi.components.messages,'LOCATION_REQUEST'),false);
});
