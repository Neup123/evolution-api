import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import YAML from 'yaml';
import { baileysCommunitySubgroupCountsOperations, loadBaileysEvidenceSchemas } from '../scripts/baileys-evidence-docs.mjs';
import { readGeneratedMethodMetadata, readReviewedRequestPolicy, requestFingerprint } from '../scripts/baileys-request-compat.mjs';

// Contract-only: no actual provider/permissions, group membership, network,
// directory or roster. Current exact authority and native projection have
// separate focused synthetic source fixtures.
test('Baileys 7.4 community subgroup counts add one bounded admin read without directory or generic widening', () => {
  const schemas = loadBaileysEvidenceSchemas();
  const metadata = readGeneratedMethodMetadata(fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.generated.ts','utf8'));
  assert.equal(Object.keys(metadata).length,135);
  assert.equal(requestFingerprint(metadata),readReviewedRequestPolicy(process.cwd()).requestSha256);
  for (const existing of ['communityMetadata','communityFetchLinkedGroups','communityFetchAllParticipating','communityRequestParticipantsList','communityInviteCode','communityGetInviteInfo','groupRequestParticipantsList','groupInviteCode','groupGetInviteInfo','groupJoinApprovalMode'])
    assert.ok(Object.hasOwn(metadata,existing),existing);
  const manifest = JSON.parse(fs.readFileSync('docs/baileys/contract-version.json','utf8'));
  const openapi = YAML.parse(fs.readFileSync('docs/openapi.yaml','utf8'),{maxAliasCount:-1});
  const path = '/baileys/communities/communitySubgroupCounts/{instanceName}';
  const definitions = baileysCommunitySubgroupCountsOperations(schemas,{});
  assert.deepEqual(Object.keys(definitions),[path]);
  assert.equal(Object.hasOwn(metadata,'communitySubgroupCounts'),false);
  assert.equal(manifest.methods.includes('communitySubgroupCounts'),false);
  assert.equal(Object.hasOwn(openapi.paths,'/baileys/communities/communitySubgroups/{instanceName}'),false);
  const runtime = JSON.parse(fs.readFileSync('docs/runtime-routes.json','utf8'));
  assert.equal(runtime.some(route=>route.path===path),false);
  assert.ok(fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.router.ts','utf8').includes("'/communities/communitySubgroupCounts/:instanceName'"));
  assert.ok(fs.readFileSync('docs/baileys/communities.md','utf8').includes(`POST ${path}`));
  const operation = openapi.paths[path].post;
  const expected = definitions[path].post;
  assert.deepEqual(operation.requestBody,expected.requestBody);
  assert.deepEqual(operation.responses,expected.responses);
  assert.deepEqual(operation.parameters.map(parameter=>[parameter.name,parameter.in]),[['instanceName','path']]);
  assert.deepEqual(Object.keys(operation.requestBody.content),['application/json']);
  assert.equal(operation.requestBody.required,true);
  assert.deepEqual(operation.requestBody.content['application/json'].schema,schemas.communitySubgroupCountsRequest);
  assert.deepEqual(operation.responses[200].content['application/json'].schema,schemas.communitySubgroupCountsResponse);
  assert.equal(operation.responses[200].headers['X-Evolution-Data-Source'].schema.const,'live');
  assert.equal(Object.hasOwn(operation.responses[200].headers,'X-Evolution-Data-Age'),false);
  for (const status of [400,401,404,409,500]) assert.ok(operation.responses[status]);
  const request = schemas.communitySubgroupCountsRequest;
  const parentJid = '120363000000000001@g.us';
  assert.ok(validate({parentJid},request).valid);
  for (const body of [null,[],{},{parentJid:'12025550123@s.whatsapp.net'},{parentJid:'120363000000000001'},{parentJid:'120363000000000001@g.us\n'},
    {parentJid:'1'.repeat(96)+'@g.us'},{parentJid,hint:'not-admitted'},{parentJid,subgroupJid:'not-admitted'},{parentJid,inviteCode:'not-admitted'},
    {parentJid,live:true},{parentJid,raw:{}}]) assert.equal(validate(body,request).valid,false);

  const response = schemas.communitySubgroupCountsResponse;
  const envelope = counts=>({method:'communitySubgroupCounts',result:{parentJid,counts}});
  const row = {id:'120363000000000002@g.us',participantCount:0};
  assert.ok(validate(envelope([]),response).valid);
  assert.ok(validate(envelope([row]),response).valid);
  assert.ok(validate(envelope([{...row,participantCount:Number.MAX_SAFE_INTEGER}]),response).valid);
  const many = Array.from({length:100},(_,i)=>({id:`12036300000000${String(i+10).padStart(4,'0')}@g.us`,participantCount:i}));
  assert.ok(validate(envelope(many),response).valid);
  for (const rows of [[row,row],[{...row,participantCount:-1}],[{...row,participantCount:1.5}],[{...row,participantCount:'0'}],
    [{...row,participantCount:Number.MAX_SAFE_INTEGER+1}],[{id:row.id}],[{id:'12025550123@s.whatsapp.net',participantCount:0}],
    [{...row,subject:'not-admitted'}],[{...row,participants:[]}],[{...row,owner:'not-admitted'}],[...many,row]])
    assert.equal(validate(envelope(rows),response).valid,false);
  for (const field of ['total','complete','hiddenCount','directory','inviteCode','participants','raw','membership'])
    assert.equal(validate({method:'communitySubgroupCounts',result:{parentJid,counts:[row],[field]:null}},response).valid,false);
  // Cross-row exact unique subgroup IDs (including differing counts for the
  // same ID), not-equal-to-parent, and current parent authority are runtime
  // invariants rather than JSON schema guesses. Empty is only returned rows.
  const asyncapi = YAML.parse(fs.readFileSync('docs/asyncapi.yaml','utf8'));
  assert.equal(Object.keys(asyncapi.components.messages).length,49);
});
