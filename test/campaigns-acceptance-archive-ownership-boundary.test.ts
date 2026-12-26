import assert from 'node:assert/strict';
import { test } from 'node:test';

// #168 historical message references must be attributed to the right sender
// and recipient at send time. This exercises the existing archive timestamp
// interface with synthetic repository records; mounted discovery and full
// conversation pagination remain pending separately.
test('168 archive historical identity ownership uses exact start and end boundaries', async t => {
  const { ArchiveService } = await import('../src/api/services/archive.service');
  if (typeof ArchiveService.prototype.campaignMessageTimestamp !== 'function') {
    t.skip('Branch-only archive lacks campaign timestamp interface'); return;
  }
  const phone = '12025550123@s.whatsapp.net', other = '12025550124@s.whatsapp.net', lid = '123456@lid';
  const start = new Date('2026-01-05T12:00:00.000Z'), end = new Date('2026-01-06T12:00:00.000Z');
  const times = [
    new Date(start.getTime() - 1), start,
    new Date(end.getTime() - 1), end,
  ];
  const records = times.map((sentAt, index) => ({ accountId: 'A', waMessageId: 'historical-' + index,
    chatJid: lid, fromMe: true, sentAt }));
  const mappings = [
    { accountId: 'A', pnJid: phone, lidJid: lid, validFrom: start, validTo: end as Date | null },
    { accountId: 'A', pnJid: other, lidJid: lid, validFrom: end, validTo: null as Date | null },
  ];
  // The double evaluates repository predicates; ArchiveService performs the
  // actual timestamp-based ownership checks.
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
  assert.equal(await archive.campaignMessageTimestamp('A', 'historical-0', phone, true), undefined);
  assert.equal(await archive.campaignMessageTimestamp('A', 'historical-1', phone, true), times[1].toISOString());
  assert.equal(await archive.campaignMessageTimestamp('A', 'historical-2', phone, true), times[2].toISOString());
  assert.equal(await archive.campaignMessageTimestamp('A', 'historical-3', phone, true), undefined);
  assert.equal(await archive.campaignMessageTimestamp('A', 'historical-2', other, true), undefined);
  assert.equal(await archive.campaignMessageTimestamp('A', 'historical-3', other, true), times[3].toISOString());
  assert.equal(await archive.campaignMessageTimestamp('A', 'historical-1', phone, false), undefined);
});
