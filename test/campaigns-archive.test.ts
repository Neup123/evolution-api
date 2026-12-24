import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ArchiveService } from '../src/api/services/archive.service';

const pn = '12025550123@s.whatsapp.net';
const lid = '987654321@lid';
const at = new Date('2026-01-05T12:00:00Z');

test('archive timestamp lookup resolves only unambiguous account-scoped historical LID ownership', async () => {
  const calls: any[] = [];
  let direct = false;
  let owners: Array<{ pnJid: string | null }> = [{ pnJid: pn }];
  let aliases = [{ lidJid: lid, validFrom: new Date('2026-01-01'), validTo: new Date('2026-01-06') }];
  const service = Object.create(ArchiveService.prototype) as ArchiveService;
  Object.defineProperty(service, 'prisma', {
    value: {
      archiveAccount: { findUnique: async () => ({ id: 'account-a' }) },
      archiveMessage: {
        findFirst: async (query: any) => {
          assert.deepEqual(query.where, { accountId: 'account-a', waMessageId: 'message', chatJid: pn, fromMe: true });
          return direct ? { sentAt: at } : null;
        },
        findMany: async (query: any) => {
          assert.deepEqual(query.where, {
            accountId: 'account-a', waMessageId: 'message', chatJid: { in: [lid] }, fromMe: true,
          });
          return [{ chatJid: lid, sentAt: at }];
        },
      },
      archiveIdentityMapping: {
        findMany: async (query: any) => {
          calls.push(query);
          assert.equal(query.where.accountId, 'account-a');
          if (query.where.pnJid) {
            assert.equal(query.where.pnJid, pn);
            return aliases;
          }
          assert.equal(query.where.lidJid, lid);
          assert.deepEqual(query.where.validFrom, { lte: at });
          assert.deepEqual(query.where.OR, [{ validTo: null }, { validTo: { gt: at } }]);
          return owners;
        },
      },
    },
  });
  const lookup = () => service.campaignMessageTimestamp('instance', 'message', pn, true);
  assert.equal(await lookup(), at.toISOString());
  owners = [];
  assert.equal(await lookup(), undefined);
  owners = [{ pnJid: pn }, { pnJid: '12025550124@s.whatsapp.net' }];
  assert.equal(await lookup(), undefined);
  aliases = [];
  assert.equal(await lookup(), undefined);
  const count = calls.length;
  direct = true;
  assert.equal(await lookup(), at.toISOString());
  assert.equal(calls.length, count);
});
