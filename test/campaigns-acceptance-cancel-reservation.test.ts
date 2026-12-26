import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 cancellation must stop pending sends. The barrier triggers the real
// cancel route after reservation but before synthetic transport; automatic
// worker scheduling and atomic fencing of external transport remain separate.
test('168 cancel after reservation prevents transport and remains terminal', async () => {
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'cancel-reservation', name: 'Synthetic',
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
    const transition = store.transition.bind(store);
    let cancelled = false;
    store.transition = async (...args: Parameters<typeof store.transition>) => {
      const result = await transition(...args);
      if (result && !cancelled && args[1] === 'reserved' && args[2] === 'dispatching') {
        cancelled = true;
        const response = await command('cancel'); assert.equal(response.status, 200);
        assert.equal((await response.json()).state, 'cancelled');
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
    assert.equal(cancelled, true); assert.equal(await store.getLifecycle(campaign.id), 'cancelled');
    assert.deepEqual(calls, []);
    const released = await store.listSends(campaign.id);
    assert.equal(released.length, 1); assert.equal(released[0].phone, recipient.phone);
    assert.equal(released[0].state, 'released'); assert.equal(released[0].messageId, undefined);
    for (const action of ['start', 'resume', 'pause', 'cancel']) assert.equal((await command(action)).status, 409);
    assert.equal(await dispatch(), 'campaign_inactive');
    assert.deepEqual(calls, []);
    assert.deepEqual(await store.listSends(campaign.id), released);
    assert.equal(await store.getLifecycle(campaign.id), 'cancelled');
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
