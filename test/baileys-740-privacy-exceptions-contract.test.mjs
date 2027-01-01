import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import YAML from 'yaml';
import { baileysPrivacyExceptionOperations, loadBaileysEvidenceSchemas } from '../scripts/baileys-evidence-docs.mjs';
import { readGeneratedMethodMetadata, readReviewedRequestPolicy, requestFingerprint } from '../scripts/baileys-request-compat.mjs';

// Contract-only: no real account, identity list, provider, mutation or
// network. Current self owner and actual parsed version-backed rows are
// verified by separate guarded native/route synthetic fixtures.
test('Baileys 7.4 privacy exceptions expose only bounded observed own IDs without active audience or generic widening', () => {
  const schemas = loadBaileysEvidenceSchemas();
  const metadata = readGeneratedMethodMetadata(fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.generated.ts','utf8'));
  assert.equal(Object.keys(metadata).length,135);
  assert.equal(requestFingerprint(metadata),readReviewedRequestPolicy(process.cwd()).requestSha256);
  for (const existing of ['fetchStatus','fetchPrivacySettings','updateProfileStatus','updateStatusPrivacy','updateLastSeenPrivacy','updateProfilePicturePrivacy','updateGroupsAddPrivacy'])
    assert.ok(Object.hasOwn(metadata,existing),existing);
  for (const absent of ['fetchPrivacyExceptions','updatePrivacyExceptions','updateStatusAudience','resolveStatusAudience'])
    assert.equal(Object.hasOwn(metadata,absent),false);
  const manifest = JSON.parse(fs.readFileSync('docs/baileys/contract-version.json','utf8'));
  const openapi = YAML.parse(fs.readFileSync('docs/openapi.yaml','utf8'),{maxAliasCount:-1});
  const path = '/baileys/account/fetchPrivacyExceptions/{instanceName}';
  const definitions = baileysPrivacyExceptionOperations(schemas,{});
  assert.deepEqual(Object.keys(definitions),[path]);
  assert.equal(manifest.methods.includes('fetchPrivacyExceptions'),false);
  for (const absent of ['updatePrivacyExceptions','updateStatusAudience','resolveStatusAudience'])
    assert.equal(Object.hasOwn(openapi.paths,`/baileys/account/${absent}/{instanceName}`),false);
  const runtime = JSON.parse(fs.readFileSync('docs/runtime-routes.json','utf8'));
  assert.equal(runtime.some(route=>route.path===path),false);
  assert.ok(fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.router.ts','utf8').includes("'/account/fetchPrivacyExceptions/:instanceName'"));
  assert.ok(fs.readFileSync('docs/baileys/account.md','utf8').includes(`POST ${path}`));
  const operation = openapi.paths[path].post;
  const expected = definitions[path].post;
  assert.deepEqual(operation.requestBody,expected.requestBody);
  assert.deepEqual(operation.responses,expected.responses);
  assert.deepEqual(operation.parameters.map(parameter=>[parameter.name,parameter.in]),[['instanceName','path']]);
  assert.deepEqual(Object.keys(operation.requestBody.content),['application/json']);
  assert.equal(operation.requestBody.required,true);
  assert.deepEqual(operation.requestBody.content['application/json'].schema,schemas.privacyExceptionsRequest);
  assert.deepEqual(operation.responses[200].content['application/json'].schema,schemas.privacyExceptionsResponse);
  assert.equal(operation.responses[200].headers['X-Evolution-Data-Source'].schema.const,'live');
  assert.equal(Object.hasOwn(operation.responses[200].headers,'X-Evolution-Data-Age'),false);
  for (const status of [400,401,404,409,500]) assert.ok(operation.responses[status]);
  const request = schemas.privacyExceptionsRequest;
  const categories = ['last','profile','status','groupadd'];
  assert.deepEqual(request.properties.category.enum,categories);
  for (const category of categories) assert.ok(validate({category},request).valid);
  for (const body of [null,[],{},{category:'stories'},{category:'status '},{category:'STATUS'},{category:'status',jid:'not-admitted'},
    {category:'status',dhash:'not-admitted'},{category:'status',owner:'not-admitted'},{category:'status',live:true},{category:'status',raw:{}}])
    assert.equal(validate(body,request).valid,false);

  const response = schemas.privacyExceptionsResponse;
  const envelope = observedExceptionIds=>({method:'fetchPrivacyExceptions',result:{category:'status',observedExceptionIds}});
  const pn = '12025550123@s.whatsapp.net';
  const lid = '12025550123@lid';
  assert.ok(validate(envelope([]),response).valid);
  // Matching digits in distinct PN/LID namespaces are separate observations.
  assert.ok(validate(envelope([pn,lid,'1@lid']),response).valid);
  assert.ok(validate(envelope(['1'.repeat(80)+'@lid']),response).valid);
  const many=Array.from({length:100},(_,i)=>`${i+1}@lid`);
  assert.ok(validate(envelope(many),response).valid);
  for (const ids of [[pn,pn],['012025550123@s.whatsapp.net'],['0@lid'],['012@lid'],['1@s.whatsapp.net'],['12025550123:1@s.whatsapp.net'],
    ['12025550123:1@lid'],['12025550123@hosted.lid'],['12025550123@c.us'],['12025550123@g.us'],['12025550123'],['12025550123@lid\n'],
    ['1'.repeat(81)+'@lid'],['1'.repeat(16)+'@s.whatsapp.net'],[{id:pn}],[...many,pn]])
    assert.equal(validate(envelope(ids),response).valid,false);
  for (const field of ['dhash','version','addressingMode','users','aliases','username','phoneNumber','lid','active','complete','total','count','audience','statusJidList','raw'])
    assert.equal(validate({method:'fetchPrivacyExceptions',result:{category:'status',observedExceptionIds:[pn],[field]:null}},response).valid,false);
  // Exact selected category binding, current owner and internal revision
  // evidence are runtime checks, not a JSON-schema completeness assertion.
  const asyncapi = YAML.parse(fs.readFileSync('docs/asyncapi.yaml','utf8'));
  assert.equal(Object.keys(asyncapi.components.messages).length,49);
});
