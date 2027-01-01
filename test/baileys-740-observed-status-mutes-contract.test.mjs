import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import YAML from 'yaml';
import { baileysObservedStatusMutesOperations, loadBaileysEvidenceSchemas } from '../scripts/baileys-evidence-docs.mjs';
import { readGeneratedMethodMetadata, readReviewedRequestPolicy, requestFingerprint } from '../scripts/baileys-request-compat.mjs';

// Static contract only. The physical-event provenance, current socket/owner
// fence, ID deduplication and bounded arrival order are runtime helper checks.
test('Baileys 7.4 local status-mute arrivals preserve explicit booleans without provider or webhook widening', () => {
  const schemas = loadBaileysEvidenceSchemas();
  const metadata = readGeneratedMethodMetadata(fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.generated.ts','utf8'));
  assert.equal(Object.keys(metadata).length,135);
  assert.equal(requestFingerprint(metadata),readReviewedRequestPolicy(process.cwd()).requestSha256);
  const manifest = JSON.parse(fs.readFileSync('docs/baileys/contract-version.json','utf8'));
  for (const name of ['getObservedStatusMutes','updateStatusMute','fetchStatusMutes']) {
    assert.equal(Object.hasOwn(metadata,name),false);
    assert.equal(manifest.methods.includes(name),false);
  }
  const route = '/baileys/account/getObservedStatusMutes/{instanceName}';
  const definitions = baileysObservedStatusMutesOperations(schemas,{});
  assert.deepEqual(Object.keys(definitions),[route]);
  const openapi = YAML.parse(fs.readFileSync('docs/openapi.yaml','utf8'),{maxAliasCount:-1});
  assert.equal(Object.hasOwn(openapi.paths,'/baileys/account/updateStatusMute/{instanceName}'),false);
  assert.equal(Object.hasOwn(openapi.paths,'/baileys/account/fetchStatusMutes/{instanceName}'),false);
  assert.ok(fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.router.ts','utf8').includes("'/account/getObservedStatusMutes/:instanceName'"));
  assert.ok(fs.readFileSync('docs/baileys/account.md','utf8').includes(`POST ${route}`));
  assert.equal(JSON.parse(fs.readFileSync('docs/runtime-routes.json','utf8')).some(operation=>operation.path===route),false);
  const actual = openapi.paths[route].post;
  const expected = definitions[route].post;
  assert.deepEqual(actual.requestBody,expected.requestBody);
  assert.deepEqual(actual.responses,expected.responses);
  assert.deepEqual(actual.parameters.map(parameter=>[parameter.name,parameter.in]),[['instanceName','path']]);
  assert.deepEqual(Object.keys(actual.requestBody.content),['application/json']);
  assert.equal(actual.requestBody.required,true);
  assert.deepEqual(actual.requestBody.content['application/json'].schema,schemas.observedStatusMutesRequest);
  assert.deepEqual(actual.responses[200].content['application/json'].schema,schemas.observedStatusMutesResponse);
  assert.equal(actual.responses[200].headers['X-Evolution-Data-Source'].schema.const,'local');
  assert.equal(Object.hasOwn(actual.responses[200].headers,'X-Evolution-Data-Age'),false);
  for (const status of [400,401,404,409,500]) assert.ok(actual.responses[status]);
  const request = schemas.observedStatusMutesRequest;
  assert.ok(validate({},request).valid);
  for (const invalid of [null,[],{id:'12025550123@s.whatsapp.net'},{jid:'1@lid'},{muted:false},{target:'all'},{live:true},{owner:'other'},{includeAliases:true},{raw:{}}])
    assert.equal(validate(invalid,request).valid,false);
  const response = schemas.observedStatusMutesResponse;
  const envelope = observations=>({method:'getObservedStatusMutes',result:{observations}});
  const pn='12025550123@s.whatsapp.net',lid='12025550123@lid',group='987654321-123@g.us';
  const row=(id,muted)=>({id,muted});
  assert.ok(validate(envelope([]),response).valid);
  assert.ok(validate(envelope([row(pn,true),row(lid,false),row(group,true)]),response).valid);
  assert.ok(validate(envelope([row('1'.repeat(80)+'@lid',false)]),response).valid);
  const many=Array.from({length:100},(_,i)=>row(`${i+1}@lid`,i%2===0));
  assert.ok(validate(envelope(many),response).valid);
  for (const rows of [[row(pn,true),row(pn,true)],[row('012025550123@s.whatsapp.net',true)],[row('1@s.whatsapp.net',false)],
    [row('0@lid',true)],[row('012@lid',false)],[row('1'.repeat(81)+'@lid',false)],[row('1'.repeat(16)+'@s.whatsapp.net',true)],
    [row('12025550123:1@s.whatsapp.net',true)],[row('12025550123:1@lid',false)],[row('12025550123@hosted.lid',false)],
    [row('12025550123@c.us',true)],[row('12025550123@lid\n',true)],[row('status@broadcast',false)],[row('name@g.us',true)],
    [row(pn,0)],[row(pn,'false')],[row(pn,null)],[{id:pn}],[{muted:true}],[...many,row(pn,true)]])
    assert.equal(validate(envelope(rows),response).valid,false);
  for (const field of ['idAlt','alias','observedAt','timestamp','source','remoteState','raw'])
    assert.equal(validate(envelope([{...row(pn,false),[field]:null}]),response).valid,false);
  for (const field of ['total','count','complete','authoritative','remoteState','defaultMuted','audience','raw'])
    assert.equal(validate({method:'getObservedStatusMutes',result:{observations:[],[field]:null}},response).valid,false);
  // Opposite boolean rows with the same ID are rejected by the exact runtime
  // ID uniqueness check, not by JSON Schema uniqueItems (whole objects).
  const asyncapi = YAML.parse(fs.readFileSync('docs/asyncapi.yaml','utf8'));
  assert.equal(Object.keys(asyncapi.components.messages).length,49);
  assert.equal(Object.hasOwn(asyncapi.components.messages,'STATUS_MUTE_UPDATE'),false);
  assert.equal(Object.hasOwn(asyncapi.channels,'status-mute.update'),false);
});
