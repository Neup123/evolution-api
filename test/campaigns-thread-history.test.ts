import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCampaignThread } from '../src/campaigns/thread-history';

test('sender-scoped pages enforce historical LID ownership and mark campaign start', async () => {
  const pn = '12025550123@s.whatsapp.net';
  const lid = '123@lid';
  const rows = [
    { id: '4', chatJid: lid, waMessageId: 'other', sentAt: new Date('2026-01-04'), fromMe: false },
    { id: '3', chatJid: lid, waMessageId: 'start', sentAt: new Date('2026-01-03'), fromMe: true },
    { id: '2', chatJid: pn, waMessageId: 'before', sentAt: new Date('2026-01-02'), fromMe: false },
    { id: '1', chatJid: lid, waMessageId: 'ambiguous', sentAt: new Date('2026-01-01'), fromMe: false },
  ];
  const prisma = {
    archiveAccount: { findUnique: async ({ where }: any) => where.instanceName === 'sender' ? { id: 'a' } : null },
    archiveIdentityMapping: { findMany: async ({ where }: any) => {
      assert.equal(where.accountId, 'a');
      if (where.pnJid) return [{ lidJid: lid }];
      const day = where.validFrom.lte.getUTCDate();
      return day === 3 ? [{ pnJid: pn }] : day === 1 ? [{ pnJid: pn }, { pnJid: 'other' }] : [{ pnJid: 'other' }];
    } },
    archiveMessage: { findMany: async ({ where, take }: any) => {
      assert.equal(where.accountId, 'a');
      const before = where.OR?.[0].sentAt.lt as Date | undefined;
      return rows.filter(row => !before || row.sentAt < before).slice(0, take);
    } },
    archiveMessageRevision: { findFirst: async ({ where }: any) => ({ projection: { text: where.archiveMessageId } }) },
  };
  const first = await readCampaignThread(prisma, 'sender', '+12025550123', 'start', 2);
  assert.deepEqual(first.messages.map(m => [m.id, m.campaignStart]), [['start', true]]);
  assert.ok(first.nextCursor);
  const second = await readCampaignThread(prisma, 'sender', '+12025550123', 'start', 2, first.nextCursor!);
  assert.deepEqual(second.messages.map(m => m.id), ['before']);
  assert.equal(second.nextCursor, null);
  await assert.rejects(() => readCampaignThread(prisma, 'other', '+12025550123', 'start', 2));
  await assert.rejects(() => readCampaignThread(prisma, 'sender', '+12025550123', 'start', 2, 'bad'));
});

test('reply board history is authenticated and bound to its confirmed sender', async () => {
  const { once } = await import('node:events');
  const express = (await import('express')).default;
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const calls: unknown[][] = [];
  const storage: any = {
    getCampaign: async (id: string) => id === 'campaign' ? {} : undefined,
    listSends: async () => [{ phone: '+12025550123', instanceId: 'original', state: 'sent', messageId: 'start' }],
  };
  const app = express();
  app.use('/campaigns', createCampaignRouter(storage, {} as any,
    (req, res, next) => req.get('apikey') === 'test' ? next() : res.sendStatus(401),
    undefined, undefined, undefined, undefined,
    async (...args) => { calls.push(args); return { messages: [], nextCursor: null }; }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}/campaigns/campaign/replies/%2B12025550123/history`;
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url + '?limit=101', { headers: { apikey: 'test' } })).status, 400);
    assert.equal((await fetch(url + '?limit=2', { headers: { apikey: 'test' } })).status, 200);
    assert.deepEqual(calls, [['original', '+12025550123', 'start', 2, undefined]]);
    assert.equal((await fetch(url.replace('12025550123', '12025550124'), { headers: { apikey: 'test' } })).status, 404);
  } finally { server.close(); }
});
