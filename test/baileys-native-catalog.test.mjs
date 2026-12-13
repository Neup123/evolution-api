import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Based on the v7.2.1 upstream business-catalog fixture. Exercise the
// installed release's MEX implementation, not a local reimplementation.
// Only the transport and business identities are synthetic.
const require = createRequire(import.meta.url);
assert.equal(require('baileys/package.json').version, '7.2.1');
const root = dirname(require.resolve('baileys/package.json'));
const lib = name => pathToFileURL(join(root, 'lib', name)).href;
const me = '147261644390421@lid';
const other = '5511999999999@s.whatsapp.net';
let response;
const sent = [];
mock.module(lib('Socket/messages-recv.js'), {
  namedExports: {
    makeMessagesRecvSocket: () => ({
      authState: { creds: { me: { id: '5511888888888:3@s.whatsapp.net', lid: '147261644390421:3@lid' } } },
      ev: new EventEmitter(),
      ws: new EventEmitter(),
      query: async node => { sent.push(node); return response; },
      generateMessageTag: () => 'fixture-tag',
      waUploadToServer: async () => ({ mediaUrl: '', directPath: '' }),
    }),
  },
});
const { DEFAULT_CONNECTION_CONFIG } = await import(lib('Defaults/index.js'));
const { QueryIds } = await import(lib('Types/index.js'));
const { makeBusinessSocket } = await import(lib('Socket/business.js'));
const { getBinaryNodeChild } = await import(lib('WABinary/index.js'));
const { operations } = await import('protococktail/mex');
const socket = makeBusinessSocket(DEFAULT_CONNECTION_CONFIG);
const reply = data => ({ tag: 'iq', attrs: { type: 'result' },
  content: [{ tag: 'result', attrs: {}, content: Buffer.from(JSON.stringify(data)) }] });
function capture() {
  const iq = sent.at(-1);
  const query = getBinaryNodeChild(iq, 'query');
  return { attrs: iq.attrs, queryId: query.attrs.query_id, body: JSON.parse(Buffer.from(query.content).toString()) };
}
const product = {
  id: 'fixture-product', retailer_id: 'SKU-01', is_hidden: false,
  name: 'Synthetic product', description: 'fixture', url: null, currency: 'EUR', price: '10000',
  status_info: { status: 'APPROVED', can_appeal: false },
  media: { images: [{ id: '1', original_image_url: 'https://example.test/original', request_image_url: 'https://example.test/request' }] },
};
test('catalog uses pinned protocol query identifiers', () => {
  assert.equal(QueryIds.CATALOG, operations.WAWebQueryCatalogQuery.id);
  assert.equal(QueryIds.CATALOG_COLLECTIONS, operations.WAWebQueryProductCollectionsQuery.id);
});
test('native catalog MEX passes opaque cursor and maps product fields', async () => {
  response = reply({ data: { xwa_product_catalog_get_product_catalog: {
    __typename: 'XWAProductCatalogGetResponseSuccess',
    product_catalog: { products: [product], paging: { before: '', after: 'opaque-next' } },
  } } });
  const result = await socket.getCatalog({ jid: other, limit: 50, cursor: 'opaque-first' });
  const q = capture();
  assert.equal(q.attrs.xmlns, 'w:mex');
  assert.equal(q.queryId, QueryIds.CATALOG);
  assert.deepEqual(q.body.variables.request.product_catalog, {
    jid: other, allow_shop_source: 'ALLOWSHOPSOURCE_TRUE', width: '100', height: '100', limit: '50', after: 'opaque-first',
  });
  assert.equal(result.nextPageCursor, 'opaque-next');
  assert.equal(result.products[0].id, product.id);
  assert.equal(result.products[0].price, 10000);
});
test('native catalog defaults to own normalized LID and distinguishes empty result', async () => {
  response = reply({ data: { xwa_product_catalog_get_product_catalog: { product_catalog: null } } });
  assert.deepEqual(await socket.getCatalog({}), { products: [], nextPageCursor: undefined });
  const request = capture().body.variables.request.product_catalog;
  assert.equal(request.jid, me);
  assert.equal(request.limit, '10');
  assert.equal(Object.hasOwn(request, 'after'), false);
});
test('native catalog rejects GraphQL error instead of returning empty success', async () => {
  response = reply({ errors: [{ message: 'catalog not found', extensions: { error_code: 404 } }] });
  await assert.rejects(socket.getCatalog({ jid: other }), error =>
    error.message === 'GraphQL server error: catalog not found' && error.output.statusCode === 404);
});
test('native collections use MEX and preserve mapped collection products', async () => {
  response = reply({ data: { xwa_product_catalog_get_collections: {
    collections: [{ id: 'fixture-collection', name: 'Synthetic collection',
      status_info: { status: 'APPROVED', can_appeal: true }, products: [product] }],
  } } });
  const result = await socket.getCollections(other, 20);
  const q = capture();
  assert.equal(q.queryId, QueryIds.CATALOG_COLLECTIONS);
  assert.deepEqual(q.body.variables.request.collections, {
    biz_jid: other, collection_limit: '20', item_limit: '20', width: '100', height: '100',
  });
  assert.equal(result.collections[0].id, 'fixture-collection');
  assert.equal(result.collections[0].status.canAppeal, true);
  assert.equal(result.collections[0].products[0].id, product.id);
});
