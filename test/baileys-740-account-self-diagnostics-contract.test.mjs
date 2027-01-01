import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import YAML from 'yaml';
import { baileysAccountSelfDiagnosticOperations, loadBaileysEvidenceSchemas } from '../scripts/baileys-evidence-docs.mjs';
import { readGeneratedMethodMetadata, readReviewedRequestPolicy, requestFingerprint } from '../scripts/baileys-request-compat.mjs';

// Contract-only: no actual provider, credentials, connection, network or
// state mutation. Native current-owner projection has its own focused fixture.
test('Baileys 7.4 account self diagnostics expose only closed observed timer and thread facts', () => {
  const schemas = loadBaileysEvidenceSchemas();
  const metadata = readGeneratedMethodMetadata(fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.generated.ts','utf8'));
  assert.equal(Object.keys(metadata).length,135);
  assert.equal(requestFingerprint(metadata),readReviewedRequestPolicy(process.cwd()).requestSha256);
  assert.ok(metadata.fetchNewChatMessageCap && metadata.fetchDisappearingDuration);
  const manifest = JSON.parse(fs.readFileSync('docs/baileys/contract-version.json','utf8'));
  const openapi = YAML.parse(fs.readFileSync('docs/openapi.yaml','utf8'),{maxAliasCount:-1});
  const runtime = JSON.parse(fs.readFileSync('docs/runtime-routes.json','utf8'));
  const definitions = baileysAccountSelfDiagnosticOperations(schemas,{});
  const names = ['fetchDefaultDisappearingMode','fetchNewChatThreadCap'];
  assert.equal(Object.keys(definitions).length,2);
  const router = fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.router.ts','utf8');
  const guide = fs.readFileSync('docs/baileys/account.md','utf8');
  for (const [i,name] of names.entries()) {
    const path = `/baileys/account/${name}/{instanceName}`;
    assert.equal(Object.hasOwn(metadata,name),false);
    assert.equal(manifest.methods.includes(name),false);
    assert.equal(runtime.some(route=>route.path===path),false);
    assert.ok(router.includes(`'/account/${name}/:instanceName'`));
    assert.ok(guide.includes(`POST ${path}`));
    const operation = openapi.paths[path].post;
    const expected = definitions[path].post;
    assert.deepEqual(operation.requestBody,expected.requestBody);
    assert.deepEqual(operation.responses,expected.responses);
    assert.deepEqual(operation.parameters.map(parameter=>[parameter.name,parameter.in]),[['instanceName','path']]);
    assert.deepEqual(Object.keys(operation.requestBody.content),['application/json']);
    assert.equal(operation.requestBody.required,true);
    assert.deepEqual(operation.requestBody.content['application/json'].schema,schemas.accountSelfDiagnosticRequest);
    assert.deepEqual(operation.responses[200].content['application/json'].schema,schemas[i===0?'defaultDisappearingModeResponse':'newChatThreadCapResponse']);
    assert.equal(operation.responses[200].headers['X-Evolution-Data-Source'].schema.const,'live');
    assert.equal(Object.hasOwn(operation.responses[200].headers,'X-Evolution-Data-Age'),false);
    for (const status of [400,401,404,409,500]) assert.ok(operation.responses[status]);
  }
  const request = schemas.accountSelfDiagnosticRequest;
  assert.ok(validate({},request).valid);
  for (const invalid of [null,[],{jid:'not-admitted'},{owner:'not-admitted'},{live:true},{raw:{}},{args:[]}])
    assert.equal(validate(invalid,request).valid,false);

  const timer = schemas.defaultDisappearingModeResponse;
  const timerEnvelope = result=>({method:names[0],result});
  assert.ok(validate(timerEnvelope({duration:0,timestamp:0}),timer).valid);
  assert.ok(validate(timerEnvelope({duration:604800,timestamp:1798790400}),timer).valid);
  for (const result of [{},{duration:0},{duration:-1,timestamp:0},{duration:1.5,timestamp:0},{duration:'0',timestamp:0},
    {duration:0,timestamp:Number.MAX_SAFE_INTEGER+1},{duration:0,timestamp:0,jid:'not-admitted'},{duration:0,timestamp:0,credentials:{}}])
    assert.equal(validate(timerEnvelope(result),timer).valid,false);

  const thread = schemas.newChatThreadCapResponse;
  const threadEnvelope = result=>({method:names[1],result});
  const observed = {total_quota:-1,used_quota:0,cycle_start_timestamp:'000000000001',cycle_end_timestamp:'99999999999999999999',server_sent_timestamp:'1798790400',capping_status:'NONE',ote_status:'NOT_ELIGIBLE',mv_status:'NOT_ACTIVE'};
  assert.ok(validate(threadEnvelope(observed),thread).valid);
  assert.ok(validate(threadEnvelope({used_quota:-1}),thread).valid);
  assert.ok(validate(threadEnvelope({capping_status:'CAPPED'}),thread).valid);
  for (const result of [{},{total_quota:null},{total_quota:'42'},{used_quota:1.5},{used_quota:Number.MAX_SAFE_INTEGER+1},
    {cycle_end_timestamp:1798790400},{server_sent_timestamp:'1e2'},{cycle_start_timestamp:'1\n'},{cycle_end_timestamp:'1'.repeat(21)},
    {capping_status:'UNKNOWN'},{ote_status:'unknown'},{mv_status:'UNKNOWN'},{...observed,remaining:41},
    {...observed,unlimited:true},{...observed,eligible:true},{...observed,subscription_status:{name:'not-admitted'}},{...observed,raw:{}}])
    assert.equal(validate(threadEnvelope(result),thread).valid,false);
  // The documented HTTP JSON shape is not the native parser, live owner proof,
  // actual server authorization, hard policy or credential-sync persistence.
  const asyncapi = YAML.parse(fs.readFileSync('docs/asyncapi.yaml','utf8'));
  assert.equal(Object.keys(asyncapi.components.messages).length,49);
});
