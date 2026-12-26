import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 export reflects current outcome state and must not lock later changes.
// Real outcome, JSON, CSV and stats routes use synthetic data only.
test('168 exports stay live across manual outcome changes and reconcile with statistics', async t => {
  const { default: express } = await import('express');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/:id/results')) {
    t.skip('Branch-only tree lacks recipient results export endpoint'); return;
  }
  const campaign = { id: 'live-outcome-export', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {}, outcomeStatuses: [
      { id: 'won', name: 'Completed', color: '#123456', countsAsSuccess: true },
      { id: 'follow', name: 'Follow up', color: '#654321', countsAsSuccess: false },
    ] };
  const phone = '+12025550123';
  await store.saveCampaign(campaign);
  await store.upsertRecipient({ campaignId: campaign.id, phone, sources: ['imported'], variables: {} });
  const app = express(); app.use(express.json()); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    const read = async () => {
      const jsonResponse = await fetch(base + '/results?format=json'); assert.equal(jsonResponse.status, 200);
      const rows = (await jsonResponse.json()).rows; assert.equal(rows.length, 1);
      const csvResponse = await fetch(base + '/results?format=csv'); assert.equal(csvResponse.status, 200);
      const [header, line, ...extra] = (await csvResponse.text()).split('\r\n');
      assert.deepEqual(extra, []);
      const columns = header.split(',');
      const cells = [...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(match => match[1].replace(/""/g, '"'));
      assert.equal(cells.length, columns.length);
      const csv = Object.fromEntries(columns.map((name, index) => [name, cells[index]]));
      const statsResponse = await fetch(base + '/stats'); assert.equal(statsResponse.status, 200);
      return { json: rows[0], csv, stats: await statsResponse.json() };
    };
    const mark = async (statusId: string, note: string) => {
      const response = await fetch(base + '/recipients/' + encodeURIComponent(phone) + '/outcome', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ statusId, note, markedBy: 'synthetic-actor' }),
      });
      assert.equal(response.status, 201); return response.json();
    };
    const before = await read();
    assert.equal(before.json.outcomeStatusId, null); assert.equal(before.csv.outcomeStatusId, '');
    assert.equal(before.stats.totals.recipients, 1); assert.equal(before.stats.totals.successes, 0);
    const won = await mark('won', 'Synthetic completed');
    const completed = await read();
    assert.equal(completed.json.outcomeStatusId, 'won'); assert.equal(completed.csv.outcomeStatusId, 'won');
    assert.equal(completed.json.outcomeStatusName, 'Completed'); assert.equal(completed.csv.outcomeStatusName, 'Completed');
    assert.equal(completed.json.note, won.note); assert.equal(completed.csv.note, won.note);
    assert.equal(completed.stats.totals.successes, 1);
    const follow = await mark('follow', 'Synthetic follow up');
    const updated = await read();
    assert.equal(updated.json.outcomeStatusId, 'follow'); assert.equal(updated.csv.outcomeStatusId, 'follow');
    assert.equal(updated.json.outcomeStatusName, 'Follow up'); assert.equal(updated.csv.outcomeStatusName, 'Follow up');
    assert.equal(updated.json.note, follow.note); assert.equal(updated.csv.note, follow.note);
    assert.equal(updated.json.markedBy, 'synthetic-actor'); assert.equal(updated.csv.markedBy, 'synthetic-actor');
    assert.equal(updated.stats.totals.recipients, 1); assert.equal(updated.stats.totals.successes, 0);
    assert.equal(await store.getLifecycle(campaign.id), 'draft');
    assert.deepEqual(await store.listSends(campaign.id), []);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
