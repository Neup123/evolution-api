import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import Module from 'node:module';
import { test } from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';

import type { PrismaRepository } from '../src/api/repository/repository.service';
import { OutboundMessageQueueService } from '../src/api/services/outbound-message-queue.service';
import { OutboundSafetyService } from '../src/api/services/outbound-safety.service';
import { SettingsTemplateService } from '../src/api/services/settings-template.service';
import { createCampaignInboundHandler } from '../src/campaigns/inbound-events';
import { campaignMediaDispatchEnabled } from '../src/campaigns/media';
import type { CampaignDefinition, CampaignMediaReference, CampaignTemplate } from '../src/campaigns/model';
import { captureCampaignReceipts } from '../src/campaigns/receipt-correlation';
import { PostgresCampaignStorage } from '../src/campaigns/postgres-storage';
import { CampaignPreparedMediaCache } from '../src/campaigns/prepared-media';
import { CampaignDispatchWorker, bindCampaignService, createCoreCampaignTransport, productionCampaignPolicy, runCampaignTickWithLock } from '../src/campaigns/production-dispatch';
import { createCampaignRouter } from '../src/campaigns/router';
import { NativeSendGate } from '../src/utils/native-send-gate';

// Original synthetic 16x16 solid-color, silent 1s H.264 MP4 generated locally;
// fixture needs neither FFmpeg nor Internet at test runtime.
const mp4 = Buffer.from('AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMwbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAlt0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAAAAABAAAAAAHTbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAQABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABfm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAT5zdGJsAAAAvnN0c2QAAAAAAAAAAQAAAK5hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABFUxhdmM2MS4xOS4xMDEgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANGF2Y0MBZAAK/+EAF2dkAAqs2V7ARAAAAwAEAAADABA8SJZYAQAGaOvjyyLA/fj4AAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAABaoAAAAAAAAABhzdHRzAAAAAAAAAAEAAAACAAAgAAAAABRzdHNzAAAAAAAAAAEAAAABAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAACAAAAAQAAABxzdHN6AAAAAAAAAAAAAAACAAACyQAAAAwAAAAUc3RjbwAAAAAAAAABAAADYAAAAGF1ZHRhAAAAWW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRvbwAAABxkYXRhAAAAAQAAAABMYXZmNjEuNy4xMDMAAAAIZnJlZQAAAt1tZGF0AAACrQYF//+p3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NCByMzEwOCAzMWUxOWY5IC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyMyAtIGh0dHA6Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTEgcmVmPTMgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MzoweDExMyBtZT1oZXggc3VibWU9NyBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTE2IGNocm9tYV9tZT0xIHRyZWxsaXM9MSA4eDhkY3Q9MSBjcW09MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29mZnNldD0tMiB0aHJlYWRzPTEgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBpbnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2ludHJhPTAgYmZyYW1lcz0zIGJfcHlyYW1pZD0yIGJfYWRhcHQ9MSBiX2JpYXM9MCBkaXJlY3Q9MSB3ZWlnaHRiPTEgb3Blbl9nb3A9MCB3ZWlnaHRwPTIga2V5aW50PTI1MCBrZXlpbnRfbWluPTIgc2NlbmVjdXQ9NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD00MCByYz1jcmYgbWJ0cmVlPTEgY3JmPTIzLjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAwAIAAAAAUZYiEABT//uzafgU24pb51s18RacAAAAIQZohbEEv/uA=', 'base64');
function blankPdf(): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources << >> /Contents 4 0 R >>',
    '<< /Length 0 >>\nstream\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += String(index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const xref = Buffer.byteLength(pdf);
  pdf += 'xref\n0 ' + offsets.length + '\n0000000000 65535 f \n' +
    offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(pdf);
}

test('campaign media immutable primary and inbound guarded native journey', async (t) => {
  // The actual reviewed capability controls admission. Do not monkeypatch it,
  // inject a special test bypass, or make a disabled draft claim connected PASS.
  if (!campaignMediaDispatchEnabled()) {
    t.skip('Connected media journey NOT_RUN: reviewed media capability remains disabled');
    return;
  }
  const database = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(database, 'CAMPAIGNS_TEST_DATABASE_URL is required');
  assert.equal(process.env.DATABASE_CONNECTION_URI, database, 'Only the disposable CI database may be used');
  assert.equal(process.env.DATABASE_PROVIDER, 'postgresql');
  const dbUrl = new URL(database);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(dbUrl.hostname), 'Disposable loopback PostgreSQL only');
  assert.equal(dbUrl.pathname, '/campaigns_test', 'Never connect to a production or arbitrary database');
  const db = new PrismaClient({ datasourceUrl: database });
  const reader = new PrismaClient({ datasourceUrl: database });
  const pool = new Pool({ connectionString: database, max: 4 });
  const repository = db as unknown as PrismaRepository;
  const store = new PostgresCampaignStorage(db);
  const reopened = new PostgresCampaignStorage(reader);
  const marker = randomUUID();
  const senderAccount = '12025550169@s.whatsapp.net';
  const jid = (phone: string) => phone.slice(1) + '@s.whatsapp.net';
  const at = Date.parse('2026-01-05T12:00:00.000Z'); // Monday afternoon in Athens.
  const allowedAssets = [
    { language: 'en', type: 'image', fileName: 'fixture-' + marker + '.png', mimeType: 'image/png',
      bytes: await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer() },
    { language: 'he', type: 'video', fileName: 'fixture-' + marker + '.mp4', mimeType: 'video/mp4', bytes: mp4 },
    { language: 'el', type: 'document', fileName: 'fixture-' + marker + '.pdf', mimeType: 'application/pdf', bytes: blankPdf() },
  ] as const;
  const footers = { en: 'To opt out, reply STOP.', he: 'להסרה, השיבו הסר.', el: 'Για εξαίρεση, απαντήστε παύση.' };
  const labels = { en: 'Hello', he: 'שלום', el: 'Γεια' };
  const inboundLabels = { en: 'Thanks', he: 'תודה', el: 'Ευχαριστώ' };
  const primary = [
    { phone: '+12025550160', requestedLanguage: 'en', language: 'en', firstName: 'One' },
    { phone: '+12025550161', requestedLanguage: 'fr', language: 'en', firstName: 'Fallback' },
    { phone: '+12025550162', requestedLanguage: 'he', language: 'he', firstName: 'Three' },
    { phone: '+12025550163', requestedLanguage: 'el', language: 'el', firstName: 'Four' },
    { phone: '+12025550164', requestedLanguage: 'en', language: 'en', firstName: 'Unknown' },
  ] as const;
  const unknownPhone = primary[4].phone;
  const inboundPhone = '+12025550165';
  const auth = { apikey: 'synthetic-only' };
  const headers = { ...auth, 'Content-Type': 'application/json' };
  const assetIds: string[] = [];
  let campaignId: string | undefined;
  let senderId: string | undefined;
  let templateId: string | undefined;
  const logErrors: unknown[] = [];
  const prepCalls: Array<{ kind: string; keyByte: number }> = [];
  const nativeCalls: Array<{ recipient: string; kind: string; caption: string; keyByte: number; messageId?: string }> = [];

  // Actual Baileys content/forward encoder, but only a fake provider media
  // preparation; no provider socket/upload, URL fetch, real recipient or file download.
  const originalLoad = (Module as any)._load;
  const { generateWAMessageContent } = require('baileys');
  (Module as any)._load = function (request: string, ...args: any[]) {
    if (request === 'minio' || request.endsWith('/server.module')) return {};
    const result = originalLoad.call(this, request, ...args);
    if (request === 'baileys') return {
      ...result,
      getUrlInfo: async () => { throw new Error('Campaign media must not fetch URL previews'); },
      prepareWAMessageMedia: async (content: any) => {
        const type = ['image', 'video', 'document'].find(kind => Buffer.isBuffer(content[kind]));
        assert.ok(type, 'Prepared campaign media must use validated local bytes, never a URL');
        const kind = type + 'Message', input = content[type] as Buffer;
        const keyByte = prepCalls.length + 1;
        prepCalls.push({ kind, keyByte });
        return { [kind]: {
          url: 'https://synthetic.invalid/media/' + keyByte, directPath: '/synthetic/' + keyByte,
          mediaKey: Buffer.alloc(32, keyByte), fileSha256: createHash('sha256').update(input).digest(),
          fileEncSha256: Buffer.alloc(32, 99), fileLength: input.length,
        } };
      },
    };
    return result;
  };
  let BaileysStartupService: any;
  try {
    ({ BaileysStartupService } = require('../src/api/integrations/channel/whatsapp/whatsapp.baileys.service'));
  } finally {
    (Module as any)._load = originalLoad;
  }

  const originalDispatch = process.env.CAMPAIGN_DISPATCH_ENABLED;
  // Ordinary worker configuration, in only the guarded disposable test process.
  // This is NOT a campaign-media capability override.
  process.env.CAMPAIGN_DISPATCH_ENABLED = 'true';
  t.mock.timers.enable({ apis: ['Date'], now: at });
  const source = {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: senderId ? [{
      id: senderId, connected: true, campaignsAllowed: true, usedToday: 0, region: '+30',
      languages: ['en', 'he', 'el'], warmup: { startedAt: '2025-01-01T00:00:00.000Z', dailyCaps: [20] },
    }] : [] }),
    contextFor: async (phone: string) => {
      const row = senderId && await reader.recipientEngagement.findUnique({
        where: { instanceId_recipient: { instanceId: senderId, recipient: jid(phone) } },
      });
      return { region: '+30', countryLanguage: 'fr', engagementByInstance: row && senderId ? {
        [senderId]: { lastInboundAt: row.lastInboundAt?.toISOString(), lastOutreachAt: row.lastOutreachAt?.toISOString() },
      } : {} };
    },
  };
  const app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignRouter(store, source, (req, res, next) =>
    req.get('apikey') === 'synthetic-only' ? next() : res.sendStatus(401)));
  const server = app.listen(0, '127.0.0.1');
  let testFailed = false;
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const endpoint = 'http://127.0.0.1:' + address.port + '/campaigns';
    const sender = await db.instance.create({ data: { name: 'synthetic-media-activation-' + marker } });
    senderId = sender.id;
    const settings = await db.settingsTemplate.create({ data: {
      name: 'synthetic-media-activation-template-' + marker,
      settings: {
        campaigns: { allowed: true, region: '+30', languages: ['en', 'he', 'el'],
          warmup: { startedAt: '2025-01-01T00:00:00.000Z', dailyCaps: [20] } },
        automationSafety: { outreach: { enabled: true } },
      },
    } });
    templateId = settings.id;
    await db.settingsTemplateBinding.create({ data: { instanceId: sender.id, templateId: settings.id, scope: 'instance', target: '' } });

    const refs = {} as Record<keyof typeof footers, CampaignMediaReference>;
    const templates: Record<string, CampaignTemplate> = {}, inboundTemplates: Record<string, CampaignTemplate> = {};
    for (const asset of allowedAssets) {
      const form = new FormData();
      form.append('type', asset.type);
      form.append('file', new Blob([Uint8Array.from(asset.bytes)], { type: asset.mimeType }), asset.fileName);
      const upload = await fetch(endpoint + '/media', { method: 'POST', headers: auth, body: form });
      assert.equal(upload.status, 201, 'Actual immutable upload validator must accept the synthetic ' + asset.type);
      const { media } = await upload.json() as { media: CampaignMediaReference };
      assetIds.push(media.id);
      refs[asset.language] = media;
      assert.deepEqual(await reopened.getCampaignMedia(media.id), { reference: media, bytes: asset.bytes });
      assert.equal(media.sha256, createHash('sha256').update(asset.bytes).digest('hex'));
      templates[asset.language] = { type: asset.type, media, text: labels[asset.language] + ' {{first_name}}\n' + footers[asset.language] };
      // The exact same immutable asset/language is reused in the inbound mode.
      inboundTemplates[asset.language] = { type: asset.type, media, text: inboundLabels[asset.language] + ' {{first_name}}\n' + footers[asset.language] };
    }
    assert.equal(new Set(assetIds).size, 3);
    const definition = {
      name: 'Synthetic media activation ' + marker, audience: { sources: ['imported'], combine: 'OR' },
      templates, inboundTrigger: { messageMode: 'different', delayMinutes: 5, existing: false, newRecipients: true, templates: inboundTemplates },
      variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all', defaultDailyCap: 20,
      routingRules: [], cooldownDays: 0, optOutKeywords: {},
    };
    const create = await fetch(endpoint + '/create', { method: 'POST', headers, body: JSON.stringify(definition) });
    assert.equal(create.status, 201);
    campaignId = (await create.json() as CampaignDefinition).id;
    const draftUrl = endpoint + '/' + campaignId;
    const saved = (await reopened.getCampaign(campaignId))!;
    assert.deepEqual(saved.templates, templates);
    assert.deepEqual(saved.inboundTrigger?.templates, inboundTemplates);
    const imported = await fetch(draftUrl + '/recipients/import', { method: 'POST', headers, body: JSON.stringify({
      recipients: primary.map(person => ({
        phone: person.phone, explicitLanguage: person.requestedLanguage, variables: { first_name: person.firstName },
        timezone: 'Europe/Athens', location: { latitude: 37.9838, longitude: 23.7275 },
      })),
    }) });
    assert.equal(imported.status, 200);
    assert.equal((await imported.json()).imported, primary.length);
    const preview = await fetch(draftUrl + '/preview', { headers });
    assert.equal(preview.status, 200);
    const plan = await preview.json() as { assignedCount: number; assignments: Array<{ phone: string; language?: string; template?: CampaignTemplate }> };
    assert.equal(plan.assignedCount, primary.length);
    for (const person of primary) {
      const row = plan.assignments.find(item => item.phone === person.phone);
      assert.equal(row?.language, person.language);
      assert.deepEqual(row?.template?.media, refs[person.language]);
      assert.equal(row?.template?.text, labels[person.language] + ' ' + person.firstName + '\n' + footers[person.language]);
    }
    assert.deepEqual(await reopened.listSends(campaignId), []);
    assert.deepEqual(prepCalls, []);
    assert.deepEqual(nativeCalls, []);

    // Deliberate same-length BYTEA corruption only in this exact disposable fixture.
    // The authoritative digest/descriptor remain unchanged; metadata, preview and
    // locked lifecycle must reject instead of trusting a matching length/hash column.
    const corruptAsset = allowedAssets[1], corrupted = Buffer.from(corruptAsset.bytes);
    corrupted[corrupted.length - 1] ^= 1;
    const setBytes = (bytes: Buffer) => db.$executeRawUnsafe('UPDATE campaigns.media_assets SET content=$1::bytea WHERE id=$2',
      bytes, refs.he.id);
    const activationKey = 'activation-' + marker;
    const startHeaders = { ...headers, 'Idempotency-Key': activationKey };
    async function withCorruptAsset(check: () => Promise<void>) {
      assert.equal(await setBytes(corrupted), 1);
      try { await check(); }
      finally { assert.equal(await setBytes(corruptAsset.bytes), 1); }
    }
    await withCorruptAsset(async () => {
      assert.equal((await fetch(endpoint + '/media/' + refs.he.id, { headers: auth })).status, 404);
      const badPreview = await fetch(draftUrl + '/preview', { headers });
      assert.equal(badPreview.status, 409);
      assert.equal((await badPreview.json()).reason, 'invalid_media_reference');
      const refused = await fetch(draftUrl + '/start', { method: 'POST', headers: startHeaders });
      assert.equal(refused.status, 409);
      assert.equal((await refused.json()).reason, 'campaign_media_asset_unavailable');
      assert.equal(await reopened.getLifecycle(campaignId!), 'draft');
    });
    const start = await fetch(draftUrl + '/start', { method: 'POST', headers: startHeaders });
    assert.equal(start.status, 200);
    assert.equal((await start.json()).state, 'running');
    assert.equal(await reopened.getLifecycle(campaignId), 'running');
    // The original idempotent start key, and a resume of the already sealed
    // definition, must still establish exact current asset bytes before success.
    await withCorruptAsset(async () => {
      const replay = await fetch(draftUrl + '/start', { method: 'POST', headers: startHeaders });
      assert.equal(replay.status, 409);
      assert.equal((await replay.json()).reason, 'campaign_media_asset_unavailable');
    });
    const pause = await fetch(draftUrl + '/pause', { method: 'POST', headers });
    assert.equal(pause.status, 200);
    await withCorruptAsset(async () => {
      const resume = await fetch(draftUrl + '/resume', { method: 'POST', headers });
      assert.equal(resume.status, 409);
      assert.equal((await resume.json()).reason, 'campaign_media_asset_unavailable');
      assert.equal(await reopened.getLifecycle(campaignId!), 'paused');
    });
    const resumed = await fetch(draftUrl + '/resume', { method: 'POST', headers });
    assert.equal(resumed.status, 200);
    assert.equal((await resumed.json()).state, 'running');

    const safety = new OutboundSafetyService(repository, (instanceId, tx) =>
      new PostgresCampaignStorage(tx ?? repository).senderProtection(instanceId));
    const service = Object.create(BaileysStartupService.prototype);
    Object.assign(service, {
      instance: { ...sender, wuid: senderAccount }, stateConnection: { state: 'open' }, nativeSendGate: new NativeSendGate(),
      mediaPreparationGate: new NativeSendGate(), campaignPreparedMedia: new CampaignPreparedMediaCache(), campaignMediaConnections: new WeakMap(),
      prismaRepository: repository, localSettings: {}, localWebhook: {}, localChatwoot: {},
      configService: { get: (name: string) => name === 'DATABASE' ? { SAVE_DATA: { NEW_MESSAGE: false } } : { ENABLED: false, ENABLE: false } },
      logger: { info: () => {}, verbose: () => {}, warn: (...args: unknown[]) => logErrors.push(args), error: (...args: unknown[]) => logErrors.push(args) },
      settingsTemplates: new SettingsTemplateService(repository), outboundSafety: safety,
      outboundMessageQueue: new OutboundMessageQueueService(repository),
      whatsappNumber: async ({ numbers: [phone] }: { numbers: string[] }) => [{
        exists: true, jid: phone.endsWith('@s.whatsapp.net') ? phone : phone.replace(/^\+/, '') + '@s.whatsapp.net',
      }],
      client: {
        user: { id: senderAccount }, getStatus: () => 'open', ws: { isOpen: true },
        registerConnectionEndHandler: (_handler: (...args: unknown[]) => void) => {},
        registerSocketEndHandler: (_handler: (...args: unknown[]) => void) => {},
        waUploadToServer: async () => { throw new Error('No external provider upload in the fixture'); },
        relayMessage: async () => { throw new Error('No alternate native transport in the fixture'); },
        presenceSubscribe: async () => {}, sendPresenceUpdate: async () => {},
        sendMessage: async (recipient: string, content: any) => {
          assert.ok(content.forward && !Object.hasOwn(content, 'text'), 'Use the exact native prepared media forward, never text fallback');
          const generated = await generateWAMessageContent(content, {
            upload: async () => { throw new Error('Native forward must not re-upload the media'); },
            getUrlInfo: async () => { throw new Error('No URL preview fetch'); },
          });
          const kind = ['imageMessage', 'videoMessage', 'documentMessage'].find(key => generated[key]);
          assert.ok(kind, 'Actual Baileys encoder preserves the media component');
          const component = generated[kind];
          const call = { recipient, kind, caption: component.caption, keyByte: component.mediaKey[0] } as typeof nativeCalls[number];
          nativeCalls.push(call);
          if (recipient === jid(unknownPhone)) throw new Error('Synthetic native acknowledgement lost after invocation');
          call.messageId = 'synthetic-media-ack-' + marker + '-' + nativeCalls.length;
          return { key: { id: call.messageId, remoteJid: recipient, fromMe: true }, message: generated, messageTimestamp: 1 };
        },
      },
      prepareMessage: (message: unknown) => message, sendDataWebhook: () => {},
      startOutboundQueueWorker: () => { throw new Error('Campaign media must not start a queue worker'); },
      scheduleNextOutboundQueueRun: () => { throw new Error('Campaign media must not schedule queue delivery'); },
    });

    // Simulate the 7.4 pending-notifications observation for this exact socket.
    service.sendReadinessGeneration = 1;
    service.pendingNotificationsSocket = service.client;
    assert.equal(service.isSendReady(), true);

    // Production inbound callback and normal engagement writer, not a manually
    // inserted trigger or fictional relationship. Existing worker waits for dueAt.
    await safety.recordActivity(sender.id, jid(inboundPhone), false, new Date(at));
    const inbound = createCampaignInboundHandler({
      storage: store, resolveInstanceId: async name => (await db.instance.findUnique({ where: { name }, select: { id: true } }))?.id,
      reconcileReceipts: async () => {}, warn: message => logErrors.push(message),
    });
    const inboundEvent = { key: { id: 'synthetic-inbound-' + marker, fromMe: false, remoteJid: jid(inboundPhone) },
      messageTimestamp: Math.floor(at / 1000), message: { conversation: 'Synthetic hello' } };
    await inbound('messages.upsert', inboundEvent, '', sender.name);
    await inbound('messages.upsert', inboundEvent, '', sender.name); // Stable inbound replay, one durable trigger.
    const pending = await reopened.pendingInboundTriggers(campaignId);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].phone, inboundPhone);
    assert.equal(pending[0].instanceId, sender.id);
    assert.equal(Date.parse(pending[0].dueAt), at + 5 * 60000);
    const supply = await fetch(draftUrl + '/inbound-trigger/recipient', { method: 'PUT', headers, body: JSON.stringify({
      phone: inboundPhone, explicitLanguage: 'he', variables: { first_name: 'Inbound' },
      timezone: 'Europe/Athens', location: { latitude: 37.9838, longitude: 23.7275 },
    }) });
    assert.equal(supply.status, 204);
    assert.deepEqual((await reopened.listRecipients(campaignId)).find(person => person.phone === inboundPhone)?.sources, ['inbound-trigger']);

    // The real PostgreSQL advisory lock and production dispatch worker execute
    // the actual native media path with current reservation/protection guards.
    const worker = new CampaignDispatchWorker(store, source,
      createCoreCampaignTransport(async instanceId => instanceId === sender.id ? bindCampaignService(service) : undefined),
      productionCampaignPolicy());
    for (let index = 0; index < primary.length; index++) {
      t.mock.timers.setTime(at + (index + 1) * 20000);
      await runCampaignTickWithLock(pool, worker);
    }
    assert.equal(nativeCalls.length, primary.length, JSON.stringify(logErrors));
    assert.equal((await reopened.pendingInboundTriggers(campaignId)).length, 1, 'Inbound send waits until the real due time');
    assert.equal(nativeCalls.some(call => call.recipient === jid(inboundPhone)), false);
    t.mock.timers.setTime(at + 6 * 60000);
    await runCampaignTickWithLock(pool, worker);
    assert.equal(nativeCalls.length, primary.length + 1, JSON.stringify(logErrors));
    assert.deepEqual(await reopened.pendingInboundTriggers(campaignId), []);
    t.mock.timers.setTime(at + 7 * 60000);
    await runCampaignTickWithLock(pool, worker);
    assert.equal(nativeCalls.length, primary.length + 1, 'Unknown native result is not retried on a later tick');
    assert.equal(nativeCalls.filter(call => call.recipient === jid(unknownPhone)).length, 1);

    // Independent expected language/caption/kind. Provider preparation is once
    // per immutable reference on this same valid sender/socket generation;
    // recipient names and inbound alternate captions are never shared cache state.
    const expected = [...primary.map(person => ({ phone: person.phone, language: person.language,
      caption: labels[person.language] + ' ' + person.firstName + '\n' + footers[person.language] })),
      { phone: inboundPhone, language: 'he' as const, caption: inboundLabels.he + ' Inbound\n' + footers.he }];
    assert.deepEqual(prepCalls.map(call => call.kind).sort(), ['documentMessage', 'imageMessage', 'videoMessage']);
    for (const item of expected) {
      const call = nativeCalls.find(row => row.recipient === jid(item.phone))!;
      assert.ok(call);
      const kind = refs[item.language].type + 'Message';
      assert.equal(call.kind, kind);
      assert.equal(call.caption, item.caption);
      assert.equal(call.caption.split(footers[item.language]).length - 1, 1);
      assert.equal(call.keyByte, prepCalls.find(row => row.kind === kind)?.keyByte);
    }
    assert.equal(await reader.outboundMessageQueue.count({ where: { instanceId: sender.id } }), 0);

    const sends = await reopened.listSends(campaignId);
    assert.equal(sends.length, expected.length);
    const audits = await reader.outboundMessageAudit.findMany({ where: { instanceId: sender.id } });
    assert.equal(audits.length, expected.length, 'Same-admission revalidation creates no second audit');
    const provenance = await reader.$queryRawUnsafe<Array<{ sendId: string; auditId: string; instanceId: string; mediaReferenceId: string; mediaSha256: string }>>(
      'SELECT send_id AS "sendId", audit_id AS "auditId", instance_id AS "instanceId", media_reference_id AS "mediaReferenceId", media_sha256 AS "mediaSha256" FROM campaigns.media_audit_provenance WHERE instance_id=$1', sender.id);
    assert.equal(provenance.length, expected.length, 'One private durable provenance mapping per original outbound audit');
    const results = await fetch(draftUrl + '/results', { headers });
    assert.equal(results.status, 200);
    const resultRows = (await results.json()).rows as Array<Record<string, unknown>>;
    for (const item of expected) {
      const send = sends.find(row => row.phone === item.phone)!;
      const call = nativeCalls.find(row => row.recipient === jid(item.phone))!;
      assert.ok(send && call);
      assert.equal(send.instanceId, sender.id);
      assert.equal(send.language, item.language);
      assert.equal(send.source, item.phone === inboundPhone ? 'inbound-trigger' : undefined);
      assert.equal(send.mediaReferenceId, refs[item.language].id);
      assert.equal(send.mediaSha256, refs[item.language].sha256);
      assert.equal(send.queueId, undefined);
      const originalLinks = provenance.filter(row => row.sendId === send.id);
      assert.equal(originalLinks.length, 1, 'One exact original campaign-media reservation provenance');
      const link = originalLinks[0];
      assert.equal(link.instanceId, sender.id);
      assert.equal(link.mediaReferenceId, send.mediaReferenceId);
      assert.equal(link.mediaSha256, send.mediaSha256);
      const audit = audits.find(row => row.id === link.auditId)!;
      assert.ok(audit);
      const result = resultRows.find(row => row.phone === item.phone)!;
      assert.ok(result);
      assert.equal(result.mediaReferenceId, send.mediaReferenceId);
      assert.equal(result.mediaSha256, send.mediaSha256);
      assert.equal(result.contentRevision, send.contentRevision ?? null);
      assert.equal(result.messageId, send.messageId ?? null);
      assert.equal(Object.hasOwn(result, 'bytes'), false);
      assert.equal(Object.hasOwn(result, 'fileName'), false);
      assert.equal(audit.recipient, jid(item.phone));
      if (item.phone === unknownPhone) {
        assert.equal(send.state, 'uncertain');
        assert.equal(send.messageId, undefined);
        assert.equal(audit.status, 'FAILED');
        assert.equal(audit.reason, 'delivery_unknown');
        assert.equal(audit.providerMessageId, null);
      } else {
        assert.equal(send.state, 'sent');
        assert.equal(send.messageId, call.messageId);
        assert.equal(audit.status, 'SENT');
        assert.equal(audit.providerMessageId, call.messageId);
        assert.ok(audit.sentAt);
        assert.ok(send.sentAt);
      }
    }

    // One synthetic actual-provider-shape receipt traverses normal correlation
    // using the durable campaign send/instance/phone + same original provider ID.
    const confirmed = sends.find(row => row.phone === primary[1].phone)!;
    await captureCampaignReceipts(store, sender.id, 'messages.update',
      { instanceId: sender.id, keyId: confirmed.messageId, remoteJid: jid(confirmed.phone), fromMe: true, status: 'DELIVERY_ACK' },
      new Date().toISOString());
    const receipt = (await reopened.listPendingCampaignReceipts(100)).find(row =>
      row.instanceId === sender.id && row.messageId === confirmed.messageId);
    assert.ok(receipt);
    assert.equal(await reopened.applyCampaignReceipt(receipt.id, confirmed.phone), true);
    const readback = (await reopened.listSends(campaignId)).find(row => row.id === confirmed.id)!;
    assert.equal(readback.state, 'delivered');
    assert.equal(readback.messageId, confirmed.messageId);
  } catch (error) {
    testFailed = true;
    throw error;
  } finally {
    let cleanupError: unknown;
    try {
      server.close();
      t.mock.timers.reset();
      if (originalDispatch === undefined) delete process.env.CAMPAIGN_DISPATCH_ENABLED;
      else process.env.CAMPAIGN_DISPATCH_ENABLED = originalDispatch;
      if (senderId) {
        await db.$executeRawUnsafe('DELETE FROM campaigns.receipt_inbox WHERE instance_id=$1', senderId);
        await db.$executeRawUnsafe('DELETE FROM campaigns.sender_receipt_inbox WHERE instance_id=$1', senderId);
        await db.outboundMessageQueue.deleteMany({ where: { instanceId: senderId } });
        await db.outboundMessageAudit.deleteMany({ where: { instanceId: senderId } });
        await db.recipientEngagement.deleteMany({ where: { instanceId: senderId } });
      }
      if (campaignId) {
        await db.$executeRawUnsafe('DELETE FROM campaigns.inbound_triggers WHERE campaign_id=$1', campaignId);
        await db.$executeRawUnsafe('DELETE FROM campaigns.sends WHERE campaign_id=$1', campaignId);
        await db.$executeRawUnsafe('DELETE FROM campaigns.recipients WHERE campaign_id=$1', campaignId);
        // Stable start/import requests own a FK to this exact synthetic campaign.
        await db.$executeRawUnsafe('DELETE FROM campaigns.requests WHERE campaign_id=$1', campaignId);
        await db.$executeRawUnsafe('DELETE FROM campaigns.definitions WHERE id=$1', campaignId);
      }
      for (const id of assetIds) await db.$executeRawUnsafe('DELETE FROM campaigns.media_assets WHERE id=$1', id);
      if (senderId) await db.instance.delete({ where: { id: senderId } });
      if (templateId) await db.settingsTemplate.delete({ where: { id: templateId } });
    } catch (error) {
      cleanupError = error;
    } finally {
      try {
        await Promise.all([db.$disconnect(), reader.$disconnect(), pool.end()]);
      } catch (error) {
        cleanupError ??= error;
      }
    }
    if (cleanupError !== undefined) {
      if (testFailed) t.diagnostic('Synthetic fixture cleanup also failed; original test failure retained.');
      else throw cleanupError;
    }
  }
});
