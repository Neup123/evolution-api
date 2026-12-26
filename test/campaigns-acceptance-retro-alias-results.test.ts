import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

// #168 historical messages must remain linked to the correct recipient and
// original sender. This joins the real results route and archive timestamp
// lookup with synthetic discovery and repository records; production mounting
// and full-history pagination remain pending.
test('168 retro results resolve historical alias ownership rather than current ownership', async t => {
  const { default: express } = await import('express');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { ArchiveService } = await import('../src/api/services/archive.service');
  if (typeof ArchiveService.prototype.campaignMessageTimestamp !== 'function') {
    t.skip('Branch-only archive lacks campaign timestamp interface'); return;
  }
  const now = Date.now(), phone = '+12025550123', pn = phone.slice(1) + '@s.whatsapp.net';
  const other = '12025550124@s.whatsapp.net', lid = '123456@lid';
  const sentAt = new Date(now - 4 * 3600000), replyAt = new Date(now - 3 * 3600000);
  const discoveredAt = new Date(now - 3600000).toISOString();
  const candidate = { phone, instanceId: 'A', language: 'en', messageId: 'historical',
    sentAt: discoveredAt, similarity: 95 };
  const mappings = [
    { accountId: 'A', pnJid: pn, lidJid: lid, validFrom: new Date(now - 6 * 3600000), validTo: new Date(now - 2 * 3600000) as Date | null },
    { accountId: 'A', pnJid: other, lidJid: lid, validFrom: new Date(now - 2 * 3600000), validTo: null as Date | null },
  ];
  const records = [
    { accountId: 'A', waMessageId: 'historical', chatJid: lid, fromMe: true, sentAt },
    { accountId: 'A', waMessageId: 'reply', chatJid: lid, fromMe: false, sentAt: replyAt },
    { accountId: 'B', waMessageId: 'historical', chatJid: lid, fromMe: true, sentAt: new Date(now - 3600000) },
  ];
  const messages = (where: any) => records.filter(row => row.accountId === where.accountId &&
    row.waMessageId === where.waMessageId && row.fromMe === where.fromMe &&
    (typeof where.chatJid === 'string' ? row.chatJid === where.chatJid : where.chatJid.in.includes(row.chatJid)));
  const prisma = {
    archiveAccount: { findUnique: async ({ where }: any) => where.instanceName === 'A' ? { id: 'A' } : null },
    archiveMessage: { findFirst: async ({ where }: any) => messages(where)[0] ?? null,
      findMany: async ({ where }: any) => messages(where) },
    archiveIdentityMapping: { findMany: async ({ where }: any) => mappings.filter(mapping =>
      mapping.accountId === where.accountId && (!where.pnJid || mapping.pnJid === where.pnJid) &&
      (typeof where.lidJid !== 'string' || mapping.lidJid === where.lidJid) &&
      (!where.validFrom || (mapping.validFrom <= where.validFrom.lte &&
        (!mapping.validTo || mapping.validTo > where.validFrom.lte)))) },
  };
  const config = { get: (name: string) => name === 'DATABASE' ? { PROVIDER: 'postgresql' }
    : name === 'ARCHIVE' ? { ENABLED: false } : {} };
  const archive = new ArchiveService(prisma as any, config as any);
  const store = new MemoryCampaignStorage();
  const campaign = { id: 'retro-alias-results', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {} };
  const router = Reflect.apply(createCampaignRouter, undefined, [store,
    { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) },
    (_req: any, _res: any, next: any) => next(), undefined, undefined,
    async (instance: string, number: string, messageId: string, fromMe: boolean) =>
      archive.campaignMessageTimestamp(instance, messageId, number.slice(1) + '@s.whatsapp.net', fromMe),
    async () => [candidate]]);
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
    assert.equal(await store.saveReply({ id: 'reply-record', campaignId: campaign.id, phone, instanceId: 'A',
      messageId: 'reply', direction: 'inbound', text: 'Synthetic', createdAt: new Date(now).toISOString() }), true);
    const response = await fetch(base + '/results'); assert.equal(response.status, 200);
    const rows = (await response.json()).rows; assert.equal(rows.length, 1);
    assert.equal(rows[0].phone, phone); assert.equal(rows[0].instanceId, 'A');
    assert.equal(rows[0].source, 'retro-matched'); assert.equal(rows[0].sendStatus, 'sent');
    assert.equal(rows[0].sentAt, sentAt.toISOString()); assert.equal(rows[0].firstReplyAt, replyAt.toISOString());
    assert.equal(rows[0].replied, true);
    assert.equal(await archive.campaignMessageTimestamp('A', 'historical', other, true), undefined);
    const sends = await store.listSends(campaign.id); assert.equal(sends.length, 1);
    assert.equal(sends[0].instanceId, 'A'); assert.equal(sends[0].messageId, 'historical');
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
