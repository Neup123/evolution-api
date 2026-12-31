import assert from 'node:assert/strict';
import { test } from 'node:test';
import Module from 'node:module';
import { defaultOptOutLines } from '../src/campaigns/opt-out-lines';
import { MemoryCampaignStorage } from '../src/campaigns/storage';
import { NativeSendGate } from '../src/utils/native-send-gate';

test('real Baileys queue and typing recheck after typing and native cooldown before the synthetic socket', async () => {
  const OriginalDate = Date;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const performanceDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const originalLoad = (Module as any)._load;
  const originalDispatch = process.env.CAMPAIGN_DISPATCH_ENABLED;
  const originalProvider = process.env.DATABASE_PROVIDER;
  let now = Date.parse('2026-01-05T19:59:59.000Z');
  let store: MemoryCampaignStorage;
  let typingDelay = 2000;
  const waits: number[] = [];
  let expireGuardTimer = false;
  const FakeDate = class extends OriginalDate {
    constructor(...args: any[]) { super(...(args.length ? args : [now]) as [any]); }
    static now() { return now; }
  };
  (Module as any)._load = function(request: string, ...args: any[]) {
    if (request === 'minio' || request.endsWith('/server.module')) return {};
    if (request.endsWith('/campaigns/postgres-storage')) return { PostgresCampaignStorage: class { constructor() { return store; } } };
    const result = originalLoad.call(this, request, ...args);
    if (request === 'baileys') return { ...result, delay: async (ms: number) => { waits.push(ms); now += ms; } };
    return result;
  };
  let BaileysStartupService: any;
  try {
    ({ BaileysStartupService } = require('../src/api/integrations/channel/whatsapp/whatsapp.baileys.service'));
  } finally {
    (Module as any)._load = originalLoad;
  }
  process.env.CAMPAIGN_DISPATCH_ENABLED = 'true';
  process.env.DATABASE_PROVIDER = 'postgresql';
  (globalThis as any).Date = FakeDate;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => 1 } });
  (globalThis as any).setTimeout = (fn: () => void, ms: number) => {
    if (ms < 10000 || (expireGuardTimer && ms === 60000)) { waits.push(ms); now += ms; queueMicrotask(fn); }
    return {};
  };
  (globalThis as any).clearTimeout = () => {};
  try {
    // The production helper limits presence to 40 seconds without shortening a longer pacing wait.
    const presenceEvents: string[] = [];
    const probe: any = Object.create(BaileysStartupService.prototype);
    Object.assign(probe, { logger: { verbose: () => {} }, client: {
      presenceSubscribe: async () => {}, sendPresenceUpdate: async (value: string) => presenceEvents.push(value),
    } });
    waits.length = 0;
    await probe.applyOutboundPresence('fixture@s.whatsapp.net', 65000, 'composing');
    assert.deepEqual(presenceEvents, ['composing', 'paused', 'composing', 'paused']);
    assert.deepEqual(waits, [20000, 20000, 25000]);
    presenceEvents.length = 0; waits.length = 0;
    probe.whatsappNumber = async () => [{ exists: true, jid: 'fixture@s.whatsapp.net' }];
    await probe.sendPresence({ number: '15550000000', presence: 'composing', delay: 65000 });
    assert.deepEqual(presenceEvents, ['composing', 'paused', 'composing', 'paused']);
    assert.deepEqual(waits, [20000, 20000, 25000]);
    // Exercise the real textMessage catch/admission seam with only the provider-send method stubbed.
    // The ordinary text path still autoqueues retryable safety refusals; a manual campaign reply
    // must use the existing no-autoqueue argument, retain the refusal, and never start that worker.
    const { createCoreCampaignReplyTransport } = await import('../src/campaigns/reply-transport');
    const manual: any = Object.create(BaileysStartupService.prototype);
    const manualSafety = { status: 429, error: 'Too Many Requests', message: [{ code: 'minimum_interval', retryAfterSeconds: 12 }] };
    let manualBlocked = true, manualChecks = 0, manualQueues = 0, manualWorkers = 0;
    Object.assign(manual, {
      stateConnection: { state: 'open' }, instance: { id: 'manual-original' },
      sendMessageWithTyping: async (number: string, message: { conversation: string }) => {
        manualChecks++;
        assert.equal(number, '12025550180'); assert.equal(message.conversation, 'Synthetic manual reply');
        if (manualBlocked) throw manualSafety;
        return { key: { id: 'manual-provider-ack' } };
      },
      settingsTemplates: { resolve: async () => ({ automationSafety: {} }) },
      outboundMessageQueue: { enqueueText: async () => { manualQueues++; return { queued: true, queueId: 'ordinary-queue' }; } },
      startOutboundQueueWorker: () => { manualWorkers++; },
    });
    const manualTransport = createCoreCampaignReplyTransport(async instanceId => {
      assert.equal(instanceId, 'manual-original'); return manual;
    });
    await assert.rejects(manualTransport.send('manual-original', '+12025550180', 'Synthetic manual reply'), error => error === manualSafety);
    assert.equal(manualChecks, 1); assert.equal(manualQueues, 0); assert.equal(manualWorkers, 0);
    const ordinary = await manual.textMessage({ number: '12025550180', text: 'Synthetic manual reply' });
    assert.equal(ordinary.queueId, 'ordinary-queue');
    assert.equal(manualQueues, 1); assert.equal(manualWorkers, 1);
    manualBlocked = false;
    assert.deepEqual(await manualTransport.send('manual-original', '+12025550180', 'Synthetic manual reply'),
      { messageId: 'manual-provider-ack' });
    assert.equal(manualChecks, 3); assert.equal(manualQueues, 1); assert.equal(manualWorkers, 1);
    for (const scenario of ['typing-crosses', 'gate-crosses', 'allowed', 'stalled', 'pause-after-typing', 'reply-after-typing', 'unproven-legacy-footer'] as const) {
      now = OriginalDate.parse(scenario === 'typing-crosses' ? '2026-01-05T19:59:59.000Z' : scenario === 'gate-crosses' ? '2026-01-05T19:59:58.000Z' : '2026-01-05T19:59:50.000Z');
      typingDelay = scenario === 'typing-crosses' ? 2000 : 1000;
      waits.length = 0;
      expireGuardTimer = scenario === 'stalled';
      store = new MemoryCampaignStorage();
      const id = 'campaign-' + scenario;
      const queueId = 'queue-' + scenario;
      const instanceId = 'synthetic-instance';
      const phone = '+306900000001';
      const at = new OriginalDate(now).toISOString();
      const started = now;
      if (scenario === 'pause-after-typing') (store as any).senderProtection = async () => now > started ? 'paused' : 'allowed';
      if (scenario === 'reply-after-typing') (store as any).followUpDecision = async () => now > started ? 'replied' : 'eligible';
      // These old queued text fixtures have no suffix metadata. For the timing
      // scenarios, an explicit unchanged static footer proves safe recovery;
      // the separate unproven case deliberately inherits the packaged default.
      await store.saveCampaign({ id, name: 'Synthetic', ...(scenario === 'reply-after-typing' ? { followUpOfCampaignId: 'parent' } : {}), audience: { sources: ['imported'], combine: 'OR' }, templates: { en: { text: 'Hello' } }, variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all', defaultDailyCap: 45, routingRules: [], cooldownDays: 2, optOutKeywords: {}, ...(scenario === 'unproven-legacy-footer' ? {} : { optOutLines: { en: defaultOptOutLines.en.text } }) });
      await store.upsertRecipient({ campaignId: id, phone, sources: ['imported'], variables: {}, timezone: 'Europe/Athens', location: { latitude: 37.9838, longitude: 23.7275 } });
      assert.equal(await store.transitionLifecycle(id, 'draft', 'start', [instanceId]), true);
      await store.reserve({ id: 'send-' + scenario, campaignId: id, phone, instanceId, language: 'en', state: 'reserved', createdAt: at, updatedAt: at });
      await store.transition('send-' + scenario, 'reserved', 'dispatching', at);
      await store.recordQueueAdmission('send-' + scenario, queueId, at);
      let releaseGuard: (() => void) | undefined;
      let lifecycleChecks = 0;
      const getLifecycle = store.getLifecycle.bind(store);
      if (scenario === 'stalled') {
        store.getLifecycle = async (campaignId) => {
          if (++lifecycleChecks === 2) await new Promise<void>((resolve) => { releaseGuard = resolve; });
          return getLifecycle(campaignId);
        };
      }
      const sent: any[] = [], presence: string[] = [], failed: any[] = [], deferred: any[] = [], queueFailed: any[] = [], completed: any[] = [], logs: any[] = [], auditAcks: any[] = [];
      let admissions = 0;
      const queued = { id: queueId, attempts: 1, recipient: phone, payload: { kind: 'text', data: { number: phone, text: 'Synthetic' }, campaignDailyCap: 45 } };
      const gate: any = new NativeSendGate();
      if (scenario !== 'typing-crosses') gate.lastSettledAt = 1;
      const service: any = Object.create(BaileysStartupService.prototype);
      Object.assign(service, {
        instance: { id: instanceId }, stateConnection: { state: 'open' }, nativeSendGate: gate,
        prismaRepository: { $transaction: async (action: any) => action({ $queryRawUnsafe: async () => [] }) }, localSettings: {}, localWebhook: {}, localChatwoot: {},
        logger: { info: () => {}, verbose: () => {}, warn: (...a: any[]) => logs.push(a), error: (...a: any[]) => logs.push(a) },
        configService: { get: (name: string) => name === 'DATABASE' ? { SAVE_DATA: { NEW_MESSAGE: false } } : { ENABLED: false } },
        settingsTemplates: { resolve: async () => ({}) },
        outboundSafety: { preflightBlockCode: () => null, begin: async () => { admissions++; return { allowed: true, delayMs: typingDelay, presence: 'composing', auditId: 'audit' }; }, failed: async (...a: any[]) => failed.push(a), sent: async (...a: any[]) => { auditAcks.push(a); }, uncertain: async () => { throw new Error('must not become uncertain'); } },
        whatsappNumber: async () => [{ exists: true, jid: '306900000001@s.whatsapp.net' }],
        client: { presenceSubscribe: async () => {}, sendPresenceUpdate: async (value: string) => { presence.push(value); }, sendMessage: async (...args: any[]) => { sent.push({ args, at: now }); return { key: { id: 'fake-ack' }, message: { conversation: 'Synthetic' }, messageTimestamp: 1 }; } },
        outboundMessageQueue: { claimNext: async () => queued, defer: async (...a: any[]) => deferred.push(a), fail: async (...a: any[]) => { queueFailed.push(a); }, complete: async (...a: any[]) => { completed.push(a); return true; }, snapshot: async () => ({ nextSendAt: null }) },
        prepareMessage: (m: any) => m, sendDataWebhook: () => {},
      });
      service.instanceMinimumGapMs = () => 1000;
      await service.processOutboundQueue();
      assert.deepEqual(queued.payload.data, { number: phone, text: 'Synthetic' }, 'never rewrite the admitted payload');
      if (scenario === 'unproven-legacy-footer') {
        assert.equal(admissions, 0, 'unproven old default must hold before transport admission');
        assert.deepEqual(presence, []);
        assert.deepEqual(waits, []);
        assert.deepEqual(sent, []);
        assert.deepEqual(auditAcks, []);
        assert.deepEqual(failed, []);
        assert.deepEqual(queueFailed, []);
        assert.deepEqual(completed, []);
        assert.deepEqual(deferred, [[queueId, queued, 60000]]);
        const held = (await store.listSends(id))[0];
        assert.equal(held.state, 'uncertain');
        assert.equal(held.queueId, queueId);
        continue;
      }
      assert.deepEqual(presence, ['composing', 'paused']);
      assert.ok(waits.includes(typingDelay));
      if (scenario === 'allowed') {
        assert.equal(sent.length, 1, JSON.stringify(logs));
        assert.equal(sent[0].args[1].text, 'Synthetic\nTo opt out, reply STOP.');
        assert.deepEqual(auditAcks, [[instanceId, 'audit', 'fake-ack']]);
        assert.equal(completed.length, 1);
        assert.equal(deferred.length, 0);
      } else if (scenario === 'reply-after-typing') {
        assert.equal(sent.length, 0, JSON.stringify(logs));
        assert.equal(queueFailed.length, 1, JSON.stringify(logs));
        assert.equal(queueFailed[0][2], 'follow_up_replied');
        assert.equal(deferred.length, 0);
        assert.equal(failed.length, 1);
      } else {
        assert.equal(sent.length, 0, JSON.stringify(logs));
        assert.equal(deferred.length, 1, JSON.stringify(logs));
        assert.equal(failed.length, 1);
        assert.equal((await store.listSends(id))[0].state, 'uncertain');
      }
      assert.deepEqual(waits, scenario === 'typing-crosses' ? [2000] : scenario === 'stalled' ? [1000, 1000, 60000] : [1000, 1000]);
      if (scenario === 'stalled') {
        assert.equal(lifecycleChecks, 2);
        assert.equal(typeof releaseGuard, 'function');
        expireGuardTimer = false;
        assert.equal(await gate.run(async () => 'gate-reused', 60000, 0), 'gate-reused');
        releaseGuard!();
        for (let i = 0; i < 20; i++) await Promise.resolve();
        assert.equal(sent.length, 0, 'a late eligibility result must not send');
        assert.equal(deferred.length, 1);
      }
      if (scenario === 'allowed') assert.equal(sent[0].at, OriginalDate.parse('2026-01-05T19:59:52.000Z'));
    }
  } finally {
    (globalThis as any).Date = OriginalDate;
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    if (performanceDescriptor) Object.defineProperty(globalThis, 'performance', performanceDescriptor);
    if (originalDispatch === undefined) delete process.env.CAMPAIGN_DISPATCH_ENABLED; else process.env.CAMPAIGN_DISPATCH_ENABLED = originalDispatch;
    if (originalProvider === undefined) delete process.env.DATABASE_PROVIDER; else process.env.DATABASE_PROVIDER = originalProvider;
  }
});
