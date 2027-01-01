import { createHash } from 'node:crypto';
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

function patchBusinessGraphQL73(source) {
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

function patchBusinessSocket73(source) {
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

function patchCatalogMedia73(source) {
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

// 7.4.0 ships native own-account Facebook GraphQL and public catalog GraphQL.
// Keep those reviewed routes and request shapes; patch only missing fork
// input/response, proxy/secret and image-receipt guards, never restore old MEX.
const reviewed74 = {
  "graphql": {
    "before": "5ca19c66fbba96b71f016bd3dec2b084d027e560ec1f776e6dc63a28bb2356c6",
    "after": "5438c768b1b366b0e463841ce381f276882b3fcdb3b6084f5a08e34e0e9ed946"
  },
  "socket": {
    "before": "0e596fc28afeb61655688e71b2958942cf9d054b18a87a1224a12d19df345418",
    "after": "ff24ff7444a94bf2d9ace27a8d3c0818ebed8679b6d6c90c306d5dda70c30b6e"
  },
  "utils": {
    "before": "5dad83c200cbee362eb01de486bb80215cbc1ca62c76117b87ab1ceaa265dacd",
    "after": "d40cbf19597a603b01a7ea585a5ed88fa2162da73ac1eaceae0d8143fe2ae2c6"
  }
};
const sha256 = source => createHash('sha256').update(source).digest('hex');
function replaceReviewed(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Unexpected reviewed Baileys 7.4 catalog source anchor');
  return source.replace(before, after);
}
function patchReviewed74(source, file, patch) {
  const expected = reviewed74[file];
  const digest = sha256(source);
  if (digest === expected.after) return source;
  if (digest !== expected.before) throw new Error('Unexpected Baileys 7.4 ' + file + ' catalog artifact');
  const next = patch(source);
  if (sha256(next) !== expected.after) throw new Error('Unexpected patched Baileys 7.4 ' + file + ' catalog artifact');
  return next;
}

function patchBusinessGraphQL74(source) {
  source = replaceReviewed(source,
    'const GENERIC_FAILURE = 400;',
    `const GENERIC_FAILURE = 400;
const safeGraphQLCode = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2147483647 ? value : undefined;
const safeGraphQLErrorEntry = error => {
    const code = safeGraphQLCode(error?.code) ?? safeGraphQLCode(error?.extensions?.error_code);
    const subcode = safeGraphQLCode(error?.error_subcode) ?? safeGraphQLCode(error?.extensions?.error_subcode);
    return { ...(code !== undefined ? { code } : {}), ...(subcode !== undefined ? { error_subcode: subcode } : {}) };
};
const safeTokenFailureStatus = error => {
    const status = error instanceof Boom ? error.output.statusCode : undefined;
    return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
};`);
  source = replaceReviewed(source,
    `                throw new Boom('Business access token recovery is required on the primary device', {
                    statusCode: 403,
                    data: { email: getBinaryNodeChild(result, 'result')?.attrs.email }
                });`,
    `                throw new Boom('Business access token recovery is required on the primary device', { statusCode: 403 });`);
  source = replaceReviewed(source,
    "                throw new Boom('Unexpected business nonce response', { statusCode: 500, data: result });",
    "                throw new Boom('Unexpected business nonce response', { statusCode: 500 });");
  source = replaceReviewed(source,
    `            return await pushed;
        }
        finally {`,
    `            return await pushed;
        }
        catch (error) {
            const safeMessage = error instanceof Boom && [
                'Business access token recovery is required on the primary device',
                'Timed out waiting for the business token nonce',
                'Unexpected business nonce response'
            ].includes(error.message) ? error.message : 'Business token nonce request failed';
            throw new Boom(safeMessage, { statusCode: safeTokenFailureStatus(error) });
        }
        finally {`);
  source = replaceReviewed(source,
    `                    logger.debug('business token nonce rejected, requesting a new one');
                    continue;
                }
                throw error;`,
    `                    logger.debug('business token nonce rejected, requesting a new one');
                    continue;
                }
                throw new Boom('Business access token request failed', { statusCode: safeTokenFailureStatus(error) });`);
  source = replaceReviewed(source,
    `        const dispatcher = config.options?.dispatcher;
        const response = await httpFetch(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({ access_token: accessToken, doc_id: docId, variables, [localeKey]: 'en_US' }),
            ...(dispatcher ? { dispatcher } : { agent: config.fetchAgent ?? config.options?.agent }),
            signal: AbortSignal.timeout(60000)
        });`,
    `        if (endpoint !== FACEBOOK_GRAPHQL_ENDPOINT && endpoint !== WHATSAPP_CATALOG_GRAPHQL_ENDPOINT)
            throw new Boom('Unsupported catalog GraphQL endpoint', { statusCode: 400 });
        const dispatcher = config.options?.dispatcher;
        let response;
        try {
            response = await httpFetch(endpoint, {
                method: 'POST',
                headers,
                body: JSON.stringify({ access_token: accessToken, doc_id: docId, variables, [localeKey]: 'en_US' }),
                ...(dispatcher ? { dispatcher } : { agent: config.fetchAgent ?? config.agent ?? config.options?.agent }),
                redirect: 'error',
                signal: AbortSignal.timeout(60000)
            });
        }
        catch {
            // The request holds the access token; never expose a transport error,
            // request body or credential-bearing redirect in logs or JSON.
            throw new Boom('GraphQL transport failed', { statusCode: 502 });
        }`);
  return replaceReviewed(source,
    `        const errors = [...(body?.errors ?? []), ...(body?.error ? [body.error] : [])];
        if (!response.ok || errors.length) {
            const message = errors.map(err => err.message || \`code \${err.code}\`).join(', ') || response.statusText;
            throw new Boom(\`GraphQL server error: \${message}\`, {
                statusCode: response.status >= 400 ? response.status : 400,
                data: { httpStatus: response.status, errors }
            });
        }
        if (body?.data === undefined || body.data === null) {
            throw new Boom('GraphQL response is missing data', { statusCode: 500, data: body });
        }`,
    `        const rawErrors = [
            ...(Array.isArray(body?.errors) ? body.errors : body?.errors ? [body.errors] : []),
            ...(body?.error ? [body.error] : [])
        ];
        if (!response.ok || rawErrors.length) {
            const errors = rawErrors.slice(0, 32).map(safeGraphQLErrorEntry);
            // Never infer a successful empty catalog from a truncated mixed
            // provider error array; retain only bounded numeric diagnostics.
            if (rawErrors.length > 32) errors.push({});
            throw new Boom('GraphQL server error: Provider rejected the GraphQL operation', {
                statusCode: Number.isInteger(response.status) && response.status >= 400 && response.status <= 599 ? response.status : 400,
                data: { httpStatus: safeGraphQLCode(response.status), errors }
            });
        }
        if (body?.data === undefined || body.data === null) {
            throw new Boom('GraphQL response is missing data', { statusCode: 502 });
        }`);
}

function patchBusinessSocket74(source) {
  source = replaceReviewed(source,
    `    /** The catalog owner as WA Web addresses it (WAWebGetFormattedCatalogJid): the LID when known */
    const catalogJid = (jid) => jidNormalizedUser(jid || authState.creds.me?.lid || authState.creds.me?.id);
    /** Mirrors WAWebUserUtils.isMeAccount: matches either our PN or our LID */
    const isOwnCatalogJid = (jid) => {
        if (!jid) {
            return true;
        }
        const target = jidNormalizedUser(jid);
        const me = authState.creds.me;
        return (!!me?.id && target === jidNormalizedUser(me.id)) || (!!me?.lid && target === jidNormalizedUser(me.lid));
    };
    const ownCatalogJid = (jid) => jidNormalizedUser(authState.creds.me?.lid || jid || authState.creds.me?.id);`,
    `    const normalizeCatalogOwner = (jid) => {
        if (typeof jid !== 'string' || !/^(?:\\d+(?::\\d+)?@(s\\.whatsapp\\.net|lid)|\\d+)$/.test(jid))
            throw new Boom('Catalog owner must be a user PN or LID', { statusCode: 400 });
        const normalized = jidNormalizedUser(jid.includes('@') ? jid : jid + '@s.whatsapp.net');
        if (!/^\\d+@(s\\.whatsapp\\.net|lid)$/.test(normalized))
            throw new Boom('Invalid catalog owner', { statusCode: 400 });
        return normalized;
    };
    /** WA Web uses the connected account's LID when known. */
    const catalogJid = (jid) => {
        const owner = jid === undefined ? authState.creds.me?.lid || authState.creds.me?.id : jid;
        if (owner === undefined)
            throw new Boom('Not authenticated', { statusCode: 401 });
        return normalizeCatalogOwner(owner);
    };
    /** Only an omitted owner or the exact connected PN/LID is self. */
    const isOwnCatalogJid = (jid) => {
        if (jid === undefined) return true;
        const target = normalizeCatalogOwner(jid);
        const me = authState.creds.me;
        return (!!me?.id && target === jidNormalizedUser(me.id)) || (!!me?.lid && target === jidNormalizedUser(me.lid));
    };
    const ownCatalogJid = (jid) => {
        if (!isOwnCatalogJid(jid))
            throw new Boom('Catalog owner does not match the connected account', { statusCode: 400 });
        return catalogJid();
    };`);
  source = replaceReviewed(source,
    `    const getCatalog = async ({ jid, limit, cursor }) => {`,
    `    const parseCatalogResult = (data, key, own) => {
        if (!data || typeof data !== 'object' || !Object.hasOwn(data, key))
            throw new Boom('Unexpected catalog response', { statusCode: 502 });
        const response = data[key];
        // An explicitly absent public catalog is allowed, but a malformed or
        // missing response cannot masquerade as an empty own catalog.
        if (!own && response === null) return parseCatalogGraphQL(null);
        if (!response || !Object.hasOwn(response, 'product_catalog'))
            throw new Boom('Unexpected catalog response', { statusCode: 502 });
        if (!own && response.product_catalog === null) return parseCatalogGraphQL(response);
        if (!Array.isArray(response.product_catalog?.products))
            throw new Boom('Unexpected catalog products', { statusCode: 502 });
        return parseCatalogGraphQL(response);
    };
    const parseCollectionsResult = (data, key, own) => {
        if (!data || typeof data !== 'object' || !Object.hasOwn(data, key))
            throw new Boom('Unexpected collections response', { statusCode: 502 });
        const response = data[key];
        if (!own && response === null) return parseCollectionsGraphQL(null);
        if (!response || !Object.hasOwn(response, 'collections'))
            throw new Boom('Unexpected collections response', { statusCode: 502 });
        if (!own && response.collections === null) return parseCollectionsGraphQL(response);
        if (!Array.isArray(response.collections))
            throw new Boom('Unexpected catalog collections', { statusCode: 502 });
        return parseCollectionsGraphQL(response);
    };
    const getCatalog = async ({ jid, limit, cursor } = {}) => {`);
  // Preserve the fork's proven management-query fields on the native 7.4 route;
  // additional legacy fields are admitted only for the exact old document IDs.
  source = replaceReviewed(source,
    `                    jid: ownCatalogJid(jid),
                    allow_shop_source: false`,
    `                    jid: ownCatalogJid(jid),
                    allow_shop_source: true,
                    // Additional fields were proven only against this exact owner document.
                    ...(QueryIds.CATALOG_FETCH_OWN === '9957894520961099' ? { belongs_to: {}, variant_thumbnail_height: null, variant_thumbnail_width: null } : {})`);
  source = replaceReviewed(source,
    `                        ...collections,
                        biz_jid: ownCatalogJid(jid)`,
    `                        ...collections,
                        biz_jid: ownCatalogJid(jid),
                        ...(QueryIds.CATALOG_COLLECTIONS_FETCH_OWN === '9687699931342731' ? { variant_thumbnail_height: null, variant_thumbnail_width: null } : {})`);
  source = replaceReviewed(source, "            return parseCatalogGraphQL(response.xfb_whatsapp_catalog ?? null);",
    "            return parseCatalogResult(response, 'xfb_whatsapp_catalog', true);");
  source = replaceReviewed(source, "        return parseCatalogGraphQL(response.xwa_product_catalog_get_product_catalog ?? null);",
    "        return parseCatalogResult(response, 'xwa_product_catalog_get_product_catalog', false);");
  source = replaceReviewed(source, "                return parseCollectionsGraphQL(response.xfb_whatsapp_catalog_collections ?? null);",
    "                return parseCollectionsResult(response, 'xfb_whatsapp_catalog_collections', true);");
  source = replaceReviewed(source, "            return parseCollectionsGraphQL(response.xwa_product_catalog_get_collections ?? null);",
    "            return parseCollectionsResult(response, 'xwa_product_catalog_get_collections', false);");
  source = replaceReviewed(source,
    `    const checkedCatalogJid = (jid) => {
        if (jid === undefined && !authState.creds.me?.id)
            throw new Boom('Not authenticated', { statusCode: 401 });
        const address = jid === undefined ? ownCatalogJid() : jidNormalizedUser(jid);
        if (!jidDecode(address)?.user || !(isLidUser(address) || isPnUser(address))) {
            throw new Boom('Invalid catalog owner', { statusCode: 400 });
        }
        return isOwnCatalogJid(jid) ? ownCatalogJid(jid) : address;
    };`,
    `    const checkedCatalogJid = (jid) => isOwnCatalogJid(jid) ? ownCatalogJid(jid) : catalogJid(jid);`);
  source = replaceReviewed(source,
    '    const productImageDimensions = { width: 100, height: 100 };',
    `    const productImageDimensions = { width: 100, height: 100 };
    const catalogImageRequestOptions = () => config.options?.dispatcher
        ? { dispatcher: config.options.dispatcher }
        : { agent: config.fetchAgent ?? config.agent ?? config.options?.agent };`);
  source = replaceReviewed(source,
    '        update = await uploadingNecessaryImagesOfProduct(update, waUploadToServer, undefined, config.logger);',
    '        update = await uploadingNecessaryImagesOfProduct({ ...update, isHidden: !!update.isHidden }, waUploadToServer, undefined, config.logger, catalogImageRequestOptions());');
  return replaceReviewed(source,
    `        create.isHidden = !!create.isHidden;
        create = await uploadingNecessaryImagesOfProduct(create, waUploadToServer, undefined, config.logger);`,
    `        create = { ...create, isHidden: !!create.isHidden, originCountryCode: create.originCountryCode };
        create = await uploadingNecessaryImagesOfProduct(create, waUploadToServer, undefined, config.logger, catalogImageRequestOptions());`);
}

function patchCatalogMedia74(source) {
  source = replaceReviewed(source,
    "import { createWriteStream, promises as fs } from 'fs';",
    "import { promises as fs } from 'fs';\nimport { isIP } from 'node:net';");
  source = replaceReviewed(source,
    "import { pipeline } from 'stream/promises';\nimport { getBinaryNodeChild",
    "import { getBinaryNodeChild");
  source = replaceReviewed(source,
    "import { describeError } from './describe-error.js';\nimport { generateMessageIDV2 }",
    "import { generateMessageIDV2 }");
  source = replaceReviewed(source,
    `export const parseProductGraphQL = (product) => {
    const image = product.media?.images?.[0];
    return {
        id: product.id,
        imageUrls: {
            requested: image?.request_image_url ?? '',
            original: image?.original_image_url ?? ''
        },
        reviewStatus: { whatsapp: product.status_info?.status ?? '' },
        availability: 'in stock',
        name: product.name ?? '',
        retailerId: product.retailer_id ?? undefined,
        url: product.url ?? undefined,
        description: product.description ?? '',
        price: Number(product.price ?? 0),
        currency: product.currency ?? '',
        isHidden: isTrue(product.is_hidden)
    };
};`,
    `export const parseProductGraphQL = (product) => {
    if (!product || typeof product.id !== 'string' || !product.id.trim())
        throw new Boom('Missing catalog product ID', { statusCode: 502 });
    const rawImages = product.media?.images;
    if (rawImages != null && !Array.isArray(rawImages))
        throw new Boom('Unexpected catalog image list', { statusCode: 502 });
    const images = (rawImages ?? []).map(image => {
        if (!image || typeof image !== 'object')
            throw new Boom('Unexpected catalog image', { statusCode: 502 });
        return {
            id: typeof image.id === 'string' ? image.id : null,
            original: typeof image.original_image_url === 'string' ? image.original_image_url : '',
            requested: typeof image.request_image_url === 'string' ? image.request_image_url : ''
        };
    });
    const image = images[0];
    const price = Number(product.price ?? 0);
    const currency = typeof product.currency === 'string' ? product.currency : '';
    return {
        id: product.id,
        imageUrls: { requested: image?.requested ?? '', original: image?.original ?? '' },
        images,
        reviewStatus: { whatsapp: product.status_info?.status ?? '' },
        availability: 'in stock',
        name: product.name ?? '',
        retailerId: product.retailer_id ?? undefined,
        url: product.url ?? undefined,
        description: product.description ?? '',
        price: Number.isFinite(price) ? price : 0,
        currency,
        hasPrice: product.price != null && product.price !== '' && Number.isFinite(price) && currency.trim().length > 0,
        isHidden: isTrue(product.is_hidden) ? true : [false, 'false', 'FALSE', 'ISHIDDEN_FALSE'].includes(product.is_hidden) ? false : null
    };
};`);
  source = replaceReviewed(source,
    `    if (typeof product.price !== 'undefined' && product.price !== null) {
        info.currency = product.currency;
        info.price = product.price.toString();
    }`,
    `    const hasPrice = product.price != null;
    const hasCurrency = product.currency != null;
    if (hasPrice !== hasCurrency || (hasPrice && (typeof product.price !== 'number' || !Number.isFinite(product.price) ||
        typeof product.currency !== 'string' || !product.currency.trim())))
        throw new Boom('Catalog price and currency must be supplied together', { statusCode: 400 });
    if (hasPrice) {
        info.currency = product.currency;
        info.price = product.price.toString();
    }`);
  source = replaceReviewed(source,
    `export async function uploadingNecessaryImagesOfProduct(product, waUploadToServer, timeoutMs = 30000, logger) {`,
    `export async function uploadingNecessaryImagesOfProduct(product, waUploadToServer, timeoutMs = 30000, logger, requestOptions = {}) {`);
  source = replaceReviewed(source,
    `            ? await uploadingNecessaryImages(product.images, waUploadToServer, timeoutMs, logger)`,
    `            ? await uploadingNecessaryImages(product.images, waUploadToServer, timeoutMs, logger, requestOptions)`);
  source = replaceReviewed(source,
    `export const uploadingNecessaryImages = async (images, waUploadToServer, timeoutMs = 30000, logger) => {
    const results = await Promise.all(images.map(async (img) => {
        if ('url' in img) {
            const url = img.url.toString();
            if (url.includes('.whatsapp.net')) {
                return { url };
            }
        }
        const { stream } = await getStream(img);
        const hasher = createHash('sha256');
        const filePath = join(tmpdir(), 'img' + generateMessageIDV2());
        const encFileWriteStream = createWriteStream(filePath);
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
                    logger?.warn({ err: describeError(err) }, 'failed to delete temp product image file');
                }
            });
        }
    }));
    return results;
};`,
    `const isObviousPrivateCatalogHost = hostname => {
    const host = hostname.toLowerCase().replace(/^\\[|\\]$/g, '').replace(/\\.$/, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
        host.endsWith('.internal') || host === 'home.arpa' || host.endsWith('.home.arpa'))
        return true;
    const ip = isIP(host);
    if (ip === 4) {
        const [a, b, c] = host.split('.').map(Number);
        return a === 0 || a === 10 || a === 127 || a >= 224 ||
            (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
            (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19));
    }
    if (ip === 6) return !/^[23][0-9a-f]{0,3}:/.test(host);
    return !host.includes('.');
};
const checkedCatalogImageUrl = value => {
    let parsed;
    try {
        if (typeof value !== 'string' && !(value instanceof URL)) throw new Error();
        if (typeof value === 'string' && (value.trim() !== value || /[\\u0000-\\u001f\\u007f]/.test(value))) throw new Error();
        parsed = new URL(value);
    }
    catch {
        throw new Boom('Invalid catalog image URL', { statusCode: 400 });
    }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password ||
        isObviousPrivateCatalogHost(parsed.hostname))
        throw new Boom('Invalid catalog image URL', { statusCode: 400 });
    return parsed;
};
const allowedCatalogRedirect = next => {
    try { checkedCatalogImageUrl(next); return true; }
    catch { return false; }
};
export const uploadingNecessaryImages = async (images, waUploadToServer, timeoutMs = 30000, logger, requestOptions = {}) => {
    const results = await Promise.all(images.map(async (img) => {
        if (!img || typeof img !== 'object')
            throw new Boom('Invalid catalog image', { statusCode: 400 });
        let input = img;
        if ('url' in img) {
            const parsed = checkedCatalogImageUrl(img.url);
            if (parsed.protocol === 'https:' && !parsed.port && parsed.hostname.endsWith('.whatsapp.net'))
                return { url: typeof img.url === 'string' ? img.url : parsed.href };
            // Use the existing native remote stream transport; validate initial
            // and redirected URLs and preserve the configured proxy. This is
            // not a DNS-pinning guarantee for arbitrary externally hosted URLs.
            input = { url: parsed };
        }
        let stream;
        try {
            ({ stream } = await getStream(input, {
                ...requestOptions,
                isAllowedRedirect: allowedCatalogRedirect,
                signal: AbortSignal.timeout(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2147483647 ? timeoutMs : 30000)
            }));
        }
        catch {
            throw new Boom('Catalog image read failed', { statusCode: 502 });
        }
        const hasher = createHash('sha256');
        const filePath = join(tmpdir(), 'img' + generateMessageIDV2());
        const file = await fs.open(filePath, 'wx', 0o600).catch(() => {
            stream.destroy?.();
            throw new Boom('Catalog image temporary file unavailable', { statusCode: 502 });
        });
        try {
            let writeFailed = false;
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
            }
            catch { writeFailed = true; }
            try { await file.close(); }
            catch { throw new Boom('Catalog image temporary close failed', { statusCode: 502 }); }
            if (writeFailed) throw new Boom('Catalog image temporary write failed', { statusCode: 502 });
            let receipt;
            try {
                receipt = await waUploadToServer(filePath, {
                    mediaType: 'product-catalog-image',
                    fileEncSha256B64: hasher.digest('base64'),
                    timeoutMs
                });
            }
            catch {
                throw new Boom('Catalog image upload failed', { statusCode: 502 });
            }
            const directPath = receipt?.directPath;
            if (!directPath) throw new Boom('Catalog image upload returned no direct path', { statusCode: 502 });
            try { return { url: getUrlFromDirectPath(directPath) }; }
            catch { throw new Boom('Catalog image upload returned invalid direct path', { statusCode: 502 }); }
        }
        finally {
            await fs.unlink(filePath).catch(err => {
                if (err?.code !== 'ENOENT') logger?.warn({}, 'failed to delete temp product image file');
            });
            stream.destroy?.();
        }
    }));
    return results;
};`);
  return source;
}

export function patchBusinessGraphQL(source, version = '7.4.0') {
  if (version === '7.3.1') return patchBusinessGraphQL73(source);
  if (version === '7.4.0') return patchReviewed74(source, 'graphql', patchBusinessGraphQL74);
  throw new Error('Review business catalog patch for Baileys ' + version);
}
export function patchBusinessSocket(source, version = '7.4.0') {
  if (version === '7.3.1') return patchBusinessSocket73(source);
  if (version === '7.4.0') return patchReviewed74(source, 'socket', patchBusinessSocket74);
  throw new Error('Review business catalog patch for Baileys ' + version);
}
export function patchCatalogMedia(source, version = '7.4.0') {
  if (version === '7.3.1') return patchCatalogMedia73(source);
  if (version === '7.4.0') return patchReviewed74(source, 'utils', patchCatalogMedia74);
  throw new Error('Review business catalog patch for Baileys ' + version);
}

export async function installBusinessCatalogPatch(root = process.cwd()) {
  const base = join(root, 'node_modules/baileys');
  const pkg = JSON.parse(await readFile(join(base,'package.json'),'utf8'));
  if (!['7.3.1', '7.4.0'].includes(pkg.version)) throw new Error('Review business catalog patch for Baileys ' + pkg.version);
  const changes = [];
  for (const [file, patch] of [['lib/Socket/business-graphql.js',patchBusinessGraphQL], ['lib/Socket/business.js',patchBusinessSocket], ['lib/Utils/business.js',patchCatalogMedia]]) {
    const path = join(base,file);
    const old = await readFile(path,'utf8');
    const next = patch(old, pkg.version);
    if (next !== old) changes.push({ path, next });
  }
  // Validate all exact artifacts before modifying any of them.
  for (const { path, next } of changes) await writeFile(path,next);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await installBusinessCatalogPatch();
