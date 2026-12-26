import assert from 'node:assert/strict';
import { test } from 'node:test';

// #168 safety: suppression must be rechecked immediately before transport.
// A test barrier injects the real inbound adapter after the real storage
// transition; production event mounting and atomic transport fencing remain
// separate concerns.
test('168 inbound opt-out after reservation releases it before transport', async t => {
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { CampaignDispatcher } = await import('../src/campaigns/dispatch');
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/opt-out-sentences')) {
    t.skip('Branch-only tree lacks inbound opt-out configuration'); return;
  }
  const { suppressInboundOptOut } = await import('../src/campaigns/opt-out');
  const campaign = { id: 'opt-out-race', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const rows = ['23', '24'].map(suffix => ({ campaignId: campaign.id, phone: '+120255501' + suffix,
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  await store.saveOptOutSentences({ en: ['STOP'] });
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const originalTransition = store.transition.bind(store);
  let injected = false;
  store.transition = async (...args: Parameters<typeof store.transition>) => {
    const result = await originalTransition(...args);
    if (result && !injected && args[1] === 'reserved' && args[2] === 'dispatching') {
      injected = true;
      await suppressInboundOptOut(store, 'messages.upsert', {
        key: { remoteJid: rows[0].phone.slice(1) + '@s.whatsapp.net', fromMe: false },
        message: { conversation: 'Please STOP now' },
      }, '2026-01-05T12:00:00Z');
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
  assert.equal(await dispatcher.dispatch(campaign, rows[0], { region: '+1' }, [sender]), 'opted_out');
  assert.equal(injected, true); assert.ok(await store.getOptOut(rows[0].phone));
  assert.deepEqual(calls, []);
  const released = await store.listSends(campaign.id);
  assert.equal(released.length, 1); assert.equal(released[0].phone, rows[0].phone);
  assert.equal(released[0].state, 'released'); assert.equal(released[0].messageId, undefined);
  assert.equal(await dispatcher.dispatch(campaign, rows[0], { region: '+1' }, [sender]), 'opted_out');
  assert.equal(await dispatcher.dispatch(campaign, rows[1], { region: '+1' }, [sender]), 'sent');
  assert.deepEqual(calls, [rows[1].phone]);
  assert.deepEqual((await store.listSends(campaign.id)).map(row => [row.phone, row.state]).sort(),
    [[rows[0].phone, 'released'], [rows[1].phone, 'sent']].sort());
});
