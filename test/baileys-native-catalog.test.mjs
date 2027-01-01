import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { readFile, access, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Exercise the exact installed Baileys 7.4 business-catalog implementation;
// only its native request boundary, socket and business identities are fake.
const require = createRequire(import.meta.url);
assert.equal(require('baileys/package.json').version, '7.4.0');
const root = dirname(require.resolve('baileys/package.json'));
const lib = name => pathToFileURL(join(root, 'lib', name)).href;
const me = '147261644390421@lid';
const other = '5511999999999@s.whatsapp.net';
const facebookEndpoint = 'https://graph.facebook.com/graphql';
const publicEndpoint = 'https://graph.whatsapp.com/graphql/catalog';
const syntheticProxy = Object.freeze({ fixture: 'configured dispatcher' });
const syntheticAgent = Object.freeze({ fixture: 'configured agent' });
let facebookResponse;
let publicResponse;
let facebookStatus = 200;
let publicStatus = 200;
let facebookReplies;
let transportFailure;
let uploadReceipt = { directPath: '/fixture-new-image' };
let nonceStatus = 'Success';
const sent = [];
const facebook = [];
const publicCatalog = [];
const uploads = [];
const ws = new EventEmitter();
const nonceEvent = 'CB:notification,type:business,wa_ad_account_nonce';
const node = (tag, content, attrs = {}) => ({ tag, attrs, content });
// No global/provider network fallback, even if a future native helper changes.
mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected non-fixture fetch'); });
const requestModule = await import(lib('Utils/http-request.js'));
mock.module(lib('Utils/http-request.js'), {
  namedExports: {
    ...requestModule,
    httpFetch: async (url, options) => {
      assert([facebookEndpoint, publicEndpoint].includes(url));
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');
      assert(options.signal instanceof AbortSignal);
      // A dispatcher takes precedence over an existing agent on GraphQL.
      assert.equal(options.dispatcher, syntheticProxy);
      assert.equal(options.agent, undefined);
      const { access_token, doc_id, variables, locale, lang } = JSON.parse(options.body);
      if (url === facebookEndpoint) {
        assert(access_token === 'synthetic-token');
        assert.equal(options.headers['X-WA-Device-ID'], '3');
        assert.equal(locale, 'en_US');
        assert.equal(lang, undefined);
        facebook.push({ doc_id, variables });
        if (transportFailure) throw transportFailure;
        const next = facebookReplies?.shift();
        const status = next?.status ?? facebookStatus;
        return { ok: status >= 200 && status < 300, status, json: async () => next?.body ?? facebookResponse };
      }
      // Never retain, print or assert the literal public catalog access token.
      assert(typeof access_token === 'string' && access_token.length > 0 && access_token !== 'synthetic-token');
      assert.equal(options.headers['X-WA-Device-ID'], undefined);
      assert.equal(lang, 'en_US');
      assert.equal(locale, undefined);
      publicCatalog.push({ doc_id, variables });
      return { ok: publicStatus >= 200 && publicStatus < 300, status: publicStatus, json: async () => publicResponse };
    },
  },
});
// Intercept the existing remote stream boundary only: no URL test may open
// a socket even if validation regresses. Buffers still use native getStream.
const mediaModule = await import(lib('Utils/messages-media.js'));
const externalImage = 'https://catalog-image.example.invalid/image';
const externalBytes = Buffer.from('synthetic external image');
const remoteReads = [];
mock.module(lib('Utils/messages-media.js'), {
  namedExports: {
    ...mediaModule,
    getStream: async (input, options) => {
      if (input && typeof input === 'object' && 'url' in input) {
        assert(input.url instanceof URL && input.url.href === externalImage);
        assert.equal(options.dispatcher, syntheticProxy);
        assert.equal(options.agent, undefined);
        assert(options.signal instanceof AbortSignal);
        assert.equal(options.isAllowedRedirect(new URL('https://other.example.invalid/image')), true);
        assert.equal(options.isAllowedRedirect(new URL('http://127.0.0.1/image')), false);
        assert.equal(options.isAllowedRedirect(new URL('https://user:pass@other.example.invalid/image')), false);
        remoteReads.push(input.url.href);
        return { stream: Readable.from([externalBytes]), type: 'remote' };
      }
      return mediaModule.getStream(input, options);
    },
  },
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
          if (nonceStatus === 'Success') ws.emit(nonceEvent, node('notification', [node('wa_ad_account_nonce','synthetic-nonce')]));
          return node('iq', [node('result', [], {status:nonceStatus, email:'private-fixture-marker'})]);
        }
        if (iq.attrs.smax_id === '104') return node('iq', [node('access_token','synthetic-token'), node('business_person', [], {id:'synthetic-actor'})]);
        throw new Error('Obsolete native MEX or unexpected network query');
      },
      generateMessageTag: () => 'fixture-tag',
      waUploadToServer: async (path, opts) => {
        const bytes = await readFile(path);
        assert.equal(opts.mediaType,'product-catalog-image');
        assert.equal(opts.fileEncSha256B64,createHash('sha256').update(bytes).digest('base64'));
        assert.equal((await stat(path)).mode & 0o777, 0o600);
        uploads.push({bytes, path});
        return uploadReceipt;
      },
    }),
  },
});
const { DEFAULT_CONNECTION_CONFIG } = await import(lib('Defaults/index.js'));
const { QueryIds } = await import(lib('Types/index.js'));
const { makeBusinessSocket } = await import(lib('Socket/business.js'));
const { operations } = await import('protococktail/mex');
const socket = makeBusinessSocket({ ...DEFAULT_CONNECTION_CONFIG, fetchAgent: syntheticAgent, options: { ...DEFAULT_CONNECTION_CONFIG.options, dispatcher: syntheticProxy } });
const product = {
  id: 'fixture-product', retailer_id: 'SKU-01', is_hidden: false,
  name: 'Synthetic product', description: 'fixture', url: null, currency: 'EUR', price: '10000',
  status_info: { status: 'APPROVED', can_appeal: false },
  media: { images: [{ id: '1', original_image_url: 'https://mmg.whatsapp.net/old', request_image_url: 'https://mmg.whatsapp.net/old-thumb' }, {id:'2',original_image_url:'https://mmg.whatsapp.net/retain',request_image_url:'https://mmg.whatsapp.net/retain-thumb'}] },
};
const catalogData = (key, products = [product], after) => ({ data: { [key]: {
  product_catalog: { products, paging: { after } }
} } });
const safeReject = (error, status, code) => {
  assert.equal(error.output?.statusCode, status);
  if (code !== undefined) assert.equal(error.data?.errors?.[0]?.code, code);
  const diagnostic = JSON.stringify({ message: error.message, data: error.data, output: error.output });
  assert(!/private-fixture-marker|synthetic-token|synthetic-nonce|synthetic-actor/.test(diagnostic));
  return true;
};
test('catalog uses pinned protocol query identifiers', () => {
  assert.equal(QueryIds.CATALOG, operations.WAWebQueryCatalogQuery.id);
  assert.equal(QueryIds.CATALOG_COLLECTIONS, operations.WAWebQueryProductCollectionsQuery.id);
  assert.equal(QueryIds.CATALOG_FETCH_OWN, operations.WAWebBizCatalogManagementFetchCatalogQuery.id);
  assert.equal(QueryIds.CATALOG_COLLECTIONS_FETCH_OWN, operations.WAWebBizCatalogManagementFetchCollectionsQuery.id);
  assert.notEqual(QueryIds.CATALOG, QueryIds.CATALOG_FETCH_OWN);
  assert.notEqual(QueryIds.CATALOG_COLLECTIONS, QueryIds.CATALOG_COLLECTIONS_FETCH_OWN);
});
test('native catalog uses official public GraphQL and maps opaque cursor and complete images', async () => {
  publicResponse = catalogData('xwa_product_catalog_get_product_catalog', [product], 'opaque-next');
  const before = sent.length;
  const result = await socket.getCatalog({ jid: other, limit: 50, cursor: 'opaque-first' });
  assert.deepEqual(publicCatalog.at(-1), {
    doc_id: QueryIds.CATALOG,
    variables: { request: { product_catalog: {
      jid: other, allow_shop_source: 'ALLOWSHOPSOURCE_FALSE', width: '100', height: '100', limit: '50', after: 'opaque-first',
    } } },
  });
  assert.equal(sent.length, before);
  assert.equal(result.nextPageCursor, 'opaque-next');
  assert.equal(result.products[0].id, product.id);
  assert.equal(result.products[0].price, 10000);
  assert.deepEqual(result.products[0].images.map(x=>x.id), ['1','2']);
  assert.equal(result.products[0].imageUrls.original,'https://mmg.whatsapp.net/old');
  publicResponse = {data:{xwa_product_catalog_get_product_catalog:null}};
  assert.deepEqual(await socket.getCatalog({jid:other}), {products:[],nextPageCursor:undefined});
  publicResponse = {data:{}};
  await assert.rejects(socket.getCatalog({jid:other}), error => safeReject(error,502));
});
test('own default, PN and LID use management query; exact Web request, cached token and opaque cursor', async () => {
  facebookResponse = catalogData('xfb_whatsapp_catalog', [product], 'next');
  const before = sent.length;
  for (const jid of [undefined, '5511888888888:3@s.whatsapp.net', '147261644390421@lid', '5511888888888']) {
    const result = await socket.getCatalog({jid,limit:10,cursor:'opaque-first'});
    assert.equal(result.nextPageCursor,'next');
    assert.deepEqual(facebook.at(-1), {
      doc_id: QueryIds.CATALOG_FETCH_OWN,
      variables: {request:{product_catalog:{jid:me,allow_shop_source:true,width:'100',height:'100',limit:'10',after:'opaque-first',
        ...(QueryIds.CATALOG_FETCH_OWN === '9957894520961099' ? {belongs_to:{},variant_thumbnail_height:null,variant_thumbnail_width:null} : {})},platform:'WEB'}}
    });
  }
  assert.deepEqual(sent.slice(before).map(iq=>iq.attrs.smax_id),['118','104']);
  facebookResponse = catalogData('xfb_whatsapp_catalog', []);
  assert.deepEqual(await socket.getCatalog({}),{products:[],nextPageCursor:undefined});
  assert.equal(Object.hasOwn(facebook.at(-1).variables.request.product_catalog,'after'),false);
  facebookResponse = {data:{xfb_whatsapp_catalog:{}}};
  await assert.rejects(socket.getCatalog({}), error => safeReject(error,502));
});
test('native catalog rejects GraphQL error instead of returning empty success', async () => {
  publicStatus = 404;
  publicResponse = {errors:[{message:'private-fixture-marker synthetic-token',extensions:{error_code:404}}]};
  try { await assert.rejects(socket.getCatalog({jid:other}), error => safeReject(error,404,404)); }
  finally { publicStatus = 200; }
});
test('native collections use public and owner management routes and preserve mapped images', async () => {
  const collection = { id: 'fixture-collection', name: 'Synthetic collection',
    status_info: { status: 'APPROVED', can_appeal: true }, products: [product] };
  publicResponse = {data:{xwa_product_catalog_get_collections:{collections:[collection]}}};
  const before = sent.length;
  const result = await socket.getCollections(other,20);
  assert.deepEqual(publicCatalog.at(-1),{doc_id:QueryIds.CATALOG_COLLECTIONS,variables:{request:{collections:{
    biz_jid:other,collection_limit:'20',item_limit:'20',width:'100',height:'100',
  }}}});
  assert.equal(result.collections[0].id,'fixture-collection');
  assert.equal(result.collections[0].status.canAppeal,true);
  assert.equal(result.collections[0].products[0].id,product.id);
  facebookResponse = {data:{xfb_whatsapp_catalog_collections:{collections:[collection]}}};
  const own = await socket.getCollections(undefined,20);
  assert.deepEqual(facebook.at(-1),{doc_id:QueryIds.CATALOG_COLLECTIONS_FETCH_OWN,variables:{request:{collections:{
    biz_jid:me,collection_limit:'20',item_limit:'20',width:'100',height:'100',
    ...(QueryIds.CATALOG_COLLECTIONS_FETCH_OWN === '9687699931342731' ? {variant_thumbnail_height:null,variant_thumbnail_width:null} : {}),
  }}}});
  assert.equal(own.collections[0].products[0].images.length,2);
  assert.equal(sent.length,before);
  publicResponse = {errors:[{code:2498052,message:'private-fixture-marker'}]};
  assert.deepEqual(await socket.getCollections(other),{collections:[]});
  publicResponse = {errors:[{code:2498052},{code:999}]};
  await assert.rejects(socket.getCollections(other),error=>safeReject(error,400,2498052));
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
test('invalid owners and non-auth GraphQL rejection do not retry or fall back; auth refresh is bounded and transport errors are redacted', async () => {
  const before=sent.length;
  const graphs=facebook.length;
  const publicBefore=publicCatalog.length;
  for(const jid of ['', '123@g.us', 'other@lid', 'https://example.invalid']) {
    await assert.rejects(socket.getCatalog({jid}),/Catalog owner must be a user/);
  }
  assert.equal(sent.length,before);
  assert.equal(facebook.length,graphs);
  assert.equal(publicCatalog.length,publicBefore);
  facebookStatus=400;
  facebookResponse={errors:[{message:'private-fixture-marker',code:999}]};
  try { await assert.rejects(socket.getCatalog({}),error=>safeReject(error,400,999)); }
  finally { facebookStatus=200; }
  assert.equal(sent.length,before);
  assert.equal(facebook.length,graphs+1);

  facebookReplies=[
    {status:401,body:{errors:[{message:'private-fixture-marker',code:190}]}},
    {status:200,body:catalogData('xfb_whatsapp_catalog',[])},
  ];
  try { assert.deepEqual(await socket.getCatalog({}),{products:[],nextPageCursor:undefined}); }
  finally { facebookReplies=undefined; }
  assert.deepEqual(sent.slice(before).map(iq=>iq.attrs.smax_id),['118','104']);
  assert.equal(facebook.length,graphs+3);
  const refreshBefore=sent.length;
  facebookReplies=[
    {status:403,body:{errors:[{code:190,message:'private-fixture-marker'}]}},
    {status:403,body:{errors:[{code:190,message:'private-fixture-marker'}]}},
  ];
  try { await assert.rejects(socket.getCatalog({}),error=>safeReject(error,403,190)); }
  finally { facebookReplies=undefined; }
  assert.deepEqual(sent.slice(refreshBefore).map(iq=>iq.attrs.smax_id),['118','104']);
  assert.equal(facebook.length,graphs+5);
  nonceStatus='RecoveryRequired';
  try {
    await assert.rejects(socket.getCatalog({}), error => safeReject(error,403));
  } finally { nonceStatus='Success'; }
  assert.equal(facebook.length,graphs+5);
  transportFailure = new Error('private-fixture-marker synthetic-token');
  try { await assert.rejects(socket.getCatalog({}),error=>safeReject(error,502)); }
  finally { transportFailure=undefined; }
  assert.equal(facebook.length,graphs+6);
  assert.equal(publicCatalog.length,publicBefore);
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
  const updated=await socket.productUpdate(created.id,{...base,price:null,currency:null,isHidden:true});
  info=facebook.at(-1).variables.input.product.product_info;
  assert.equal(info.is_hidden,true); assert.equal(updated.isHidden,true);
  assert(!Object.hasOwn(info,'price')); assert(!Object.hasOwn(info,'currency'));
  facebookResponse={data:{xfb_whatsapp_catalog_edit_product:{product:{...noPrice,is_hidden:false,price:'0',currency:'EUR'}}}};
  const shown=await socket.productUpdate(created.id,{...base,price:0,currency:'EUR'});
  info=facebook.at(-1).variables.input.product.product_info;
  assert.equal(info.is_hidden,false); assert.equal(info.price,'0'); assert.equal(info.currency,'EUR');
  assert.equal(shown.hasPrice,true); assert.equal(shown.isHidden,false);
  const before=facebook.length;
  for (const fields of [{price:0}, {currency:'EUR'}, {price:NaN,currency:'EUR'}, {price:0,currency:' '}]) {
    await assert.rejects(socket.productUpdate(created.id,{...base,...fields}),error=>safeReject(error,400));
  }
  for(const url of ['http://127.0.0.1/image','http://[::1]/image','https://user:pass@mmg.whatsapp.net/image','file:///tmp/image','http://169.254.169.254/image','https://localhost/image']) {
    await assert.rejects(socket.productUpdate(created.id,{...base,images:[{url}]}),error=>safeReject(error,400));
  }
  assert.equal(facebook.length,before);
  for(const receipt of [{}, {directPath:'https://example.invalid/unsafe'}]) {
    uploadReceipt=receipt;
    try {
      await assert.rejects(socket.productUpdate(created.id,{...base,images:[Buffer.from('fixture')]}),error=>safeReject(error,502));
      await assert.rejects(access(uploads.at(-1).path),{code:'ENOENT'});
    } finally { uploadReceipt={directPath:'/fixture-new-image'}; }
  }
  assert.equal(facebook.length,before);
  assert.equal(remoteReads.length,0);
  // This is a mocked native stream boundary, not a DNS/provider acceptance claim.
  facebookResponse={data:{xfb_whatsapp_catalog_edit_product:{product}}};
  await socket.productUpdate(created.id,{...base,images:[{url:externalImage}]});
  assert.deepEqual(remoteReads,[externalImage]);
  assert.deepEqual(uploads.at(-1).bytes,externalBytes);
  await assert.rejects(access(uploads.at(-1).path),{code:'ENOENT'});
  assert.equal(facebook.length,before+1);
});
