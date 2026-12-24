import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import express from 'express';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { CampaignDefinition, CampaignRecipient } from '../src/campaigns/model';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

test('168 lifecycle preserves recipient progress through pause and resume; cancel is terminal', async () => {
  const definition: CampaignDefinition = {
    id: 'progress', name: 'Synthetic progress', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 2, optOutKeywords: { en: ['STOP'] },
  };
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(definition);
  const rows: CampaignRecipient[] = ['23', '24', '25'].map(n => ({
    campaignId: definition.id, phone: '+120255501' + n, sources: ['imported'], variables: {}, timezone: 'UTC',
  }));
  for (const row of rows) await store.upsertRecipient(row);
  const calls: string[] = [];
  const dispatcher = new CampaignDispatcher(store, {
    send: async (_, phone) => { calls.push(phone); return { messageId: 'synthetic-' + calls.length }; },
  }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
  () => new Date('2026-01-05T12:00:00Z'), () => 0);
  const send = (row: CampaignRecipient) => dispatcher.dispatch(definition, row, { region: '+1' },
    [{ id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 }]);
  const app = express();
  app.use('/campaigns', createCampaignRouter(store, {
    snapshot: async () => { throw Error('Lifecycle must not invoke preview'); },
  }, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + definition.id + '/';
    const command = async (action: string, expected: number) => {
      const response = await fetch(base + action, { method: 'POST' });
      assert.equal(response.status, expected);
    };
    const status = async () => {
      const response = await fetch(base + 'status');
      assert.equal(response.status, 200);
      return response.json();
    };
    await command('resume', 409);
    await command('start', 200);
    assert.equal(await send(rows[0]), 'sent');
    const recorded = await store.listSends(definition.id);
    const progress = await status();
    assert.equal(progress.totalAttempts, 1);
    assert.equal(progress.sendCounts.sent, 1);
    await command('pause', 200);
    await command('pause', 409);
    assert.equal(await send(rows[1]), 'campaign_inactive');
    assert.deepEqual(await store.listSends(definition.id), recorded);
    assert.deepEqual(await status(), progress);
    assert.deepEqual(await store.listRecipients(definition.id), rows);
    await command('resume', 200);
    assert.equal(await send(rows[0]), 'not_reserved');
    assert.equal(await send(rows[1]), 'sent');
    assert.deepEqual((await store.listSends(definition.id))[0], recorded[0]);
    await command('cancel', 200);
    for (const action of ['start', 'pause', 'resume', 'cancel']) await command(action, 409);
    assert.equal(await send(rows[2]), 'campaign_inactive');
    assert.equal(await store.getLifecycle(definition.id), 'cancelled');
    assert.deepEqual(calls, rows.slice(0, 2).map(row => row.phone));
    assert.equal((await status()).sendCounts.sent, 2);
    assert.deepEqual(await store.listRecipients(definition.id), rows);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
test.todo('168 lifecycle automatic worker scheduling after POST /campaigns/:id/resume and cancellation: direct dispatcher test verifies recorded progress, not background orchestration');
