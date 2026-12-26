import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import Module from 'node:module';
import { test } from 'node:test';
import express from 'express';

// #168 retro-matches already-sent messages. This exercises the actual
// index.router campaign mount, its real discovery callback and real similarity
// functions. Only unrelated routers, global auth, repository records and the
// campaign storage adapter are isolated; no WA service or production DB runs.
test('168 mounted retro discovery finds eligible historical sends on participating numbers', { timeout: 30000 }, async t => {
  const indexSource = readFileSync('./src/api/routes/index.router.ts', 'utf8');
  if (!indexSource.includes('createSimilarityFingerprint') || !indexSource.includes('../../campaigns/router')) {
    t.skip('Branch-only tree lacks mounted campaign retro discovery'); return;
  }
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const store = new MemoryCampaignStorage();
  const now = Math.floor(Date.now() / 1000), text = 'Synthetic campaign message';
  const records = [
    { instanceId: 'A', waMessageId: 'outgoing-a', remoteJid: '12025550123@s.whatsapp.net',
      remoteJidAlt: null, messageTimestamp: now - 3600, key: { fromMe: true }, message: { conversation: text } },
    { instanceId: 'A', waMessageId: 'outgoing-alt', remoteJid: '123456@lid',
      remoteJidAlt: '12025550124@s.whatsapp.net', messageTimestamp: now - 7200, key: { fromMe: true },
      message: { extendedTextMessage: { text } } },
    { instanceId: 'B', waMessageId: 'other-instance', remoteJid: '12025550125@s.whatsapp.net',
      remoteJidAlt: null, messageTimestamp: now - 3600, key: { fromMe: true }, message: { conversation: text } },
    { instanceId: 'A', waMessageId: 'incoming', remoteJid: '12025550126@s.whatsapp.net',
      remoteJidAlt: null, messageTimestamp: now - 3600, key: { fromMe: false }, message: { conversation: text } },
    { instanceId: 'A', waMessageId: 'too-old', remoteJid: '12025550127@s.whatsapp.net',
      remoteJidAlt: null, messageTimestamp: now - 7 * 86400, key: { fromMe: true }, message: { conversation: text } },
    { instanceId: 'A', waMessageId: 'group', remoteJid: '12345@g.us',
      remoteJidAlt: null, messageTimestamp: now - 3600, key: { fromMe: true }, message: { conversation: text } },
    { instanceId: 'A', waMessageId: 'different-text', remoteJid: '12025550128@s.whatsapp.net',
      remoteJidAlt: null, messageTimestamp: now - 3600, key: { fromMe: true }, message: { conversation: 'Unrelated message' } },
  ];
  const queries: any[] = [];
  const prismaRepository = { message: { findMany: async (query: any) => {
    queries.push(query);
    const where = query.where;
    return records.filter(row => row.messageTimestamp >= where.messageTimestamp.gte &&
      row.key.fromMe === where.key.equals &&
      (!where.instanceId || where.instanceId.in.includes(row.instanceId)));
  } } };
  const passAuth = (req: any, res: any, next: any) => req.get('apikey') === 'synthetic' ? next() : res.sendStatus(401);
  class StubRouter { router = express.Router(); }
  class Telemetry { collectTelemetry(_req: any, _res: any, next: any) { next(); } }
  const configService = { get: (name: string) => {
    if (name === 'SERVER') return { DISABLE_DOCS: true, DISABLE_MANAGER: true };
    if (name === 'DATABASE') return { CONNECTION: { CLIENT_NAME: 'synthetic' } };
    if (name === 'METRICS') return { ENABLED: false };
    return {};
  } };
  const originalLoad = (Module as any)._load;
  const previousProvider = process.env.DATABASE_PROVIDER;
  const previousWorker = process.env.CAMPAIGN_DISPATCH_ENABLED;
  process.env.DATABASE_PROVIDER = 'postgresql'; process.env.CAMPAIGN_DISPATCH_ENABLED = 'false';
  (Module as any)._load = function(request: string, parent: any, isMain: boolean) {
    const parentName = String(parent?.filename ?? '').replace(/\\/g, '/');
    if (parentName.endsWith('/src/api/routes/index.router.ts')) {
      if (request.includes('server.module')) return { prismaRepository, archiveService: {}, waMonitor: { waInstances: {} } };
      if (request.includes('env.config')) return { configService };
      if (request.includes('auth.guard')) return { authGuard: { apikey: passAuth } };
      if (request.includes('instance.guard')) return { instanceExistsGuard: passAuth, instanceLoggedGuard: passAuth };
      if (request.includes('telemetry.guard')) return { __esModule: true, default: Telemetry };
      if (request.includes('campaigns/postgres-storage')) return { PostgresCampaignStorage: class { constructor() { return store; } } };
      if (request.includes('campaigns/planning-source')) return { CoreCampaignPlanningSource: class {
        async snapshot() { return { recipients: [], contexts: new Map(), senders: [] }; }
      } };
      if (request.includes('campaigns/outreach-adapter')) return { readOutreachSnapshot: async () => undefined };
      if (request.includes('campaigns/production-dispatch')) return {};
      if (/\.router(?:\.[cm]?[jt]s)?$/.test(request) && !request.includes('index.router')) {
        return new Proxy({ __esModule: true }, { get: (target, key) => key in target ? (target as any)[key] : StubRouter });
      }
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  let mounted: any;
  try {
    mounted = require('../src/api/routes/index.router').router;
  } finally {
    (Module as any)._load = originalLoad;
    if (previousProvider === undefined) delete process.env.DATABASE_PROVIDER; else process.env.DATABASE_PROVIDER = previousProvider;
    if (previousWorker === undefined) delete process.env.CAMPAIGN_DISPATCH_ENABLED; else process.env.CAMPAIGN_DISPATCH_ENABLED = previousWorker;
  }
  const campaign = { id: 'mounted-retro-discovery', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: ['A'], defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {} };
  await store.saveCampaign(campaign);
  const app = express(); app.use(express.json()); app.use(mounted);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/retro-match';
    const post = (action: string, payload: unknown, authorized = true) => fetch(base + '/' + action, {
      method: 'POST', headers: authorized ? { 'Content-Type': 'application/json', apikey: 'synthetic' }
        : { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    const options = { days: 5, threshold: 100 };
    assert.equal((await post('preview', options, false)).status, 401);
    const preview = await post('preview', options); assert.equal(preview.status, 200);
    const candidates = (await preview.json()).candidates;
    assert.deepEqual(candidates.map((row: any) => [row.phone, row.instanceId, row.messageId]).sort(), [
      ['+12025550123', 'A', 'outgoing-a'], ['+12025550124', 'A', 'outgoing-alt'],
    ]);
    assert.ok(candidates.every((row: any) => row.language === 'en' && row.similarity === 100));
    assert.deepEqual(queries[0].where.key, { path: ['fromMe'], equals: true });
    assert.deepEqual(queries[0].where.instanceId, { in: ['A'] });
    assert.ok(Math.abs(queries[0].where.messageTimestamp.gte - (now - 5 * 86400)) <= 5);
    assert.deepEqual(await store.listSends(campaign.id), []);
    const approved = await post('approve', { ...options, approved: candidates });
    assert.equal(approved.status, 200); assert.deepEqual(await approved.json(), { added: 2 });
    const sends = await store.listSends(campaign.id); assert.equal(sends.length, 2);
    for (const candidate of candidates) {
      const match = sends.find(row => row.phone === candidate.phone); assert.ok(match);
      assert.equal(match.instanceId, candidate.instanceId); assert.equal(match.messageId, candidate.messageId);
      assert.equal(match.createdAt, candidate.sentAt); assert.equal(match.state, 'sent'); assert.equal(match.source, 'retro-matched');
    }
    const replay = await post('approve', { ...options, approved: candidates });
    assert.equal(replay.status, 200); assert.deepEqual(await replay.json(), { added: 0 });
    assert.deepEqual(await store.listSends(campaign.id), sends);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
