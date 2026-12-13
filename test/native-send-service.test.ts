import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NativeSendGate, DeliveryUnknownError, MediaPreparationTimeoutError, SendBusyError, DELIVERY_UNKNOWN, isGatedApiTransport, queryFailureCode } from '../src/utils/native-send-gate';
import { normalizeAutomationSafety } from '../src/api/services/outbound-safety.service';
import { fixtureClass } from './helpers/production-method-fixture';

class ApiError extends Error {
  constructor(public detail: any) { super(typeof detail === 'string' ? detail : detail.message); }
}
function fixture() {
  const env = { EVOLUTION_INSTANCE_MINIMUM_INTERVAL_MS: '25', EVOLUTION_SEND_TIMEOUT_MS: '100' };
  const calls: string[] = [];
  let release: () => void = () => {};
  const socket = {
    sendMessage: async (recipient: string) => { calls.push(recipient); if (recipient==='first') await new Promise<void>(r=>{release=r}); return recipient; },
    relayMessage: async () => { calls.push('relay'); return 'relay'; },
    sendNode: async () => { calls.push('node'); return 'node'; },
    query: async () => { calls.push('query'); return 'query'; },
    sendReceipt: async () => { calls.push('receipt'); return 'receipt'; },
    sendRawMessage: async () => { calls.push('raw'); return 'raw'; },
    newsletterReactMessage: async () => { calls.push('reaction'); return 'reaction'; },
    sendPeerDataOperationMessage: async () => { calls.push('peer'); return 'peer'; },
  };
  const Fixture=fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts','BaileysStartupService',[
    'nativeSendGate','sendDeadlineMs','instanceMinimumGapMs','runNativeTransport','sendBaileysMessage','relayBaileysMessage','baileysSendNode','baileysInvoke'
  ],{process:{env},NativeSendGate,DeliveryUnknownError,SendBusyError,DELIVERY_UNKNOWN,isGatedApiTransport,queryFailureCode,
    BadRequestException:ApiError,TooManyRequestsException:ApiError,isBaileysApiMethod:(m:string)=>Object.hasOwn(socket,m),BAILEYS_METHOD_METADATA:{}});
  const service=Object.assign(new Fixture(),{client:socket,endSession:false,nativeStopping:false,localSettings:{automationSafety:{enabled:false}},
    nativeVoiceRequested:()=>false,deserializeBaileysApiValue:(x:unknown)=>x,serializeBaileysApiValue:(x:unknown)=>x});
  return {service,socket,calls,env,release:()=>release()};
}
test('actual transport wrappers share a single instance lease despite disabled policy; ACKs remain independent',async()=>{
  const f=fixture();
  const first=f.service.sendBaileysMessage('first',{text:'fixture'});
  await new Promise(r=>setImmediate(r));
  await assert.rejects(f.service.sendBaileysMessage('second',{}),SendBusyError);
  await assert.rejects(f.service.relayBaileysMessage('second',{}),SendBusyError);
  await assert.rejects(f.service.baileysSendNode({}),e=>e instanceof ApiError&&e.detail.code==='concurrency_limit');
  for(const method of ['query','sendRawMessage','newsletterReactMessage','sendPeerDataOperationMessage','relayMessage']) {
    await assert.rejects(f.service.baileysInvoke(method,[]),e=>e instanceof ApiError&&e.detail.code==='concurrency_limit');
  }
  assert.equal((await f.service.baileysInvoke('sendReceipt',[])).result,'receipt');
  assert.deepEqual(f.calls,['first','receipt']);
  const other=fixture();
  assert.equal(await other.service.sendBaileysMessage('other',{}),'other');
  f.release(); await first;
  const start=performance.now(); assert.equal(await f.service.sendBaileysMessage('second',{}),'second');
  assert.ok(performance.now()-start>=15);
  assert.deepEqual(f.calls,['first','receipt','second']);
});
test('timeout preserves ownership; stale socket after cooldown cannot send',async()=>{
  const f=fixture();f.env.EVOLUTION_SEND_TIMEOUT_MS='5';
  await assert.rejects(f.service.sendBaileysMessage('first',{}),DeliveryUnknownError);
  await assert.rejects(f.service.baileysSendNode({}),e=>e instanceof ApiError&&e.detail.code==='concurrency_limit');
  f.release();await new Promise(r=>setImmediate(r));
  const pending=f.service.sendBaileysMessage('stale',{});
  f.service.client={};
  await assert.rejects(pending,/Socket changed or stopping/);
  assert.deepEqual(f.calls,['first']);
  f.service.client=f.socket; f.env.EVOLUTION_SEND_TIMEOUT_MS='100';
  assert.equal(await f.service.sendBaileysMessage('after',{}),'after');
});
test('legacy policy and template values cannot raise maximum concurrency',()=>{
  assert.equal(normalizeAutomationSafety({enabled:true,rateLimit:{maxConcurrentSends:12}} as any).rateLimit.maxConcurrentSends,1);
  assert.equal(normalizeAutomationSafety({enabled:false,rateLimit:{maxConcurrentSends:8}} as any).rateLimit.maxConcurrentSends,1);
});

test('media preparation times out before dispatch and keeps its lease until settlement', async () => {
  const calls: string[] = [];
  let release: () => void = () => {};
  const Fixture = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts', 'BaileysStartupService',
    ['mediaPreparationGate', 'prepareMediaMessage', 'mediaMessage'], {
      NativeSendGate, MediaPreparationTimeoutError, SendBusyError, BadRequestException: ApiError, TooManyRequestsException: ApiError,
    });
  const service = Object.assign(new Fixture(), {
    client: {}, endSession: false, nativeStopping: false, sendDeadlineMs: () => 10,
    prepareMediaMessageInternal: async () => {
      calls.push('prepare');
      await new Promise<void>(r => { release = r; });
      return { message: { videoMessage: {} } };
    },
    sendMessageWithTyping: async () => { calls.push('dispatch'); },
  });
  const data = { number: '123@lid', media: 'fixture', mediatype: 'video' };
  await assert.rejects(service.mediaMessage(data), e => e instanceof ApiError && e.detail.code === 'media_preparation_timeout' && e.detail.retryable === false);
  await assert.rejects(service.mediaMessage(data), e => e instanceof ApiError && e.detail.code === 'media_preparation_busy');
  assert.deepEqual(calls, ['prepare']);
  release();
  await new Promise(r => setImmediate(r));
  assert.deepEqual(calls, ['prepare']);
  service.prepareMediaMessageInternal = async () => ({ message: { videoMessage: {} } });
  await service.mediaMessage(data);
  assert.deepEqual(calls, ['prepare', 'dispatch']);
});
