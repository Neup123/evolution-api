import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 preview remains live: use the actual planning source and dispatcher
// with synthetic core records. Automatic worker scheduling remains pending.
test('168 live contact audience remains open and includes a contact added after the first send', async t => {
  const { default: express } = await import('express');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'live-contact-completion', name: 'Synthetic',
    audience: { sources: ['contacts'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
  const calls: string[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (_instance, phone) => {
    calls.push(phone); return { messageId: 'synthetic-' + calls.length };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
    () => new Date('2026-01-05T12:00:00Z'), () => 0);
  if (typeof dispatcher.completeIfFinished !== 'function') {
    t.skip('Branch-only tree lacks campaign completion interface'); return;
  }
  const { CoreCampaignPlanningSource } = await import('../src/campaigns/planning-source');
  const first = '+12025550123', later = '+12025550124';
  const contacts = [{ remoteJid: first.slice(1) + '@s.whatsapp.net' }];
  const repository = { instance: { findMany: async () => [{ id: 'A', name: 'sender-a' }] },
    contact: { findMany: async () => structuredClone(contacts) }, chat: { findMany: async () => [] } };
  const source = new CoreCampaignPlanningSource(repository as any, () => true,
    async () => ({ campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 }),
    async () => ({ region: '+1' }));
  const router = createCampaignRouter(store, source, (_req, _res, next) => next());
  await store.saveCampaign(campaign);
  const app = express(); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id + '/preview';
    const preview = async () => { const response = await fetch(url); assert.equal(response.status, 200); return response.json(); };
    const before = await preview();
    assert.deepEqual(before.assignments.map((row: any) => row.phone), [first]);
    assert.deepEqual(await store.listSends(campaign.id), []);
    assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
    const initial = await source.snapshot(campaign);
    assert.equal(await dispatcher.dispatch(campaign, { ...initial.recipients[0], timezone: 'UTC' },
      { region: '+1' }, [sender]), 'sent');
    assert.equal(await dispatcher.completeIfFinished(campaign), false);
    assert.equal(await store.getLifecycle(campaign.id), 'running');
    contacts.push({ remoteJid: later.slice(1) + '@s.whatsapp.net' });
    const after = await preview();
    assert.deepEqual(after.assignments.map((row: any) => row.phone).sort(), [first, later]);
    const snapshot = await source.snapshot(campaign);
    const next = snapshot.recipients.find(row => row.phone === later); assert.ok(next);
    assert.equal(await dispatcher.dispatch(campaign, { ...next, timezone: 'UTC' }, { region: '+1' }, [sender]), 'sent');
    assert.equal(await dispatcher.dispatch(campaign, { ...initial.recipients[0], timezone: 'UTC' },
      { region: '+1' }, [sender]), 'not_reserved');
    assert.deepEqual(calls, [first, later]);
    assert.deepEqual((await store.listSends(campaign.id)).map(row => row.phone).sort(), [first, later]);
    assert.equal(await dispatcher.completeIfFinished(campaign), false);
    assert.equal(await store.getLifecycle(campaign.id), 'running');
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
