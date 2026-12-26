import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 campaign authors choose optional buttons at campaign level. Exercise
// the existing create route and repository with synthetic definitions only.
test('168 campaign creation rejects malformed buttons and accepts optional button configurations', async () => {
  const store = new MemoryCampaignStorage();
  const savedIds: string[] = [];
  const save = store.saveCampaign.bind(store);
  store.saveCampaign = async value => { savedIds.push(value.id); await save(value); };
  const app = express(); app.use(express.json());
  app.use('/campaigns', createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/campaigns/create';
    const definition = { name: 'Synthetic', audience: { sources: ['imported'], combine: 'OR' },
      variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all',
      defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {} };
    const create = (templates: unknown) => fetch(url, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...definition, templates }) });
    for (const buttons of [null, 'not-an-array', [{ id: '', label: 'Reply' }],
      [{ id: 'reply', label: ' ' }], [{ label: 'Reply' }]]) {
      const response = await create({ en: { text: 'Hello', buttons } });
      assert.equal(response.status, 400);
    }
    assert.deepEqual(savedIds, []);
    const configurations = [
      { en: { text: 'Text only' } },
      { en: { text: 'No buttons', buttons: [] } },
      { en: { text: 'Choose', buttons: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] },
        el: { text: 'Choose in Greek', buttons: [{ id: 'el', label: 'Yes in Greek' }] } },
    ];
    for (const templates of configurations) {
      const response = await create(templates); assert.equal(response.status, 201);
      const campaign = await response.json(); assert.ok(campaign.id);
      assert.deepEqual(campaign.templates, templates);
      assert.deepEqual((await store.getCampaign(campaign.id))?.templates, templates);
      assert.equal(await store.getLifecycle(campaign.id), 'draft');
      assert.deepEqual(await store.listSends(campaign.id), []);
    }
    assert.equal(savedIds.length, configurations.length);
    assert.equal(new Set(savedIds).size, configurations.length);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
