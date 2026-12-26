import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import Module from 'node:module';
import { test } from 'node:test';
import express from 'express';

// #168 replies must use the number that sent the campaign message. Exercise
// the actual index.router mount and reply callback with a synthetic monitor
// and isolated campaign adapter; no live WhatsApp service or database runs.
test('168 mounted reply uses the original sender and does not fall back when it disconnects', { timeout: 30000 }, async t => {
  const indexSource = readFileSync('./src/api/routes/index.router.ts', 'utf8');
  if (!indexSource.includes('createSimilarityFingerprint') || !indexSource.includes('../../campaigns/router')) {
    t.skip('Branch-only tree lacks mounted campaign reply route'); return;
  }
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const store = new MemoryCampaignStorage();
  const calls: { instance: string; number: string; text: string }[] = [];
  const original = { connectionStatus: { state: 'open' }, textMessage: async (body: { number: string; text: string }) => {
    calls.push({ instance: 'original', ...body }); return { key: { id: 'synthetic-reply-ack' } };
  } };
  const alternate = { connectionStatus: { state: 'open' }, textMessage: async (body: { number: string; text: string }) => {
    calls.push({ instance: 'alternate', ...body }); return { key: { id: 'unexpected-alternate' } };
  } };
  const waMonitor = { waInstances: { original, alternate } };
  const lookups: string[] = [];
  const prismaRepository = { instance: { findUnique: async ({ where }: any) => {
    lookups.push(where.id);
    return where.id === 'A' ? { name: 'original' } : where.id === 'B' ? { name: 'alternate' } : null;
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
      if (request.includes('server.module')) return { prismaRepository, archiveService: {}, waMonitor };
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
  try { mounted = require('../src/api/routes/index.router').router; }
  finally {
    (Module as any)._load = originalLoad;
    if (previousProvider === undefined) delete process.env.DATABASE_PROVIDER; else process.env.DATABASE_PROVIDER = previousProvider;
    if (previousWorker === undefined) delete process.env.CAMPAIGN_DISPATCH_ENABLED; else process.env.CAMPAIGN_DISPATCH_ENABLED = previousWorker;
  }
  const campaign = { id: 'mounted-reply-original', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {} };
  const phone = '+12025550123', at = '2026-01-05T12:00:00.000Z';
  await store.saveCampaign(campaign);
  await store.upsertRecipient({ campaignId: campaign.id, phone, sources: ['imported'], variables: {} });
  assert.equal(await store.reserve({ id: 'seed-send', campaignId: campaign.id, phone, instanceId: 'A', language: 'en',
    state: 'reserved', createdAt: at, updatedAt: at }), true);
  assert.equal(await store.transition('seed-send', 'reserved', 'dispatching', at), true);
  assert.equal(await store.transition('seed-send', 'dispatching', 'sent', at, 'synthetic-send-ack'), true);
  const app = express(); app.use(express.json()); app.use(mounted);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/replies';
    const post = (body: unknown, authorized = true) => fetch(base, { method: 'POST',
      headers: authorized ? { 'Content-Type': 'application/json', apikey: 'synthetic' }
        : { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await post({ phone, text: 'Synthetic reply' }, false)).status, 401);
    assert.equal((await post({ phone, text: 'Synthetic reply', instanceId: 'B' })).status, 403);
    assert.deepEqual(calls, []);
    const response = await post({ phone, text: 'Synthetic reply' }); assert.equal(response.status, 201);
    const reply = await response.json();
    assert.equal(reply.instanceId, 'A'); assert.equal(reply.messageId, 'synthetic-reply-ack');
    assert.deepEqual(calls, [{ instance: 'original', number: phone.slice(1), text: 'Synthetic reply' }]);
    const recorded = await store.listReplies(campaign.id); assert.equal(recorded.length, 1);
    assert.equal(recorded[0].instanceId, 'A'); assert.equal(recorded[0].messageId, 'synthetic-reply-ack');
    assert.equal(recorded[0].direction, 'outbound');
    original.connectionStatus.state = 'close';
    const disconnected = await post({ phone, text: 'Must not fall back' });
    assert.equal(disconnected.status, 500);
    assert.deepEqual(calls, [{ instance: 'original', number: phone.slice(1), text: 'Synthetic reply' }]);
    assert.deepEqual(await store.listReplies(campaign.id), recorded);
    assert.deepEqual(lookups, ['A', 'A']);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
