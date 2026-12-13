import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createJid } from '../src/utils/createJid';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
function fixture(pages: any[] = [], collections: any = { collections: [] }) {
  const calls: any[] = [];
  const Fixture = fixtureClass(path, 'BaileysStartupService', [
    'resolveCatalogOwner', 'fetchCatalog', 'getCatalog', 'fetchCollections', 'getCollections',
  ], { createJid, BadRequestException: Error, InternalServerErrorException: Error });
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

test('own catalog leaves native JID unspecified and passes opaque cursors unchanged', async () => {
  const { service, calls } = fixture([
    { products: [{ id: 'p1' }], nextPageCursor: 'opaque-cursor:not-base64' },
    { products: [{ id: 'p2' }] },
  ]);
  const result = await service.fetchCatalog('fixture', {});
  assert.deepEqual(result.catalog.map((p: any) => p.id), ['p1', 'p2']);
  assert.equal(result.catalogLength, 2);
  assert.equal(result.catalogComplete, true);
  assert.equal(result.nextPageCursor, undefined);
  assert.deepEqual(calls, [
    ['profile', '123@s.whatsapp.net'],
    ['catalog', { jid: undefined, limit: 10, cursor: undefined }],
    ['catalog', { jid: undefined, limit: 10, cursor: 'opaque-cursor:not-base64' }],
  ]);
});

test('other business uses one authorized lookup and known LID, not group identity', async () => {
  const { service, calls } = fixture([{ products: [] }]);
  const result = await service.fetchCatalog('fixture', { number: '456', cursor: 'resume', limit: 4 });
  assert.equal(result.catalogComplete, true);
  assert.deepEqual(result.catalog, []);
  assert.deepEqual(calls, [
    ['lookup', '456@s.whatsapp.net'],
    ['profile', '456@s.whatsapp.net'],
    ['catalog', { jid: '987@lid', limit: 4, cursor: 'resume' }],
  ]);
  for (const number of ['12@g.us', '456@newsletter', '456@unknown.test', 'bad456']) {
    await assert.rejects(service.fetchCatalog('fixture', { number }), /user PN or LID/);
  }
  assert.equal(calls.length, 3);
});

test('catalog page cap returns continuation without silently claiming full completion', async () => {
  const { service, calls } = fixture(Array.from({ length: 5 }, (_, i) => ({
    products: [{ id: String(i) }], nextPageCursor: 'page-' + (i + 1),
  })));
  const result = await service.fetchCatalog('fixture', {});
  assert.equal(result.catalogLength, 5);
  assert.equal(result.catalogComplete, false);
  assert.equal(result.nextPageCursor, 'page-5');
  assert.equal(calls.filter(c => c[0] === 'catalog').length, 5);
});

test('repeated or looping cursors reject and stop further queries', async () => {
  const { service, calls } = fixture([
    { products: [], nextPageCursor: 'same' }, { products: [], nextPageCursor: 'same' },
  ]);
  await assert.rejects(service.fetchCatalog('fixture', {}), /cursor repeated/);
  assert.equal(calls.filter(c => c[0] === 'catalog').length, 2);
});

test('native read errors and malformed responses cannot masquerade as empty business success', async () => {
  for (const value of [new Error('mock query timeout'), undefined, { products: [], nextPageCursor: {} }]) {
    const { service } = fixture([value]);
    await assert.rejects(service.fetchCatalog('fixture', {}), /timeout|Invalid WhatsApp catalog response/);
  }
  const { service } = fixture([{ products: [] }]);
  service.whatsappNumber = async () => [];
  await assert.rejects(service.fetchCatalog('fixture', { number: '456' }), /owner was not found/);
  await assert.rejects(service.fetchCatalog('fixture', { limit: 0 }), /positive integer/);
});

test('collection default and cap are 20; empty result and failure remain distinct', async () => {
  const { service, calls } = fixture([], { collections: [] });
  const empty = await service.fetchCollections('fixture', {});
  assert.deepEqual(empty.collections, []);
  assert.equal(empty.collectionsLength, 0);
  await service.fetchCollections('fixture', { number: '456', limit: 100 });
  assert.deepEqual(calls.filter(c => c[0] === 'collections'), [
    ['collections', undefined, 20], ['collections', '987@lid', 20],
  ]);
  await assert.rejects(fixture([], new Error('mock query timeout')).service.fetchCollections('fixture', {}), /timeout/);
  await assert.rejects(fixture([], {}).service.fetchCollections('fixture', {}), /Invalid WhatsApp collections response/);
});
