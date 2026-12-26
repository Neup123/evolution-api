import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 historical replies must stay scoped to the campaign's original sender.
// The real results route and archive timestamp lookup use synthetic repository
// records; mounted discovery and full-history pagination remain pending.
test('168 retro results choose the earliest archived reply after the send on its original sender', async t => {
  const { default: express } = await import('express');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { ArchiveService } = await import('../src/api/services/archive.service');
  if (typeof ArchiveService.prototype.campaignMessageTimestamp !== 'function') {
    t.skip('Branch-only archive lacks campaign timestamp interface'); return;
  }
  const now = Date.now(), phone = '+12025550123', jid = phone.slice(1) + '@s.whatsapp.net';
  const at = (hours: number) => new Date(now - hours * 3600000);
  const candidate = { phone, instanceId: 'A', language: 'en', messageId: 'sent-id',
    sentAt: at(2).toISOString(), similarity: 95 };
  const records = [
    { accountId: 'A', waMessageId: 'sent-id', chatJid: jid, fromMe: true, sentAt: at(4) },
    { accountId: 'A', waMessageId: 'pre', chatJid: jid, fromMe: false, sentAt: at(5) },
    { accountId: 'A', waMessageId: 'later', chatJid: jid, fromMe: false, sentAt: at(1) },
    { accountId: 'A', waMessageId: 'first', chatJid: jid, fromMe: false, sentAt: at(3) },
    { accountId: 'B', waMessageId: 'wrong-sender', chatJid: jid, fromMe: false, sentAt: at(3.5) },
  ];
  const prisma = {
    archiveAccount: { findUnique: async ({ where }: any) => ['A', 'B'].includes(where.instanceName) ? { id: where.instanceName } : null },
    archiveMessage: { findFirst: async ({ where }: any) => records.find(row => row.accountId === where.accountId &&
      row.waMessageId === where.waMessageId && row.chatJid === where.chatJid && row.fromMe === where.fromMe) ?? null },
  };
  const config = { get: (name: string) => name === 'DATABASE' ? { PROVIDER: 'postgresql' }
    : name === 'ARCHIVE' ? { ENABLED: false } : {} };
  const archive = new ArchiveService(prisma as any, config as any);
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'retro-reply-timeline', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const lookups: { instance: string; messageId: string; fromMe: boolean }[] = [];
  const router = Reflect.apply(createCampaignRouter, undefined, [store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req: any, _res: any, next: any) => next(), undefined, undefined,
    async (instance: string, number: string, messageId: string, fromMe: boolean) => {
      lookups.push({ instance, messageId, fromMe });
      return archive.campaignMessageTimestamp(instance, messageId, number.slice(1) + '@s.whatsapp.net', fromMe);
    }, async () => [candidate]]);
  if (!router.stack.some((layer: any) => layer.route?.path === '/:id/retro-match/approve')) {
    t.skip('Branch-only tree lacks retro-match approval endpoint'); return;
  }
  await store.saveCampaign(campaign);
  const app = express(); app.use(express.json()); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    const approve = await fetch(base + '/retro-match/approve', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ days: 5, threshold: 80, approved: [candidate] }) });
    assert.equal(approve.status, 200); assert.deepEqual(await approve.json(), { added: 1 });
    // Arrival order differs from historical order; another sender's reply
    // and a reply predating the campaign send must not win.
    for (const [messageId, instanceId] of [['later', 'A'], ['pre', 'A'], ['wrong-sender', 'B'], ['first', 'A']]) {
      assert.equal(await store.saveReply({ id: messageId, campaignId: campaign.id, phone, instanceId,
        messageId, direction: 'inbound', text: 'Synthetic', createdAt: new Date(now).toISOString() }), true);
    }
    const response = await fetch(base + '/results'); assert.equal(response.status, 200);
    const rows = (await response.json()).rows; assert.equal(rows.length, 1);
    assert.equal(rows[0].phone, phone); assert.equal(rows[0].instanceId, 'A');
    assert.equal(rows[0].sentAt, at(4).toISOString()); assert.equal(rows[0].firstReplyAt, at(3).toISOString());
    assert.equal(rows[0].replied, true); assert.equal(rows[0].source, 'retro-matched');
    assert.equal(lookups.filter(item => item.instance === 'B').length, 0);
    assert.deepEqual(lookups.filter(item => !item.fromMe).map(item => item.messageId).sort(), ['first', 'later', 'pre']);
    const sends = await store.listSends(campaign.id); assert.equal(sends.length, 1);
    assert.equal(sends[0].instanceId, 'A'); assert.equal(sends[0].messageId, 'sent-id');
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
