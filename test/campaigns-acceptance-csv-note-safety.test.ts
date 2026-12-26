import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 recipient-level JSON and CSV exports. Outcome notes are synthetic;
// the real marking and export routes are exercised without a browser or WA.
test('168 CSV export treats formula-like outcome notes as literal while JSON retains original notes', async t => {
  const { default: express } = await import('express');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req, _res, next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/:id/results')) {
    t.skip('Branch-only tree lacks recipient results export endpoint'); return;
  }
  const campaign = { id: 'csv-note-safety', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {}, outcomeStatuses: [{ id: 'review', name: 'Review', color: '#123456', countsAsSuccess: false }] };
  const notes = ['=SUM(1,2)', '  +formula', '@formula', '-10', '\tstarts-tab', 'Safe, "quoted"'];
  const phones = notes.map((_, index) => '+120255501' + (23 + index));
  await store.saveCampaign(campaign);
  for (const phone of phones) await store.upsertRecipient({ campaignId: campaign.id, phone, sources: ['imported'], variables: {} });
  const app = express(); app.use(express.json()); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    for (const [index, phone] of phones.entries()) {
      const response = await fetch(base + '/recipients/' + encodeURIComponent(phone) + '/outcome', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ statusId: 'review', markedBy: 'synthetic-actor', note: notes[index] }),
      });
      assert.equal(response.status, 201);
    }
    const jsonResponse = await fetch(base + '/results?format=json'); assert.equal(jsonResponse.status, 200);
    const json = (await jsonResponse.json()).rows as any[];
    assert.deepEqual(json.map(row => row.phone), phones);
    assert.deepEqual(json.map(row => row.note), notes);
    const csvResponse = await fetch(base + '/results?format=csv'); assert.equal(csvResponse.status, 200);
    assert.match(csvResponse.headers.get('content-type') ?? '', /text\/csv/);
    const [header, ...lines] = (await csvResponse.text()).split('\r\n');
    const columns = header.split(','); assert.equal(lines.length, notes.length);
    const decode = (line: string) => {
      const cells = [...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(match => match[1].replace(/""/g, '"'));
      assert.equal(cells.length, columns.length);
      return Object.fromEntries(columns.map((column, index) => [column, cells[index]]));
    };
    const csv = lines.map(decode);
    assert.deepEqual(csv.map(row => row.phone), phones.map(phone => "'" + phone));
    assert.deepEqual(csv.map(row => row.note), notes.map((note, index) => index < 5 ? "'" + note : note));
    assert.deepEqual(csv.map(row => row.markedBy), notes.map(() => 'synthetic-actor'));
    assert.deepEqual((await store.listSends(campaign.id)), []);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
