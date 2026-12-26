import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Baileys 7.2.4 still uses public w:mex for self-catalog reads (upstream #3173).
// Pin exact source anchors and reuse its socket-scoped business token client.
function replaceOnce(source, before, after) {
  if (source.split(after).length === 2) return source;
  if (source.split(before).length !== 2) throw new Error('Unexpected Baileys catalog source anchor: ' + before.slice(0, 100));
  return source.replace(before, after);
}

export function patchBusinessGraphQL(source) {
  // Read operations use {request}, not mutation {input, actor_id}; share the
  // existing token cache and one authentication refresh, never expose tokens.
  source = replaceOnce(source,
    '    const executeCatalogMutation = async (docId, input) => {',
    '    const executeCatalogOperation = async (docId, variablesForToken) => {');
  source = replaceOnce(source,
    'return await sendGraphQL(docId, token.token, { input: { ...input, actor_id: token.actorId } });',
    'return await sendGraphQL(docId, token.token, variablesForToken(token));');
  return replaceOnce(source,
    '    return { getAccessToken, invalidateAccessToken, executeCatalogMutation };',
    `    const executeCatalogMutation = (docId, input) => executeCatalogOperation(docId, token => ({ input: { ...input, actor_id: token.actorId } }));
    const executeCatalogQuery = (docId, request) => executeCatalogOperation(docId, () => ({ request }));
    return { getAccessToken, invalidateAccessToken, executeCatalogMutation, executeCatalogQuery };`);
}

export function patchBusinessSocket(source) {
  source = replaceOnce(source,
    '    const catalogJid = (jid) => jidNormalizedUser(jid || authState.creds.me?.lid || authState.creds.me?.id);',
    `    const normalizeCatalogOwner = (jid) => {
        if (typeof jid !== 'string' || !/^\\d+(?::\\d+)?@(s\\.whatsapp\\.net|lid)$|^\\d+$/.test(jid)) throw new Boom('Catalog owner must be a user PN or LID', {statusCode: 400});
        return jidNormalizedUser(jid.includes('@') ? jid : jid + '@s.whatsapp.net');
    };
    const catalogJid = (jid) => normalizeCatalogOwner(jid || authState.creds.me?.lid || authState.creds.me?.id);
    const isOwnCatalog = (jid) => {
        if (!jid) return true;
        const normalized = normalizeCatalogOwner(jid);
        return [authState.creds.me?.id, authState.creds.me?.lid].some(id => id && jidNormalizedUser(id) === normalized);
    };`);
  source = replaceOnce(source,
    '    const getCatalog = async ({ jid, limit, cursor }) => {\n        const response = await executeWMexQuery({\n            request: {',
    '    const getCatalog = async ({ jid, limit, cursor } = {}) => {\n        const request = {');
  source = replaceOnce(source,
    `                    ...(cursor ? { after: cursor } : {})
                }
            }
        }, QueryIds.CATALOG, XWAPaths.xwa_product_catalog_get_product_catalog, query, generateMessageTag);
        return parseCatalogGraphQL(response);`,
    `                    ...(cursor ? { after: cursor } : {})
                }
        };
        if (isOwnCatalog(jid)) {
            // WA Web owner query uses a boolean, a belongs_to object and WEB platform.
            const data = await businessGraphQL.executeCatalogQuery('9957894520961099', {
                product_catalog: { ...request.product_catalog, jid: catalogJid(), allow_shop_source: true, belongs_to: {}, variant_thumbnail_height: null, variant_thumbnail_width: null },
                platform: 'WEB'
            });
            const response = data.xfb_whatsapp_catalog;
            if (!response || !Object.hasOwn(response, 'product_catalog') || (!Array.isArray(response.product_catalog?.products))) {
                throw new Boom('Unexpected own catalog response', { statusCode: 502 });
            }
            return parseCatalogGraphQL(response);
        }
        return parseCatalogGraphQL(await executeWMexQuery({ request }, QueryIds.CATALOG, XWAPaths.xwa_product_catalog_get_product_catalog, query, generateMessageTag));`);
  source = replaceOnce(source,
    '    const getCollections = async (jid, limit = 51) => {\n        const response = await executeWMexQuery({\n            request: {',
    '    const getCollections = async (jid, limit = 51) => {\n        const request = {');
  source = replaceOnce(source,
    `                    height: '100'
                }
            }
        }, QueryIds.CATALOG_COLLECTIONS, XWAPaths.xwa_product_catalog_get_collections, query, generateMessageTag);
        return parseCollectionsGraphQL(response);`,
    `                    height: '100'
                }
        };
        if (isOwnCatalog(jid)) {
            const data = await businessGraphQL.executeCatalogQuery('9687699931342731', {
                collections: { ...request.collections, biz_jid: catalogJid(), variant_thumbnail_height: null, variant_thumbnail_width: null }
            });
            const response = data.xfb_whatsapp_catalog_collections;
            if (!response || !Array.isArray(response.collections)) throw new Boom('Unexpected own collections response', { statusCode: 502 });
            return parseCollectionsGraphQL(response);
        }
        return parseCollectionsGraphQL(await executeWMexQuery({ request }, QueryIds.CATALOG_COLLECTIONS, XWAPaths.xwa_product_catalog_get_collections, query, generateMessageTag));`);
  source = replaceOnce(source,
    '    const productUpdate = async (productId, update) => {\n        update = await uploadingNecessaryImagesOfProduct(update, waUploadToServer);',
    '    const productUpdate = async (productId, update) => {\n        update = await uploadingNecessaryImagesOfProduct({ ...update, isHidden: !!update.isHidden }, waUploadToServer);');
  return replaceOnce(source, '        create.isHidden = !!create.isHidden;', '        create = { ...create, isHidden: !!create.isHidden, originCountryCode: create.originCountryCode };');
}

export function patchCatalogMedia(source) {
  // Keep the historical first-image URLs and expose the complete ordered list.
  source = replaceOnce(source, `        reviewStatus: { whatsapp: product.status_info?.status ?? '' },`,
    `        images: (product.media?.images ?? []).map(image => ({ id: image.id, original: image.original_image_url ?? '', requested: image.request_image_url ?? '' })),
        reviewStatus: { whatsapp: product.status_info?.status ?? '' },`);
  source = replaceOnce(source,
    "        price: Number(product.price ?? 0),\n        currency: product.currency ?? '',\n        isHidden: isTrue(product.is_hidden)",
    "        price: Number(product.price ?? 0),\n        currency: product.currency ?? '',\n        hasPrice: product.price != null && product.price !== '' && typeof product.currency === 'string' && product.currency.length > 0,\n        isHidden: product.is_hidden === true || product.is_hidden === 'true' ? true : product.is_hidden === false || product.is_hidden === 'false' ? false : null");
  source = replaceOnce(source, "            if (url.includes('.whatsapp.net')) {", `            let parsed;
            try { parsed = new URL(url); } catch { throw new Boom('Invalid catalog image URL', {statusCode: 400}); }
            if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Boom('Invalid catalog image URL', {statusCode: 400});
            if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.whatsapp.net')) {`);
  // Both supported upstream layouts are replaced with an exclusive private
  // file, complete writes, a checked upload receipt and unconditional cleanup.
  const classic = `        const encFileWriteStream = createWriteStream(filePath);
        for await (const block of stream) {
            hasher.update(block);
            encFileWriteStream.write(block);
        }
        const sha = hasher.digest('base64');
        const { directPath } = await waUploadToServer(filePath, {
            mediaType: 'product-catalog-image',
            fileEncSha256B64: sha,
            timeoutMs
        });
        await fs.unlink(filePath).catch(err => console.log('Error deleting temp file ', err));
        return { url: getUrlFromDirectPath(directPath) };`;
  const current = `        const encFileWriteStream = createWriteStream(filePath);
        try {
            await pipeline(stream, async function* (source) {
                for await (const block of source) {
                    hasher.update(block);
                    yield block;
                }
            }, encFileWriteStream);
            const sha = hasher.digest('base64');
            const { directPath } = await waUploadToServer(filePath, {
                mediaType: 'product-catalog-image',
                fileEncSha256B64: sha,
                timeoutMs
            });
            return { url: getUrlFromDirectPath(directPath) };
        }
        finally {
            await fs.unlink(filePath).catch(err => {
                if (err?.code !== 'ENOENT') {
                    console.log('Error deleting temp file ', err);
                }
            });
        }`;
  const hardened = `        const file = await fs.open(filePath, 'wx', 0o600);
        try {
            try {
                for await (const block of stream) {
                    const bytes = Buffer.from(block);
                    hasher.update(bytes);
                    let offset = 0;
                    while (offset < bytes.length) {
                        const { bytesWritten } = await file.write(bytes, offset, bytes.length - offset);
                        if (!bytesWritten) throw new Error('Catalog image write made no progress');
                        offset += bytesWritten;
                    }
                }
            } finally { await file.close(); }
            const { directPath } = await waUploadToServer(filePath, {
                mediaType: 'product-catalog-image',
                fileEncSha256B64: hasher.digest('base64'),
                timeoutMs
            });
            if (!directPath) throw new Boom('Catalog image upload returned no direct path', { statusCode: 502 });
            return { url: getUrlFromDirectPath(directPath) };
        } finally { await fs.unlink(filePath).catch(() => {}); }`;
  source = replaceOnce(source, source.includes(current) ? current : classic, hardened);
  const pipelineImport = "import { pipeline } from 'stream/promises';\n";
  if (source.includes(pipelineImport)) {
    if (source.split(pipelineImport).length !== 2 || source.includes('pipeline(')) throw new Error('Unexpected catalog pipeline usage');
    source = source.replace(pipelineImport, '');
  }
  return replaceOnce(source, "import { createWriteStream, promises as fs } from 'fs';", "import { promises as fs } from 'fs';");
}

export async function installBusinessCatalogPatch(root = process.cwd()) {
  const base = join(root, 'node_modules/baileys');
  const pkg = JSON.parse(await readFile(join(base,'package.json'),'utf8'));
  if (pkg.version !== '7.3.0') throw new Error('Review business catalog patch for Baileys ' + pkg.version);
  for (const [file, patch] of [['lib/Socket/business-graphql.js',patchBusinessGraphQL], ['lib/Socket/business.js',patchBusinessSocket], ['lib/Utils/business.js',patchCatalogMedia]]) {
    const path = join(base,file);
    const old = await readFile(path,'utf8');
    const next = patch(old);
    if (next !== old) await writeFile(path,next);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await installBusinessCatalogPatch();
