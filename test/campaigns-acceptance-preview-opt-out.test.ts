import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 criteria 8 and 10: a preview must not freeze eligibility. The real
// inbound adapter and dispatcher are called directly; worker orchestration
// and production event mounting remain separately pending.
test('168 opt-out after preview prevents dispatch and appears in a fresh preview', async t => {
  const { default: express } = await import('express');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { CampaignDispatcher } = await import('../src/campaigns/dispatch');
  const store = new MemoryCampaignStorage();
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const router = createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [sender] }) },
    (_req, _res, next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/opt-out-sentences')) {
    t.skip('Branch-only tree lacks the inbound opt-out configuration'); return;
  }
  const { suppressInboundOptOut } = await import('../src/campaigns/opt-out');
  const campaign = { id: 'preview-then-opt-out', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const stopped = '+12025550123', control = '+12025550124';
  const rows = [stopped, control].map(phone => ({ campaignId: campaign.id, phone,
    sources: ['imported'] as const, variables: {}, timezone: 'UTC' }));
  await store.saveCampaign(campaign);
  for (const row of rows) await store.upsertRecipient(row);
  await store.saveOptOutSentences({ en: ['STOP'] });
  const app = express(); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/preview';
    const preview = async () => {
      const response = await fetch(url); assert.equal(response.status, 200); return response.json();
    };
    const before = await preview();
    assert.equal(before.recipientCount, 2); assert.equal(before.assignedCount, 2);
    for (const phone of [stopped, control]) assert.equal(before.assignments.find((row: any) => row.phone === phone)?.instanceId, 'A');
    assert.deepEqual(await store.listSends(campaign.id), []);
    const inbound = { key: { remoteJid: stopped.slice(1) + '@s.whatsapp.net', fromMe: false },
      message: { conversation: 'Please STOP now' } };
    await suppressInboundOptOut(store, 'messages.upsert', inbound, '2026-01-05T11:00:00Z');
    assert.ok(await store.getOptOut(stopped));
    assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
    const calls: string[] = [];
    const dispatcher = new CampaignDispatcher(store, { send: async (_instance, phone) => {
      calls.push(phone); return { messageId: 'synthetic-ack' };
    } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
      failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
      () => new Date('2026-01-05T12:00:00Z'), () => 0);
    // Do not request another preview before dispatch.
    assert.equal(await dispatcher.dispatch(campaign, rows[0], { region: '+1' }, [sender]), 'opted_out');
    assert.equal(await dispatcher.dispatch(campaign, rows[1], { region: '+1' }, [sender]), 'sent');
    assert.deepEqual(calls, [control]);
    assert.deepEqual((await store.listSends(campaign.id)).map(row => row.phone), [control]);
    const after = await preview();
    assert.equal(after.recipientCount, 2); assert.equal(after.assignedCount, 0);
    assert.equal(after.assignments.find((row: any) => row.phone === stopped)?.excluded, 'opted_out');
    assert.equal(after.assignments.find((row: any) => row.phone === control)?.excluded, 'already_processed');
    assert.equal(after.assignments.find((row: any) => row.phone === control)?.instanceId, undefined);
    assert.deepEqual((await store.listSends(campaign.id)).map(row => row.phone), [control]);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
