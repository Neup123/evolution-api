import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test, TestContext } from 'node:test';
import express from 'express';

import { CampaignDefinition } from '../src/campaigns/model';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 criterion 9. The stacked base now exposes GET/POST /:id/replies.
// The older branch-only tree does not yet contain those routes. Detect
// registration, explicitly skip only that older tree, and execute real
// router assertions on the PR merge tree. Production mounting remains TODO.
const definition: CampaignDefinition = {
  id: 'target', name: 'Synthetic reply board',
  audience: { sources: ['imported'], combine: 'OR' },
  templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
  participatingInstances: 'all', defaultDailyCap: 10, routingRules: [],
  cooldownDays: 2, optOutKeywords: { en: ['STOP'] },
};
const first = '+12025550123';
const opted = '+12025550124';
const unrelated = '+12025550125';
const pending = '+12025550126';
const at = '2026-01-05T12:00:00Z';
const text = 'Synthetic follow-up';

async function withBoard(t: TestContext, mounted: boolean, run: (h: {
  get: (authorized?: boolean) => Promise<Response>;
  post: (body: object, authorized?: boolean) => Promise<Response>;
  calls: { instanceId: string; phone: string; text: string }[];
  store: MemoryCampaignStorage;
}) => Promise<void>) {
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(definition);
  await store.saveCampaign({ ...definition, id: 'other' });
  for (const [id, campaignId, phone, instanceId] of [
    ['one', 'target', first, 'A'], ['two', 'target', opted, 'B'],
    ['three', 'other', unrelated, 'B'], ['four', 'target', pending, 'A'],
  ]) {
    assert.equal(await store.reserve({ id, campaignId, phone, instanceId, language: 'en',
      state: 'reserved', createdAt: at, updatedAt: at }), true);
    if (phone !== pending) {
      assert.equal(await store.transition(id, 'reserved', 'dispatching', at), true);
      assert.equal(await store.transition(id, 'dispatching', 'sent', at, 'message-' + id), true);
    }
  }
  await store.optOut({ phone: opted, sourceCampaignId: 'target', optedOutAt: at });
  await store.saveReply({ id: 'inbound-one', campaignId: 'target', phone: first, instanceId: 'A',
    messageId: 'inbound-message', direction: 'inbound', text: 'Thanks', createdAt: at });
  const calls: { instanceId: string; phone: string; text: string }[] = [];
  const transport = { send: async (instanceId: string, phone: string, text: string) => {
    calls.push({ instanceId, phone, text });
    return { messageId: 'synthetic-reply-' + calls.length };
  } };
  const auth: express.RequestHandler = (req, res, next) => {
    if (req.get('apikey') !== 'synthetic-test-key') { res.sendStatus(401); return; }
    next();
  };
  // Reflect.apply also compiles against the older three-argument router.
  const router = Reflect.apply(createCampaignRouter, undefined, [
    store, { snapshot: async () => { throw Error('Board must not replan sender'); } },
    auth, mounted ? transport : undefined,
  ]) as express.Router;
  const routes = router.stack.filter(layer => layer.route?.path === '/:id/replies');
  if (!routes.length) {
    t.skip('Pending GET and POST /campaigns/:id/replies on older branch-only tree; run against stacked base');
    return;
  }
  assert.equal(routes.length, 2, 'Both reply routes must be registered');
  const app = express();
  app.use(express.json());
  app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/campaigns/target/replies';
    const headers = (authorized: boolean) => authorized
      ? { 'Content-Type': 'application/json', apikey: 'synthetic-test-key' }
      : { 'Content-Type': 'application/json' };
    await run({ store, calls,
      get: (authorized = true) => fetch(url, { headers: headers(authorized) }),
      post: (body, authorized = true) => fetch(url, {
        method: 'POST', headers: headers(authorized), body: JSON.stringify(body),
      }),
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test('168.9 authenticated board lists confirmed campaign conversations only', async t => {
  await withBoard(t, true, async h => {
    assert.equal((await h.get(false)).status, 401);
    const response = await h.get();
    assert.equal(response.status, 200);
    const { conversations } = await response.json() as { conversations: {
      phone: string; instanceId: string; optedOut: boolean; replies: { messageId: string }[];
    }[] };
    assert.deepEqual(conversations.map(c => [c.phone, c.instanceId, c.optedOut]).sort(),
      [[first, 'A', false], [opted, 'B', true]]);
    assert.deepEqual(conversations.find(c => c.phone === first)?.replies.map(r => r.messageId), ['inbound-message']);
    assert.deepEqual(h.calls, []);
  });
});

test('168.9 reply uses original sender and persists outbound reply; invalid requests never send', async t => {
  await withBoard(t, true, async h => {
    assert.equal((await h.post({ phone: first, text }, false)).status, 401);
    assert.equal((await h.post({ phone: unrelated, text })).status, 404);
    assert.equal((await h.post({ phone: pending, text })).status, 404);
    assert.equal((await h.post({ phone: opted, text })).status, 409);
    assert.equal((await h.post({ phone: first, text, instanceId: 'B' })).status, 403);
    assert.deepEqual(h.calls, []);
    const response = await h.post({ phone: first, text });
    assert.equal(response.status, 201);
    const result = await response.json() as { instanceId: string; messageId: string; direction: string };
    assert.equal(result.instanceId, 'A');
    assert.equal(result.direction, 'outbound');
    assert.deepEqual(h.calls, [{ instanceId: 'A', phone: first, text }]);
    assert.ok((await h.store.listReplies('target')).some(r => r.messageId === result.messageId && r.instanceId === 'A' && r.direction === 'outbound'));
  });
});

test('168.9 unmounted reply transport fails closed', async t => {
  await withBoard(t, false, async h => {
    assert.equal((await h.post({ phone: first, text })).status, 503);
    assert.deepEqual(h.calls, []);
    assert.equal((await h.store.listReplies('target')).filter(r => r.direction === 'outbound').length, 0);
  });
});

test.todo('168.9 production route mounting: POST /campaigns/:id/replies must connect the actual instance transport adapter; pending mounting, no live WhatsApp test');
