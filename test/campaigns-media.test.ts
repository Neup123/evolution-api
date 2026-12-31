import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import sharp from 'sharp';

import { renderCampaignTemplate } from '../src/campaigns/distribution';
import type { CampaignDefinition, CampaignRecipient } from '../src/campaigns/model';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

test('campaign media immutable upload and draft gate', async () => {
  const storage = new MemoryCampaignStorage();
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
    assert.equal(policyBody.dispatchAvailable, false);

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

    // Media activation is deliberately off at every public and storage boundary.
    // Do not change environment or bypass lifecycle to test this first draft slice.
    for (const requestHeaders of [headers, { ...headers, 'Idempotency-Key': 'media-' + marker }]) {
      const start = await fetch(draftUrl + '/start', { method: 'POST', headers: requestHeaders });
      assert.equal(start.status, 409);
      assert.equal((await start.json()).reason, 'campaign_media_dispatch_unavailable');
    }
    assert.equal(await storage.transitionLifecycle(campaignId, 'draft', 'start', [senderId]), false);
    assert.equal(await storage.startIdempotent(campaignId, 'media-' + marker, [senderId]), 'conflict');
    assert.equal(await storage.getLifecycle(campaignId), 'draft');
    assert.deepEqual(await storage.listSends(campaignId), []);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
