import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';
import express from 'express';

// #168 lifecycle and duplicate prevention: this controls the point at which
// the real pause route runs; worker scheduling and atomic transport fencing
// remain separate concerns.
test('168 pause after reservation prevents transport and resume permits one send', async () => {
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'pause-reservation', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const recipient = { campaignId: campaign.id, phone: '+12025550123',
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' };
  await store.saveCampaign(campaign); await store.upsertRecipient(recipient);
  const app = express(); app.use('/campaigns', createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/';
    const command = (name: string) => fetch(base + name, { method: 'POST' });
    assert.equal((await command('start')).status, 200);
    const originalTransition = store.transition.bind(store);
    let paused = false;
    store.transition = async (...args: Parameters<typeof store.transition>) => {
      const result = await originalTransition(...args);
      if (result && !paused && args[1] === 'reserved' && args[2] === 'dispatching') {
        paused = true;
        const response = await command('pause'); assert.equal(response.status, 200);
        assert.equal((await response.json()).state, 'paused');
      }
      return result;
    };
    const calls: string[] = [];
    const dispatcher = new CampaignDispatcher(store, { send: async (_instance, phone) => {
      calls.push(phone); return { messageId: 'synthetic-ack' };
    } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
      failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
      () => new Date('2026-01-05T12:00:00Z'), () => 0);
    const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
    const dispatch = () => dispatcher.dispatch(campaign, recipient, { region: '+1' }, [sender]);
    assert.equal(await dispatch(), 'campaign_inactive');
    assert.equal(paused, true); assert.equal(await store.getLifecycle(campaign.id), 'paused');
    assert.deepEqual(calls, []);
    const released = await store.listSends(campaign.id);
    assert.equal(released.length, 1); assert.equal(released[0].state, 'released');
    assert.equal(released[0].messageId, undefined);
    assert.equal(await dispatch(), 'campaign_inactive');
    assert.deepEqual(await store.listSends(campaign.id), released);
    assert.equal((await command('resume')).status, 200);
    assert.equal(await dispatch(), 'sent');
    assert.deepEqual(calls, [recipient.phone]);
    const sends = await store.listSends(campaign.id);
    assert.equal(sends.length, 2);
    assert.deepEqual(sends.map(row => row.state).sort(), ['released', 'sent']);
    const sent = sends.find(row => row.state === 'sent'); assert.ok(sent);
    assert.equal(sent.phone, recipient.phone); assert.equal(sent.instanceId, 'A');
    assert.equal(sent.messageId, 'synthetic-ack');
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
