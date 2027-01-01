import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import Module from 'node:module';
import { test } from 'node:test';
import express from 'express';

import { PrismaClient } from '@prisma/client';
import type { PrismaRepository } from '../src/api/repository/repository.service';
import { OutboundMessageQueueService } from '../src/api/services/outbound-message-queue.service';
import { OutboundSafetyService } from '../src/api/services/outbound-safety.service';
import { SettingsTemplateService } from '../src/api/services/settings-template.service';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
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
