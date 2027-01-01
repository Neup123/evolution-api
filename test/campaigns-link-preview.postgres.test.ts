import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import Module from 'node:module';
import { test } from 'node:test';
import express from 'express';
import sharp from 'sharp';

import { PrismaClient } from '@prisma/client';
import type { PrismaRepository } from '../src/api/repository/repository.service';
import { OutboundMessageQueueService } from '../src/api/services/outbound-message-queue.service';
import { OutboundSafetyService } from '../src/api/services/outbound-safety.service';
import { SettingsTemplateService } from '../src/api/services/settings-template.service';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { CampaignMediaAssetUnavailableError, campaignMediaDispatchEnabled, validateCampaignMediaUpload } from '../src/campaigns/media';
import { CampaignMediaCapacityError, defaultCampaignMediaStorageLimits } from '../src/campaigns/media-capacity';
import type { CampaignDefinition, CampaignRecipient } from '../src/campaigns/model';
import { PostgresCampaignStorage } from '../src/campaigns/postgres-storage';
import { bindCampaignService, createCoreCampaignTransport, productionCampaignPolicy } from '../src/campaigns/production-dispatch';
import { queuedCampaignWindowDecision } from '../src/campaigns/queue-window';
import { createCampaignRouter } from '../src/campaigns/router';
import { NativeSendGate } from '../src/utils/native-send-gate';

test('saved per-language preview policies survive campaign admission, PostgreSQL queue and actual Baileys content generation', async (t) => {
  const database = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(database, 'CAMPAIGNS_TEST_DATABASE_URL is required');
  assert.equal(process.env.DATABASE_CONNECTION_URI, database, 'Only the disposable CI database may be used');
  assert.equal(process.env.DATABASE_PROVIDER, 'postgresql');
  const db = new PrismaClient({ datasourceUrl: database });
  const reader = new PrismaClient({ datasourceUrl: database });
  const repository = db as unknown as PrismaRepository;
  const store = new PostgresCampaignStorage(db);
  const reopened = new PostgresCampaignStorage(reader);

  const marker = randomUUID();
  const url = 'https://example.invalid/synthetic?choice=one';
  const plainText = 'Visit ' + url;
  const metadata = { 'matched-text': url, 'canonical-url': url, title: 'Synthetic preview title',
    description: 'Synthetic preview description' };
  const lookupCalls: string[] = [];
  const originalLoad = (Module as any)._load;
  const { generateWAMessageContent } = require('baileys');
  // Same real-service import seam as the existing disposable Baileys queue journeys.
  // Never connect a socket or fetch URL metadata over the network.
  (Module as any)._load = function (request: string, ...args: any[]) {
    if (request === 'minio' || request.endsWith('/server.module')) return {};
    const result = originalLoad.call(this, request, ...args);
    if (request === 'baileys') return {
      ...result,
      getUrlInfo: async (target: string) => {
        lookupCalls.push(target);
        assert.equal(target, url, 'The exact authored URL must reach the metadata resolver');
        return metadata;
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

  const app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignRouter(store, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
  }, (req, res, next) => req.get('apikey') === 'synthetic-only' ? next() : res.sendStatus(401)));
  const server = app.listen(0, '127.0.0.1');
  const originalDispatch = process.env.CAMPAIGN_DISPATCH_ENABLED;
  process.env.CAMPAIGN_DISPATCH_ENABLED = 'true'; // Isolated fixture only.
  const at = Date.parse('2026-01-05T12:00:00.000Z'); // Monday, inside the Athens window.
  t.mock.timers.enable({ apis: ['Date'], now: at });
  let campaignId: string | undefined;
  let templateId: string | undefined;
  const ids: string[] = [];
  const jid = (phone: string) => phone.replace(/^\+/, '') + '@s.whatsapp.net';
  const errors: unknown[] = [];
  const phones = ['+12025550190', '+12025550191'];
  const probePhone = '+12025550192';

  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const endpoint = 'http://127.0.0.1:' + address.port + '/campaigns';
    const headers = { apikey: 'synthetic-only', 'Content-Type': 'application/json' };
    const initialTemplates = { en: { text: plainText, linkPreview: false }, el: { text: plainText, linkPreview: true } };
    const finalTemplates = { en: { text: plainText, linkPreview: true }, el: { text: plainText, linkPreview: false } };
    const create = await fetch(endpoint + '/create', { method: 'POST', headers, body: JSON.stringify({
      name: 'Synthetic plain URL ' + marker, audience: { sources: ['imported'], combine: 'OR' },
      templates: initialTemplates, variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all',
      defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {},
    }) });
    assert.equal(create.status, 201);
    campaignId = (await create.json() as CampaignDefinition).id;
    assert.ok(campaignId);
    const draftUrl = endpoint + '/' + campaignId;
    assert.deepEqual((await (await fetch(draftUrl, { headers })).json()).templates, initialTemplates);
    assert.deepEqual((await reopened.getCampaign(campaignId))?.templates, initialTemplates);
    const patch = (templates: unknown) => fetch(draftUrl, { method: 'PATCH', headers, body: JSON.stringify({ templates }) });
    assert.equal((await patch({ ...finalTemplates, en: { ...finalTemplates.en, linkPreview: 'true' } })).status, 400);
    assert.equal((await patch({ ...finalTemplates, en: { ...finalTemplates.en,
      buttons: [{ id: 'no-card', label: 'No interactive preview' }] } })).status, 400);
    assert.deepEqual((await reopened.getCampaign(campaignId))?.templates, initialTemplates);
    assert.equal((await patch(finalTemplates)).status, 200);
    assert.deepEqual((await (await fetch(draftUrl, { headers })).json()).templates, finalTemplates);
    assert.deepEqual((await reopened.getCampaign(campaignId))?.templates, finalTemplates);

    const senders = await Promise.all(['enabled', 'disabled'].map((suffix) =>
      db.instance.create({ data: { name: 'synthetic-preview-' + suffix + '-' + marker } })));
    ids.push(...senders.map(sender => sender.id));
    const settings = await db.settingsTemplate.create({ data: {
      name: 'synthetic-preview-template-' + marker,
      settings: { campaigns: { allowed: true, region: '', languages: [],
        warmup: { startedAt: '2025-01-01T00:00:00Z', dailyCaps: [10] } },
        automationSafety: { outreach: { enabled: true } } },
    } });
    templateId = settings.id;
    for (const instanceId of ids)
      await db.settingsTemplateBinding.create({ data: { instanceId, templateId: settings.id, scope: 'instance', target: '' } });

    const recipients: CampaignRecipient[] = phones.map(phone => ({
      campaignId: campaignId!, phone, sources: ['imported'], variables: {}, timezone: 'Europe/Athens',
      location: { latitude: 37.9838, longitude: 23.7275 },
    }));
    for (const recipient of recipients) await store.upsertRecipient(recipient);
    assert.equal(await store.transitionLifecycle(campaignId, 'draft', 'start', ids), true);
    const campaign = (await reopened.getCampaign(campaignId))!;
    const sent: { instanceId: string; recipient: string; content: any; generated: any }[] = [];
    function connection(instance: { id: string; name: string }) {
      const service = Object.create(BaileysStartupService.prototype);
      const safety = new OutboundSafetyService(repository, (instanceId, tx) =>
        new PostgresCampaignStorage(tx ?? repository).senderProtection(instanceId));
      Object.assign(service, {
        instance, stateConnection: { state: 'open' }, nativeSendGate: new NativeSendGate(),
        prismaRepository: repository, localSettings: {}, localWebhook: {}, localChatwoot: {},
        configService: { get: (name: string) => name === 'DATABASE' ? { SAVE_DATA: { NEW_MESSAGE: false } } : { ENABLED: false } },
        logger: { info: () => {}, verbose: () => {}, warn: (...args: unknown[]) => errors.push(args), error: (...args: unknown[]) => errors.push(args) },
        settingsTemplates: new SettingsTemplateService(repository), outboundSafety: safety,
        outboundMessageQueue: new OutboundMessageQueueService(repository),
        whatsappNumber: async ({ numbers: [phone] }: { numbers: string[] }) => [{ exists: true, jid: jid(phone) }],
        client: { getStatus: () => 'open', sendMessage: async (recipient: string, content: any) => {
          assert.ok(Object.hasOwn(content, 'linkPreview'), 'Campaign transport must be explicit, not Baileys auto-preview undefined');
          assert.notEqual(content.linkPreview, undefined);
          const generated = await generateWAMessageContent(content, {
            getUrlInfo: async () => { throw new Error('Undefined automatic metadata lookup is not allowed in a campaign'); },
          });
          sent.push({ instanceId: instance.id, recipient, content, generated });
          return { key: { id: 'synthetic-preview-' + instance.id }, message: generated, messageTimestamp: 1 };
        } },
        prepareMessage: (message: unknown) => message, sendDataWebhook: () => {},
        startOutboundQueueWorker: () => {}, scheduleNextOutboundQueueRun: () => {},
      });
      // The isolated transport fixture starts after observed offline catch-up.
      Object.assign(service,{sendReadinessGeneration:1,pendingNotificationsSocket:service.client});
      return { service, safety };
    }

    const connections = new Map(senders.map(sender => [sender.id, connection(sender)]));
    const dispatcher = new CampaignDispatcher(store,
      createCoreCampaignTransport(async instanceId => bindCampaignService(connections.get(instanceId)!.service)),
      productionCampaignPolicy());
    const languages = ['en', 'el'] as const;
    for (const [index, sender] of senders.entries()) {
      // Occupy the ordinary safety slot so the actual campaign text path enqueues.
      const safety = connections.get(sender.id)!.safety;
      const occupancy = await safety.begin(sender.id, jid(probePhone), { conversation: 'Synthetic occupancy' });
      assert.equal(occupancy.allowed, true);
      if (!occupancy.allowed) throw new Error('Unable to stage a normal queue admission');
      try {
        assert.equal(await dispatcher.dispatch(campaign, recipients[index], { region: '+30', countryLanguage: languages[index] }, [{
          id: sender.id, connected: true, campaignsAllowed: true, region: '+30', languages: [languages[index]], usedToday: 0,
        }]), 'queued');
      } finally {
        await safety.failed(sender.id, occupancy.auditId, 'synthetic occupancy released', true);
      }
    }
    assert.deepEqual(sent, []);
    assert.deepEqual(lookupCalls, []);
    const queues = await Promise.all(senders.map(sender =>
      reader.outboundMessageQueue.findFirstOrThrow({ where: { instanceId: sender.id } })));
    t.mock.timers.setTime(Math.max(...queues.map(queue => queue.scheduledAt.getTime())));
    const expected = [
      { linkPreview: true, footer: 'To opt out, reply STOP.' },
      { linkPreview: false, footer: 'Για εξαίρεση, απαντήστε παύση.' },
    ];
    for (const [index, queue] of queues.entries()) {
      assert.equal(queue.status, 'PENDING');
      assert.equal(queue.reason, 'concurrency_limit');
      const data = (queue.payload as any).data;
      assert.ok(Object.hasOwn(data, 'linkPreview'));
      assert.equal(data.linkPreview, expected[index].linkPreview);
      assert.equal(data.campaignOptOutLine, expected[index].footer);
      assert.equal(data.text, plainText + '\n' + expected[index].footer);
      assert.deepEqual(await queuedCampaignWindowDecision(reopened, queue.instanceId, queue.id), { kind: 'allowed' });
      // Re-create the service to show delivery reads the persisted boolean, not process state.
      await connection(senders[index]).service.processOutboundQueue();
    }

    assert.deepEqual(lookupCalls, [url]);
    assert.equal(sent.length, 2, JSON.stringify(errors));
    assert.deepEqual(errors, []);
    for (const [index, result] of sent.entries()) {
      const fullText = plainText + '\n' + expected[index].footer;
      assert.equal(result.instanceId, senders[index].id);
      assert.equal(result.recipient, jid(phones[index]));
      assert.equal(result.content.text, fullText);
      const encoded = result.generated.extendedTextMessage;
      assert.equal(encoded?.text, fullText, 'Exact plain URL and protected opt-out suffix survive the provider content generator');
      assert.ok(!result.generated.interactiveMessage && !result.generated.buttonsMessage, 'Plain URL, no interactive button');
      if (expected[index].linkPreview) {
        assert.deepEqual(result.content.linkPreview, metadata);
        assert.equal(encoded?.matchedText, url);
        assert.equal(encoded?.title, metadata.title);
        assert.equal(encoded?.description, metadata.description);
      } else {
        assert.equal(result.content.linkPreview, false);
        assert.equal(encoded?.matchedText, undefined);
        assert.equal(encoded?.title, undefined);
      }
      assert.equal(await reader.outboundMessageQueue.findUnique({ where: { id: queues[index].id } }), null);
      const delivered = (await reopened.listSends(campaignId)).find(send => send.phone === phones[index]);
      assert.equal(delivered?.state, 'sent');
      assert.equal(delivered?.language, languages[index]);
    }
  } finally {
    server.close();
    t.mock.timers.reset();
    if (originalDispatch === undefined) delete process.env.CAMPAIGN_DISPATCH_ENABLED;
    else process.env.CAMPAIGN_DISPATCH_ENABLED = originalDispatch;
    try {
      if (campaignId) {
        await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${campaignId}`;
        await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${campaignId}`;
        await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${campaignId}`;
      }
      await db.outboundMessageQueue.deleteMany({ where: { instanceId: { in: ids } } });
      await db.outboundMessageAudit.deleteMany({ where: { instanceId: { in: ids } } });
      await db.recipientEngagement.deleteMany({ where: { instanceId: { in: ids } } });
      await db.instance.deleteMany({ where: { id: { in: ids } } });
      if (templateId) await db.settingsTemplate.delete({ where: { id: templateId } });
    } finally {
      await Promise.all([db.$disconnect(), reader.$disconnect()]);
    }
  }
});


test('campaign media immutable draft storage and activation gate', async (t) => {
  assert.equal(campaignMediaDispatchEnabled(), true, 'reviewed draft source capability');
  const database = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(database, 'CAMPAIGNS_TEST_DATABASE_URL is required');
  assert.equal(process.env.DATABASE_CONNECTION_URI, database, 'Only the disposable CI database may be used');
  assert.equal(process.env.DATABASE_PROVIDER, 'postgresql');
  const dbUrl = new URL(database);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(dbUrl.hostname), 'Disposable loopback PostgreSQL only');
  assert.equal(dbUrl.pathname, '/campaigns_test', 'Never connect to a production or arbitrary database');
  const db = new PrismaClient({ datasourceUrl: database });
  const reader = new PrismaClient({ datasourceUrl: database });
  const store = new PostgresCampaignStorage(db);
  const reopened = new PostgresCampaignStorage(reader);
  const marker = randomUUID();
  const at = Date.parse('2026-01-05T12:00:00.000Z');
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
  const asset = { type: 'image', fileName: 'fixture-' + marker + '.png', mimeType: 'image/png', bytes } as const;
  t.mock.timers.enable({ apis: ['Date'], now: at });
  let mediaId: string | undefined;
  let campaignId: string | undefined;
  let senderId: string | undefined;
  const app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignRouter(store, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: senderId ? [{
      id: senderId, connected: true, campaignsAllowed: true, usedToday: 0, region: '+30',
      languages: ['en', 'he', 'el'], warmup: { startedAt: '2026-01-01T00:00:00.000Z', dailyCaps: [20] },
    }] : [] }),
  }, (req, res, next) => req.get('apikey') === 'synthetic-only' ? next() : res.sendStatus(401)));
  const server = app.listen(0, '127.0.0.1');
  const auth = { apikey: 'synthetic-only' };
  const headers = { ...auth, 'Content-Type': 'application/json' };
  const phones = ['+12025550186', '+12025550187', '+12025550188'];
  const footers = { en: 'To opt out, reply STOP.', he: 'להסרה, השיבו הסר.', el: 'Για εξαίρεση, απαντήστε παύση.' };
  const label = { en: 'Hello', he: 'שלום', el: 'Γεια' };
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const endpoint = 'http://127.0.0.1:' + address.port + '/campaigns';
    const sender = await db.instance.create({ data: { name: 'synthetic-campaign-media-' + marker } });
    senderId = sender.id;
    function uploadForm() {
      const body = new FormData();
      body.append('type', asset.type);
      body.append('file', new Blob([Uint8Array.from(asset.bytes)], { type: asset.mimeType }), asset.fileName);
      return body;
    }
    assert.equal((await fetch(endpoint + '/media', { method: 'POST', body: uploadForm() })).status, 401);

    const upload = await fetch(endpoint + '/media', { method: 'POST', headers: auth, body: uploadForm() });
    assert.equal(upload.status, 201);
    const { media } = await upload.json() as { media: NonNullable<CampaignDefinition['templates'][string]['media']> };
    assert.ok(media.id);
    mediaId = media.id;
    assert.equal(media.type, asset.type);
    assert.equal(media.fileName, asset.fileName);
    assert.equal(media.mimeType, asset.mimeType);
    assert.equal(media.sizeBytes, asset.bytes.length);
    assert.equal(media.sha256, createHash('sha256').update(asset.bytes).digest('hex'));
    assert.equal(Object.keys(media).sort().join(','), 'fileName,id,mimeType,sha256,sizeBytes,type');
    assert.deepEqual(await reopened.getCampaignMediaReference(media.id), media);
    assert.deepEqual(await reopened.getCampaignMedia(media.id), { reference: media, bytes: asset.bytes });
    // The global campaign API key governs metadata; no binary/provider URL is returned.
    assert.equal((await fetch(endpoint + '/media/' + media.id)).status, 401);
    const metadata = await fetch(endpoint + '/media/' + media.id, { headers: auth });
    assert.equal(metadata.status, 200);
    assert.deepEqual(await metadata.json(), { media });
    assert.equal((await fetch(endpoint + '/media/' + randomUUID(), { headers: auth })).status, 404);
    const policy = await fetch(endpoint + '/media/policy', { headers: auth });
    assert.equal(policy.status, 200);
    const policyBody = await policy.json();
    assert.equal(policyBody.uploadAvailable, true);
    assert.equal(policyBody.dispatchAvailable, true);
    assert.deepEqual(Object.keys(policyBody.types).sort(), ['document', 'image', 'video']);
    const templates: Record<string, CampaignDefinition['templates'][string]> = {};
    for (const language of ['en', 'he', 'el'] as const) {
      // One immutable uploaded asset reused by all three language definitions.
      templates[language] = { type: asset.type, media, text: label[language] + ' {{first_name}}' + '\n' + footers[language] };
    }

    const create = await fetch(endpoint + '/create', { method: 'POST', headers, body: JSON.stringify({
      name: 'Synthetic media draft ' + marker, audience: { sources: ['imported'], combine: 'OR' },
      templates, variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all',
      defaultDailyCap: 20, routingRules: [], cooldownDays: 0, optOutKeywords: {},
    }) });
    assert.equal(create.status, 201);
    campaignId = (await create.json() as CampaignDefinition).id;
    const draftUrl = endpoint + '/' + campaignId;
    assert.deepEqual((await (await fetch(draftUrl, { headers })).json()).templates, templates);
    assert.deepEqual((await reopened.getCampaign(campaignId))?.templates, templates);

    // Keep references and metadata immutable; server must not trust a syntactically valid
    // descriptor hand-edited by a client, even though its UUID still exists.
    const tampered = { ...templates, en: { ...templates.en, media: { ...templates.en.media!, sha256: '0'.repeat(64) } } };
    const patch = (next: unknown) => fetch(draftUrl, { method: 'PATCH', headers, body: JSON.stringify({ templates: next }) });
    assert.equal((await patch(tampered)).status, 400);
    assert.deepEqual((await reopened.getCampaign(campaignId))?.templates, templates);
    const edited = { ...templates, en: { ...templates.en, text: 'Updated {{first_name}}\n' + footers.en } };
    assert.equal((await patch(edited)).status, 200);
    assert.deepEqual((await (await fetch(draftUrl, { headers })).json()).templates, edited);
    assert.deepEqual((await reopened.getCampaign(campaignId))?.templates, edited);

    // Preview is still a non-reserving plan, never transmission or provider upload.
    for (const [index, language] of (['en', 'he', 'el'] as const).entries()) {
      await store.upsertRecipient({
        campaignId, phone: phones[index], sources: ['imported'], variables: { first_name: 'Synthetic ' + index },
        explicitLanguage: language, timezone: 'Europe/Athens', location: { latitude: 37.9838, longitude: 23.7275 },
      });
    }
    const preview = await fetch(draftUrl + '/preview', { headers });
    assert.equal(preview.status, 200);
    const plan = await preview.json() as { assignedCount: number; assignments: Array<{ phone: string; language?: keyof typeof footers;
      template?: CampaignDefinition['templates'][string] }> };
    assert.equal(plan.assignedCount, 3);
    for (const [index, language] of (['en', 'he', 'el'] as const).entries()) {
      const assignment = plan.assignments.find(row => row.phone === phones[index]);
      assert.equal(assignment?.language, language);
      assert.deepEqual(assignment?.template?.media, edited[language].media);
      assert.equal(assignment?.template?.type, edited[language].type);
      const caption = assignment?.template?.text ?? '';
      assert.match(caption, /Synthetic/);
      assert.equal(caption.endsWith(footers[language]), true);
      assert.equal(caption.split(footers[language]).length - 1, 1, 'One exact localized opt-out footer');
    }

    // No transport/worker in this fixture. Draft creation/preview writes no
    // sends, and same-length source corruption blocks both public and storage
    // lifecycle mutations using the actual locked PostgreSQL byte readback.
    assert.equal(await reopened.getLifecycle(campaignId),'draft');
    assert.deepEqual(await reopened.listSends(campaignId),[]);
    const start = () => fetch(draftUrl + '/start', { method: 'POST', headers });
    const keyedStart = () => fetch(draftUrl + '/start', { method: 'POST', headers: { ...headers, 'Idempotency-Key': 'media-' + marker } });
    const corrupt = Buffer.from(bytes);
    corrupt[corrupt.length-1] ^= 1;
    const setBytes = (content:Buffer) => db.$executeRawUnsafe('UPDATE campaigns.media_assets SET content=$1::bytea WHERE id=$2',content,media.id);
    assert.equal(await setBytes(corrupt),1);
    try {
      assert.equal((await fetch(endpoint+'/media/'+media.id,{headers:auth})).status,404);
      for (const attempt of [start,keyedStart]) {
        const denied = await attempt();
        assert.equal(denied.status,409);
        assert.equal((await denied.json()).reason,'campaign_media_asset_unavailable');
      }
      await assert.rejects(store.transitionLifecycle(campaignId,'draft','start',[sender.id]),CampaignMediaAssetUnavailableError);
      await assert.rejects(store.startIdempotent(campaignId,'media-'+marker,[sender.id]),CampaignMediaAssetUnavailableError);
      assert.equal(await reopened.getLifecycle(campaignId),'draft');
      assert.deepEqual(await reopened.listSends(campaignId),[]);
    } finally {
      assert.equal(await setBytes(bytes),1);
    }
    assert.equal((await keyedStart()).status,200);
    assert.equal((await keyedStart()).status,200,'same exact verified start receipt');
    assert.equal(await reopened.getLifecycle(campaignId),'running');
    assert.deepEqual(await reopened.listSends(campaignId),[]);
    assert.equal(await reader.outboundMessageQueue.count({ where: { instanceId: sender.id } }), 0);
    assert.equal(await reader.outboundMessageAudit.count({ where: { instanceId: sender.id } }), 0);
  } finally {
    server.close();
    t.mock.timers.reset();
    try {
      if (campaignId) {
        await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${campaignId}`;
        await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${campaignId}`;
        await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${campaignId}`;
      }
      if (mediaId) await db.$executeRaw`DELETE FROM campaigns.media_assets WHERE id=${mediaId}`;
      if (senderId) await db.instance.delete({ where: { id: senderId } });
    } finally {
      await Promise.all([db.$disconnect(), reader.$disconnect()]);
    }
  }
});

test('campaign media storage capacity atomically admits one concurrent asset and retains duplicates', async () => {
  const database = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(database, 'CAMPAIGNS_TEST_DATABASE_URL is required');
  assert.equal(process.env.DATABASE_CONNECTION_URI, database, 'Only the disposable CI database may be used');
  assert.equal(process.env.DATABASE_PROVIDER, 'postgresql');
  const db = new PrismaClient({ datasourceUrl: database });
  const reader = new PrismaClient({ datasourceUrl: database });
  const marker = randomUUID();
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#456' } }).png().toBuffer();
  const assets = await Promise.all(['a','b'].map(suffix => validateCampaignMediaUpload({
    type:'image',fileName:'bounded-'+marker+'-'+suffix+'.png',mimeType:'image/png',bytes,
  })));
  assert.ok(assets.every(asset => !!asset));
  const syntheticIds = assets.map(asset => asset!.reference.id);
  let campaignId: string | undefined;
  try {
    const baseline = await new PostgresCampaignStorage(db).campaignMediaCapacity();
    assert.ok(baseline);
    const limits = { maxBytes: baseline.usedBytes + bytes.length, maxAssets: baseline.assetCount + 1 };
    assert.ok(limits.maxBytes <= defaultCampaignMediaStorageLimits.maxBytes && limits.maxAssets <= defaultCampaignMediaStorageLimits.maxAssets);
    const first = new PostgresCampaignStorage(db,limits);
    const second = new PostgresCampaignStorage(reader,limits);

    // Independent clients contend for exactly one remaining retained source
    // asset. The actual PostgreSQL lock/aggregate/insert path decides once.
    const results = await Promise.allSettled([first.saveCampaignMedia(assets[0]!),second.saveCampaignMedia(assets[1]!)]);
    const accepted = results.filter(result => result.status === 'fulfilled');
    const rejected = results.filter(result => result.status === 'rejected');
    assert.equal(accepted.length,1);
    assert.equal(rejected.length,1);
    assert.ok(rejected[0].reason instanceof CampaignMediaCapacityError);
    const winner = accepted[0].value;
    assert.ok(syntheticIds.includes(winner.id));
    assert.deepEqual(await second.campaignMediaCapacity(),{
      ...limits,usedBytes:limits.maxBytes,assetCount:limits.maxAssets,newAssetsAvailable:false,
    });
    const exactRepeat = await validateCampaignMediaUpload({
      type:'image',fileName:winner.fileName,mimeType:'image/png',bytes,
    });
    assert.ok(exactRepeat);
    assert.notEqual(exactRepeat.reference.id,winner.id);
    assert.deepEqual(await second.saveCampaignMedia(exactRepeat),winner,'dedup under full budget preserves original ID/name');
    assert.deepEqual(await first.getCampaignMedia(winner.id),{reference:winner,bytes});

    // Tightening below the already-retained bytes cannot delete or rewrite
    // historical assets; new uploads fail while exact repeats/readback work.
    const tightened = new PostgresCampaignStorage(reader,{maxBytes:1,maxAssets:1});
    const overBudget = await tightened.campaignMediaCapacity();
    assert.ok(overBudget && overBudget.usedBytes>overBudget.maxBytes);
    assert.equal(overBudget.newAssetsAvailable,false);
    assert.deepEqual(await tightened.saveCampaignMedia(exactRepeat),winner);
    const loser = assets.find(asset=>asset?.reference.fileName!==winner.fileName)!;
    await assert.rejects(tightened.saveCampaignMedia(loser),CampaignMediaCapacityError);
    assert.deepEqual(await tightened.getCampaignMediaReference(winner.id),winner);

    campaignId=randomUUID();
    await tightened.saveCampaign({
      id:campaignId,name:'Synthetic retention draft',audience:{sources:['imported'],combine:'OR'},
      templates:{en:{type:'image',media:winner,text:'Synthetic caption'}},variableDefaults:{},fallbackLanguage:'en',
      participatingInstances:'all',defaultDailyCap:20,routingRules:[],cooldownDays:0,optOutKeywords:{},
    });
    assert.equal(await tightened.deleteDraft(campaignId),true);
    assert.deepEqual(await first.getCampaignMedia(winner.id),{reference:winner,bytes});
    assert.deepEqual(await first.listSends(campaignId),[]);
    assert.deepEqual(await second.campaignMediaCapacity(),{
      ...limits,usedBytes:limits.maxBytes,assetCount:limits.maxAssets,newAssetsAvailable:false,
    });
  } finally {
    try {
      if(campaignId) await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${campaignId}`;
      // Fixture-only cleanup; there is deliberately no runtime deletion path.
      for(const id of syntheticIds) await db.$executeRaw`DELETE FROM campaigns.media_assets WHERE id=${id}`;
    } finally {
      await Promise.all([db.$disconnect(),reader.$disconnect()]);
    }
  }
});
