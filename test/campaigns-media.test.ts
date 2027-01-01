import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import sharp from 'sharp';

import { renderCampaignTemplate } from '../src/campaigns/distribution';
import { CampaignMediaAssetUnavailableError, campaignMediaDispatchEnabled, campaignMediaReferencesReady, campaignQueuedTextEligible, validateCampaignMediaUpload } from '../src/campaigns/media';
import { defaultCampaignMediaStorageLimits, resolveCampaignMediaStorageLimits } from '../src/campaigns/media-capacity';
import type { CampaignDefinition, CampaignRecipient, CampaignSendRecord } from '../src/campaigns/model';
import { queuedCampaignLimit, queuedCampaignWindowDecision } from '../src/campaigns/queue-window';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

test('campaign media immutable upload and draft gate', async () => {
  assert.equal(campaignMediaDispatchEnabled(), true, 'reviewed draft source capability');
  class FixtureMediaStore extends MemoryCampaignStorage {
    corrupt = false;
    async getCampaignMedia(id: string) {
      const asset = await super.getCampaignMedia(id);
      if (!asset || !this.corrupt) return asset;
      const bytes = Buffer.from(asset.bytes);
      bytes[bytes.length - 1] ^= 1;
      return { reference: asset.reference, bytes };
    }
  }
  const storage = new FixtureMediaStore();
  const marker = randomUUID();
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
  const fileName = 'fixture-' + marker + '.png';
  const senderId = 'synthetic-media-sender';
  const auth = { apikey: 'synthetic-only' };
  const headers = { ...auth, 'Content-Type': 'application/json' };
  const app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({
      recipients: [], contexts: new Map(), senders: [{
        id: senderId, connected: true, campaignsAllowed: true, usedToday: 0, region: '+30',
        languages: ['en', 'he', 'el'], warmup: { startedAt: '2025-01-01T00:00:00.000Z', dailyCaps: [20] },
      }],
    }),
  }, (req, res, next) => req.get('apikey') === 'synthetic-only' ? next() : res.sendStatus(401)));
  const server = app.listen(0, '127.0.0.1');
  function form() {
    const data = new FormData();
    data.append('type', 'image');
    data.append('file', new Blob([Uint8Array.from(bytes)], { type: 'image/png' }), fileName);
    return data;
  }

  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const endpoint = 'http://127.0.0.1:' + address.port + '/campaigns';
    assert.equal((await fetch(endpoint + '/media', { method: 'POST', body: form() })).status, 401);
    const upload = await fetch(endpoint + '/media', { method: 'POST', headers: auth, body: form() });
    assert.equal(upload.status, 201);
    const { media } = await upload.json() as { media: NonNullable<CampaignDefinition['templates'][string]['media']> };
    assert.deepEqual(media, {
      id: media.id, type: 'image', fileName, mimeType: 'image/png', sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    assert.match(media.id, /^[0-9a-f-]{36}$/i);
    assert.deepEqual(await storage.getCampaignMediaReference(media.id), media);
    assert.deepEqual(await storage.getCampaignMedia(media.id), { reference: media, bytes });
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

    const footer = 'To opt out, reply STOP.';
    const authored = 'Hello {{first_name}}\n' + footer;
    const templates: CampaignDefinition['templates'] = {
      en: { type: 'image', media, text: authored },
      he: { text: 'שלום {{first_name}}' }, // Legacy text remains the default.
      el: { type: 'image', media, text: 'Γεια {{first_name}}' },
    };
    const create = await fetch(endpoint + '/create', { method: 'POST', headers, body: JSON.stringify({
      name: 'Synthetic media draft ' + marker, audience: { sources: ['imported'], combine: 'OR' },
      templates, variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all',
      defaultDailyCap: 20, routingRules: [], cooldownDays: 0, optOutKeywords: {},
    }) });
    assert.equal(create.status, 201);
    const campaignId = (await create.json() as CampaignDefinition).id;
    const draftUrl = endpoint + '/' + campaignId;
    assert.deepEqual((await (await fetch(draftUrl, { headers })).json()).templates, templates);
    const definition = (await storage.getCampaign(campaignId))!;
    assert.deepEqual(definition.templates, templates);
    const recipient: CampaignRecipient = {
      campaignId, phone: '+12025550186', sources: ['imported'],
      variables: { first_name: 'Synthetic' }, explicitLanguage: 'en',
      timezone: 'Europe/Athens', location: { latitude: 37.9838, longitude: 23.7275 },
    };
    const rendered = renderCampaignTemplate(definition, recipient, 'en');
    assert.equal(rendered.type, 'image');
    assert.deepEqual(rendered.media, media);
    assert.equal(rendered.text, 'Hello Synthetic\n' + footer);
    assert.equal(rendered.text.split(footer).length - 1, 1);
    const legacy = renderCampaignTemplate(definition, recipient, 'he');
    assert.equal(legacy.media, undefined);
    assert.ok(legacy.type === undefined || legacy.type === 'text');
    assert.equal(legacy.text, 'שלום Synthetic\nלהסרה, השיבו הסר.');

    const forged = { ...templates, en: { ...templates.en, media: { ...media, sha256: '0'.repeat(64) } } };
    const patch = await fetch(draftUrl, { method: 'PATCH', headers, body: JSON.stringify({ templates: forged }) });
    assert.equal(patch.status, 400);
    assert.deepEqual((await storage.getCampaign(campaignId))?.templates, templates);

    // Draft creation/preview still has no effect; corrupted actual bytes
    // cannot pass either public lifecycle or the lower-level storage guard.
    assert.equal(await storage.getLifecycle(campaignId), 'draft');
    assert.deepEqual(await storage.listSends(campaignId), []);
    storage.corrupt = true;
    for (const requestHeaders of [headers, { ...headers, 'Idempotency-Key': 'media-' + marker }]) {
      const denied = await fetch(draftUrl + '/start', { method: 'POST', headers: requestHeaders });
      assert.equal(denied.status, 409);
      assert.equal((await denied.json()).reason, 'campaign_media_asset_unavailable');
    }
    await assert.rejects(storage.transitionLifecycle(campaignId, 'draft', 'start', [senderId]), CampaignMediaAssetUnavailableError);
    await assert.rejects(storage.startIdempotent(campaignId, 'media-' + marker, [senderId]), CampaignMediaAssetUnavailableError);
    assert.equal(await storage.getLifecycle(campaignId), 'draft');
    assert.deepEqual(await storage.listSends(campaignId), []);

    storage.corrupt = false;
    const keyedStart = () => fetch(draftUrl + '/start', {
      method:'POST', headers:{...headers,'Idempotency-Key':'media-'+marker},
    });
    assert.equal((await keyedStart()).status,200);
    assert.equal(await storage.getLifecycle(campaignId),'running');
    assert.equal((await keyedStart()).status,200,'same verified idempotent start');
    storage.corrupt = true;
    const badReplay = await keyedStart();
    assert.equal(badReplay.status,409);
    assert.equal((await badReplay.json()).reason,'campaign_media_asset_unavailable');
    assert.equal((await fetch(draftUrl+'/pause',{method:'POST',headers})).status,200);
    const badResume = await fetch(draftUrl+'/resume',{method:'POST',headers});
    assert.equal(badResume.status,409);
    assert.equal((await badResume.json()).reason,'campaign_media_asset_unavailable');
    assert.equal(await storage.getLifecycle(campaignId),'paused');
    storage.corrupt = false;
    assert.equal((await fetch(draftUrl+'/resume',{method:'POST',headers})).status,200);
    assert.equal(await storage.getLifecycle(campaignId),'running');
    // Explicit lifecycle permission is not a delivery. This adapter has no worker.
    assert.deepEqual(await storage.listSends(campaignId), []);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('campaign media bounded retention preserves exact repeats and existing drafts', async () => {
  const marker = randomUUID();
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#246' } }).png().toBuffer();
  const fileName = 'bounded-' + marker + '.png';
  assert.deepEqual(resolveCampaignMediaStorageLimits({}), defaultCampaignMediaStorageLimits);
  assert.deepEqual(resolveCampaignMediaStorageLimits({
    CAMPAIGN_MEDIA_STORAGE_MAX_BYTES: String(bytes.length),
    CAMPAIGN_MEDIA_STORAGE_MAX_ASSETS: '1',
  }), { maxBytes: bytes.length, maxAssets: 1 });
  for (const invalid of ['', '0', '-1', 'NaN', ' 1', '1.5', String(defaultCampaignMediaStorageLimits.maxBytes + 1)]) {
    assert.equal(resolveCampaignMediaStorageLimits({ CAMPAIGN_MEDIA_STORAGE_MAX_BYTES: invalid }), undefined);
  }
  assert.equal(resolveCampaignMediaStorageLimits({ CAMPAIGN_MEDIA_STORAGE_MAX_ASSETS: '513' }), undefined);

  class FixtureStore extends MemoryCampaignStorage {
    capacityReadable = true;
    async campaignMediaCapacity() {
      return this.capacityReadable ? super.campaignMediaCapacity() : undefined;
    }
  }
  const storage = new FixtureStore({ maxBytes: bytes.length, maxAssets: 1 });
  const auth = { apikey: 'synthetic-only' };
  const headers = { ...auth, 'Content-Type': 'application/json' };
  const app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignRouter(storage, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
  }, (req, res, next) => req.get('apikey') === 'synthetic-only' ? next() : res.sendStatus(401)));
  const server = app.listen(0, '127.0.0.1');
  function form(name: string) {
    const data = new FormData();
    data.append('type', 'image');
    data.append('file', new Blob([Uint8Array.from(bytes)], { type: 'image/png' }), name);
    return data;
  }
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const endpoint = 'http://127.0.0.1:' + address.port + '/campaigns';
    const upload = (name: string) => fetch(endpoint + '/media', { method:'POST', headers:auth, body:form(name) });
    const first = await upload(fileName);
    assert.equal(first.status, 201);
    const { media } = await first.json() as { media: NonNullable<CampaignDefinition['templates'][string]['media']> };
    const repeated = await upload(fileName);
    assert.equal(repeated.status, 201);
    assert.deepEqual(await repeated.json(), { media }, 'exact repeat at full capacity returns original immutable ref');
    const distinctName = await upload('other-' + fileName);
    assert.equal(distinctName.status, 507, 'different name is a distinct reference, not silently normalized');
    assert.deepEqual(await distinctName.json(), {
      message: 'Campaign media storage capacity reached', reason:'campaign_media_capacity_reached',
    });
    const policy = await (await fetch(endpoint + '/media/policy', { headers:auth })).json();
    assert.equal(policy.uploadAvailable, true);
    assert.equal(policy.dispatchAvailable, true);
    assert.deepEqual(policy.storageCapacity, {
      maxBytes:bytes.length,maxAssets:1,usedBytes:bytes.length,assetCount:1,newAssetsAvailable:false,
    });
    assert.deepEqual(await storage.getCampaignMedia(media.id), { reference:media, bytes });

    // An unavailable *new-upload* budget must never hide/delete existing assets
    // or prevent a draft from referring to the original validated descriptor.
    storage.capacityReadable = false;
    const unavailable = await (await fetch(endpoint + '/media/policy', { headers:auth })).json();
    assert.equal(unavailable.uploadAvailable, false);
    assert.equal(unavailable.storageCapacity, null);
    assert.equal((await upload(fileName)).status, 503);
    const metadata = await fetch(endpoint + '/media/' + media.id, { headers:auth });
    assert.equal(metadata.status, 200);
    assert.deepEqual(await metadata.json(), { media });
    const draft = await fetch(endpoint + '/create', { method:'POST',headers,body:JSON.stringify({
      name:'Synthetic capacity draft',audience:{sources:['imported'],combine:'OR'},
      templates:{en:{type:'image',media,text:'Hello'}},variableDefaults:{},fallbackLanguage:'en',
      participatingInstances:'all',defaultDailyCap:20,routingRules:[],cooldownDays:0,optOutKeywords:{},
    }) });
    assert.equal(draft.status, 201);
    const id = (await draft.json() as CampaignDefinition).id;
    assert.equal(await storage.deleteDraft(id), true);
    assert.deepEqual(await storage.getCampaignMedia(media.id), { reference:media, bytes });
    assert.deepEqual(await storage.listSends(id), []);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('campaign media mixed definition exact text queue selection and retained revision', async () => {
  const bytes = await sharp({ create: { width: 2,height: 2,channels: 3,background: '#123' } }).png().toBuffer();
  const asset = await validateCampaignMediaUpload({ type:'image',fileName:'fixture.png',mimeType:'image/png',bytes });
  assert.ok(asset);
  const old = randomUUID();
  const current = randomUUID();
  const at = '2026-01-05T12:00:00.000Z';
  const definition: CampaignDefinition = {
    id: 'synthetic-mixed',name:'Synthetic mixed languages',audience:{sources:['imported'],combine:'OR'},
    templates:{
      en:{text:'New text'},he:{type:'image',media:asset.reference,text:'New caption'},
    },
    inboundTrigger:{delayMinutes:5,existing:true,newRecipients:true,messageMode:'different',templates:{
      en:{type:'image',media:asset.reference,text:'Alternate caption'},he:{text:'Alternate text'},
    }},
    contentRevision:current,
    contentHistory:[{
      revision:old,replacedAt:at,templates:{en:'Old text',he:'Old caption'},
      inboundTemplates:{en:'Old alternate caption',he:'Old alternate text'},optOutLines:{},selectedOptOutLines:{},
    }],
    variableDefaults:{},fallbackLanguage:'en',participatingInstances:'all',enrolledInstanceIds:['synthetic-sender'],
    defaultDailyCap:20,routingRules:[],cooldownDays:0,optOutKeywords:{},
  };
  const send: CampaignSendRecord = {
    id:'synthetic-send',campaignId:definition.id,phone:'+12025550186',instanceId:'synthetic-sender',
    language:'en',contentRevision:current,state:'uncertain',queueId:'synthetic-queue',createdAt:at,updatedAt:at,
  };
  assert.equal(campaignQueuedTextEligible(definition,send),true);
  assert.equal(campaignQueuedTextEligible(definition,{...send,contentRevision:old}),true,'retained admitted body revision');
  assert.equal(campaignQueuedTextEligible(definition,{...send,language:'he',source:'inbound-trigger'}),true);
  for (const invalid of [
    {...send,language:'he'}, {...send,language:'en',source:'inbound-trigger' as const},
    {...send,source:'retro-matched' as const}, {...send,language:'el'},
    {...send,campaignId:'another'}, {...send,contentRevision:'unknown'},
    {...send,contentRevision:undefined}, {...send,mediaReferenceId:asset.reference.id},
    {...send,mediaSha256:asset.reference.sha256},
  ])
    assert.equal(campaignQueuedTextEligible(definition,invalid),false);
  assert.equal(campaignQueuedTextEligible({
    ...definition,inboundTrigger:{delayMinutes:5,existing:true,newRecipients:true,messageMode:'none'},
  }, {...send,source:'inbound-trigger'}),false);
  const malformed = {
    ...definition,templates:{...definition.templates,en:{text:'text',type:'unknown'}},
  } as unknown as CampaignDefinition;
  assert.equal(campaignQueuedTextEligible(malformed,send),false);
  for (const badTrigger of [
    {...definition.inboundTrigger!,messageMode:'different' as const,templates:undefined},
    {...definition.inboundTrigger!,messageMode:'same' as const},
    {...definition.inboundTrigger!,messageMode:'unknown' as never},
  ]) {
    const bad = {...definition,inboundTrigger:badTrigger};
    assert.equal(campaignQueuedTextEligible(bad,{...send,source:'inbound-trigger'}),false,'no fallback on malformed mode');
    assert.equal(campaignQueuedTextEligible(bad,send),false,'mixed current definition is malformed');
  }
  const interactive = {
    ...definition,templates:{...definition.templates,en:{text:'Interactive',buttons:[{id:'choice',label:'Choice'}]}},
  };
  assert.equal(campaignQueuedTextEligible(interactive,send),false,'direct-only buttons never degrade to queued text');
  assert.equal(campaignQueuedTextEligible({...definition,contentHistory:{} as never},{...send,contentRevision:old}),false);

  // The reviewed gate allows only the exact existing text queue, never a media locale or malformed revision.
  assert.equal(campaignMediaDispatchEnabled(),true);
  const recipient: CampaignRecipient = {
    campaignId:definition.id,phone:send.phone,sources:['imported'],variables:{},
    timezone:'Europe/Athens',location:{latitude:37.9838,longitude:23.7275},
  };
  const storage = {
    findQueuedSend:async () => send,
    getCampaign:async () => definition,
    getLifecycle:async () => 'running' as const,
    listRecipients:async () => [recipient],
  };
  assert.deepEqual(await queuedCampaignWindowDecision(storage,send.instanceId,send.queueId!,new Date(at),true),{kind:'allowed'});
  assert.equal((await queuedCampaignLimit(storage,send.instanceId,send.queueId!)).kind,'campaign');
  const mediaLocale = {...storage,findQueuedSend:async () => ({...send,language:'he'})};
  assert.deepEqual(await queuedCampaignWindowDecision(mediaLocale,send.instanceId,send.queueId!,new Date(at),true),{kind:'hold'});
  assert.deepEqual(await queuedCampaignLimit(mediaLocale,send.instanceId,send.queueId!),{kind:'hold'});
  const unknownRevision = {...storage,findQueuedSend:async () => ({...send,contentRevision:'unknown'})};
  assert.deepEqual(await queuedCampaignLimit(unknownRevision,send.instanceId,send.queueId!),{kind:'hold'});
  const legacy = {...definition,templates:{en:{text:'Text only'}},inboundTrigger:undefined};
  assert.equal((await queuedCampaignLimit({...storage,getCampaign:async () => legacy},send.instanceId,send.queueId!)).kind,'campaign');
});

test('campaign media activation requires exact full primary and inbound asset bytes', async () => {
  const marker = randomUUID();
  const firstBytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#123' } }).png().toBuffer();
  const secondBytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#456' } }).png().toBuffer();
  const first = await validateCampaignMediaUpload({
    type: 'image', fileName: 'primary-' + marker + '.png', mimeType: 'image/png', bytes: firstBytes,
  });
  const second = await validateCampaignMediaUpload({
    type: 'image', fileName: 'alternate-' + marker + '.png', mimeType: 'image/png', bytes: secondBytes,
  });
  assert.ok(first && second);
  const store = new MemoryCampaignStorage();
  const primary = await store.saveCampaignMedia(first);
  const alternate = await store.saveCampaignMedia(second);
  const campaign: CampaignDefinition = {
    id: 'synthetic-media-activation', name: 'Synthetic media activation',
    audience: {sources: ['imported'],combine: 'OR'},
    templates: {
      en: {type: 'image',media: primary,text: 'Primary caption'},
      he: {type: 'image',media: primary,text: 'Different primary caption'},
    },
    inboundTrigger: {
      delayMinutes: 5,existing: true,newRecipients: true,messageMode: 'different',
      templates: {
        en: {type: 'image',media: alternate,text: 'Alternate caption'},
        he: {type: 'image',media: primary,text: 'Reused primary asset'},
      },
    },
    variableDefaults: {},fallbackLanguage: 'en',participatingInstances: 'all',
    defaultDailyCap: 20,routingRules: [],cooldownDays: 0,optOutKeywords: {},
  };
  const reads = new Map<string,number>();
  const lookup = async (id: string) => {
    reads.set(id, (reads.get(id) ?? 0) + 1);
    return store.getCampaignMedia(id);
  };
  assert.equal(await campaignMediaReferencesReady(campaign,lookup),true);
  assert.deepEqual(reads,new Map([[primary.id,1],[alternate.id,1]]),
    'one full read per distinct immutable reference across both template groups');

  // Metadata alone and same-length corrupted bytes are not activation proof.
  assert.equal(await campaignMediaReferencesReady(campaign),false);
  assert.equal(await campaignMediaReferencesReady(campaign,async id =>
    id === alternate.id ? undefined : store.getCampaignMedia(id)),false,'missing alternate is a hold');
  assert.equal(await campaignMediaReferencesReady(campaign,async id => {
    const asset = await store.getCampaignMedia(id);
    if (!asset || id !== alternate.id) return asset;
    const corrupt = Buffer.from(asset.bytes);
    corrupt[corrupt.length - 1] ^= 1;
    assert.equal(corrupt.length,asset.reference.sizeBytes);
    return {reference:asset.reference,bytes:corrupt};
  }),false,'same size with a different actual SHA is a hold');
  assert.deepEqual(await store.getCampaignMedia(alternate.id),{reference:alternate,bytes:secondBytes},
    'failed integrity observation cannot alter the immutable source');

  const conflicting = {
    ...campaign,
    inboundTrigger: {...campaign.inboundTrigger!,templates:{
      ...campaign.inboundTrigger!.templates,
      he:{type:'image' as const,media:{...primary,fileName:'forged.png'},text:'Conflicting descriptor'},
    }},
  };
  assert.equal(await campaignMediaReferencesReady(conflicting,lookup),false,
    'same ID reused with different metadata is not authority');
  assert.equal(await campaignMediaReferencesReady({
    ...campaign,inboundTrigger:{...campaign.inboundTrigger!,messageMode:'none'},
  },lookup),false,'inbound mode cannot hide an unauthorized alternate template');
  assert.equal(await campaignMediaReferencesReady({
    ...campaign,inboundTrigger:{...campaign.inboundTrigger!,templates:{he:{text:'Missing fallback'}}},
  },lookup),false);
  await assert.rejects(campaignMediaReferencesReady(campaign,async () => {
    throw new Error('synthetic unavailable store');
  }),/synthetic unavailable store/,'storage error is not fabricated as a missing asset');
  const textOnly = {...campaign,templates:{en:{text:'Legacy text'}},inboundTrigger:undefined};
  assert.equal(await campaignMediaReferencesReady(textOnly,async () => {
    throw new Error('legacy text must not inspect media');
  }),true);
});
