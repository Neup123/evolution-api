import assert from 'node:assert/strict';
import { test } from 'node:test';
import Module from 'node:module';
import { CHECKED_MANUAL_CAMPAIGN_REPLY, OutboundSafetyService } from '../src/api/services/outbound-safety.service';
import { defaultOptOutLines } from '../src/campaigns/opt-out-lines';
import { MemoryCampaignStorage } from '../src/campaigns/storage';
import { createJid } from '../src/utils/createJid';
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
    const { CampaignReplyTransportError, createCoreCampaignReplyTransport } = await import('../src/campaigns/reply-transport');
    const manual: any = Object.create(BaileysStartupService.prototype);
    const manualSafety = { status: 429, error: 'Too Many Requests', message: [{ code: 'minimum_interval', retryAfterSeconds: 12 }] };
    let manualBlocked = true, manualChecks = 0, manualQueues = 0, manualWorkers = 0;
    Object.assign(manual, {
      stateConnection: { state: 'open' }, instance: { id: 'manual-original' },
      client: { getStatus: () => 'open' },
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
    // These policy fixtures begin after a synthetic observed catch-up.
    // The dedicated readiness fixture proves the actual transition separately.
    Object.assign(manual,{sendReadinessGeneration:1,pendingNotificationsSocket:manual.client});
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

    // Drive the real Baileys checked text path through real OutboundSafetyService
    // admission, typing and the synthetic native socket. Only the internal
    // manual capability skips campaign-specific sender protection.
    for (const scenario of ['hold', 'paused', 'opted-out-after-typing', 'recipient-policy', 'quiet-hours', 'number-cap', 'suppression-read-unavailable', 'alternate-pn', 'unproven-lid', 'wrong-lid-mapping', 'verified-lid', 'verified-lid-recipient-cap', 'lid-mapping-changed', 'optout-during-lid-recheck', 'socket-replaced', 'unavailable-identity', 'invalid-e164', 'ambiguous-verification', 'canonical-mx-scope', 'canonical-br-scope'] as const) {
      now = OriginalDate.parse('2026-01-05T19:59:50.000Z');
      waits.length = 0;
      store = new MemoryCampaignStorage();
      const instanceId = 'manual-' + scenario;
      const phone = scenario === 'canonical-mx-scope' ? '+5215550000000' : scenario === 'canonical-br-scope' ? '+5531970000000' : '+12025550180';
      const text = 'Synthetic checked manual reply';
      const expectedPn = phone.slice(1) + '@s.whatsapp.net';
      const alternatePn = '12025550181@s.whatsapp.net';
      const resolvedLid = '593000000000001@lid';
      const lidScenario = ['unproven-lid', 'wrong-lid-mapping', 'verified-lid', 'verified-lid-recipient-cap', 'lid-mapping-changed', 'optout-during-lid-recheck'].includes(scenario);
      const countryScope = scenario === 'canonical-mx-scope' || scenario === 'canonical-br-scope';
      if (countryScope) assert.notEqual(createJid(phone.slice(1)), expectedPn, 'fixture exercises a real country rewrite in the ordinary helper');
      const identityRejectedBeforeAdmission = ['alternate-pn', 'unproven-lid', 'wrong-lid-mapping', 'unavailable-identity', 'invalid-e164', 'ambiguous-verification'].includes(scenario);
      let resolveManual = false, mappingReads = 0;
      const scopeRecipients: string[] = [], lookupInputs: string[][] = [];
      const auditRows: any[] = [], nativeCalls: any[] = [], presence: string[] = [];
      let protectionChecks = 0, admissionLocks = 0, enqueues = 0, workers = 0;
      const tx = {
        $queryRawUnsafe: async (sql: string) => {
          if (sql.includes('pg_advisory_xact_lock')) admissionLocks++;
          return [];
        },
        settingsTemplateBinding: {
          findUnique: async () => scenario === 'number-cap' ? {
            Template: { settings: { automationSafety: { rateLimit: { instancePerMinute: 1 } } } },
          } : scenario === 'verified-lid-recipient-cap' ? {
            Template: { settings: { automationSafety: { rateLimit: { recipientPerMinute: 1 } } } },
          } : null,
        },
        recipientEngagement: {
          findUnique: async () => ({ lastInboundAt: new Date(now - 1000) }),
          count: async () => 0,
        },
        outboundMessageAudit: {
          deleteMany: async () => ({ count: 0 }),
          count: async ({ where }: any) => scenario === 'number-cap' ||
            (scenario === 'verified-lid-recipient-cap' && where.recipient === expectedPn) ? 1 : 0,
          findFirst: async () => null,
          findMany: async () => [],
          findUnique: async ({ where }: any) => auditRows.find(row => row.id === where.id),
          create: async ({ data }: any) => {
            const row = { ...data, id: 'manual-audit-' + auditRows.length, requestedAt: new Date() };
            auditRows.push(row);
            return row;
          },
          update: async ({ where, data }: any) => {
            const row = auditRows.find(candidate => candidate.id === where.id);
            assert.ok(row);
            Object.assign(row, data);
            return row;
          },
        },
      };
      const repository: any = { ...tx, $transaction: async (action: any) => action(tx) };
      const safety = new OutboundSafetyService(repository, async () => {
        protectionChecks++;
        return scenario === 'hold' ? 'hold' : 'paused';
      });
      const service: any = Object.create(BaileysStartupService.prototype);
      Object.assign(service, {
        instance: { id: instanceId }, stateConnection: { state: 'open' }, nativeSendGate: new NativeSendGate(),
        prismaRepository: repository, localSettings: {}, localWebhook: {}, localChatwoot: {},
        logger: { info: () => {}, verbose: () => {}, warn: () => {}, error: () => {} },
        configService: { get: (name: string) => name === 'DATABASE' ? { SAVE_DATA: { NEW_MESSAGE: false } } : { ENABLED: false } },
        settingsTemplates: { resolve: async (_instance: string, recipient: string) => {
          if (resolveManual) scopeRecipients.push(recipient);
          return { automationSafety: {
            typing: { minMs: 1000, maxMs: 1000 }, rateLimit: { instancePerMinute: 60 },
            ...(scenario === 'recipient-policy' ? { suppression: { recipients: ['12025550180'] } } : {}),
            ...(scenario === 'quiet-hours' ? { quietHours: { enabled: true, start: '00:00', end: '23:59', timeZone: 'UTC' } } : {}),
          } };
        } },
        outboundSafety: safety,
        whatsappNumber: async ({ numbers }: { numbers: string[] }) => {
          if (!resolveManual) return [{ exists: true, jid: expectedPn }];
          lookupInputs.push([...numbers]);
          const result = { exists: scenario !== 'unavailable-identity', jid: scenario === 'alternate-pn' ? alternatePn : lidScenario ? resolvedLid : expectedPn };
          return scenario === 'ambiguous-verification' ? [result, { exists: true, jid: alternatePn }] : [result];
        },
        client: {
          getStatus: () => 'open',
          signalRepository: { lidMapping: { getPNForLID: async (jid: string) => {
            assert.equal(jid, resolvedLid);
            mappingReads++;
            if (scenario === 'unproven-lid') return null;
            if (scenario === 'wrong-lid-mapping' || (scenario === 'lid-mapping-changed' && mappingReads > 1)) return alternatePn;
            if (scenario === 'optout-during-lid-recheck' && mappingReads === 2)
              await store.optOut({ phone, optedOutAt: new Date().toISOString() });
            return expectedPn;
          } } },
          presenceSubscribe: async () => {},
          sendPresenceUpdate: async (value: string) => {
            presence.push(value);
            if (value === 'paused' && scenario === 'opted-out-after-typing')
              await store.optOut({ phone, optedOutAt: new Date().toISOString() });
            if (value === 'paused' && scenario === 'socket-replaced') service.client = { ...service.client };
          },
          sendMessage: async (...args: any[]) => {
            nativeCalls.push(args);
            return { key: { id: 'checked-manual-ack' }, message: { conversation: text }, messageTimestamp: 1 };
          },
        },
        outboundMessageQueue: { enqueueText: async () => { enqueues++; return { queued: true, queueId: 'unexpected' }; } },
        startOutboundQueueWorker: () => { workers++; },
        prepareMessage: (message: any) => message, sendDataWebhook: () => {},
      });
      Object.assign(service,{sendReadinessGeneration:1,pendingNotificationsSocket:service.client});
      // Even an extra raw DTO field (including the internal symbol itself)
      // cannot activate the private manual admission path for ordinary text.
      const ordinaryData = { number: phone.slice(1), text, manualCampaignReply: CHECKED_MANUAL_CAMPAIGN_REPLY };
      await assert.rejects(service.textMessage(ordinaryData), (error: any) =>
        error?.status === 429 && error.message?.[0]?.code === 'sender_protection_hold');
      assert.equal(protectionChecks, 1);
      assert.deepEqual(nativeCalls, []);
      assert.deepEqual(auditRows, []);

      const checked = createCoreCampaignReplyTransport(async original => {
        assert.equal(original, instanceId);
        return service;
      });
      assert.equal(await store.getOptOut(phone), undefined);
      resolveManual = true;
      if (scenario === 'suppression-read-unavailable') {
        store.getOptOut = async () => { throw new Error('Synthetic suppression read failure'); };
      }
      if (identityRejectedBeforeAdmission) {
        await assert.rejects(checked.send(instanceId, scenario === 'invalid-e164' ? phone.slice(1) : phone, text), (error: any) =>
          error instanceof CampaignReplyTransportError &&
          error.code === (scenario === 'invalid-e164' ? 'campaign_reply_invalid' : 'campaign_reply_recipient_unverified') &&
          error.status === (scenario === 'invalid-e164' ? 400 : 409) && !error.retryable);
        assert.deepEqual(nativeCalls, []);
        assert.deepEqual(presence, []);
        assert.deepEqual(waits, []);
        assert.deepEqual(auditRows, [], 'identity mismatch must be refused before allowed admission');
        assert.equal(admissionLocks, 1, 'only the separate ordinary send reached admission');
      } else if (scenario === 'hold' || scenario === 'paused' || scenario === 'verified-lid' || countryScope) {
        assert.deepEqual(await checked.send(instanceId, phone, text), { messageId: 'checked-manual-ack' });
        assert.equal(nativeCalls.length, 1);
        assert.equal(nativeCalls[0][0], expectedPn, 'the checked recipient remains the original canonical phone');
        assert.equal(nativeCalls[0][1].text, text);
        assert.deepEqual(presence, ['composing', 'paused']);
        assert.deepEqual(waits, [1000]);
        assert.equal(auditRows.length, 1);
        assert.equal(auditRows[0].status, 'SENT');
        assert.equal(auditRows[0].providerMessageId, 'checked-manual-ack');
        assert.equal(auditRows[0].recipient, expectedPn);
        assert.equal(mappingReads, scenario === 'verified-lid' ? 2 : 0, 'a verified LID must be checked again after typing');
        assert.deepEqual(scopeRecipients, [expectedPn], 'manual resolves only the original canonical contact policy');
        assert.deepEqual(lookupInputs, [[expectedPn]], 'manual lookup never invokes country-rewrite formatting');
      } else if (scenario === 'opted-out-after-typing' || scenario === 'suppression-read-unavailable' ||
        scenario === 'lid-mapping-changed' || scenario === 'optout-during-lid-recheck' || scenario === 'socket-replaced') {
        await assert.rejects(checked.send(instanceId, phone, text), (error: any) =>
          error instanceof CampaignReplyTransportError &&
          error.code === (scenario === 'opted-out-after-typing' || scenario === 'optout-during-lid-recheck' ? 'campaign_reply_opted_out' :
            scenario === 'suppression-read-unavailable' ? 'campaign_reply_transport_unavailable' : 'campaign_reply_recipient_unverified') &&
          error.status === (scenario === 'suppression-read-unavailable' ? 503 : 409));
        assert.deepEqual(presence, ['composing', 'paused']);
        assert.deepEqual(nativeCalls, []);
        assert.equal(auditRows.length, 1);
        assert.equal(auditRows[0].status, 'FAILED');
        assert.equal(auditRows[0].reason, 'send_failed');
        if (scenario === 'opted-out-after-typing' || scenario === 'optout-during-lid-recheck') assert.ok(await store.getOptOut(phone));
        if (scenario === 'lid-mapping-changed' || scenario === 'optout-during-lid-recheck') assert.equal(mappingReads, 2);
      } else {
        await assert.rejects(checked.send(instanceId, phone, text), (error: any) =>
          error?.status === 429 && error.message?.[0]?.code ===
            (scenario === 'recipient-policy' ? 'recipient_suppressed' : scenario === 'quiet-hours' ? 'quiet_hours' :
              scenario === 'verified-lid-recipient-cap' ? 'recipient_rate_limit' : 'instance_rate_limit'));
        assert.deepEqual(nativeCalls, []);
        assert.deepEqual(presence, []);
        assert.equal(auditRows.length, 1);
        assert.equal(auditRows[0].status, 'BLOCKED');
        assert.equal(auditRows[0].recipient, expectedPn);
        if (scenario === 'verified-lid-recipient-cap') assert.equal(mappingReads, 1);
      }
      assert.equal(protectionChecks, 1, 'checked manual reply alone skips the campaign sender-state callback');
      if (!identityRejectedBeforeAdmission) assert.ok(admissionLocks >= 2, 'ordinary and manual admissions retain the per-number transaction lock');
      assert.equal(enqueues, 0);
      assert.equal(workers, 0);
    }

    for (const scenario of ['typing-crosses', 'gate-crosses', 'allowed', 'stalled', 'pause-after-typing', 'reply-after-typing', 'unproven-legacy-footer', 'ordinary-pause-after-typing'] as const) {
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
      const ordinaryQueue = scenario === 'ordinary-pause-after-typing';
      if (scenario === 'pause-after-typing' || ordinaryQueue) (store as any).senderProtection = async () => now > started ? 'paused' : 'allowed';
      if (scenario === 'reply-after-typing') (store as any).followUpDecision = async () => now > started ? 'replied' : 'eligible';
      // These old queued text fixtures have no suffix metadata. For the timing
      // scenarios, an explicit unchanged static footer proves safe recovery;
      // the separate unproven case deliberately inherits the packaged default.
      if (!ordinaryQueue) {
        await store.saveCampaign({ id, name: 'Synthetic', ...(scenario === 'reply-after-typing' ? { followUpOfCampaignId: 'parent' } : {}), audience: { sources: ['imported'], combine: 'OR' }, templates: { en: { text: 'Hello' } }, variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all', defaultDailyCap: 45, routingRules: [], cooldownDays: 2, optOutKeywords: {}, ...(scenario === 'unproven-legacy-footer' ? {} : { optOutLines: { en: defaultOptOutLines.en.text } }) });
        await store.upsertRecipient({ campaignId: id, phone, sources: ['imported'], variables: {}, timezone: 'Europe/Athens', location: { latitude: 37.9838, longitude: 23.7275 } });
        assert.equal(await store.transitionLifecycle(id, 'draft', 'start', [instanceId]), true);
        await store.reserve({ id: 'send-' + scenario, campaignId: id, phone, instanceId, language: 'en', state: 'reserved', createdAt: at, updatedAt: at });
        await store.transition('send-' + scenario, 'reserved', 'dispatching', at);
        await store.recordQueueAdmission('send-' + scenario, queueId, at);
      }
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
      const admittedData = { number: phone, text: 'Synthetic', ...(ordinaryQueue ? { manualCampaignReply: true } : {}) };
      const queued = { id: queueId, attempts: 1, recipient: phone, payload: { kind: 'text', data: { ...admittedData }, ...(ordinaryQueue ? {} : { campaignDailyCap: 45 }) } };
      const gate: any = new NativeSendGate();
      if (scenario !== 'typing-crosses') gate.lastSettledAt = 1;
      const service: any = Object.create(BaileysStartupService.prototype);
      Object.assign(service, {
        instance: { id: instanceId }, stateConnection: { state: 'open' }, nativeSendGate: gate,
        prismaRepository: { $transaction: async (action: any) => action({ $queryRawUnsafe: async () => [] }) }, localSettings: {}, localWebhook: {}, localChatwoot: {},
        logger: { info: () => {}, verbose: () => {}, warn: (...a: any[]) => logs.push(a), error: (...a: any[]) => logs.push(a) },
        configService: { get: (name: string) => name === 'DATABASE' ? { SAVE_DATA: { NEW_MESSAGE: false } } : { ENABLED: false } },
        settingsTemplates: { resolve: async () => ({}) },
        outboundSafety: { preflightBlockCode: () => null, begin: async (...args: any[]) => { admissions++; assert.equal(args[6], undefined, 'queued work cannot acquire the manual capability'); return { allowed: true, delayMs: typingDelay, presence: 'composing', auditId: 'audit' }; }, failed: async (...a: any[]) => failed.push(a), sent: async (...a: any[]) => { auditAcks.push(a); }, uncertain: async () => { throw new Error('must not become uncertain'); } },
        whatsappNumber: async () => [{ exists: true, jid: '306900000001@s.whatsapp.net' }],
        client: { getStatus: () => 'open', presenceSubscribe: async () => {}, sendPresenceUpdate: async (value: string) => { presence.push(value); }, sendMessage: async (...args: any[]) => { sent.push({ args, at: now }); return { key: { id: 'fake-ack' }, message: { conversation: 'Synthetic' }, messageTimestamp: 1 }; } },
        outboundMessageQueue: { claimNext: async () => queued, defer: async (...a: any[]) => deferred.push(a), fail: async (...a: any[]) => { queueFailed.push(a); }, complete: async (...a: any[]) => { completed.push(a); return true; }, snapshot: async () => ({ nextSendAt: null }) },
        prepareMessage: (m: any) => m, sendDataWebhook: () => {},
      });
      Object.assign(service,{sendReadinessGeneration:1,pendingNotificationsSocket:service.client});
      service.instanceMinimumGapMs = () => 1000;
      await service.processOutboundQueue();
      assert.deepEqual(queued.payload.data, admittedData, 'never rewrite the admitted payload');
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
      if (ordinaryQueue) {
        assert.equal(admissions, 1);
        assert.deepEqual(sent, []);
        assert.deepEqual(auditAcks, []);
        assert.deepEqual(completed, []);
        assert.deepEqual(queueFailed, []);
        assert.equal(failed.length, 1);
        assert.deepEqual(deferred, [[queueId, queued, 60000]]);
        assert.deepEqual(waits, [1000, 1000]);
        assert.deepEqual(await store.listSends(id), []);
        continue;
      }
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
