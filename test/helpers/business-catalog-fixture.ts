import assert from 'node:assert/strict';
import { boundedRead } from '../../src/utils/bounded-read';
import { createJid } from '../../src/utils/createJid';
import { fixtureClass } from './production-method-fixture';

export const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
export function fixture(pages: any[] = [], collections: any = { collections: [] }, deadlineMs = 60_000) {
  const calls: any[] = [];
  const Fixture = fixtureClass(path, 'BaileysStartupService', [
    'resolveCatalogOwner', 'runCatalogRead', 'fetchCatalog', 'getCatalog', 'fetchCollections', 'getCollections',
  ], {
    createJid,
    boundedRead: (operation: (signal: AbortSignal) => Promise<unknown>, timeout: number, message: string) => {
      assert.equal(timeout, 60_000);
      return boundedRead(operation, deadlineMs, message);
    },
    BadRequestException: Error,
    InternalServerErrorException: Error,
  });
  const service = Object.assign(new Fixture(), {
    client: {
      user: { id: '123:2@s.whatsapp.net', name: 'Self' },
      authState: { creds: { me: { lid: '789:2@lid' } } },
      getCatalog: async (options: any) => {
        calls.push(['catalog', options]);
        const page = pages.shift();
        if (page instanceof Error) throw page;
        return page;
      },
      getCollections: async (jid: string, limit: number) => {
        calls.push(['collections', jid, limit]);
        if (collections instanceof Error) throw collections;
        return collections;
      },
    },
    whatsappNumber: async ({ numbers }: any) => {
      calls.push(['lookup', ...numbers]);
      return [{ exists: true, jid: '456@s.whatsapp.net', lid: '987@lid', name: 'Other' }];
    },
    fetchBusinessProfile: async (jid: string) => {
      calls.push(['profile', jid]);
      return { isBusiness: true };
    },
  });
  return { service, calls };
}

