import assert from 'node:assert/strict';
import { test } from 'node:test';

import { boundedRead } from '../src/utils/bounded-read';
import { createJid } from '../src/utils/createJid';
import { fixtureClass } from './helpers/production-method-fixture';

import { fixture, path } from './helpers/business-catalog-fixture';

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

test('catalog deadline rejects a stalled page and never dispatches the next page after late completion', async () => {
  const { service, calls } = fixture([], { collections: [] }, 20);
  let resolve!: (value: any) => void;
  service.client.getCatalog = (options: any) => {
    calls.push(['catalog', options]);
    return new Promise((done) => { resolve = done; });
  };
  await assert.rejects(service.fetchCatalog('fixture', {}), /catalog read deadline exceeded/);
  assert.equal(calls.filter((c) => c[0] === 'catalog').length, 1);
  resolve({ products: [], nextPageCursor: 'late' });
  await new Promise((done) => setImmediate(done));
  assert.equal(calls.filter((c) => c[0] === 'catalog').length, 1);
});

test('collections deadline rejects a stalled owner lookup and does not start profile or collection reads', async () => {
  const { service, calls } = fixture([], { collections: [] }, 20);
  let resolve!: (value: any) => void;
  service.whatsappNumber = () => new Promise((done) => { resolve = done; });
  await assert.rejects(service.fetchCollections('fixture', { number: '456' }), /catalog read deadline exceeded/);
  resolve([{ exists: true, jid: '456@s.whatsapp.net' }]);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(calls, []);
});

test('socket replacement while reading a catalog page prevents a query on the replacement socket', async () => {
  const { service, calls } = fixture();
  service.client.getCatalog = async () => {
    service.client = {
      ...service.client,
      getCatalog: async () => {
        calls.push(['replacement']);
        return { products: [] };
      },
    };
    return { products: [], nextPageCursor: 'next' };
  };
  await assert.rejects(service.fetchCatalog('fixture', {}), /connection changed during catalog read/);
  assert.equal(calls.some((c) => c[0] === 'replacement'), false);
});

test('invalid dedicated limits reject before owner lookup', async () => {
  const { service, calls } = fixture();
  await assert.rejects(service.fetchCatalog('fixture', { number: '456', limit: 0 }), /positive integer/);
  await assert.rejects(service.fetchCollections('fixture', { number: '456', limit: 0 }), /positive integer/);
  assert.deepEqual(calls, []);
});

test('actual business profile method does not fall back to number lookup after its deadline', async () => {
  const Fixture = fixtureClass(path, 'BaileysStartupService', ['fetchBusinessProfile'], {
    createJid,
    InternalServerErrorException: Error,
  });
  let resolve!: (value: any) => void;
  let fallbacks = 0;
  const service = Object.assign(new Fixture(), {
    client: { getBusinessProfile: () => new Promise((done) => { resolve = done; }) },
    whatsappNumber: async () => { fallbacks++; return []; },
  });
  const result = boundedRead(
    (signal) => service.fetchBusinessProfile('123@s.whatsapp.net', false, () => signal.throwIfAborted()),
    20,
    'Business catalog read deadline exceeded',
  );
  await assert.rejects(result, /deadline exceeded/);
  resolve(undefined);
  await new Promise((done) => setImmediate(done));
  assert.equal(fallbacks, 0);
});

test('native catalog named HTTP contract accepts ordered image arrays and rejects invalid raw media', async () => {
  const { validate } = await import('jsonschema');
  const { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } = await import('../src/api/integrations/channel/whatsapp/baileys.metadata');
  const product = { name: 'Fixture', description: 'fixture', price: 2500, currency: 'EUR', images: [{ url: 'https://mmg.whatsapp.net/retained' }, { $base64: 'aW1hZ2U=' }] };
  for (const [method, body] of [['productCreate', { create: product }], ['productUpdate', { productId: 'fixture', update: product }]] as const) {
    const schema = getBaileysNamedBodySchema(method);
    assert.equal(validate(body, schema).valid, true);
    assert.deepEqual(mapBaileysNamedBodyToArgs(method, body).at(-1), product);
    const {price, currency, ...noPrice} = product;
    const named = (value: any) => method === 'productCreate' ? {create: value} : {productId: 'fixture', update: value};
    assert(validate(named(noPrice), schema).valid);
    assert.deepEqual(mapBaileysNamedBodyToArgs(method, named(noPrice)).at(-1), noPrice);
    assert(validate(named({...noPrice, price: 0, currency: 'EUR'}), schema).valid);
    assert(!validate(named({...noPrice, price}), schema).valid);
    assert(!validate(named({...noPrice, currency}), schema).valid);

    for (const images of [[], '/etc/passwd', {url:'https://example.test/x'}, [{url:'file:///etc/passwd'}]]) {
      const invalid = method === 'productCreate' ? { create: {...product, images} } : {productId: 'fixture', update: {...product, images}};
      assert.equal(validate(invalid, schema).valid, false);
    }
  }
  const get = getBaileysNamedBodySchema('getCatalog');
  for (const options of [{}, {jid:''}, {jid:'123@s.whatsapp.net',limit:5}, {jid:'123:2@lid'}, {jid:'123'}]) assert(validate({options},get).valid);
  for (const options of [{jid:'123@g.us'}, {limit:0}, {limit:1.5}]) assert(!validate({options},get).valid);
  assert(validate({productIds:['fixture']},getBaileysNamedBodySchema('productDelete')).valid);
  assert(!validate({productIds:[]},getBaileysNamedBodySchema('productDelete')).valid);
});
