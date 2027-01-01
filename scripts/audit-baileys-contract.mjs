import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

import YAML from 'yaml';

import { assertReviewedResponseShapes, readGeneratedMethodMetadata, readReviewedRequestPolicy, requestFingerprint } from './baileys-request-compat.mjs';
import { baileysEvidenceOperations, baileysGroupBatchOperations, baileysStoredPollVoteOperations, baileysAccountSelfDiagnosticOperations, baileysCommunitySubgroupCountsOperations, baileysPrivacyExceptionOperations, baileysObservedStatusMutesOperations, loadBaileysEvidenceSchemas } from './baileys-evidence-docs.mjs';

const generated = fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.generated.ts', 'utf8');
const metadata = readGeneratedMethodMetadata(generated);
const methods = Object.keys(metadata);
const openapi = YAML.parse(fs.readFileSync('docs/openapi.yaml', 'utf8'), { maxAliasCount: -1 });
const failures = [];

for (const method of methods) {
  const route = Object.entries(openapi.paths).find(([path]) => path.includes(`/${method}/{instanceName}`));
  if (!route) {
    failures.push(`${method}: OpenAPI route missing`);
    continue;
  }
  const operation = route[1].post;
  if (!operation.description || /^Run (the )?/i.test(operation.description))
    failures.push(`${method}: weak description`);
  const resultSchema = operation.responses?.[200]?.content?.['application/json']?.schema?.properties?.result;
  if (!resultSchema || Object.keys(resultSchema).length === 0) failures.push(`${method}: response schema missing`);
  const group = route[0].split('/')[2];
  const guide = fs.readFileSync(`docs/baileys/${group}.md`, 'utf8');
  if (!guide.includes(`(\`${method}\`)`)) failures.push(`${method}: generated guide section missing`);
}

const privacy = openapi.paths['/baileys/messages/fetchPrivacySettings/{instanceName}'].post;
const force = privacy.parameters.find((parameter) => parameter.name === 'force');
if (!force || force.required) failures.push('fetchPrivacySettings.force must be optional');
const groups = openapi.paths['/baileys/groups/groupFetchAllParticipating/{instanceName}'].post;
if (!groups.parameters.some((parameter) => parameter.name === 'includeParticipants' && !parameter.required)) {
  failures.push('groupFetchAllParticipating.includeParticipants must be optional');
}

// Dedicated group-history operations are deliberately not generic socket methods.
const dedicatedGroupHistory = {
  shareSelectedHistory: ['groupJid', 'recipient', 'messageIds', 'confirm'],
  importSelectedHistory: ['groupJid', 'messageId', 'confirm'],
  setHistoryPolicy: ['groupJid', 'kind', 'confirm'],
};
const router = fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.router.ts', 'utf8');
for (const [route, required] of Object.entries(dedicatedGroupHistory)) {
  const operation = openapi.paths['/baileys/groups/' + route + '/{instanceName}']?.post;
  const schema = operation?.requestBody?.content?.['application/json']?.schema;
  if (!router.includes("'/groups/" + route + "/:instanceName'"))
    failures.push(route + ': dedicated runtime route missing');
  if (!operation || !schema || !required.every((field) => schema.required?.includes(field)))
    failures.push(route + ': dedicated request fields missing');
  if (schema?.properties?.confirm?.enum?.length !== 1 || schema.properties.confirm.enum[0] !== true)
    failures.push(route + ': explicit true confirmation is required');
  if (!operation?.description?.includes('disabled by default'))
    failures.push(route + ': experimental default-off behavior missing');
  if (methods.includes(route)) failures.push(route + ': dedicated route must not be a generic socket method');
}
// Dedicated stored-message routes share the exact runtime JSON contract. They
// must not silently widen the reviewed generic native method registry.
for (const [route, definition] of Object.entries(baileysEvidenceOperations(loadBaileysEvidenceSchemas(), {}))) {
  const name = route.split('/')[3];
  const operation = openapi.paths[route]?.post;
  if (!router.includes("'/messages/" + name + "/:instanceName'") || methods.includes(name))
    failures.push(name + ': dedicated instance route missing or incorrectly generic');
  if (!isDeepStrictEqual(operation?.requestBody, definition.post.requestBody) ||
      !isDeepStrictEqual(operation?.responses, definition.post.responses))
    failures.push(name + ': dedicated evidence request/response differs from the shared contract');
}
// Dedicated batch group reads retain their exact closed runtime schema and
// explicit provider source, without widening the generic group registry.
for (const [route, definition] of Object.entries(baileysGroupBatchOperations(loadBaileysEvidenceSchemas(), {}))) {
  const [, , group, name] = route.split('/');
  const operation = openapi.paths[route]?.post;
  if (!router.includes("'/" + group + "/" + name + "/:instanceName'") || methods.includes(name))
    failures.push(name + ': dedicated instance route missing or incorrectly generic');
  if (!isDeepStrictEqual(operation?.requestBody, definition.post.requestBody) ||
      !isDeepStrictEqual(operation?.responses, definition.post.responses))
    failures.push(name + ': dedicated group batch request/response differs from the shared contract');
  const guide = fs.readFileSync(`docs/baileys/${group}.md`, 'utf8');
  if (!guide.includes(`POST ${route}`)) failures.push(name + ': generated guide section missing');
}
// Dedicated stored poll voting must retain the exact closed wire DTO and
// explicit safe result; do not make a new generic key/secret invocation.
for (const [route, definition] of Object.entries(baileysStoredPollVoteOperations(loadBaileysEvidenceSchemas(), {}))) {
  const [, , group, name] = route.split('/');
  const operation = openapi.paths[route]?.post;
  if (!router.includes("'/" + group + "/" + name + "/:instanceName'") || methods.includes(name))
    failures.push(name + ': dedicated instance route missing or incorrectly generic');
  if (!isDeepStrictEqual(operation?.requestBody, definition.post.requestBody) ||
      !isDeepStrictEqual(operation?.responses, definition.post.responses))
    failures.push(name + ': dedicated stored vote request/response differs from the shared contract');
  const guide = fs.readFileSync(`docs/baileys/${group}.md`, 'utf8');
  if (!guide.includes(`POST ${route}`)) failures.push(name + ': generated guide section missing');
}
// Dedicated self diagnostic reads are one current provider query each, not
// caller-selected native account arguments or a generic registry expansion.
for (const [route, definition] of Object.entries(baileysAccountSelfDiagnosticOperations(loadBaileysEvidenceSchemas(), {}))) {
  const [, , group, name] = route.split('/');
  const operation = openapi.paths[route]?.post;
  if (!router.includes("'/" + group + "/" + name + "/:instanceName'") || methods.includes(name))
    failures.push(name + ': dedicated instance route missing or incorrectly generic');
  if (!isDeepStrictEqual(operation?.requestBody, definition.post.requestBody) ||
      !isDeepStrictEqual(operation?.responses, definition.post.responses))
    failures.push(name + ': dedicated account self diagnostic request/response differs from the shared contract');
  const guide = fs.readFileSync(`docs/baileys/${group}.md`, 'utf8');
  if (!guide.includes(`POST ${route}`)) failures.push(name + ': generated guide section missing');
}
// The bounded community counts read is a dedicated current-admin operation,
// never a directory, roster, invite hint or generic registry expansion.
for (const [route, definition] of Object.entries(baileysCommunitySubgroupCountsOperations(loadBaileysEvidenceSchemas(), {}))) {
  const [, , group, name] = route.split('/');
  const operation = openapi.paths[route]?.post;
  if (!router.includes("'/" + group + "/" + name + "/:instanceName'") || methods.includes(name))
    failures.push(name + ': dedicated instance route missing or incorrectly generic');
  if (!isDeepStrictEqual(operation?.requestBody, definition.post.requestBody) ||
      !isDeepStrictEqual(operation?.responses, definition.post.responses))
    failures.push(name + ': dedicated community count request/response differs from the shared contract');
  const guide = fs.readFileSync(`docs/baileys/${group}.md`, 'utf8');
  if (!guide.includes(`POST ${route}`)) failures.push(name + ': generated guide section missing');
}
// The dedicated privacy-exception observation is not an authoritative active
// audience, raw version/alias read or general account-setting invocation.
for (const [route, definition] of Object.entries(baileysPrivacyExceptionOperations(loadBaileysEvidenceSchemas(), {}))) {
  const [, , group, name] = route.split('/');
  const operation = openapi.paths[route]?.post;
  if (!router.includes("'/" + group + "/" + name + "/:instanceName'") || methods.includes(name))
    failures.push(name + ': dedicated instance route missing or incorrectly generic');
  if (!isDeepStrictEqual(operation?.requestBody, definition.post.requestBody) ||
      !isDeepStrictEqual(operation?.responses, definition.post.responses))
    failures.push(name + ': dedicated privacy-exception request/response differs from the shared contract');
  const guide = fs.readFileSync(`docs/baileys/${group}.md`, 'utf8');
  if (!guide.includes(`POST ${route}`)) failures.push(name + ': generated guide section missing');
}
// The dedicated local status-mute observations are not a provider getter,
// mutable remote setting, generic registry addition or new webhook event.
for (const [route, definition] of Object.entries(baileysObservedStatusMutesOperations(loadBaileysEvidenceSchemas(), {}))) {
  const [, , group, name] = route.split('/');
  const operation = openapi.paths[route]?.post;
  if (!router.includes("'/" + group + "/" + name + "/:instanceName'") || methods.includes(name))
    failures.push(name + ': dedicated instance route missing or incorrectly generic');
  if (!isDeepStrictEqual(operation?.requestBody, definition.post.requestBody) ||
      !isDeepStrictEqual(operation?.responses, definition.post.responses))
    failures.push(name + ': dedicated local status-mute request/response differs from the shared contract');
  const guide = fs.readFileSync(`docs/baileys/${group}.md`, 'utf8');
  if (!guide.includes(`POST ${route}`)) failures.push(name + ': generated guide section missing');
}
const manifest = JSON.parse(fs.readFileSync('docs/baileys/contract-version.json', 'utf8'));
const evolution = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const installed = JSON.parse(fs.readFileSync('node_modules/baileys/package.json', 'utf8'));
if (evolution.dependencies.baileys !== installed.version || manifest.baileys !== installed.version ||
    manifest.evolution !== evolution.version || openapi.info?.version !== evolution.version + '-baileys-' + installed.version)
  failures.push('Baileys installed package, contract version and generated OpenAPI disagree');
const registry = fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.methods.ts', 'utf8');
const registryGroups = registry.match(/export const BAILEYS_METHOD_GROUPS = \{([\s\S]*?)\n\} as const;/)?.[1];
const unsupported = registry.match(/export const BAILEYS_UNSUPPORTED_API_METHODS = \[([\s\S]*?)\] as const;/)?.[1];
if (!registryGroups || !unsupported) throw new Error('Public Baileys registry unavailable');
const sorted = values => [...values].sort();
const expected = [...registryGroups.matchAll(/'([^']+)'/g)].map(match => match[1]);
const excluded = [...unsupported.matchAll(/'([^']+)'/g)].map(match => match[1]);
if (new Set(expected).size !== expected.length || JSON.stringify(sorted(methods)) !== JSON.stringify(sorted(expected)) ||
    JSON.stringify(manifest.methods) !== JSON.stringify(sorted(expected)) ||
    JSON.stringify(manifest.unsupportedMethods) !== JSON.stringify(sorted(excluded)) ||
    expected.some(method => excluded.includes(method)))
  failures.push('Generated public Baileys methods/unsupported list differ from the explicit registry');
if (installed.version === '7.4.0') {
  const review = readReviewedRequestPolicy(process.cwd());
  if (requestFingerprint(metadata) !== review.requestSha256)
    failures.push('Reviewed Baileys 7.4 public request schema drift');
  try { assertReviewedResponseShapes(metadata, review); }
  catch (error) { failures.push(error.message); }
}

for (const method of ['sendGroupHistory', 'importGroupHistoryBundle', 'groupHistoryToggle', 'groupMemberShareHistoryMode']) {
  if (manifest.methods.includes(method) || !manifest.unsupportedMethods.includes(method))
    failures.push(method + ': direct native history method must stay outside the generic contract');
}

if (failures.length) throw new Error(`Baileys contract audit failed:\n${failures.join('\n')}`);
console.log(`Audited ${methods.length} Baileys request/response documentation sections successfully.`);
