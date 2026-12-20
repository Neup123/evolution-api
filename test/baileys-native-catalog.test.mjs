import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { EventEmitter } from 'node:events';
import { readFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Based on the v7.2.1 upstream business-catalog fixture. Exercise the
// installed release's MEX implementation, not a local reimplementation.
// Only the transport and business identities are synthetic.
const require = createRequire(import.meta.url);
assert.equal(require('baileys/package.json').version, '7.2.4');
const root = dirname(require.resolve('baileys/package.json'));
const lib = name => pathToFileURL(join(root, 'lib', name)).href;
const me = '147261644390421@lid';
const other = '5511999999999@s.whatsapp.net';
let response;
let facebookResponse;
let facebookStatus = 200;
const sent = [];
const facebook = [];
const uploads = [];
const ws = new EventEmitter();
const nonceEvent = 'CB:notification,type:business,wa_ad_account_nonce';
const node = (tag, content, attrs = {}) => ({ tag, attrs, content });
mock.method(globalThis, 'fetch', async (url, options) => {
  assert.equal(url, 'https://graph.facebook.com/graphql');
  const { access_token, doc_id, variables } = JSON.parse(options.body);
  assert.equal(access_token, 'synthetic-token');
  assert.equal(options.headers['X-WA-Device-ID'], '3');
  facebook.push({ doc_id, variables });
  return { ok: facebookStatus === 200, status: facebookStatus, json: async () => facebookResponse };
});
mock.module(lib('Socket/messages-recv.js'), {
  namedExports: {
    makeMessagesRecvSocket: () => ({
      authState: { creds: { me: { id: '5511888888888:3@s.whatsapp.net', lid: '147261644390421:3@lid' } } },
      ev: new EventEmitter(),
      ws,
      query: async iq => {
        sent.push(iq);
        if (iq.attrs.smax_id === '118') {
          ws.emit(nonceEvent, node('notification', [node('wa_ad_account_nonce','synthetic-nonce')]));
          return node('iq', [node('result', [], {status:'Success'})]);
        }
        if (iq.attrs.smax_id === '104') return node('iq', [node('access_token','synthetic-token'), node('business_person', [], {id:'synthetic-actor'})]);
        return response;
      },
      generateMessageTag: () => 'fixture-tag',
      waUploadToServer: async (path, opts) => {
        const bytes = await readFile(path);
        assert.equal(opts.mediaType,'product-catalog-image');
        assert.equal(opts.fileEncSha256B64,createHash('sha256').update(bytes).digest('base64'));
        uploads.push({bytes, path});
        return { directPath: '/fixture-new-image' };
      },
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
  media: { images: [{ id: '1', original_image_url: 'https://mmg.whatsapp.net/old', request_image_url: 'https://mmg.whatsapp.net/old-thumb' }, {id:'2',original_image_url:'https://mmg.whatsapp.net/retain',request_image_url:'https://mmg.whatsapp.net/retain-thumb'}] },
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
  assert.deepEqual(result.products[0].images.map(x=>x.id), ['1','2']);
  assert.equal(result.products[0].imageUrls.original,'https://mmg.whatsapp.net/old');
});
test('own default, PN and LID use management query; exact Web request, cached token and opaque cursor', async () => {
  facebookResponse = {data:{xfb_whatsapp_catalog:{product_catalog:{products:[product],paging:{after:'next'}}}}};
  const before = sent.length;
  for (const jid of [undefined, '', '5511888888888:3@s.whatsapp.net', '147261644390421@lid', '5511888888888']) {
    const result = await socket.getCatalog({jid,limit:10,cursor:'opaque-first'});
    assert.equal(result.nextPageCursor,'next');
    assert.deepEqual(facebook.at(-1), {
      doc_id: operations.WAWebBizCatalogManagementFetchCatalogQuery.id,
      variables: {request:{product_catalog:{jid:me,allow_shop_source:true,width:'100',height:'100',limit:'10',after:'opaque-first',belongs_to:{},variant_thumbnail_height:null,variant_thumbnail_width:null},platform:'WEB'}}
    });
  }
  assert.deepEqual(sent.slice(before).map(iq=>iq.attrs.smax_id),['118','104']);
  facebookResponse = {data:{xfb_whatsapp_catalog:{product_catalog:{products:[]}}}};
  assert.deepEqual(await socket.getCatalog({}),{products:[],nextPageCursor:undefined});
  assert.equal(Object.hasOwn(facebook.at(-1).variables.request.product_catalog,'after'),false);
  facebookResponse = {data:{xfb_whatsapp_catalog:{}}};
  await assert.rejects(socket.getCatalog({}),/Unexpected own catalog response/);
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

test('own collections use management query and preserve all images without another token request', async () => {
  facebookResponse = {data:{xfb_whatsapp_catalog_collections:{collections:[{id:'collection',name:'Fixture',products:[product]}]}}};
  const before=sent.length;
  const result=await socket.getCollections(undefined,20);
  assert.deepEqual(facebook.at(-1),{doc_id:operations.WAWebBizCatalogManagementFetchCollectionsQuery.id, variables:{request:{collections:{biz_jid:me,collection_limit:'20',item_limit:'20',width:'100',height:'100',variant_thumbnail_height:null,variant_thumbnail_width:null}}}});
  assert.equal(result.collections[0].products[0].images.length,2);
  assert.equal(sent.length,before);
});

test('product create, update with ordered replacement images and delete use actual GraphQL and uploaded bytes', async () => {
  const base={name:'Synthetic product',description:'fixture',price:10000,currency:'EUR',isHidden:true};
  const bytes=Buffer.from('synthetic image content');
  const initialUploads=uploads.length;
  facebookResponse={data:{xfb_whatsapp_catalog_add_product:{product}}};
  const created=await socket.productCreate({...base,images:[bytes]});
  assert.equal(created.id,product.id);
  assert.equal(facebook.at(-1).doc_id,operations.WAWebBizCatalogManagementAddProductMutation.id);
  assert.equal(facebook.at(-1).variables.input.actor_id,'synthetic-actor');
  assert.equal(facebook.at(-1).variables.input.product.biz_jid,me);
  assert.equal(facebook.at(-1).variables.input.product.product_info.compliance_category,'COUNTRY_ORIGIN_EXEMPT');
  assert.deepEqual(uploads.at(-1).bytes,bytes);
  await assert.rejects(access(uploads.at(-1).path),{code:'ENOENT'});
  const replaced={...product,media:{images:[product.media.images[1],{id:'new',original_image_url:'https://mmg.whatsapp.net/fixture-new-image'}]}};
  facebookResponse={data:{xfb_whatsapp_catalog_edit_product:{product:replaced}}};
  const updated=await socket.productUpdate(created.id,{...base,images:[{url:product.media.images[1].original_image_url},bytes]});
  const mutation=facebook.at(-1);
  assert.equal(mutation.doc_id,operations.WAWebBizCatalogManagementEditProductMutation.id);
  assert.equal(mutation.variables.input.product.product_id,product.id);
  assert.deepEqual(mutation.variables.input.product.product_info.media.image,[{url:'https://mmg.whatsapp.net/retain'},{url:'https://mmg.whatsapp.net/fixture-new-image'}]);
  assert.deepEqual(updated.images.map(i=>i.id),['2','new']);
  assert.equal(uploads.length,initialUploads+2);
  await assert.rejects(access(uploads.at(-1).path),{code:'ENOENT'});
  facebookResponse={data:{xfb_whatsapp_catalog_delete_product:{deleted_count:1}}};
  assert.deepEqual(await socket.productDelete([created.id]),{deleted:1});
  assert.equal(facebook.at(-1).doc_id,operations.WAWebBizCatalogManagementDeleteProductMutation.id);
  assert.deepEqual(facebook.at(-1).variables.input.product_ids,[created.id]);
});


test('invalid group owner and non-auth GraphQL rejection do not retry or fall back to MEX', async () => {
  const before=sent.length;
  const graphs=facebook.length;
  await assert.rejects(socket.getCatalog({jid:'123@g.us'}),/Catalog owner must be a user/);
  assert.equal(sent.length,before);
  assert.equal(facebook.length,graphs);
  facebookStatus=400;
  facebookResponse={errors:[{message:'Bad Request',code:999}]};
  try { await assert.rejects(socket.getCatalog({}),/GraphQL server error: Bad Request/); }
  finally { facebookStatus=200; }
  assert.equal(sent.length,before);
  assert.equal(facebook.length,graphs+1);
});

test('no-price create/update omit price and currency, always send visibility and distinguish missing flags', async () => {
  const base={name:'Synthetic no price',description:'fixture',images:[{url:'https://mmg.whatsapp.net/retained'}]};
  const noPrice={...product,price:null,currency:null,is_hidden:undefined};
  facebookResponse={data:{xfb_whatsapp_catalog_add_product:{product:noPrice}}};
  const created=await socket.productCreate(base);
  let info=facebook.at(-1).variables.input.product.product_info;
  assert.equal(info.is_hidden,false);
  assert(!Object.hasOwn(info,'price')); assert(!Object.hasOwn(info,'currency'));
  assert.equal(created.hasPrice,false); assert.equal(created.isHidden,null);
  facebookResponse={data:{xfb_whatsapp_catalog_edit_product:{product:{...noPrice,is_hidden:true}}}};
  const updated=await socket.productUpdate(created.id,{...base,isHidden:true});
  info=facebook.at(-1).variables.input.product.product_info;
  assert.equal(info.is_hidden,true); assert.equal(updated.isHidden,true);
  assert(!Object.hasOwn(info,'price')); assert(!Object.hasOwn(info,'currency'));
  facebookResponse={data:{xfb_whatsapp_catalog_edit_product:{product:{...noPrice,is_hidden:false,price:'0',currency:'EUR'}}}};
  const shown=await socket.productUpdate(created.id,{...base,price:0,currency:'EUR'});
  info=facebook.at(-1).variables.input.product.product_info;
  assert.equal(info.is_hidden,false); assert.equal(info.price,'0'); assert.equal(info.currency,'EUR');
  assert.equal(shown.hasPrice,true); assert.equal(shown.isHidden,false);
});
