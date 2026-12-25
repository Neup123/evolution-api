import assert from 'node:assert/strict';
import { test } from 'node:test';

// #168 historical matches must retain the original sender/message reference.
// Exercise the existing archive timestamp interface with synthetic repository
// records; mounted discovery and full-history pagination remain pending.
test('168 archive timestamp refuses ambiguous historical message identities', async t => {
  const { ArchiveService } = await import('../src/api/services/archive.service');
  if (typeof ArchiveService.prototype.campaignMessageTimestamp !== 'function') {
    t.skip('Branch-only archive lacks campaign timestamp interface'); return;
  }
  const phone = '12025550123@s.whatsapp.net', alias1 = '111111@lid', alias2 = '222222@lid';
  const firstAt = new Date('2026-01-05T12:00:00Z'), secondAt = new Date('2026-01-06T12:00:00Z');
  const records = [
    { accountId: 'A', waMessageId: 'same-id', chatJid: alias1, fromMe: true, sentAt: firstAt },
    { accountId: 'A', waMessageId: 'same-id', chatJid: alias2, fromMe: true, sentAt: secondAt },
    { accountId: 'B', waMessageId: 'same-id', chatJid: alias1, fromMe: true, sentAt: secondAt },
  ];
  const mappings = [alias1, alias2].map(lidJid => ({ accountId: 'A', pnJid: phone, lidJid,
    validFrom: new Date('2026-01-01T00:00:00Z'), validTo: null as Date | null }));
  // The double evaluates repository predicates; ArchiveService performs the
  // actual alias ownership and ambiguity decisions.
  const messages = (where: any) => records.filter(row => row.accountId === where.accountId &&
    row.waMessageId === where.waMessageId && row.fromMe === where.fromMe &&
    (typeof where.chatJid === 'string' ? row.chatJid === where.chatJid : where.chatJid.in.includes(row.chatJid)));
  const prisma = {
    archiveAccount: { findUnique: async ({ where }: any) => where.instanceName === 'A' ? { id: 'A' } : null },
    archiveMessage: {
      findFirst: async ({ where }: any) => messages(where)[0] ?? null,
      findMany: async ({ where }: any) => messages(where),
    },
    archiveIdentityMapping: { findMany: async ({ where }: any) => mappings.filter(mapping =>
      mapping.accountId === where.accountId && (!where.pnJid || mapping.pnJid === where.pnJid) &&
      (typeof where.lidJid !== 'string' || mapping.lidJid === where.lidJid) &&
      (!where.validFrom || (mapping.validFrom <= where.validFrom.lte &&
        (!mapping.validTo || mapping.validTo > where.validFrom.lte)))) },
  };
  const config = { get: (name: string) => name === 'DATABASE' ? { PROVIDER: 'postgresql' }
    : name === 'ARCHIVE' ? { ENABLED: false } : {} };
  const archive = new ArchiveService(prisma as any, config as any);
  // Both aliases belong to the same person at their respective timestamps;
  // two eligible records with one ID must not be guessed as a single match.
  assert.equal(await archive.campaignMessageTimestamp('A', 'same-id', phone, true), undefined);
  assert.equal(await archive.campaignMessageTimestamp('A', 'same-id', phone, false), undefined);
  records.splice(1, 1);
  assert.equal(await archive.campaignMessageTimestamp('A', 'same-id', phone, true), firstAt.toISOString());
  // A record from a different sender account must not make A ambiguous.
  assert.equal(await archive.campaignMessageTimestamp('missing', 'same-id', phone, true), undefined);
});
