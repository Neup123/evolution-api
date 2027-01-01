import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import vm from 'node:vm';

import YAML from 'yaml';
import { baileysWebhookEvidenceFields, loadBaileysEvidenceSchemas } from './baileys-evidence-docs.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const controllerSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'api', 'integrations', 'event', 'event.controller.ts'),
  'utf8',
);
const enumSource = fs.readFileSync(path.join(repoRoot, 'src', 'api', 'types', 'wa.types.ts'), 'utf8');
const spec = YAML.parse(fs.readFileSync(path.join(repoRoot, 'docs', 'asyncapi.yaml'), 'utf8'));
const html = fs.readFileSync(path.join(repoRoot, 'docs', 'webhooks', 'index.html'), 'utf8');

const configuredBlock = controllerSource.match(/public static readonly events = \[([\s\S]*?)\];/);
if (!configuredBlock) throw new Error('Could not find EventController.events.');

const configuredEvents = [...configuredBlock[1].matchAll(/'([A-Z0-9_]+)'/g)].map((match) => match[1]);
const wireEvents = new Map(
  [...enumSource.matchAll(/^\s+([A-Z0-9_]+) = '([^']+)'/gm)].map((match) => [match[1], match[2]]),
);
const documentedEvents = Object.keys(spec.components?.messages ?? {});

const difference = (left, right) => left.filter((value) => !right.includes(value));
const missing = difference(configuredEvents, documentedEvents);
const stale = difference(documentedEvents, configuredEvents);
if (missing.length || stale.length) {
  throw new Error(
    `Webhook documentation event mismatch. Missing: ${missing.join(', ') || 'none'}. Stale: ${stale.join(', ') || 'none'}.`,
  );
}

for (const eventName of configuredEvents) {
  const wireName = wireEvents.get(eventName);
  if (!wireName) throw new Error(`${eventName} has no Events enum wire value.`);
  const suffix = eventName.toLowerCase().replaceAll('_', '-');
  const channel = spec.channels?.[`/${suffix}`];
  const message = spec.components.messages[eventName];
  if (!channel?.publish) throw new Error(`${eventName} has no /${suffix} publish channel.`);
  if (message?.name !== wireName) throw new Error(`${eventName} documents ${message?.name}, expected ${wireName}.`);
  if (!message?.payload?.$ref) throw new Error(`${eventName} has no payload schema.`);
  if (!message?.examples?.length) throw new Error(`${eventName} has no payload example.`);
  if (!html.includes(wireName))
    throw new Error(`Generated HTML does not contain ${wireName}; regenerate docs/webhooks.`);
}

if (!html.includes('Evolution API Webhook Events') || html.length < 100_000) {
  throw new Error('Generated interactive webhook documentation is missing or incomplete.');
}

// Exercise the vendored viewer's property-path encoder: quotes and preceding
// backslashes must survive as a single JSON string, rather than altering the path.
const pathEncoder = html.match(/function Pe\(e\)\{return e\.includes\("\."\)\?`\[\$\{JSON\.stringify\(e\)\}\]`:e\}/);
if (!pathEncoder) throw new Error('Expected safe viewer property-path encoder not found.');
const encodePath = vm.runInNewContext(`(${pathEncoder[0]})`);
for (const key of ['normal.key', 'a.\\"quoted', 'a.\\\\backslash', 'a.\nline']) {
  const encoded = encodePath(key);
  if (JSON.parse(encoded.slice(1, -1)) !== key) throw new Error('Viewer property-path escaping is incorrect.');
}

// The standalone renderer embeds a parser-transformed JSON document. Merely
// finding event names in the HTML does not prove that it reflects this version.
const schemaPrefix = 'const schema = ';
const schemaStart = html.lastIndexOf(schemaPrefix);
const schemaEnd = html.indexOf(';\n    const config', schemaStart);
if (schemaStart < 0 || schemaEnd < 0) throw new Error('Standalone webhook schema missing; regenerate HTML.');
const rendered = JSON.parse(html.slice(schemaStart + schemaPrefix.length, schemaEnd));
if (rendered.info?.version !== spec.info?.version) {
  throw new Error('Standalone webhook documentation version is stale; regenerate docs/webhooks.');
}
const sourceName = spec.components?.schemas?.GroupJoinRequest?.properties?.authorPushName;
const renderedName = rendered.channels?.['/group-join-request']?.publish?.message?.payload?.properties?.data?.properties?.authorPushName;
if (sourceName?.type !== 'string' || renderedName?.type !== sourceName.type || renderedName.description !== sourceName.description) {
  throw new Error('Standalone join-request display-name documentation is stale.');
}

// The authoritative YAML contains the new optional observed fields on their
// actual event producers. Existing historical/legacy events do not acquire a
// false evidence guarantee. Standalone viewer refresh is a separate gate.
const typedEvidence = baileysWebhookEvidenceFields(loadBaileysEvidenceSchemas(repoRoot));
for (const [schemaName, fields] of Object.entries({ MessageUpsert: typedEvidence.Message, MessageUpdate: typedEvidence.MessageUpdate, ConnectionUpdate: typedEvidence.Connection })) {
  const actual = spec.components?.schemas?.[schemaName];
  for (const [field, expected] of Object.entries(fields)) {
    if (!isDeepStrictEqual(actual?.properties?.[field], expected) || actual?.required?.includes(field))
      throw new Error(schemaName + '.' + field + ': missing or incorrect optional Baileys evidence in authoritative YAML');
  }
}
for (const field of Object.keys(typedEvidence.Message))
  if (spec.components.schemas.Message.properties[field]) throw new Error('Legacy Message schema must not claim ' + field);
for (const field of Object.keys(typedEvidence.Connection))
  if (spec.components.schemas.Connection.properties[field]) throw new Error('Legacy Connection schema must not claim ' + field);
console.log(`Audited ${configuredEvents.length} webhook event contracts and new Baileys typed evidence in authoritative YAML successfully.`);
