import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isJidNewsletter } from 'baileys';
import { DeliveryUnknownError, DELIVERY_UNKNOWN, SendBusyError, isGatedApiTransport, queryFailureCode } from '../src/utils/native-send-gate';
import { normalizeParticipantIdentity } from '../src/utils/whatsappIdentity';
import { safeCatalogGraphQLError } from '../src/utils/catalog-graphql-error';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/baileys.controller.ts';
function fixture(failMutation = false, failCache = false) {
  let calls = 0;
  let invalidations = 0;
  const Controller = fixtureClass(path, 'BaileysController', ['invoke'], { supportsLocalRead: () => false });
  const result = { method: 'newsletterCreate', result: { id: '123@newsletter', name: 'Fixture' } };
  const instance = {
    baileysInvoke: async () => {
      calls++;
      if (failMutation) throw new Error('provider rejected');
      return result;
    },
  };
  const controller = Object.assign(new Controller(), {
    waMonitor: { waInstances: { fixture: instance } },
    localReadService: {
      execute: async ({ callLive }: any) => ({ value: await callLive(), source: 'live' }),
      invalidateByInstanceName: async (name: string, methods: string[]) => {
        assert.equal(name, 'fixture');
        assert.ok(methods.includes('newsletterMetadata'));
        invalidations++;
        if (failCache) throw new Error('synthetic database failure');
      },
    },
    logger: { warn() {} },
  });
  return { controller, result, counts: () => [calls, invalidations] };
}

test('accepted channel creation survives local cache invalidation failure without replay', async () => {
  const f = fixture(false, true);
  const response = await f.controller.invoke({ instanceName: 'fixture' }, 'newsletterCreate', ['Fixture']);
  assert.deepEqual(response.response, f.result);
  assert.match(response.cacheWarning, /live read/);
  assert.deepEqual(f.counts(), [1, 1]);
});

test('successful mutation retains existing response shape when cache invalidation succeeds', async () => {
  const f = fixture();
  const response = await f.controller.invoke({ instanceName: 'fixture' }, 'newsletterCreate', ['Fixture']);
  assert.deepEqual(response, { response: f.result, source: 'live', ageSeconds: undefined });
  assert.deepEqual(f.counts(), [1, 1]);
});

test('provider rejection is not mistaken for accepted mutation', async () => {
  const f = fixture(true, true);
  await assert.rejects(f.controller.invoke({ instanceName: 'fixture' }, 'newsletterCreate', ['Fixture']), /provider rejected/);
  assert.deepEqual(f.counts(), [1, 0]);
});

class ApiError extends Error {
  constructor(public detail: any) { super(typeof detail === 'string' ? detail : detail.message); }
}

function serviceFixture() {
  const calls: string[] = [];
  const groupJid = '120363000000000001@g.us';
  const channelId = '120363000000000002@newsletter';
  const metadata = { id: groupJid, isCommunity: true, participants: [{ id: '111@lid', phoneNumber: '15550001@s.whatsapp.net' }] };
  const socket = {
    communityMetadata: async (_jid: string) => { calls.push('communityMetadata'); return metadata; },
    groupMetadata: async (_jid: string) => { calls.push('groupMetadata'); return metadata; },
    communityUpdateDescription: async () => { throw Error('wrong mutation path'); },
    groupUpdateDescription: async () => { calls.push('groupUpdateDescription'); },
    communityFetchAllParticipating: async () => ({ [groupJid]: metadata }),
    productUpdate: async (_id: string, update: any) => { calls.push('productUpdate'); assert(Buffer.isBuffer(update.images[1])); return {id: 'fixture', images: [{id:'retained'}, {id:'new'}]}; },
    newsletterCreate: async () => { calls.push('newsletterCreate'); return { id: channelId, name: 'Fixture', picture: { directPath: '/fixture', thumbnail: Buffer.from('image') } }; },
  };
  const Service = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts', 'BaileysStartupService',
    ['baileysInvoke', 'serializeBaileysApiValue', 'deserializeBaileysApiValue', 'clarifyGroupParticipantIdentifiers'], {
      BAILEYS_VERSION: '7.2.4', TARGET_NATIVE_BAILEYS_VERSION: '7.2.4', isBaileysApiMethod: (method: string) => Object.hasOwn(socket, method),
      normalizeParticipantIdentity, isJidNewsletter, isGatedApiTransport, queryFailureCode, safeCatalogGraphQLError, DeliveryUnknownError, DELIVERY_UNKNOWN, SendBusyError,
      BadRequestException: ApiError, TooManyRequestsException: ApiError,
      BAILEYS_METHOD_METADATA: Object.fromEntries(Object.keys(socket).map(name => [name, { parameters: [] }])),
    });
  const service = Object.assign(new Service(), { client: socket, endSession: false, nativeStopping: false, logger: { warn() {} } });
  return { service, socket, calls, groupJid, channelId, metadata };
}

test('7.2.4 uses native community metadata, preserves PN/LID and distinguishes regular groups', async () => {
  const f = serviceFixture();
  const response = await f.service.baileysInvoke('communityMetadata', [f.groupJid]);
  assert.deepEqual(f.calls, ['communityMetadata']);
  assert.equal(response.result.participants[0].id, '111@lid');
  assert.equal(response.result.participants[0].phoneNumber, '15550001@s.whatsapp.net');
  assert.equal(response.result.participants[0].lid, '111@lid');
  f.socket.communityMetadata = async () => ({ ...f.metadata, isCommunity: false });
  await assert.rejects(f.service.baileysInvoke('communityMetadata', [f.groupJid]), /regular group/);
  const all = await f.service.baileysInvoke('communityFetchAllParticipating');
  assert.equal(all.result[f.groupJid].participants[0].phoneNumber, '15550001@s.whatsapp.net');
});

test('community mutation cannot reuse authority after socket replacement', async () => {
  const f = serviceFixture();
  f.socket.groupMetadata = async () => {
    f.service.client = { groupUpdateDescription: async () => { f.calls.push('replacement mutation'); } };
    return f.metadata;
  };
  await assert.rejects(f.service.baileysInvoke('communityUpdateDescription', [f.groupJid, 'Fixture']), /Socket changed/);
  assert.deepEqual(f.calls, []);
});

test('channel creation retains thumbnail metadata and provider ID, even if projection fails', async () => {
  const f = serviceFixture();
  const response = await f.service.baileysInvoke('newsletterCreate', ['Fixture']);
  assert.equal(response.result.id, f.channelId);
  assert.equal(response.result.picture.thumbnail.$base64, Buffer.from('image').toString('base64'));
  assert.deepEqual(f.calls, ['newsletterCreate']);
  f.service.serializeBaileysApiValue = () => { throw new Error('fixture projection error'); };
  const fallback = await f.service.baileysInvoke('newsletterCreate', ['Fixture']);
  assert.deepEqual(fallback.result, { id: f.channelId });
  assert.match(fallback.projectionWarning, /Channel created/);
  assert.equal(f.calls.length, 2);
});

test('channel creation distinguishes uncertain timeout from rejection, with one provider call and no retry hint', async () => {
  for (const [error, expected] of [
    [Object.assign(new Error('query timeout'), { output: { statusCode: 408 } }), DELIVERY_UNKNOWN],
    [new Error('socket disconnected'), DELIVERY_UNKNOWN],
    [Object.assign(new Error('provider rejected'), { output: { statusCode: 403 } }), 'baileys_operation_failed'],
  ] as const) {
    const f = serviceFixture();
    f.socket.newsletterCreate = async () => { f.calls.push('newsletterCreate'); throw error; };
    await assert.rejects(f.service.baileysInvoke('newsletterCreate', ['Fixture']),
      (e: any) => e.detail.code === expected && e.detail.retryable === false);
    assert.deepEqual(f.calls, ['newsletterCreate']);
  }
});


test('catalog image bytes reach native method and provider details never escape error response', async () => {
  const f = serviceFixture();
  const response = await f.service.baileysInvoke('productUpdate',['fixture',{images:[{url:'https://mmg.whatsapp.net/retained'},{$base64:'aW1hZ2U='}]}]);
  assert.deepEqual(response.result.images.map((image: any)=>image.id),['retained','new']);
  assert.deepEqual(f.calls,['productUpdate']);
  f.socket.productUpdate = async () => { throw Object.assign(new Error('GraphQL server error: synthetic-provider-sensitive-detail'),{output:{statusCode:400}}); };
  await assert.rejects(f.service.baileysInvoke('productUpdate',['fixture',{}]),(error: ApiError)=>error.detail.retryable === false && error.detail.providerStatus === 400 && !JSON.stringify(error.detail).includes('synthetic-provider-sensitive-detail'));
});

test('catalog GraphQL safe code and classified message are exposed without provider text or identifiers', async () => {
  const f = serviceFixture();
  const sensitive = 'synthetic-sensitive https://example.invalid/signed?token=fixture-only';
  f.socket.productUpdate = async () => { throw Object.assign(new Error('GraphQL server error: ' + sensitive), {
    output: {statusCode:400}, data: {httpStatus:400, errors:[{code:100,error_subcode:123,message:sensitive}]},
  }); };
  await assert.rejects(f.service.baileysInvoke('productUpdate',['fixture',{}]),(error: ApiError)=>{
    assert.deepEqual(error.detail.graphqlError,{code:100,subcode:123,httpStatus:400,message:'Invalid parameter'});
    assert.equal(error.detail.retryable,false);
    assert(!JSON.stringify(error.detail).includes(sensitive));
    return true;
  });
  const malicious = Object.assign(new Error('GraphQL server error: '+sensitive), {data:{errors:[{code:sensitive,error_subcode:sensitive}]}});
  assert.deepEqual(safeCatalogGraphQLError(malicious),{message:'Provider rejected the GraphQL operation'});
  assert.deepEqual(safeCatalogGraphQLError(Object.assign(new Error('GraphQL server error: '+sensitive), {data:{extensions:{error_code:404}}})),{code:404,message:'Not found'});
});
