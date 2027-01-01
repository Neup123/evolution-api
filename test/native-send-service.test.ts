import { CampaignQueueWindowError } from '../src/campaigns/pre-transport-error';
import { resolveCampaignLinkPreview } from '../src/campaigns/link-preview';
import { hasLegacyLinkedMedia } from '../src/utils/linked-media';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NativeSendGate, DeliveryUnknownError, MediaPreparationTimeoutError, PreTransportTimeoutError, SendBusyError, DELIVERY_UNKNOWN, isGatedApiTransport, queryFailureCode } from '../src/utils/native-send-gate';
import { normalizeAutomationSafety } from '../src/api/services/outbound-safety.service';
import { generateWAMessageContent, generateWAMessageFromContent, getBizNodeForMessage, isJidGroup, isPnUser } from 'baileys';
import Long from 'long';
import { randomUUID } from 'node:crypto';
import mimeTypes from 'mime-types';
import { isURL } from 'class-validator';
import { createJid } from '../src/utils/createJid';
import { validateOutboundIdentifier } from '../src/utils/whatsappIdentity';
import { applyMistakesToMessage } from '../src/api/services/mistakes-generator.service';
import { CumulativeMistakesService } from '../src/api/services/cumulative-mistakes.service';
import { normalizeVideoGifOptions } from '../src/utils/media-gif-options';
import { nativeMediaIdleTimeout } from '../src/utils/native-send-gate';
import { nativeButtons, nativeList, outgoingInteractiveError } from '../src/utils/native-interactive';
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
    'nativeSendGate','sendDeadlineMs','instanceMinimumGapMs','runNativeTransport','sendBaileysMessage','sendBaileysMessageAfterCheck','relayBaileysMessage','relayBaileysMessageAfterCheck','baileysSendNode','baileysInvoke'
  ],{process:{env},BAILEYS_VERSION:'7.3.1',NativeSendGate,DeliveryUnknownError,PreTransportTimeoutError,SendBusyError,DELIVERY_UNKNOWN,isGatedApiTransport,queryFailureCode, outgoingInteractiveError,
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
      hasLegacyLinkedMedia,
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

function outgoingFixture() {
  const calls: string[] = [];
  const sent: any[] = [];
  const templates: any[] = [];
  const flags = { archiveFails: false, block: false };
  const env: Record<string, string> = {};
  const Fixture = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts','BaileysStartupService',[
    'nativeSendGate','mediaPreparationGate','sendDeadlineMs','instanceMinimumGapMs','runNativeTransport','sendBaileysMessage','sendBaileysMessageAfterCheck','relayBaileysMessageAfterCheck',
    'prepareMediaMessage','prepareMediaMessageInternal','mediaMessage','mediaSticker','sendMessageWithTyping','sendMessage','buttonMessage','listMessage',
    'relayBaileysMessage','toJSONString','generateRandomId','mapType','mapKeyType',
  ], { hasLegacyLinkedMedia,
    process:{env}, BAILEYS_VERSION:'7.2.4', TARGET_NATIVE_BAILEYS_VERSION:'7.2.4', NativeSendGate, MediaPreparationTimeoutError, PreTransportTimeoutError, DeliveryUnknownError, SendBusyError, DELIVERY_UNKNOWN,
    BadRequestException:ApiError, TooManyRequestsException:ApiError, InternalServerErrorException:ApiError, CampaignQueueWindowError, resolveCampaignLinkPreview,
    normalizeVideoGifOptions, nativeMediaIdleTimeout, isURL, mimeTypes, generateWAMessageFromContent, getBizNodeForMessage, isJidGroup, isPnUser, isArray: Array.isArray, v4: randomUUID,
    createJid, validateOutboundIdentifier, applyMistakesToMessage, CumulativeMistakesService, Long, nativeButtons, nativeList,
    Events:{SEND_MESSAGE:'send.message'},
    prepareWAMessageMedia: async (content:any) => {
      calls.push('upload'); assert.ok(Buffer.isBuffer(content.video)); return { videoMessage: { url:'https://example.invalid/video', mediaKey:Buffer.alloc(32) } };
    },
  });
  const socket = {
    waUploadToServer: async()=>{},
    relayMessage: async (jid:string,message:any,options:any) => {
      calls.push('relay'); sent.push({jid,message,options}); return options.messageId;
    },
    sendMessage: async (jid:string,content:any,options:any) => {
      calls.push('send');
      const message = content.sticker ? {stickerMessage:{}} :
        await generateWAMessageContent(content,{logger:{trace(){},debug(){},info(){},warn(){},error(){},child(){return this;}}} as any);
      sent.push({jid,content,options,message});
      return {key:{id:'fixture-message',remoteJid:jid,fromMe:true},message,messageTimestamp:123};
    },
  };
  const service = Object.assign(new Fixture(),{
    client:socket,endSession:false,nativeStopping:false,instanceId:'fixture',instance:{name:'fixture',wuid:'15550000001@s.whatsapp.net'},
    localSettings:{}, localWebhook:{enabled:false}, settingsTemplates:{resolve:async(...a:any[])=>{templates.push(a);return undefined;}},
    outboundSafety:{preflightBlockCode:()=>undefined,begin:async()=>{calls.push('begin');return flags.block?{allowed:false,code:'blocked'}:{allowed:true,auditId:'fixture',delayMs:0};},
      sent:async()=>{calls.push('accepted');},failed:async()=>{calls.push('failed');},uncertain:async()=>{calls.push('uncertain');}},
    whatsappNumber:async()=>[{exists:true,jid:'15550000002@s.whatsapp.net'}],
    applyOutboundPresence:async()=>{},prepareMessage:(x:any)=>x,
    configService:{get:(key:string)=>key==='DATABASE'?{SAVE_DATA:{NEW_MESSAGE:true}}:{ENABLED:false,ENABLE:false}},
    persistArchivedMessage:async()=>{calls.push('archive');if(flags.archiveFails)throw Error('fixture archive failed');return {id:'row'};},
    sendDataWebhook:async()=>{calls.push('webhook');},
    convertToWebP:async()=>Buffer.from('fixture-sticker'),
    logger:{verbose(){},warn(){},error(){}},
  });
  return {service,calls,sent,templates,flags,env};
}

test('GIF fields survive the production media path and native forward encoder, including explicit false/zero', async () => {
  const f=outgoingFixture();
  const base={number:'15550000002@s.whatsapp.net',mediatype:'video',media:Buffer.from('fixture-video').toString('base64'),settingsTemplateId:'template'};
  for(const flags of [{},{gifPlayback:'true',gifAttribution:'2'},{gifPlayback:false,gifAttribution:0}])
    await f.service.mediaMessage({...base,...flags});
  assert.equal(f.sent.length,3);
  assert.equal(f.sent[0].message.videoMessage.gifPlayback,false);
  assert.equal(f.sent[1].message.videoMessage.gifPlayback,true);
  assert.equal(f.sent[1].message.videoMessage.gifAttribution,2);
  assert.equal(f.sent[2].message.videoMessage.gifPlayback,false);
  assert.equal(f.sent[2].message.videoMessage.gifAttribution,0);
  assert.ok(f.templates.every(a=>a[2]==='template'));
  const before=f.calls.length;
  await assert.rejects(f.service.mediaMessage({...base,mediatype:'image',gifPlayback:true}),/video media/);
  assert.equal(f.calls.length,before);
  await f.service.mediaSticker({number:base.number,sticker:'https://example.invalid/sticker.gif'});
  assert.equal(f.sent[3].content.gifPlayback,true);
  await f.service.mediaSticker({number:base.number,notConvertSticker:true},{buffer:Buffer.from('uploaded-sticker')});
  assert.deepEqual(f.sent[4].content.sticker,Buffer.from('uploaded-sticker'));
});

test('native interactive routes use the actual generator and preserve explicit template, with no safety bypass', async () => {
  const f=outgoingFixture();
  const data={number:'15550000002@s.whatsapp.net',title:'Choose',settingsTemplateId:'template',buttons:[{type:'reply',id:'a',displayText:'A'}]};
  await f.service.buttonMessage(data);
  assert.ok(f.sent[0].message.interactiveMessage);
  assert.equal(f.templates[0][2],'template');
  await f.service.listMessage({number:data.number,title:'List',buttonText:'Open',sections:[{title:'Options',rows:[{rowId:'r',title:'Row'}]}],settingsTemplateId:'list-template'});
  assert.ok(f.sent[1].message.listMessage);
  assert.equal(f.templates[1][2],'list-template');
  f.flags.block=true;
  await assert.rejects(f.service.buttonMessage(data));
  assert.equal(f.sent.length,2);
  f.flags.block=false;
  await assert.rejects(f.service.buttonMessage({...data,buttons:[data.buttons[0],data.buttons[0]]}),/Duplicate/);
  assert.equal(f.sent.length,2);
});

test('legacy thumbnail and PIX adapters relay the native-flow envelope, retain templates and never bypass send safety', async () => {
  const f = outgoingFixture();
  // Synthetic media result; no outbound request or media upload is performed.
  f.service.prepareMediaMessage = async () => ({message:{imageMessage:{url:'https://example.invalid/fixture',mimetype:'image/jpeg'}}});
  const number = '15550000002@s.whatsapp.net';
  await f.service.buttonMessage({number,title:'Fixture',thumbnailUrl:'https://example.invalid/fixture',settingsTemplateId:'thumb-template',buttons:[{type:'reply',id:'a',displayText:'A'}]});
  await f.service.buttonMessage({number,title:'Fixture',settingsTemplateId:'pix-template',buttons:[{type:'pix',name:'Synthetic',currency:'BRL',keyType:'random',key:'synthetic-fixture-key'}]});
  assert.equal(f.sent.length,2);
  assert.equal(f.sent[0].message.interactiveMessage.header.hasMediaAttachment,true);
  assert.equal(f.sent[0].message.interactiveMessage.header.imageMessage.mimetype,'image/jpeg');
  assert.equal(f.sent[0].message.interactiveMessage.nativeFlowMessage.buttons[0].name,'quick_reply');
  assert.equal(f.sent[1].message.interactiveMessage.nativeFlowMessage.buttons[0].name,'payment_info');
  for(const entry of f.sent) {
    assert.ok(entry.options.messageId);
    assert.equal(entry.message.interactiveMessage.nativeFlowMessage.messageVersion,1);
    assert.ok(entry.message.buttonsMessage == null);
    assert.deepEqual(entry.options.additionalNodes,[{tag:'biz',attrs:{},content:[{tag:'interactive',attrs:{type:'native_flow',v:'1'},content:[{tag:'native_flow',attrs:{v:'9',name:'mixed'}}]}]}]);
  }
  assert.deepEqual(f.templates.map(a=>a[2]),['thumb-template','pix-template']);
  assert.equal(f.calls.filter(x=>x==='relay').length,2);
  assert.equal(f.calls.filter(x=>x==='accepted').length,2);
  assert.equal(f.calls.filter(x=>x==='archive').length,2);
  f.flags.block=true;
  await assert.rejects(f.service.buttonMessage({number,title:'Fixture',buttons:[{type:'pix',name:'Synthetic',currency:'BRL',keyType:'random',key:'synthetic-fixture-key'}]}));
  assert.equal(f.sent.length,2);
});

test('accepted send followed by archive failure is never reported as retryable or recorded failed', async()=>{
  const f=outgoingFixture();
  f.flags.archiveFails=true;
  await assert.rejects(f.service.buttonMessage({number:'15550000002@s.whatsapp.net',title:'Choose',buttons:[{type:'reply',id:'a',displayText:'A'}]}),
    e=>e instanceof ApiError&&e.detail.code==='post_acceptance_failed'&&e.detail.retryable===false);
  assert.deepEqual(f.calls,['begin','send','accepted','archive']);
});


test('obsolete generic messages and untracked scheduling fail before a transport attempt', async () => {
  const f = fixture();
  const jid = '123@lid';
  const rejected = {
    buttonsMessage: /buttonsMessage is no longer sent; use replyButtons or interactive/,
    listMessage: /Raw listMessage is not accepted; use typed list or interactive/,
  };
  for (const method of ['sendMessage', 'relayMessage'] as const) {
    for (const [field, guidance] of Object.entries(rejected)) {
      const message = { [field]: {} };
      for (const content of [
        message,
        { viewOnceMessage: { message } },
        { forward: { message: { ephemeralMessage: { message } } } },
        { editedMessage: { message } },
        { deviceSentMessage: { message } },
        { protocolMessage: { editedMessage: message } },
        { associatedChildMessage: { message } },
      ]) {
        await assert.rejects(f.service.baileysInvoke(method, [jid, content]), (e: ApiError) => e instanceof ApiError && guidance.test(e.message));
      }
    }
  }
  // 7.4's new native raw shortcut precedes its own deprecated-buttons guard;
  // reject the unadmitted option itself, even if its value is null or ordinary.
  for (const raw of [null, { conversation: 'synthetic' }, { buttonsMessage: {} }, { listMessage: {} }]) {
    await assert.rejects(f.service.baileysInvoke('sendMessage', [jid, { raw }]), /raw is not an approved sendMessage option; use typed content/);
  }
  // A clear migration error is independent of whether the sender is open.
  f.service.client = undefined;
  await assert.rejects(f.service.baileysInvoke('sendMessage', [jid, { listMessage: {} }]), /Raw listMessage is not accepted/);
  f.service.client = f.socket;
  await assert.rejects(f.service.baileysInvoke('sendMessage', [jid, { text: 'fixture' }, { scheduledTimestamp: 123 }]), /scheduling lifecycle/);
  assert.deepEqual(f.calls, []);

  // Historical quote metadata is not the outgoing message. Typed list/buttons
  // still reach the existing safety adapter with the original content/options.
  const quote = { key: { id: 'synthetic-quote', remoteJid: jid }, message: { listMessage: {} } };
  const quotedBody = { text: 'fixture', contextInfo: { quotedMessage: { buttonsMessage: {} } } };
  assert.equal(outgoingInteractiveError('relayMessage', { extendedTextMessage: { text: 'fixture', contextInfo: { quotedMessage: quote.message } } }), undefined);
  const typed = [
    nativeList({ title: 'Choose', buttonText: 'Open', sections: [{ title: 'Options', rows: [{ rowId: 'a', title: 'A' }] }] }),
    nativeButtons({ title: 'Choose', buttons: [{ type: 'reply', id: 'a', displayText: 'A' }] }),
    { replyButtons: { body: 'Choose', buttons: [{ id: 'a', text: 'A' }] } },
    quotedBody,
  ];
  const admitted: unknown[][] = [];
  f.service.sendRawBaileysMessageWithSafety = async (...args: unknown[]) => { admitted.push(args); return 'synthetic-accepted'; };
  for (const content of typed) {
    const result = await f.service.baileysInvoke('sendMessage', [jid, content, { quoted: quote }]);
    assert.equal(result.result, 'synthetic-accepted');
  }
  assert.deepEqual(admitted, typed.map(content => [jid, content, { quoted: quote }]));
  assert.deepEqual(f.calls, []); // no native provider method invoked by this guard fixture
});
