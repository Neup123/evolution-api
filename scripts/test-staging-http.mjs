import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, existsSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

assert(process.argv.includes('--disposable'), 'Disposable local image and databases only');
assert(!existsSync('.env'), 'Remove example .env in test-only image overlay; never use deployment configuration');
assert(/^[a-f0-9]{40}$/.test(process.env.SOURCE_REVISION || ''), 'Exact source revision required');
// This process and its server child are the disposable, account-free fixture only.
process.env.CAMPAIGN_DISPATCH_ENABLED = 'false';
const source = process.env.SOURCE_REVISION;
const managerRevision = readFileSync('manager/source-revision.pin', 'utf8').trim();
assert(/^[a-f0-9]{40}$/.test(managerRevision), 'Exact Manager revision required');
assert.equal(readFileSync('manager/dist/source-revision.txt', 'utf8').trim(), managerRevision);
const apiKey = randomBytes(24).toString('hex');
const metricsPassword = randomBytes(24).toString('hex');
const fixtureSecrets = [apiKey, metricsPassword, Buffer.from('fixture:' + metricsPassword).toString('base64')];
function fixtureKey() {
  const key = randomBytes(24).toString('hex');
  fixtureSecrets.push(key);
  return key;
}
const authHeader = { apikey: apiKey };
const metricsHeader = { authorization: 'Basic ' + Buffer.from('fixture:' + metricsPassword).toString('base64') };
const base = 'http://127.0.0.1:18080';
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => ['PATH','HOME','LANG','LC_ALL','TZ','TMPDIR'].includes(k))),
  NODE_ENV: 'PROD', DOCKER_ENV: 'true', SOURCE_REVISION: source,
  SERVER_TYPE: 'http', SERVER_PORT: '18080', SERVER_URL: base, SERVER_NAME: 'evolution-fixture',
  DATABASE_PROVIDER: 'postgresql', DATABASE_CONNECTION_URI: 'postgresql://postgres@127.0.0.1:5432/evolution_test?schema=public',
  DATABASE_SAVE_DATA_INSTANCE: 'true', DATABASE_CONNECTION_CLIENT_NAME: 'staging-fixture',
  CAMPAIGN_DISPATCH_ENABLED: 'false', // Disposable fixture only; never start the campaign dispatcher.
  CACHE_REDIS_ENABLED: 'true', CACHE_REDIS_URI: 'redis://127.0.0.1:56379',
  CACHE_REDIS_PREFIX_KEY: 'synthetic-staging', CACHE_REDIS_SAVE_INSTANCES: 'false',
  CACHE_LOCAL_ENABLED: 'false', AUTHENTICATION_API_KEY: apiKey, AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES: 'false',
  TELEMETRY_ENABLED: 'false', SENTRY_DSN: '', ARCHIVE_ENABLED: 'false',
  PROMETHEUS_METRICS: 'true', METRICS_AUTH_REQUIRED: 'true', METRICS_USER: 'fixture', METRICS_PASSWORD: metricsPassword,
  CONFIG_SESSION_PHONE_CLIENT: 'Evolution API', CONFIG_SESSION_PHONE_NAME: 'Chrome',
  EVOLUTION_WA_VERSION_MONOTONIC: 'true', EVOLUTION_WA_VERSION_OFFLINE: 'true',
  LOG_LEVEL: 'ERROR,WARN,INFO,LOG', LOG_COLOR: 'false', LOG_BAILEYS: 'error',
};
// Synthetic cache in the documented default instance path; never overwrite existing state.
const versionCache = 'instances/wa-web-version.json';
assert(!existsSync(versionCache), 'Disposable image must not contain a WA version cache');
const fixtureVersion = [2, 3000, 1046341799];
mkdirSync('instances', { recursive: true });
writeFileSync(versionCache, JSON.stringify({ version: fixtureVersion, fetchedAt: Date.now() }), { flag: 'wx', mode: 0o600 });
const results = [];
let child, childExited, logs = '';
function record(name) { results.push(name); console.log('STAGING_CHECK ' + name); }
function redact(value) { return fixtureSecrets.reduce((text, key) => text.replaceAll(key, '[FIXTURE_KEY]'), value).replace(/(?:postgresql|mysql|redis):\/\/[^\s]+/g, '[FIXTURE_URI]'); }
function redactEvidenceJson(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) redactEvidenceJson(path);
    else if (entry.isFile() && entry.name.endsWith('.json')) {
      const sanitize = value => typeof value === 'string' ? redact(value) : Array.isArray(value) ? value.map(sanitize) :
        value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [redact(key), sanitize(item)])) : value;
      try {
        const safe = sanitize(JSON.parse(readFileSync(path, 'utf8')));
        writeFileSync(path, JSON.stringify(safe, null, 2), 'utf8');
      } catch {
        // Never upload an invalid ledger which might contain unredacted debug material.
        writeFileSync(path, JSON.stringify({ error: 'Invalid generated evidence omitted' }), 'utf8');
      }
    }
  }
}
async function request(path, status, { method = 'GET', headers = {}, body } = {}) {
  const url = new URL(path, base);
  assert.equal(url.origin, base);
  const response = await fetch(url, { method, headers: { ...headers, ...(body ? {'content-type':'application/json'} : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'manual', signal: AbortSignal.timeout(10000) });
  if (response.status !== status) {
    const detail = redact(await response.text()).slice(0, 2000);
    assert.equal(response.status, status, method + ' ' + path + ' response: ' + detail);
  }
  return response;
}
async function json(path, status, options) { return (await request(path, status, options)).json(); }
async function start(allowedIPs) {
  logs = '';
  child = spawn('bash', ['-c', '. ./Docker/scripts/deploy_database.sh && exec npm run start:prod'], {
    env: { ...env, METRICS_ALLOWED_IPS: allowedIPs }, detached: true, stdio: ['ignore','pipe','pipe'],
  });
  const active = child;
  childExited = new Promise((resolve) => active.once('close', resolve));
  for (const stream of [active.stdout, active.stderr]) stream.on('data', data => { logs = (logs + data.toString()).slice(-18000); });
  for (let i=0;i<100;i++) {
    if (active.exitCode !== null) throw new Error('Production entrypoint exited before readiness');
    try {
      const response = await fetch(base + '/docs/runtime-routes.json', { signal: AbortSignal.timeout(1000) });
      if (response.status === 200) { await response.arrayBuffer(); return; }
    } catch {}
    await sleep(500);
  }
  throw new Error('Production entrypoint readiness timed out');
}
async function stop() {
  if (!child) return;
  const active = child;
  try { process.kill(-active.pid, 'SIGTERM'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  const stopped = await Promise.race([childExited.then(() => true), sleep(5000, false)]);
  if (!stopped) {
    try { process.kill(-active.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
    await childExited;
  }
  child = undefined;
}
const call = (path, status, method, body, headers = authHeader) => json(path, status, { method, body, headers });
const settings = { localReadTtlSeconds: 123, automationSafety: { typing: { minMs: 1200, maxMs: 1800 }, rateLimit: { maxConcurrentSends: 1, minimumIntervalMs: 750 } } };
// The API now returns and persists the complete safe policy, not the sparse request.
const expectedSettings = {
  localReadTtlSeconds: 123,
  automationSafety: {
    typing: { enabled: true, minMs: 1200, maxMs: 1800, charactersPerSecond: 18, jitterPercent: 10, presence: 'composing', applyToMediaCaptions: true },
    rateLimit: { instancePerMinute: 60, instancePerDay: 5000, recipientPerMinute: 10, recipientPerDay: 250, minimumIntervalMs: 750, maxConcurrentSends: 1 },
    outreach: { enabled: true, newOrDormantRecipientsPerDay: 50, dormantAfterDays: 180 },
    quietHours: { enabled: false, start: '22:00', end: '08:00', timeZone: 'UTC' },
    duplicate: { enabled: true, windowSeconds: 30, similarityThresholdPercent: 100 },
    suppression: { recipients: [], allowlistEnabled: false, allowedRecipients: [] },
    failurePause: { enabled: true, threshold: 5, pauseSeconds: 300 },
    audit: { retentionDays: 90 },
  },
};
try {
  await start('192.0.2.1');
  record('production-entrypoint-and-migrations');
  const identity = await json('/', 200);
  assert.equal(identity.whatsappWebVersion, fixtureVersion.join('.'));
  assert.equal(identity.sourceRevision, source);
  assert.equal(identity.version, JSON.parse(readFileSync('package.json', 'utf8')).version);
  const runtime = await json('/docs/runtime-routes.json', 200);
  assert(Array.isArray(runtime) && runtime.length > 0);
  for (const route of ['/call/native/{instanceName}', '/call/nativeReceive/{instanceName}']) assert(runtime.some(r => r.path === route && r.method === 'post'));
  const api = await (await request('/docs/openapi.yaml', 200)).text();
  assert.match(api, /\/call\/native\/\{instanceName\}/);
  const webhook = await (await request('/webhooks/asyncapi.yaml', 200)).text();
  assert.match(webhook, /asyncapi:/);
  assert.equal(webhook, readFileSync('docs/asyncapi.yaml', 'utf8'));
  const { parse } = await import('yaml');
  const spec = parse(webhook);
  const apiSpec = parse(api, { maxAliasCount: -1 });
  const participantOperation = apiSpec.paths['/baileys/groups/groupParticipantsUpdate/{instanceName}'].post;
  const participantField = participantOperation.parameters.find(field => field.name === 'participants');
  assert.match(participantField.description, /@s\.whatsapp\.net/);
  assert.match(participantField.description, /@lid/);
  assert.match(participantOperation.description, /modify/);
  const htmlResponse = await request('/webhooks/docs', 200);
  assert.match(htmlResponse.headers.get('content-type'), /text\/html/);
  const html = Buffer.from(await htmlResponse.arrayBuffer());
  assert.deepEqual(html, readFileSync('docs/webhooks/index.html'));
  const htmlText = html.toString('utf8');
  const prefix = 'const schema = ';
  const schemaStart = htmlText.lastIndexOf(prefix), schemaEnd = htmlText.indexOf(';\n    const config', schemaStart);
  assert(schemaStart >= 0 && schemaEnd > schemaStart, 'Embedded AsyncAPI schema required');
  const embedded = JSON.parse(htmlText.slice(schemaStart + prefix.length, schemaEnd));
  assert.equal(embedded.info.version, spec.info.version);
  assert.match(embedded.info.version, /baileys-7\.3\.1$/);
  const pushName = embedded.channels['/group-join-request'].publish.message.payload.properties.data.properties.authorPushName;
  assert.equal(pushName.type, 'string');
  assert.equal(pushName.description, spec.components.schemas.GroupJoinRequest.properties.authorPushName.description);
  record('actual-runtime-contracts');
  record('actual-webhook-html-and-identity-contract');
  assert.equal((await (await request('/manager/source-revision.txt', 200)).text()).trim(), managerRevision);
  const page = await (await request('/manager/', 200)).text();
  const script = page.match(/<script[^>]+src="([^"]+\.js)"[^>]*>/)?.[1];
  assert(script, 'Manager generated JS entry not found');
  const asset = new URL(script, base + '/manager/');
  assert.equal(asset.origin, base);
  assert((await (await request(asset.pathname, 200)).arrayBuffer()).byteLength > 1000);
  record('actual-manager-built-assets');
  await request('/instance/fetchInstances', 401);
  assert.deepEqual(await json('/instance/fetchInstances', 200, { headers: authHeader }), []);
  await request('/settings-template/list', 401);
  assert.deepEqual(await json('/settings-template/list', 200, { headers: authHeader }), []);
  await request('/call/native/missing-fixture', 404, { method: 'POST', headers: authHeader, body: { action: 'offers' } });
  record('authorization-and-empty-instance-isolation');
  await request('/campaigns/variable-fields', 401);
  const campaignFields = await json('/campaigns/variable-fields', 200, { headers: authHeader });
  assert(Array.isArray(campaignFields.fields));
  const definition = {
    name: 'synthetic-staging-campaign', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Synthetic' }, he: { text: 'בדיקה' }, el: { text: 'Δοκιμή' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 1, routingRules: [], cooldownDays: 0, optOutKeywords: {},
  };
  // Exercise the packaged modules (both build formats), not source-loader behavior.
  const builtCjs = createRequire(import.meta.url)('../dist/campaigns/opt-out-lines.js');
  const builtEsm = await import('../dist/campaigns/opt-out-lines.mjs');
  for (const built of [builtCjs, builtEsm]) {
    assert.deepEqual(Object.keys(built.defaultOptOutLines).sort(), ['el', 'en', 'he']);
    for (const language of Object.keys(definition.templates)) {
      const entry = built.defaultOptOutLines[language];
      assert.equal(typeof entry.text, 'string');
      assert.equal(typeof entry.keyword, 'string');
      assert.equal(built.optOutLine(definition, language), entry.text);
      assert(built.optOutKeywords(definition, language).includes(entry.keyword));
      assert(built.validOptOutLine(definition, language), 'Packaged default must validate: ' + language);
    }
  }
  assert.deepEqual(builtCjs.defaultOptOutLines, builtEsm.defaultOptOutLines);
  record('packaged-localized-opt-out-defaults');
  const campaign = await call('/campaigns/create', 201, 'POST', definition);
  assert.equal(typeof campaign.id, 'string');
  const campaignBase = '/campaigns/' + encodeURIComponent(campaign.id);
  const phone = '+12025550987';
  await call(campaignBase + '/recipients/import', 200, 'POST', { recipients: [{ phone, timezone: 'UTC' }] });
  await request(campaignBase + '/outcome-statuses', 401);
  const statuses = await json(campaignBase + '/outcome-statuses', 200, { headers: authHeader });
  assert(Array.isArray(statuses) && statuses.some(status => status.id === 'successful'));
  await call(campaignBase + '/recipients/' + encodeURIComponent(phone) + '/outcome', 201, 'POST', { statusId: 'successful', markedBy: 'synthetic' });
  const outcome = await json(campaignBase + '/recipients/' + encodeURIComponent(phone) + '/outcome', 200, { headers: authHeader });
  assert.equal(outcome.current.statusId, 'successful'); assert.equal(outcome.history.length, 1);
  record('actual-api-campaign-outcomes-and-fields');

  if (process.argv.includes('--manager-browser')) {
    const { testManagerBrowser } = await import('./test-manager-staging-browser.mjs');
    await testManagerBrowser({ base, apiKey, requestTemplates: () => json('/settings-template/list', 200, { headers: authHeader }) });
    record('actual-manager-browser-to-api-crud');
  }
  await request('/metrics', 403, { headers: { ...metricsHeader, 'x-forwarded-for': '192.0.2.1' } });
  record('metrics-forwarded-header-cannot-bypass-peer-allowlist');
  const created = await call('/settings-template/create', 201, 'POST', { name: 'synthetic-staging-template', settings });
  assert.equal(typeof created.id, 'string');
  assert.deepEqual(created.settings, expectedSettings);
  const templateId = created.id;
  record('actual-api-settings-create');
  await stop();
  await start('127.0.0.1');
  assert.equal((await json('/', 200)).whatsappWebVersion, fixtureVersion.join('.'));
  assert.deepEqual(JSON.parse(readFileSync(versionCache, 'utf8')).version, fixtureVersion);
  const persistedOutcome = await json(campaignBase + '/recipients/' + encodeURIComponent(phone) + '/outcome', 200, { headers: authHeader });
  assert.equal(persistedOutcome.current.statusId, 'successful'); assert.equal(persistedOutcome.history.length, 1);
  record('actual-api-campaign-outcome-persisted-restart');

  record('actual-http-offline-wa-version-persisted-restart');
  await request('/metrics', 401);
  const metrics = await (await request('/metrics', 200, { headers: metricsHeader })).text();
  assert.match(metrics, /evolution_instances_total 0/);
  record('metrics-valid-peer-and-basic-auth');
  const listed = await json('/settings-template/list', 200, { headers: authHeader });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, templateId);
  assert.deepEqual(listed[0].settings, expectedSettings);
  const editedSettings = { ...settings, localReadTtlSeconds: 456 };
  const expectedEditedSettings = { ...expectedSettings, localReadTtlSeconds: 456 };
  const edited = await call('/settings-template/edit', 200, 'POST', { templateId, settings: editedSettings });
  assert.deepEqual(edited.settings, expectedEditedSettings);
  const duplicate = await call('/settings-template/duplicate', 201, 'POST', { templateId, name: 'synthetic-staging-copy' });
  assert.deepEqual(duplicate.settings, expectedEditedSettings);
  assert.notEqual(duplicate.id, templateId);
  await call('/settings-template/delete', 200, 'DELETE', { templateId: duplicate.id });
  await call('/settings-template/delete', 200, 'DELETE', { templateId });
  assert.deepEqual(await json('/settings-template/list', 200, { headers: authHeader }), []);
  record('actual-api-persistence-restart-edit-duplicate-delete');

  // Seed closed synthetic instances after startup, so the server never attempts
  // a WhatsApp connection or requires a real session. Exercise actual HTTP
  // guard -> DTO -> service -> Prisma routing with independent fixture keys.
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient({ datasourceUrl: env.DATABASE_CONNECTION_URI });
  const aKey = fixtureKey();
  const bKey = fixtureKey();
  const fixtureNames = ['staging-media-a', 'staging-media-b'];
  try {
    const [a, b] = await Promise.all(fixtureNames.map((name, i) => prisma.instance.create({
      data: { name, connectionStatus: 'close', token: i ? bKey : aKey },
    })));
    const data = { source: 'web', messageType: 'conversation', message: { conversation: 'synthetic media fixture' }, messageTimestamp: 1700000000 };
    const [aMessage, bMessage, inconsistent] = await Promise.all([
      prisma.message.create({ data: { ...data, instanceId: a.id, key: { id: 'media-a', fromMe: false } } }),
      prisma.message.create({ data: { ...data, instanceId: b.id, key: { id: 'media-b', fromMe: false } } }),
      prisma.message.create({ data: { ...data, instanceId: b.id, key: { id: 'media-inconsistent', fromMe: false } } }),
    ]);
    const media = { type: 'image', mimetype: 'image/png' };
    const [ma, mb] = await Promise.all([
      prisma.media.create({ data: { ...media, id: 'fixture-media-101', instanceId: a.id, messageId: aMessage.id, fileName: 'a.png' } }),
      prisma.media.create({ data: { ...media, id: 'fixture-media-102', instanceId: b.id, messageId: bMessage.id, fileName: 'b.png' } }),
      prisma.media.create({ data: { ...media, id: 'fixture-media-103', instanceId: a.id, messageId: inconsistent.id, fileName: 'inconsistent.png' } }),
    ]);
    const aHeader = { apikey: aKey };
    const bHeader = { apikey: bKey };
    const scoped = await call('/s3/getMedia/' + a.name, 201, 'POST', { type: 'image' }, aHeader);
    assert.deepEqual(scoped.map(row => row.id), [ma.id]);
    const spoof = await call('/s3/getMedia/' + a.name + '?instanceId=' + b.id + '&instanceName=' + b.name, 201, 'POST', { instanceId: b.id, type: 'image' }, aHeader);
    assert.deepEqual(spoof.map(row => row.id), [ma.id]);
    assert.deepEqual((await call('/s3/getMedia/' + b.name, 201, 'POST', { type: 'image' }, bHeader)).map(row => row.id), [mb.id]);
    await request('/s3/getMedia/' + b.name, 401, { method: 'POST', headers: aHeader, body: { type: 'image' } });
    await request('/s3/getMediaUrl/' + a.name, 400, { method: 'POST', headers: aHeader, body: { id: mb.id } });
    await request('/s3/getMediaUrl/' + a.name, 400, { method: 'POST', headers: aHeader, body: { id: 'fixture-media-103' } });
    const allowed = await call('/s3/getMediaUrl/' + a.name, 200, 'POST', { id: ma.id }, aHeader);
    assert.equal(allowed.id, ma.id);
    // S3 is disabled in this fixture; the provider fixture covers the signing
    // call boundary, not a real external object store.
    assert.equal(allowed.mediaUrl, undefined);
    record('actual-http-s3-media-tenant-and-url-isolation');
  } finally {
    await prisma.instance.deleteMany({ where: { name: { in: fixtureNames } } });
    await prisma.$disconnect();
  }

  if (process.argv.includes('--manager-browser')) {
    // Closed, account-free fixtures: startup loads them without creating a socket.
    // The local contact and method endpoints can therefore be tested through the
    // real packaged UI and HTTP/Prisma path without connecting WhatsApp.
    await stop();
    const lookupPrisma = new PrismaClient({ datasourceUrl: env.DATABASE_CONNECTION_URI });
    const names = ['staging-lookup-a', 'staging-lookup-b'];
    const contact = '15550000001@s.whatsapp.net', group = '120363000000000001@g.us', other = '999@lid';
    const aToken = fixtureKey(), bToken = fixtureKey();
    try {
      const [a, b] = await Promise.all(names.map((name, i) => lookupPrisma.instance.create({
        data: { name, connectionStatus: 'close', integration: 'WHATSAPP-BAILEYS', clientName: env.DATABASE_CONNECTION_CLIENT_NAME, token: i ? bToken : aToken },
      })));
      await lookupPrisma.contact.createMany({ data: [
        { instanceId: a.id, remoteJid: contact, pushName: 'Fixture Alice' },
        { instanceId: a.id, remoteJid: group, pushName: 'Fixture Community' },
        { instanceId: b.id, remoteJid: other, pushName: 'Fixture Bob' },
      ] });
      await start('127.0.0.1');
      const instances = await json('/instance/fetchInstances', 200, { headers: authHeader });
      assert.deepEqual(instances.map(row => row.name).sort(), names);
      const localA = await call('/chat/findContacts/' + a.name, 200, 'POST', { where: {} }, { apikey: aToken });
      const localB = await call('/chat/findContacts/' + b.name, 200, 'POST', { where: {} }, { apikey: bToken });
      assert.deepEqual(localA.map(row => row.remoteJid).sort(), [group, contact].sort());
      assert.deepEqual(localB.map(row => row.remoteJid), [other]);
      await request('/chat/findContacts/' + b.name, 401, { method: 'POST', body: { where: {} }, headers: { apikey: aToken } });
      const methods = await json('/baileys/methods/' + a.name, 200, { headers: authHeader });
      assert.ok(methods.localReadMethods.includes('groupMetadata'));
      record('actual-local-contact-and-method-lookup-isolation');
      const { testManagerBrowser } = await import('./test-manager-staging-browser.mjs');
      await testManagerBrowser({ base, apiKey, requestTemplates: () => json('/settings-template/list', 200, { headers: authHeader }), lookupFixtures: {
        a: a.id, b: b.id, contact, group, other,
        requestBindings: (id) => {
          assert(id === a.id || id === b.id);
          return json('/settings-template/bindings/' + (id === a.id ? a.name : b.name), 200, { headers: authHeader });
        },
      } });
      record('actual-manager-named-targets-and-cache-rule-lookup');
      record('actual-manager-instance-template-assignments');
      assert(!logs.includes('Auto-connecting instance "staging-lookup-'), 'Closed fixtures must never auto-connect');
    } finally {
      await stop();
      await lookupPrisma.instance.deleteMany({ where: { name: { in: names } } });
      await lookupPrisma.$disconnect();
    }
  }

  if (process.argv.includes('--manager-browser')) {
    const evidenceDir = process.env.STAGING_EVIDENCE_DIR || '/tmp/campaign-staging-evidence';
    assert(['/evidence', '/tmp/campaign-staging-evidence'].includes(evidenceDir), 'Dedicated disposable evidence directory required');
    mkdirSync(evidenceDir, { recursive: true });
    const journeyPrisma = new PrismaClient({ datasourceUrl: env.DATABASE_CONNECTION_URI });
    const names = ['staging-campaign-editor', 'staging-campaign-operator-a', 'staging-campaign-operator-b'];
    const failures = [];
    const report = { source, managerRevision, fixtureInstances: names, dispatchEnabled: false, status: 'running' };
    const saveReport = () => writeFileSync(join(evidenceDir, 'runtime-evidence.json'), JSON.stringify({ ...report, checks: results, failures }, null, 2));
    saveReport();
    let primaryFailure;
    try {
      // Seed closed synthetic accounts before startup. No account is paired and the
      // packaged API never receives real credentials or an enabled dispatcher.
      const seeded = await Promise.all(names.map(name => journeyPrisma.instance.create({
        data: { name, connectionStatus: 'close', integration: 'WHATSAPP-BAILEYS', clientName: env.DATABASE_CONNECTION_CLIENT_NAME, token: fixtureKey() },
        select: { id: true, name: true },
      })));
      await start('127.0.0.1');
      const actual = await json('/instance/fetchInstances', 200, { headers: authHeader });
      assert.deepEqual(actual.map(row => row.name).sort(), [...names].sort());
      assert(!logs.includes('Auto-connecting instance "staging-campaign-'), 'Closed campaign fixtures must never auto-connect');
      assert.equal(await journeyPrisma.outboundMessageQueue.count(), 0, 'Disposable queue must start empty');
      // The independent browser flows have distinct synthetic account IDs. Run both
      // even if one exposes a UI failure so the artifact retains both test results.
      for (const [label, run, instances] of [
        ['actual-packaged-campaign-editor-journey', async context => (await import('./test-manager-campaign-editor-browser.mjs')).testCampaignEditorBrowser(context), [seeded[0]]],
        ['actual-packaged-campaign-operator-journey', async context => (await import('./test-campaign-operator-browser.mjs')).testCampaignOperatorBrowser(context), seeded.slice(1)],
      ]) {
        try {
          await run({ base, apiKey, prisma: journeyPrisma, evidenceDir, instances });
          record(label);
        } catch (err) {
          const detail = redact(String(err.stack || err));
          failures.push({ label, detail });
          console.error(label + ' failed: ' + detail);
        }
      }
      const closed = await journeyPrisma.instance.findMany({ where: { id: { in: seeded.map(row => row.id) } }, select: { name: true, connectionStatus: true } });
      assert.equal(closed.length, names.length);
      assert(closed.every(row => row.connectionStatus === 'close'), 'No synthetic account may connect');
      assert(!logs.includes('Auto-connecting instance "staging-campaign-'), 'Closed campaign fixtures must never auto-connect');
      assert.equal(await journeyPrisma.outboundMessageQueue.count(), 0, 'No outbound queue rows may be created by browser journeys');
      record('actual-browser-journeys-no-outbound-queue-or-connected-accounts');
      report.outboundQueueRows = 0;
      report.allFixturesClosed = true;
      assert.equal(failures.length, 0, 'Packaged browser campaign journey failures (see redacted evidence)');
      report.status = 'passed';
    } catch (error) {
      primaryFailure = error;
      report.status = 'failed';
      report.error = redact(String(error.stack || error));
      throw error;
    } finally {
      const cleanupErrors = [];
      try { await stop(); } catch (error) { cleanupErrors.push(redact(String(error))); }
      try { await journeyPrisma.$disconnect(); } catch (error) { cleanupErrors.push(redact(String(error))); }
      if (cleanupErrors.length) {
        report.status = 'failed';
        report.cleanupErrors = cleanupErrors;
      }
      saveReport();
      // Only generated PNGs and redacted JSON ledgers are collected from this
      // dedicated directory. Never retain cookies, storage state, keys or DB files.
      redactEvidenceJson(evidenceDir);
      if (!primaryFailure && cleanupErrors.length) throw new Error('Disposable browser journey cleanup failed');
    }
  }

  console.log('STAGING_HTTP_GATE_OK ' + JSON.stringify({source, managerRevision, lockSha256:createHash('sha256').update(readFileSync('package-lock.json')).digest('hex'), webhookHtmlSha256:createHash('sha256').update(readFileSync('docs/webhooks/index.html')).digest('hex'), checks:results, limitations:['test-only Alpine overlay adds local PostgreSQL/Redis','no connected WhatsApp account','no registry digest',...(process.argv.includes('--manager-browser') ? [] : ['Manager assets and API tested separately, not full browser-to-API UI flow'])]}));
} catch (error) {
  console.error(redact(String(error.stack || error)));
  console.error(redact(logs));
  process.exitCode = 1;
} finally { await stop(); rmSync(versionCache, { force: true }); }
