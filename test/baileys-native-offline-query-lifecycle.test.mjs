import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
const require = createRequire(import.meta.url);
const root = dirname(require.resolve('baileys/package.json'));
const lib = name => pathToFileURL(join(root, 'lib', name)).href;
assert.equal(require('baileys/package.json').version, '7.4.0');
const { AbstractSocketClient } = await import(lib('Socket/Client/types.js'));
let nextFrames = [];
class FakeSocket extends AbstractSocketClient {
  sent = [];
  opened = false;
  connects = 0;
  failNext = false;
  get isOpen() { return this.opened; }
  get isClosed() { return !this.opened; }
  get isClosing() { return false; }
  get isConnecting() { return false; }
  connect() {
    assert.equal(this.url.hostname, '127.0.0.1');
    this.connects++;
    this.opened = true;
  }
  close() { this.opened = false; }
  send(data, cb) {
    if (this.failNext) { this.failNext = false; cb?.(new Error('synthetic write failure')); return false; }
    this.sent.push(Buffer.from(data));
    cb?.();
    return true;
  }
}
mock.module(lib('Socket/Client/index.js'), { namedExports: { AbstractSocketClient, WebSocketClient: FakeSocket } });
mock.module(lib('Utils/noise-handler.js'), { namedExports: {
  verifyNoiseCertificateChain() {},
  makeNoiseHandler: () => ({
    encodeFrame: data => data,
    encrypt: data => data,
    processHandshake: async () => new Uint8Array(),
    finishInit: async () => {},
    decodeFrame: async (_data, onFrame) => {
      const frames = nextFrames;
      nextFrames = [];
      for (const frame of frames) onFrame(frame);
    },
  }),
} });
const { makeSocket } = await import(lib('Socket/socket.js'));
const { makeMessagesRecvSocket } = await import(lib('Socket/messages-recv.js'));
const { DEFAULT_CONNECTION_CONFIG, OFFLINE_BATCH_DEBOUNCE_MS } = await import(lib('Defaults/index.js'));
const { initAuthCreds } = await import(lib('Utils/auth-utils.js'));
const { decodeBinaryNode } = await import(lib('WABinary/index.js'));
const logger = { level: 'silent', trace(){}, debug(){}, info(){}, warn(){}, error(){}, fatal(){}, child(){ return this; } };
const preview = count => ({ tag:'ib', attrs:{from:'s.whatsapp.net'}, content:[{tag:'offline_preview',attrs:{count:String(count)}}] });
const end = count => ({ tag:'ib', attrs:{from:'s.whatsapp.net'}, content:[{tag:'offline',attrs:{count:String(count)}}] });
const stanzas = (start,count) => Array.from({length:count}, (_,i) => ({
  tag:['notification','receipt','message','status','call'][i%5],
  attrs:{id:'synthetic-'+(start+i),from:'s.whatsapp.net',type:'unknown-test',offline:'0'},
}));
function setup(autoConnect = true, factory = makeSocket, extra = {}) {
  const values = new Map();
  const keys = {
    async get(type,ids) { return Object.fromEntries(ids.filter(id=>values.has(type+':'+id)).map(id=>[id,values.get(type+':'+id)])); },
    async set(data) { for(const [type, records] of Object.entries(data)) for(const [id,value] of Object.entries(records)) { if(value==null)values.delete(type+':'+id);else values.set(type+':'+id,value); } },
  };
  const sock = factory({ ...DEFAULT_CONNECTION_CONFIG, auth:{creds:initAuthCreds(),keys}, autoConnect, reconnect:false, logger, waWebSocketUrl:'wss://127.0.0.1:1', defaultQueryTimeoutMs:100, fireInitQueries:false, ...extra });
  const updates = [];
  sock.ev.on('connection.update', update => updates.push(update));
  const ws = sock.ws;
  const receive = async (frames, wait = OFFLINE_BATCH_DEBOUNCE_MS + 100) => {
    nextFrames = frames;
    ws.emit('message', Buffer.alloc(0));
    await sleep(wait);
  };
  const batchRequests = async () => {
    const requests=[];
    for(const data of ws.sent) {
      try {const node=await decodeBinaryNode(data);if(node.tag==='ib'&&Array.isArray(node.content)&&node.content[0]?.tag==='offline_batch')requests.push(node.content[0].attrs.count);}
      catch {}
    }
    assert.ok(requests.every(count=>count==='100'));
    return requests.length;
  };
  return { sock,ws,updates,receive,batchRequests,keys };
}
for(const count of [0,100,101,250]) {
  test('installed native offline pagination '+count+' stanzas', async () => {
    const f=setup();
    try {
      await f.receive([preview(count)]);
      assert.equal(await f.batchRequests(),1);
      assert.equal(f.updates.some(x=>x.receivedPendingNotifications===true),false);
      let expected=1;
      for(let offset=0;offset<count;offset+=100) {
        const batch=stanzas(offset,Math.min(100,count-offset));
        const last=offset+batch.length===count;
        if(last) await f.receive([...batch,end(count)]);
        else {await f.receive(batch);expected++;}
        assert.equal(await f.batchRequests(),expected);
        if(!last)assert.equal(f.updates.some(x=>x.receivedPendingNotifications===true),false);
      }
      if(count===0)await f.receive([end(0)]);
      assert.equal(f.updates.filter(x=>x.receivedPendingNotifications===true).length,1);
      await f.receive(stanzas(count,10));
      assert.equal(await f.batchRequests(),expected,'late offline-tagged frames must not restart completed catchup');
    } finally {await f.sock.end(undefined);}
  });
}
test('installed socket retries failed offline request and stops on close',async()=>{
  const f=setup();
  try{
    await f.receive([preview(250)]);
    f.ws.failNext=true;
    await f.receive(stanzas(0,100),OFFLINE_BATCH_DEBOUNCE_MS*3+100);
    assert.equal(f.ws.failNext,false);
    assert.equal(await f.batchRequests(),2);
    await f.receive(stanzas(100,5),0);
    f.ws.emit('close');
    await sleep(OFFLINE_BATCH_DEBOUNCE_MS+100);
    assert.equal(await f.batchRequests(),2);
  }finally{await f.sock.end(undefined);}
});
test('installed query rejects duplicate and timeout instead of ambiguous undefined',async()=>{
  const f=setup();
  try{
    const first=f.sock.waitForMessage('synthetic-dup',200);
    const rejected=assert.rejects(first,error=>error?.output?.statusCode===408);
    await assert.rejects(f.sock.waitForMessage('synthetic-dup',200),error=>error?.output?.statusCode===409);
    await rejected;
    const second=f.sock.waitForMessage('synthetic-dup',200);
    f.ws.emit('TAG:synthetic-dup',{tag:'iq',attrs:{id:'synthetic-dup'}});
    assert.equal((await second).tag,'iq');
  }finally{await f.sock.end(undefined);}
});
test('installed manual socket lifecycle closes/reopens and terminal destroy rejects reuse',async()=>{
  const f=setup(false);
  try{
    assert.equal(f.ws.connects,0);
    const pending=f.sock.connect();const rejected=assert.rejects(pending);
    await sleep(10);assert.equal(f.ws.connects,1);
    await f.sock.disconnect();await rejected;
    const next=f.sock.connect();const rejectedAgain=assert.rejects(next);
    await sleep(10);assert.equal(f.ws.connects,2);
    await f.sock.destroy();await rejectedAgain;
    await assert.rejects(f.sock.connect(),/destroyed/);
  }finally{await f.sock.destroy();}
});


// Candidate-only churn with the installed socket implementation and a synthetic
// transport. No DNS, real handshake, account, or delivery throughput is measured.
test('installed native reconnect churn releases query listeners and terminal owners', async () => {
  const cycles = 25;
  const snapshots = [];
  const sampleMemory = () => {
    global.gc?.();
    const { rss, heapUsed, external } = process.memoryUsage();
    return { rss, heapUsed, external };
  };
  const listenerCounts = (ws) => Object.fromEntries(ws.eventNames().map((name) => [String(name), ws.listenerCount(name)]).sort(([a], [b]) => a.localeCompare(b)));
  const f = setup(false);
  const initial = sampleMemory();
  let steadyCounts;
  try {
    for (let i = 0; i < cycles; i++) {
      const start = performance.now();
      const pending = f.sock.connect();
      const rejected = assert.rejects(pending);
      await sleep(10);
      assert.equal(f.ws.connects, i + 1);
      const queryId = 'synthetic-churn-' + i;
      const response = f.sock.waitForMessage(queryId, 100);
      f.ws.emit('TAG:' + queryId, { tag: 'iq', attrs: { id: queryId } });
      assert.equal((await response).attrs.id, queryId);
      assert.equal(f.ws.listenerCount('TAG:' + queryId), 0);
      await f.sock.disconnect();
      await rejected;
      assert.equal(f.sock.getStatus(), 'closed');
      const listeners = listenerCounts(f.ws);
      if (steadyCounts === undefined) steadyCounts = listeners;
      else assert.deepEqual(listeners, steadyCounts, 'listener counts must not increase across reconnects');
      snapshots.push({ ms: performance.now() - start, listeners, ...sampleMemory() });
    }
  } finally { await f.sock.destroy(); }
  assert.equal(f.sock.getStatus(), 'destroyed');
  await assert.rejects(f.sock.connect(), /destroyed/);
  const retired = [];
  for (let i = 0; i < cycles; i++) {
    const current = setup(false);
    try {
      const pending = current.sock.connect();
      const rejected = assert.rejects(pending);
      await sleep(10);
      await current.sock.destroy();
      await rejected;
      assert.equal(current.sock.getStatus(), 'destroyed');
      assert.equal(current.ws.isClosed, true);
      retired.push({ listeners: listenerCounts(current.ws), ...sampleMemory() });
    } finally { await current.sock.destroy(); }
  }
  for (const sample of retired) assert.deepEqual(sample.listeners, retired[0].listeners);
  console.log('NATIVE_CHURN_RESULT ' + JSON.stringify({ node: process.version, baileys: require('baileys/package.json').version, cycles, initial, snapshots, retired, final: sampleMemory(), exclusions: ['real handshake', 'connected account', 'RC14 baseline comparison', 'peak allocator memory', 'message throughput'] }));
});

// The real receive socket is instantiated on the same no-network transport.
// This covers ACK routing, including pre-pair and ignored status stanzas, not
// successful Signal decryption or WhatsApp-server acknowledgement delivery.
test('installed receive socket ACKs ignored and malformed status before pairing and continues after an ACK write failure', async () => {
  const f = setup(true, makeMessagesRecvSocket, { shouldIgnoreJid: jid => jid === 'status@broadcast' || jid === '123@s.whatsapp.net' });
  const stanza = (tag, id, from, offline = false) => ({tag, attrs:{id, from, t:'1700000000', ...(offline?{offline:'1'}:{})}});
  const acks = async () => {
    const nodes=[];
    for (const data of f.ws.sent) {
      try {const node=await decodeBinaryNode(data);if(node.tag==='ack')nodes.push(node.attrs);}catch{}
    }
    return nodes;
  };
  try {
    await f.receive([stanza('status','ignored-live','status@broadcast'),stanza('status','ignored-offline','status@broadcast',true),stanza('status','malformed','456@s.whatsapp.net',true)]);
    let sent = await acks();
    for (const id of ['ignored-live','ignored-offline','malformed']) assert.ok(sent.some(a=>a.id===id),id+' was not ACKed');
    assert.ok(sent.find(a=>a.id==='malformed').error,'malformed status must carry a NACK reason');
    f.ws.failNext=true;
    await f.receive([stanza('status','failed-ack','status@broadcast')]);
    assert.equal(f.ws.failNext,false);
    await f.receive([stanza('message','normal-next','123@s.whatsapp.net'),stanza('receipt','receipt-next','123@s.whatsapp.net')]);
    sent = await acks();
    assert.ok(sent.some(a=>a.id==='normal-next'));
    assert.ok(sent.some(a=>a.id==='receipt-next'));
  } finally { await f.sock.end(undefined); }
});

// Adapted to the existing isolated Node harness from the upstream 7.2.0
// server-sync notification and chat-utils resilience fixtures. Real installed
// parser, crypto, query/notification code; no real handshake or account.
test('installed app-state notifications ACK before independent collection queries settle', async () => {
  const f = setup(true, makeMessagesRecvSocket, {defaultQueryTimeoutMs:2000, markOnlineOnConnect:false});
  f.sock.authState.creds.me = {id:'15550000001:1@s.whatsapp.net',name:'Synthetic'};
  const decoded = async () => {
    const out=[];
    for (const data of f.ws.sent) { try {out.push(await decodeBinaryNode(data));} catch {} }
    return out;
  };
  const queryName = n => n.content?.[0]?.content?.[0]?.attrs?.name;
  const response = n => ({tag:'iq',attrs:{id:n.attrs.id,type:'result',from:'s.whatsapp.net'},
    content:[{tag:'sync',attrs:{},content:[{tag:'collection',attrs:{name:queryName(n),version:'0'}}]}]});
  try {
    await f.receive([{tag:'notification',attrs:{id:'fixture-sync',from:'s.whatsapp.net',type:'server_sync',t:'1700000000'},
      content:['regular','critical_block','regular'].map(name=>({tag:'collection',attrs:{name,version:'5'}}))}],100);
    const sent=await decoded();
    const queries=sent.filter(n=>n.tag==='iq' && n.attrs.xmlns==='w:sync:app:state');
    assert.deepEqual(queries.map(queryName).sort(),['critical_block','regular']);
    assert.equal(sent.filter(n=>n.tag==='ack' && n.attrs.id==='fixture-sync' && n.attrs.class==='notification').length,1);
    // Finish one query while the other is still unanswered.
    const fast=queries.find(n=>queryName(n)==='critical_block');
    const slow=queries.find(n=>queryName(n)==='regular');
    await f.receive([response(fast)],50);
    assert.equal(f.ws.listenerCount('TAG:'+fast.attrs.id),0);
    assert.ok(f.ws.listenerCount('TAG:'+slow.attrs.id)>0);
    await f.receive([response(slow)],50);
    assert.equal(f.ws.listenerCount('TAG:'+slow.attrs.id),0);
  } finally {await f.sock.end(undefined);}
});

test('installed app-state decoder keeps valid records around a corrupted record', async () => {
  const {encodeSyncdPatch, decodeSyncdMutations, newLTHashState} = await import(lib('Utils/chat-utils.js'));
  const {proto} = await import('protococktail');
  const id = Buffer.alloc(16, 5).toString('base64');
  const key = {keyData:Buffer.alloc(32, 7), fingerprint:{rawId:1,currentIndex:0,deviceIndexes:[0]},timestamp:1700000000000};
  const getKey = async keyId => keyId===id ? key : null;
  const initial = newLTHashState();
  const encode = (name,state) => encodeSyncdPatch({
    type:'regular',index:['archive',name],syncAction:{archiveChatAction:{archived:true}},
    apiVersion:0,operation:proto.SyncdMutation.SyncdOperation.SET,
  },id,state,getKey);
  const a=await encode('123@lid',initial);
  const b=await encode('456@lid',a.state);
  const first=a.patch.mutations[0].record;
  const second=b.patch.mutations[0].record;
  const tampered=Buffer.from(first.value.blob);
  tampered[tampered.length-1]^=255;
  const broken={keyId:first.keyId,value:{blob:tampered},index:{blob:Buffer.alloc(32,11)}};
  const seen=[];
  await decodeSyncdMutations([first,broken,second],initial,getKey,m=>seen.push(m.index),true);
  assert.deepEqual(seen,[['archive','123@lid'],['archive','456@lid']]);
});

test('installed prekey upload coalesces concurrent calls and retries an explicitly refused durable range', async (t) => {
  const {UPLOAD_TIMEOUT, INITIAL_PREKEY_COUNT} = await import(lib('Defaults/index.js'));
  assert.equal(INITIAL_PREKEY_COUNT,812);
  // Upstream leaves its 30s watchdog timer alive after success. Unref only
  // that timer for test-process shutdown, without changing its delay or retry.
  const realTimeout = globalThis.setTimeout;
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
    const timer=realTimeout(fn,ms,...args);
    if(ms===UPLOAD_TIMEOUT)timer.unref();
    return timer;
  });
  const f=setup(true,makeSocket,{defaultQueryTimeoutMs:5000});
  const creds=f.sock.authState.creds;
  const start=creds.nextPreKeyId;
  const initialUnuploaded=creds.firstUnuploadedPreKeyId;
  const uploads=async()=>{
    const result=[];
    for(const bytes of f.ws.sent){
      try{const n=await decodeBinaryNode(bytes);if(n.tag==='iq'&&n.attrs.xmlns==='encrypt'&&n.attrs.type==='set')result.push(n);}catch{}
    }
    return result;
  };
  const waitUpload=async count=>{
    for(let i=0;i<200;i++){
      const sent=await uploads();if(sent.length>=count)return sent[count-1];
      await sleep(20);
    }
    throw Error('Prekey IQ not sent');
  };
  const list=n=>n.content.find(c=>c.tag==='list').content;
  let one,two;
  try{
    one=f.sock.uploadPreKeys();
    two=f.sock.uploadPreKeys();
    const settled=Promise.all([one,two]);
    void settled.catch(()=>{});
    const first=await waitUpload(1);
    assert.equal(creds.nextPreKeyId,start+812);
    // 7.4 marks the range attempted before the IQ; a pending marker retains
    // uncertainty until the exact confirmation or explicit server refusal.
    assert.equal(creds.firstUnuploadedPreKeyId,start+812);
    assert.ok(creds.pendingPreKeyUpload);
    assert.equal(list(first).length,812);
    const ids=Array.from({length:812},(_,i)=>String(start+i));
    const stored=await f.sock.authState.keys.get('pre-key',ids);
    assert.equal(Object.keys(stored).length,812);
    assert.equal(new Set(Object.values(stored).map(k=>Buffer.from(k.public).toString('base64'))).size,812);
    // 7.4 only reuses a range when the server explicitly reports it
    // could not process the keys; an ambiguous 500 is not a retry signal.
    await f.receive([{tag:'iq',attrs:{id:first.attrs.id,from:'s.whatsapp.net',type:'error'},content:[{tag:'error',attrs:{code:'503',text:'fixture'}}]}],30);
    assert.equal(creds.firstUnuploadedPreKeyId,initialUnuploaded);
    const retry=await waitUpload(2);
    assert.deepEqual(list(retry),list(first));
    assert.equal(creds.nextPreKeyId,start+812);
    assert.equal(creds.firstUnuploadedPreKeyId,start+812);
    assert.ok(creds.pendingPreKeyUpload);
    await f.receive([{tag:'iq',attrs:{id:retry.attrs.id,from:'s.whatsapp.net',type:'result'}}],30);
    await settled;
    assert.equal(creds.firstUnuploadedPreKeyId,start+812);
    assert.equal(creds.pendingPreKeyUpload,false);
    assert.equal((await uploads()).length,2);
  }finally{await f.sock.end(undefined);if(one||two)await Promise.allSettled([one,two]);}
});

test('installed receipt routing reports PN/LID/group evidence separately from send timestamps', async () => {
  const f=setup(true,makeMessagesRecvSocket,{markOnlineOnConnect:false});
  f.sock.authState.creds.me={id:'15550000001:1@s.whatsapp.net',lid:'111:1@lid',name:'Synthetic'};
  const receipts=[],updates=[];
  f.sock.ev.on('message-receipt.update', batch=>receipts.push(...batch));
  f.sock.ev.on('messages.update', batch=>updates.push(...batch));
  const frame=(id,from,type,t,participant)=>({tag:'receipt',attrs:{id,from,type,...(t==null?{}:{t:String(t)}),...(participant?{participant}:{})}});
  try{
    await f.receive([
      frame('pn','15550000002@s.whatsapp.net','read',1700000095),
      frame('lid','222@lid','played',1700000096),
      frame('group','123@g.us','read',1700000097,'222@lid'),
      frame('missing','15550000003@s.whatsapp.net','read',undefined),
    ],100);
    f.sock.ev.flush();
    await sleep(30);
    const byId=id=>receipts.find(x=>x.key.id===id);
    assert.equal(byId('pn')?.receipt.readTimestamp,1700000095);
    assert.equal(byId('lid')?.receipt.playedTimestamp,1700000096);
    assert.equal(byId('group')?.receipt.userJid,'222@lid');
    assert.equal(byId('group')?.receipt.readTimestamp,1700000097);
    assert.equal(byId('missing'),undefined);
    assert.equal(updates.some(x=>x.key.id==='group'),false);
    assert.ok(updates.some(x=>x.key.id==='pn'));
    assert.ok(updates.some(x=>x.key.id==='lid'));
    assert.ok(updates.every(x=>!Object.hasOwn(x.update,'messageTimestamp')));
  }finally{await f.sock.end(undefined);}
});

test('installed group admin revoke emits original archived author instead of revoker identity', async () => {
  const {default:processMessage} = await import(lib('Utils/process-message.js'));
  const {proto}=await import('protococktail');
  const {EventEmitter}=await import('node:events');
  const ev=new EventEmitter();
  const updates=[],forgotten=[];
  ev.on('messages.update', batch=>updates.push(...batch));
  const group='12345@g.us', admin='222@lid', target='111@lid';
  const revoker={id:'revoke-stanza',remoteJid:group,fromMe:false,participant:admin};
  const creds={...initAuthCreds(),me:{id:'15550000009@s.whatsapp.net',lid:'999@lid',name:'Synthetic'}};
  const message={key:revoker,messageTimestamp:1700000000,message:{protocolMessage:{
    type:proto.Message.ProtocolMessage.Type.REVOKE,
    key:{id:'parent',remoteJid:group,participant:target,fromMe:false},
  }}};
  await processMessage(message,{
    shouldProcessHistoryMsg:false,ev,creds,keyStore:{},
    signalRepository:{lidMapping:{}},logger,options:{},getMessage:async()=>undefined,
    messageSecretStore:{forget:async keys=>forgotten.push(...keys),rememberMessages(){}},
  });
  assert.equal(updates.length,1);
  assert.deepEqual(updates[0].key,{remoteJid:group,id:'parent',fromMe:false,participant:target});
  assert.deepEqual(updates[0].update.key,revoker);
  assert.equal(updates[0].update.message,null);
  assert.deepEqual(forgotten,[updates[0].key]);
});


test('installed group member-label protocol events preserve aliases and explicit removal', async () => {
  const {default:processMessage} = await import(lib('Utils/process-message.js'));
  const {proto}=await import('protococktail');
  const {EventEmitter}=await import('node:events');
  const ev=new EventEmitter();
  const updates=[];
  ev.on('group.member-tag.update', update=>updates.push(update));
  const groupId='100@g.us', participant='111@lid', participantAlt='15550000001@s.whatsapp.net';
  const creds={...initAuthCreds(),me:{id:'15550000009@s.whatsapp.net',lid:'999@lid',name:'Synthetic'}};
  const context={shouldProcessHistoryMsg:false,ev,creds,keyStore:{},signalRepository:{lidMapping:{}},logger,options:{},getMessage:async()=>undefined};
  for (const [index,memberLabel] of [{label:'Fixture',labelTimestamp:1700000000},{label:'',labelTimestamp:1700000001},{labelTimestamp:1700000002},undefined].entries()) {
    await processMessage({
      key:{id:'member-label-'+index,remoteJid:groupId,participant,participantAlt,fromMe:false},
      messageTimestamp:1700000000+index,
      message:{protocolMessage:{type:proto.Message.ProtocolMessage.Type.GROUP_MEMBER_LABEL_CHANGE,memberLabel}},
    },context);
  }
  assert.deepEqual(updates, ['Fixture','',''].map((label,index)=>({groupId,label,participant,participantAlt,messageTimestamp:1700000000+index})));
});


test('installed prekey count notifications acknowledge independently and reuse persisted unuploaded keys',async(t)=>{
  const {UPLOAD_TIMEOUT}=await import(lib('Defaults/index.js'));
  const {Curve}=await import(lib('Utils/crypto.js'));
  const {S_WHATSAPP_NET}=await import(lib('WABinary/index.js'));
  assert.equal(typeof S_WHATSAPP_NET,'string');
  const timer=globalThis.setTimeout;
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{const x=timer(fn,ms,...args);if(ms===UPLOAD_TIMEOUT)x.unref();return x;});
  const diagnostic=[];
  const diagnosticLogger={...logger,child(){return this;},debug(...args){diagnostic.push(args.filter(x=>typeof x==='string').join(' '));},info(...args){diagnostic.push(args.filter(x=>typeof x==='string').join(' '));},error(...args){diagnostic.push(args.map(x=>typeof x==='string'?x:(x?.error?.message??x?.err?.message??'')).join(' '));},warn(...args){diagnostic.push(args.map(x=>typeof x==='string'?x:'').join(' '));}};
  const f=setup(true,makeMessagesRecvSocket,{defaultQueryTimeoutMs:5000,markOnlineOnConnect:false,logger:diagnosticLogger});
  const creds=f.sock.authState.creds;
  creds.me={id:'15550000001:1@s.whatsapp.net',name:'Synthetic'};
  creds.nextPreKeyId=101;
  creds.firstUnuploadedPreKeyId=1;
  // This is a known pending 7.4 allocation, not an earlier release's
  // unconfirmed range, whose reuse would be ambiguous.
  creds.pendingPreKeyUpload={};
  const keys={};
  for(let id=1;id<=100;id++)keys[id]=Curve.generateKeyPair();
  await f.sock.authState.keys.set({'pre-key':keys});
  const decoded=async()=>{const out=[];for(const b of f.ws.sent){try{out.push(await decodeBinaryNode(b));}catch{}}return out;};
  const uploads=async()=> (await decoded()).filter(n=>n.tag==='iq'&&n.attrs.xmlns==='encrypt'&&n.attrs.type==='set');
  const notification=(id,content)=>({tag:'notification',attrs:{id,from:S_WHATSAPP_NET,type:'encrypt',t:'1700000000'},content});
  try{
    const handle=f.ws.listeners('CB:notification')[0];
    assert.equal(typeof handle,'function');
    await handle(notification('no-count',[{tag:'other',attrs:{}}]));
    assert.ok((await decoded()).some(n=>n.tag==='ack'&&n.attrs.id==='no-count'));
    assert.equal((await uploads()).length,0);
    await handle(notification('count',[{tag:'count',attrs:{value:'3'}}]));
    assert.ok((await decoded()).some(n=>n.tag==='ack'&&n.attrs.id==='count'));
    for(const deadline=Date.now()+10000;Date.now()<deadline&&!(await uploads()).length;)await sleep(20);
    const sent=await uploads();
    assert.equal(sent.length,1,diagnostic.join('; '));
    assert.equal(creds.nextPreKeyId,813);
    assert.equal(creds.firstUnuploadedPreKeyId,813);
    assert.ok(creds.pendingPreKeyUpload);
    const stored=await f.sock.authState.keys.get('pre-key',Array.from({length:812},(_,i)=>String(i+1)));
    assert.equal(Object.keys(stored).length,812);
    for(let i=1;i<=100;i++)assert.deepEqual(Buffer.from(stored[i].public),Buffer.from(keys[i].public));
    await f.receive([{tag:'iq',attrs:{id:sent[0].attrs.id,type:'result',from:S_WHATSAPP_NET}}],100);
    assert.equal(creds.firstUnuploadedPreKeyId,813);
    assert.equal(creds.pendingPreKeyUpload,false);
    assert.equal((await uploads()).length,1);
  }finally{await f.sock.end(undefined);}
});

test('installed retry cache enforces configured capacity, TTL and explicit revoke',async()=>{
  const {MessageRetryManager}=await import(lib('Utils/message-retry-manager.js'));
  const m=new MessageRetryManager(logger,5,{maxMessages:16,ttlMs:1000});
  try{
    for(let i=0;i<17;i++)m.addRecentMessage('123@lid','id-'+i,{conversation:'synthetic'});
    assert.equal(m.getRecentMessage('123@lid','id-0'),undefined);
    assert.ok(m.getRecentMessage('123@lid','id-16'));
    assert.equal(m.getRecentMessage('456@lid','id-16'),undefined);
    m.deleteRecentMessage('123@lid','id-16');
    assert.equal(m.getRecentMessage('123@lid','id-16'),undefined);
    for(let i=0;i<5;i++)assert.equal(m.tryIncrement('retry').proceed,true);
    assert.equal(m.tryIncrement('retry').proceed,false);
    await sleep(1100);
    assert.equal(m.getRecentMessage('123@lid','id-15'),undefined);
  }finally{m.clear();}
});


// Adapted from upstream v7.2.0 companion-reg-refresh and pairing-code
// tests. Synthetic transport only; never output QR data or pairing codes.
test('installed native QR refresh rotates the secret without spending another ref and ignores registered sessions',async()=>{
  const f=setup(true,makeMessagesRecvSocket,{markOnlineOnConnect:false});
  const creds=f.sock.authState.creds;
  const qrs=[],changes=[];
  f.sock.ev.on('connection.update',({qr})=>{if(qr)qrs.push(qr);});
  f.sock.ev.on('creds.update',u=>{if(u.advSecretKey)changes.push(u.advSecretKey);});
  const refresh=child=>({tag:'notification',attrs:{id:'refresh-'+child,from:'s.whatsapp.net',type:'companion_reg_refresh',t:'1700000000'},content:[{tag:child,attrs:{}}]});
  const parse=qr=>qr.split('#')[1].split(',');
  try {
    await f.receive([{tag:'iq',attrs:{id:'pair-1',from:'s.whatsapp.net',type:'set'},content:[{tag:'pair-device',attrs:{},content:['ref-1','ref-2'].map(ref=>({tag:'ref',attrs:{},content:Buffer.from(ref)}))}]}],100);
    assert.equal(qrs.length,1);
    for(const child of ['companion_reg_refresh','pair-device-rotate-qr']){
      const previous=creds.advSecretKey;
      await f.receive([refresh(child)],100);
      assert.notEqual(creds.advSecretKey,previous);
      assert.equal(Buffer.from(creds.advSecretKey,'base64').length,32);
      assert.equal(parse(qrs.at(-1))[0],'ref-1');
      assert.ok(parse(qrs.at(-1))[3]===creds.advSecretKey);
      assert.ok(changes.at(-1)===creds.advSecretKey);
    }
    assert.equal(qrs.length,3);
    const stable=creds.advSecretKey;
    await f.receive([refresh('malformed')],100);
    assert.ok(creds.advSecretKey===stable);
    creds.me={id:'15550000001@s.whatsapp.net',name:'Synthetic'};
    creds.registered=true;
    await f.receive([refresh('companion_reg_refresh')],100);
    assert.ok(creds.advSecretKey===stable);
    assert.equal(qrs.length,3);
  } finally {await f.sock.end(undefined);}
});

test('installed native pairing code waits for companion hello result and restores provisional credentials on refusal',async()=>{
  const f=setup(true,makeSocket,{defaultQueryTimeoutMs:3000});
  const creds=f.sock.authState.creds;
  const pendingRequest=async()=>{
    for(const deadline=Date.now()+2500;Date.now()<deadline;){
      for(const b of f.ws.sent.slice().reverse()){
        try{const n=await decodeBinaryNode(b);if(n.tag==='iq'&&n.content?.[0]?.tag==='link_code_companion_reg'&&n.content[0].attrs.stage==='companion_hello')return n;}catch{}
      }
      await sleep(20);
    }
    throw Error('Synthetic companion hello not sent');
  };
  try{
    const pending=f.sock.requestPairingCode('15550000001','ABCD1234');
    const refused=assert.rejects(pending);
    const request=await pendingRequest();
    await f.receive([{tag:'iq',attrs:{id:request.attrs.id,from:'s.whatsapp.net',type:'error'},content:[{tag:'error',attrs:{code:'400',text:'bad-request'}}]}],50);
    await refused;
    assert.equal(creds.me,undefined);
    assert.equal(creds.pairingCode,undefined);
    f.ws.sent.length=0;
    const accepted=f.sock.requestPairingCode('15550000001','ABCD1234');
    const next=await pendingRequest();
    await f.receive([{tag:'iq',attrs:{id:next.attrs.id,from:'s.whatsapp.net',type:'result'},content:[{tag:'link_code_companion_reg',attrs:{stage:'companion_hello'},content:[{tag:'link_code_pairing_ref',attrs:{},content:Buffer.from('fixture-ref')}]}]}],50);
    assert.ok(await accepted==='ABCD1234');
    assert.equal(creds.me?.id,'15550000001@s.whatsapp.net');
  }finally{await f.sock.end(undefined);}
});

test('installed malformed companion identity notification is acked without mutating auth',async()=>{
  const f=setup(true,makeMessagesRecvSocket,{markOnlineOnConnect:false});
  try{
    const creds=f.sock.authState.creds;
    const snapshot=JSON.stringify(creds);
    await f.receive([{tag:'notification',attrs:{id:'missing-primary',from:'s.whatsapp.net',type:'link_code_companion_reg',t:'1700000000'},content:[{tag:'link_code_companion_reg',attrs:{},content:[{tag:'link_code_pairing_ref',attrs:{},content:Buffer.from('fixture')}]}]}],100);
    assert.ok(JSON.stringify(creds)===snapshot);
    let ack=false;
    for(const b of f.ws.sent){try{const n=await decodeBinaryNode(b);if(n.tag==='ack'&&n.attrs.id==='missing-primary')ack=true;}catch{}}
    assert.equal(ack,true);
  }finally{await f.sock.end(undefined);}
});


async function fixtureEncryptQueries(f, type) {
  const out=[];
  for(const bytes of f.ws.sent){
    try{const n=await decodeBinaryNode(bytes);if(n.tag==='iq'&&n.attrs.xmlns==='encrypt'&&n.attrs.type===type)out.push(n);}catch{}
  }
  return out;
}
async function waitEncryptQuery(f,type,count=1){
  for(const deadline=Date.now()+4000;Date.now()<deadline;){
    const queries=await fixtureEncryptQueries(f,type);
    if(queries.length>=count)return queries[count-1];
    await sleep(10);
  }
  throw Error('Synthetic encrypt IQ missing');
}
const prekeyList=n=>n.content.find(c=>c.tag==='list').content;
const iqResult=(id,content=[])=>({tag:'iq',attrs:{id,type:'result',from:'s.whatsapp.net'},content});

test('installed prekey deadline retains upload ownership, prevents late retry and releases on settlement',async(t)=>{
  const {UPLOAD_TIMEOUT}=await import(lib('Defaults/index.js'));
  const timer=globalThis.setTimeout;
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>timer(fn,ms===UPLOAD_TIMEOUT?200:ms,...args));
  const f=setup(true,makeSocket,{defaultQueryTimeoutMs:5000});
  try {
    const first=f.sock.uploadPreKeys(4);
    const rejected=assert.rejects(first,/Pre-key upload timeout/);
    const sent=await waitEncryptQuery(f,'set');
    await rejected;
    const creds=f.sock.authState.creds;
    assert.equal(creds.nextPreKeyId,5);
    assert.equal(creds.firstUnuploadedPreKeyId,5);
    assert.ok(creds.pendingPreKeyUpload);
    await assert.rejects(f.sock.uploadPreKeys(4),/Pre-key upload timeout/);
    assert.equal((await fixtureEncryptQueries(f,'set')).length,1);
    await f.receive([{tag:'iq',attrs:{id:sent.attrs.id,type:'error',from:'s.whatsapp.net'},content:[{tag:'error',attrs:{code:'500',text:'fixture'}}]}],30);
    assert.equal(creds.firstUnuploadedPreKeyId,5);
    assert.ok(creds.pendingPreKeyUpload);
    // No implicit retry of a timed-out/ambiguous IQ; a deliberate fresh
    // request after physical settlement uses new IDs, never the old range.
    await sleep(1050);
    assert.equal((await fixtureEncryptQueries(f,'set')).length,1);
    const retry=f.sock.uploadPreKeys(4);
    const retryNode=await waitEncryptQuery(f,'set',2);
    assert.notDeepEqual(prekeyList(retryNode),prekeyList(sent));
    assert.equal(creds.nextPreKeyId,9);
    assert.equal(creds.firstUnuploadedPreKeyId,9);
    await f.receive([iqResult(retryNode.attrs.id)],10);
    await retry;
    assert.equal(creds.firstUnuploadedPreKeyId,9);
    assert.equal(creds.pendingPreKeyUpload,false);
    await sleep(1050);
    assert.equal((await fixtureEncryptQueries(f,'set')).length,2);
  } finally {await f.sock.end(undefined);}
});


test('installed 7.4 prekey slow store cannot issue an expired first query or release its physical owner',async(t)=>{
  const {UPLOAD_TIMEOUT}=await import(lib('Defaults/index.js'));
  const timer=globalThis.setTimeout;
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>timer(fn,ms===UPLOAD_TIMEOUT?200:ms,...args));
  const values=new Map();
  let unblock,entered,stored,blockedWrites=0;
  const writeGate=new Promise(resolve=>{unblock=resolve;});
  const writeEntered=new Promise(resolve=>{entered=resolve;});
  const writeStored=new Promise(resolve=>{stored=resolve;});
  const keys={
    async get(type,ids){return Object.fromEntries(ids.filter(id=>values.has(type+':'+id)).map(id=>[id,values.get(type+':'+id)]));},
    async set(data){
      if(data['pre-key']&&Object.keys(data['pre-key']).length&&++blockedWrites===1){
        entered();await writeGate;
      }
      for(const [type,records] of Object.entries(data))for(const [id,value] of Object.entries(records)){
        if(value==null)values.delete(type+':'+id);else values.set(type+':'+id,value);
      }
      if(blockedWrites===1)stored();
    },
  };
  const f=setup(true,makeSocket,{auth:{creds:initAuthCreds(),keys},defaultQueryTimeoutMs:5000});
  try {
    const first=f.sock.uploadPreKeys(4);
    const expired=assert.rejects(first,/Pre-key upload timeout/);
    await writeEntered;
    await expired;
    await assert.rejects(f.sock.uploadPreKeys(4),/Pre-key upload timeout/);
    assert.equal(blockedWrites,1);
    assert.equal((await fixtureEncryptQueries(f,'set')).length,0);
    unblock();
    // Let the already allocated durable keys settle. The expired owner
    // cannot emit an IQ even after its slow storage promise resolves.
    await writeStored;
    await sleep(50);
    assert.equal((await fixtureEncryptQueries(f,'set')).length,0);
    // A genuinely new explicit request is allowed only after settlement;
    // it alone may publish an IQ.
    const next=f.sock.uploadPreKeys(4);
    const sent=await waitEncryptQuery(f,'set');
    await f.receive([iqResult(sent.attrs.id)],10);
    await next;
    assert.equal((await fixtureEncryptQueries(f,'set')).length,1);
  } finally {unblock();await f.sock.end(undefined);}
});

test('installed 7.4 prekey late ACK commits only the current physical upload',async(t)=>{
  const {UPLOAD_TIMEOUT}=await import(lib('Defaults/index.js'));
  const timer=globalThis.setTimeout;
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>timer(fn,ms===UPLOAD_TIMEOUT?200:ms,...args));
  const f=setup(true,makeSocket,{defaultQueryTimeoutMs:5000});
  try {
    const first=f.sock.uploadPreKeys(4);
    const expired=assert.rejects(first,/Pre-key upload timeout/);
    const sent=await waitEncryptQuery(f,'set');
    await expired;
    await assert.rejects(f.sock.uploadPreKeys(4),/Pre-key upload timeout/);
    const creds=f.sock.authState.creds;
    assert.ok(creds.pendingPreKeyUpload);
    assert.equal((await fixtureEncryptQueries(f,'set')).length,1);
    // Exact late ACK while physical ownership is still retained may clear
    // uncertainty. A later duplicate ACK cannot clear the subsequent owner.
    await f.receive([iqResult(sent.attrs.id)],30);
    assert.equal(creds.pendingPreKeyUpload,false);
    const next=f.sock.uploadPreKeys(4);
    const nextNode=await waitEncryptQuery(f,'set',2);
    assert.ok(creds.pendingPreKeyUpload);
    await f.receive([iqResult(sent.attrs.id)],10);
    assert.ok(creds.pendingPreKeyUpload);
    await f.receive([iqResult(nextNode.attrs.id)],10);
    await next;
    assert.equal(creds.pendingPreKeyUpload,false);
    assert.equal(creds.nextPreKeyId,9);
    assert.equal((await fixtureEncryptQueries(f,'set')).length,2);
  } finally {await f.sock.end(undefined);}
});

test('installed missing last uploaded prekey triggers refill despite high server count',async()=>{
  const f=setup(true,makeSocket,{defaultQueryTimeoutMs:5000});
  const creds=f.sock.authState.creds;
  creds.nextPreKeyId=5;creds.firstUnuploadedPreKeyId=5;
  try {
    const refill=f.sock.uploadPreKeysToServerIfRequired();
    const count=await waitEncryptQuery(f,'get');
    await f.receive([iqResult(count.attrs.id,[{tag:'count',attrs:{value:'5000'}}])],10);
    const upload=await waitEncryptQuery(f,'set');
    assert.equal(prekeyList(upload).length,812);
    const old=await f.sock.authState.keys.get('pre-key',['4']);
    assert.ok(!old['4']);
    assert.equal(creds.nextPreKeyId,817);
    assert.equal(creds.firstUnuploadedPreKeyId,817);
    assert.ok(creds.pendingPreKeyUpload);
    await f.receive([iqResult(upload.attrs.id)],10);
    await refill;
    assert.equal(creds.firstUnuploadedPreKeyId,817);
    assert.equal(creds.pendingPreKeyUpload,false);
  }finally{await f.sock.end(undefined);}
});

test('installed prekey retry after socket replacement does not reuse an uncertain transmitted range',async()=>{
  const f=setup(true,makeSocket,{defaultQueryTimeoutMs:5000});
  let previous,first;
  try {
    first=f.sock.uploadPreKeys(4);
    void first.catch(()=>{});
    previous=await waitEncryptQuery(f,'set');
    assert.equal(f.sock.authState.creds.firstUnuploadedPreKeyId,5);
    assert.ok(f.sock.authState.creds.pendingPreKeyUpload);
    await f.sock.end(undefined);
    await assert.rejects(first);
  }finally{await f.sock.end(undefined);}
  const next=setup(true,makeSocket,{defaultQueryTimeoutMs:5000,auth:{creds:f.sock.authState.creds,keys:f.keys}});
  try{
    const pending=next.sock.uploadPreKeys(4);
    const sent=await waitEncryptQuery(next,'set');
    assert.notDeepEqual(prekeyList(sent),prekeyList(previous));
    assert.equal(next.sock.authState.creds.nextPreKeyId,9);
    assert.equal(next.sock.authState.creds.firstUnuploadedPreKeyId,9);
    assert.ok(next.sock.authState.creds.pendingPreKeyUpload);
    await next.receive([iqResult(sent.attrs.id)],10);
    await pending;
    assert.equal(next.sock.authState.creds.firstUnuploadedPreKeyId,9);
    assert.equal(next.sock.authState.creds.pendingPreKeyUpload,false);
  }finally{await next.sock.end(undefined);}
});


test('installed offline catch-up interrupted mid-page starts a fresh sequence on reconnect',async()=>{
  const f=setup(false);
  try{
    const first=f.sock.connect();const firstClosed=assert.rejects(first);
    await sleep(10);
    await f.receive([preview(250)]);
    assert.equal(await f.batchRequests(),1);
    await f.receive(stanzas(0,100));
    assert.equal(await f.batchRequests(),2);
    await f.receive(stanzas(100,20),0);
    await f.sock.disconnect();
    await firstClosed;
    await sleep(OFFLINE_BATCH_DEBOUNCE_MS+100);
    assert.equal(await f.batchRequests(),2);
    assert.equal(f.updates.filter(x=>x.receivedPendingNotifications===true).length,0);
    f.ws.sent.length=0;
    const second=f.sock.connect();const secondClosed=assert.rejects(second);
    await sleep(10);
    assert.equal(f.ws.connects,2);
    await f.receive([preview(150)]);
    assert.equal(await f.batchRequests(),1);
    await f.receive(stanzas(100,100));
    assert.equal(await f.batchRequests(),2);
    await f.receive([...stanzas(200,50),end(150)]);
    assert.equal(f.updates.filter(x=>x.receivedPendingNotifications===true).length,1);
    await f.receive(stanzas(250,10));
    assert.equal(await f.batchRequests(),2);
    await f.sock.destroy();await secondClosed;
  }finally{await f.sock.destroy();}
});


// Adapted from upstream retry-resend-addressing and status-delivery tests.
// Installed send/receive stack, synthetic transport and authored decryptor.
test('installed retry preserves original chat for own PN and LID devices only',async()=>{
  const {proto}=await import('protococktail');
  const {unpadRandomMax16}=await import(lib('Utils/generics.js'));
  const encrypted=[];
  const f=setup(true,makeMessagesRecvSocket,{markOnlineOnConnect:false,
    makeSignalRepository:(auth,log,lookup)=>({
      ...DEFAULT_CONNECTION_CONFIG.makeSignalRepository(auth,log,lookup),
      validateSession:async()=>({exists:true}),
      encryptMessage:async({jid,data})=>{
        encrypted.push({jid,message:proto.Message.decode(unpadRandomMax16(data))});
        return {type:'msg',ciphertext:Uint8Array.from([1,2,3])};
      },
    })
  });
  const chat='222222222222222@lid';
  f.sock.authState.creds.me={id:'5511999999999:4@s.whatsapp.net',lid:'123456789012345:4@lid',name:'Synthetic'};
  try{
    for(const [index,[jid,own,remote]] of [
      ['5511999999999:7@s.whatsapp.net',true],
      ['123456789012345:7@lid',true],
      ['222222222222222:3@lid',false],
      ['5511999999999:7@lid',false],
      ['222222222222222:3@lid',false,'120363000000000001@g.us'],
    ].entries()){
      encrypted.length=0;f.ws.sent.length=0;
      const id='synthetic-retry-'+index;
      await f.sock.relayMessage(remote??chat,{conversation:'fixture'},{messageId:id,participant:{jid,count:1}});
      const nodes=await Promise.all(f.ws.sent.map(decodeBinaryNode));
      const stanza=nodes.find(node=>node.tag==='message'&&node.attrs.id===id);
      assert.ok(stanza);
      assert.equal(stanza.attrs.to,remote??jid);
      if(!remote)assert.equal(stanza.attrs.recipient,own?chat:undefined);
      assert.deepEqual(encrypted.map(item=>item.jid),[jid]);
      assert.equal(stanza.content.filter(node=>node.tag==='enc').length,1);
      assert.equal(stanza.content.some(node=>node.tag==='participants'),false);
      assert.equal(stanza.content.find(node=>node.tag==='enc').attrs.count,'1');
      for(const {message} of encrypted){
        if(own){
          assert.equal(message.deviceSentMessage?.destinationJid,chat);
          assert.equal(message.deviceSentMessage?.message?.conversation,'fixture');
        }else{
          assert.ok(!message.deviceSentMessage);
          assert.equal(message.conversation,'fixture');
        }
      }
    }
  }finally{await f.sock.end(undefined);}
});

test('installed status receive uses scoped decrypt and retains status classification live and offline',async()=>{
  const {proto}=await import('protococktail');
  const group='120363000000001@g.us',participant='200000000002:2@lid';
  const plaintext=Buffer.concat([proto.Message.encode({conversation:'synthetic status'}).finish(),Buffer.from([1])]);
  for(const [offline,supported] of [[false,true],[true,true],[false,false]]){
    const decryptCalls=[],delivered=[];
    const f=setup(true,makeMessagesRecvSocket,{markOnlineOnConnect:false,shouldSyncHistoryMessage:()=>false,
      makeSignalRepository:(auth,log,lookup)=>{
        const repo=DEFAULT_CONNECTION_CONFIG.makeSignalRepository(auth,log,lookup);
        repo.supportsStatusSessions=supported;
        repo.decryptMessage=async request=>{decryptCalls.push(request);return plaintext;};
        return repo;
      }
    });
    f.sock.authState.creds.me={id:'100000000001:1@s.whatsapp.net',lid:'100000000002:1@lid',name:'Synthetic'};
    f.sock.ev.on('messages.upsert',({messages})=>delivered.push(...messages));
    f.sock.ev.emit('connection.update',{receivedPendingNotifications:true});
    const id='synthetic-status-'+offline+'-'+supported;
    try{
      await f.receive([{tag:'status',attrs:{id,from:group,participant,type:'text',t:'1700000000',...(offline?{offline:'1'}:{})},
        content:[{tag:'meta',attrs:{session_scope:'status'}},{tag:'enc',attrs:{type:'pkmsg',v:'2'},content:Buffer.from('fixture')}]}],100);
      for(let i=0;i<50;i++){
        f.sock.ev.flush();
        if(delivered.length)break;
        await sleep(10);
      }
      const nodes=[];
      for(const bytes of f.ws.sent){try{nodes.push(await decodeBinaryNode(bytes));}catch{}}
      if(supported){
        assert.ok(decryptCalls.some(call=>call.jid===participant&&call.sessionScope==='status'));
        assert.equal(delivered.length,1);
        assert.equal(delivered[0].statusKind,'group');
        assert.equal(delivered[0].key.remoteJid,group);
        assert.equal(delivered[0].message.conversation,'synthetic status');
        assert.ok(nodes.some(node=>node.tag==='receipt'&&node.attrs.id===id&&node.attrs.class==='status'));
      }else{
        assert.equal(decryptCalls.length,0);
        assert.equal(delivered.length,0);
        assert.ok(nodes.some(node=>node.tag==='ack'&&node.attrs.id===id&&node.attrs.error==='488'));
        assert.ok(!nodes.some(node=>node.tag==='receipt'));
      }
    }finally{await f.sock.end(undefined);}
  }
});

// Adapted from upstream v7.2.1 retry-budget and presence-on-creds-update
// regressions. Real installed receipt/relay code; no network or account.
for (const max of [1,4]) {
  test('installed receipt retry budget charges each accepted ID once, max='+max,{timeout:15000},async()=>{
    const device='222222222222222:3@lid';
    const creds=initAuthCreds();
    creds.me={id:'5511999999999:4@s.whatsapp.net',lid:'123456789012345:4@lid',name:'Synthetic'};
    const lookups=[];
    const f=setup(true,makeMessagesRecvSocket,{
      auth:{creds,keys:{get:async()=>({}),set:async()=>{}}},
      markOnlineOnConnect:false,defaultQueryTimeoutMs:500,maxMsgRetryCount:max,enableRecentMessageCache:false,
      getMessage:async key=>{
        lookups.push(key);
        return key.fromMe&&key.remoteJid===device&&['A','B','C'].includes(key.id)?{conversation:'fixture'}:undefined;
      },
      makeSignalRepository:(auth,log,lookup)=>({
        ...DEFAULT_CONNECTION_CONFIG.makeSignalRepository(auth,log,lookup),
        validateSession:async()=>({exists:true}),
        encryptMessage:async()=>({type:'msg',ciphertext:Uint8Array.from([1,2,3])}),
      }),
    });
    let stopped=false;
    const nodes=[],answered=new Set();
    const pump=async()=>{
      while(nodes.length<f.ws.sent.length)nodes.push(await decodeBinaryNode(f.ws.sent[nodes.length]));
      for(const node of nodes){
        const id=node.attrs.id;
        if(node.tag!=='iq'||!id||answered.has(id))continue;
        answered.add(id);
        f.ws.emit('TAG:'+id,{tag:'iq',attrs:{id,type:'result',from:'s.whatsapp.net'},content:[{tag:'list',attrs:{}}]});
      }
    };
    const responder=(async()=>{while(!stopped){await pump();await sleep(2);}})();
    const receipt=(id,count,more=[],attrs={})=>({tag:'receipt',attrs:{from:device,id,type:'retry',t:'1700000000',...attrs},content:[
      ...(more.length?[{tag:'list',attrs:{},content:more.map(item=>({tag:'item',attrs:{id:item}}))}]:[]),
      {tag:'retry',attrs:{id,count:String(count),t:'1700000000',v:'1'}},
    ]});
    const [handle]=f.ws.listeners('CB:receipt');
    try{
      assert.equal(typeof handle,'function');
      for(let count=1;count<=max+2;count++)await handle(receipt('A',count));
      await handle(receipt('A',max+3,['B','C','missing']));
      await handle(receipt('missing',1));
      await handle(receipt('B',1,[],{recipient:'another@s.whatsapp.net'}));
      await pump();
      assert.deepEqual(nodes.filter(n=>n.tag==='message').map(n=>n.attrs.id),[...Array(max).fill('A'),'B','C']);
      assert.ok(lookups.every(k=>k.fromMe&&k.remoteJid===device));
    }finally{stopped=true;await responder;await f.sock.end(undefined);}
  });
}
test('installed offline-presence preference ignores partial credentials and sends a real changed name',async()=>{
  for(const [update,expected] of [
    [{lastAccountSyncTimestamp:1},false],
    [{me:{id:'100000000001:1@s.whatsapp.net'}},false],
    [{me:{id:'100000000001:1@s.whatsapp.net',name:'Old Name'}},false],
    [{me:{id:'100000000001:1@s.whatsapp.net',name:'New Name'}},true],
  ]){
    const creds=initAuthCreds();creds.me={id:'100000000001:1@s.whatsapp.net',name:'Old Name'};
    const f=setup(true,makeMessagesRecvSocket,{markOnlineOnConnect:false,auth:{creds,keys:{get:async()=>({}),set:async()=>{}}}});
    try{
      f.ws.sent.length=0;
      f.sock.ev.emit('creds.update',update);await sleep(20);
      const nodes=await Promise.all(f.ws.sent.map(decodeBinaryNode));
      assert.equal(nodes.length,expected?1:0);
      if(expected){assert.equal(nodes[0].tag,'presence');assert.equal(nodes[0].attrs.name,'New Name');}
    }finally{await f.sock.end(undefined);}
  }
});

// Adapted from upstream refused-prekeys-send and enc-mediatype. Preserve
// real native device fan-out, encryption routing and protobuf wrapping.
async function deviceFixture(refused=[],group=false){
  const creds=initAuthCreds();creds.me={id:'5511999999999:4@s.whatsapp.net',name:'Synthetic'};
  const primary='5550001111@s.whatsapp.net',companion='5550001111:5@s.whatsapp.net';
  const lid='100000000000001@lid',groupJid='120363000000000001@g.us';
  const devices=new Map([['5550001111@s.whatsapp.net',[{user:'5550001111',server:'s.whatsapp.net',device:0},{user:'5550001111',server:'s.whatsapp.net',device:5}]],['5511999999999@s.whatsapp.net',[]]]);
  const store=new Map([['tctoken:'+lid,{token:Buffer.alloc(0),senderTimestamp:Math.floor(Date.now()/1000)}]]);
  const keys={
    get:async(type,ids)=>Object.fromEntries(ids.filter(id=>store.has(type+':'+id)).map(id=>[id,store.get(type+':'+id)])),
    set:async(data)=>{for(const [type,entries] of Object.entries(data))for(const [id,value] of Object.entries(entries))store.set(type+':'+id,value);},
  };
  const {WAMessageAddressingMode}=await import(lib('Types/index.js'));
  const encrypted=[];
  const f=setup(true,makeMessagesRecvSocket,{auth:{creds,keys},markOnlineOnConnect:false,defaultQueryTimeoutMs:500,
    userDevicesCache:{get:key=>devices.get(key),set:async(key,value)=>void devices.set(key,value),del:async key=>void devices.delete(key),flushAll:async()=>devices.clear()},
    cachedGroupMetadata:async jid=>jid===groupJid?{id:groupJid,subject:'fixture',addressingMode:WAMessageAddressingMode.PN,participants:[{id:primary},{id:'5511999999999@s.whatsapp.net'}]}:undefined,
    makeSignalRepository:(auth,log,lookup)=>({...DEFAULT_CONNECTION_CONFIG.makeSignalRepository(auth,log,lookup),
      validateSession:async jid=>({exists:!refused.includes(jid)}),
      encryptMessage:async({jid,data})=>{if(refused.includes(jid))throw Error('No session');encrypted.push({jid,data});return {type:'msg',ciphertext:Uint8Array.from([1,2,3])};},
    }),
  });
  await f.sock.signalRepository.lidMapping.storeLIDPNMappings([{lid,pn:primary}]);
  return {...f,primary,companion,groupJid,encrypted,to:group?groupJid:primary};
}
for(const [mode,all,group] of [['user',false,false],['iq',false,false],['user',true,false],['user',false,true]]){
  test('installed refused prekeys '+mode+' all='+all+' group='+group,{timeout:10000},async()=>{
    const primary='5550001111@s.whatsapp.net',companion='5550001111:5@s.whatsapp.net';
    const f=await deviceFixture(all?[primary,companion]:[companion],group);
    const {getBinaryNodeChild,getBinaryNodeChildren}=await import(lib('WABinary/index.js'));
    let stopped=false;const nodes=[],answered=new Set();
    const pump=async()=>{
      while(nodes.length<f.ws.sent.length)nodes.push(await decodeBinaryNode(f.ws.sent[nodes.length]));
      for(const node of nodes){
        const id=node.attrs.id;
        if(node.tag!=='iq'||!id||answered.has(id))continue;
        answered.add(id);
        const users=getBinaryNodeChildren(getBinaryNodeChild(node,'key'),'user');
        const fetch=node.attrs.xmlns==='encrypt'&&users.length>0;
        const error={tag:'error',attrs:{code:'406',text:'not-acceptable'}};
        f.ws.emit('TAG:'+id,{tag:'iq',attrs:{id,type:fetch&&mode==='iq'?'error':'result',from:'s.whatsapp.net'},
          content:!fetch?[{tag:'list',attrs:{}}]:mode==='iq'?[error]:[{tag:'list',attrs:{},content:users.map(user=>({tag:'user',attrs:{jid:user.attrs.jid},content:[error]}))}],
        });
      }
    };
    const responder=(async()=>{while(!stopped){await pump();await sleep(2);}})();
    try{
      const send=f.sock.relayMessage(f.to,{conversation:'fixture'},{messageId:'fanout'});
      if(all)await assert.rejects(send,/not-acceptable/);else await send;
      await pump();
      const messages=nodes.filter(n=>n.tag==='message'&&n.attrs.id==='fanout');
      assert.equal(messages.length,all?0:1);
      assert.equal(nodes.filter(n=>n.tag==='iq'&&n.attrs.xmlns==='encrypt').length,1);
      if(!all){
        assert.deepEqual(f.encrypted.map(x=>x.jid),[primary]);
        assert.deepEqual(getBinaryNodeChildren(getBinaryNodeChild(messages[0],'participants'),'to').map(n=>n.attrs.jid),[primary]);
        if(group)assert.deepEqual(getBinaryNodeChildren(messages[0],'enc').map(n=>n.attrs.type),['skmsg']);
      }
    }finally{stopped=true;await responder;await f.sock.end(undefined);}
  });
}
test('installed wrapped media has correct enc mediatype without stripping original wrappers',async()=>{
  const {proto}=await import('protococktail');
  const {unpadRandomMax16}=await import(lib('Utils/generics.js'));
  const f=await deviceFixture();
  const cases=[
    [{viewOnceMessage:{message:{imageMessage:{mimetype:'image/jpeg'}}}},'image','viewOnceMessage'],
    [{ephemeralMessage:{message:{viewOnceMessage:{message:{videoMessage:{mimetype:'video/mp4'}}}}}},'video','ephemeralMessage'],
    [{documentWithCaptionMessage:{message:{documentMessage:{mimetype:'application/pdf'}}}},'document','documentWithCaptionMessage'],
    [{viewOnceMessageV2Extension:{message:{audioMessage:{ptt:true}}}},'ptt','viewOnceMessageV2Extension'],
  ];
  try{
    for(const [index,[message,mediatype,wrapper]] of cases.entries()){
      f.ws.sent.length=0;f.encrypted.length=0;
      const id='wrapped-'+index;
      await f.sock.relayMessage(f.primary,message,{messageId:id,participant:{jid:f.primary,count:1}});
      const nodes=await Promise.all(f.ws.sent.map(decodeBinaryNode));
      const stanza=nodes.find(n=>n.tag==='message'&&n.attrs.id===id);
      assert.ok(stanza);
      assert.equal(stanza.content.find(n=>n.tag==='enc').attrs.mediatype,mediatype);
      assert.ok(f.encrypted.length);
      for(const item of f.encrypted)assert.ok(proto.Message.decode(unpadRandomMax16(item.data))[wrapper]);
    }
  }finally{await f.sock.end(undefined);}
});

// Adapted from upstream 7.2.1 messages-send.usync-sessions (MIT). The
// native USync parser and identity mapping run against synthetic replies.
for(const initial of ['unmapped','same','changed']){
  test('installed USync refreshes only a new or changed LID: '+initial,{timeout:10000},async()=>{
    const pn='5511888888888@s.whatsapp.net',lid='222222222222222@lid';
    const creds=initAuthCreds();creds.me={id:'5511999999999:4@s.whatsapp.net',lid:'123456789012345:4@lid',name:'Synthetic'};
    const data=new Map();
    const keys={
      get:async(type,ids)=>Object.fromEntries(ids.filter(id=>data.has(type+':'+id)).map(id=>[id,data.get(type+':'+id)])),
      set:async(values)=>{for(const [type,records] of Object.entries(values))for(const [id,value] of Object.entries(records)){if(value==null)data.delete(type+':'+id);else data.set(type+':'+id,value);}},
    };
    const f=setup(true,makeMessagesRecvSocket,{auth:{creds,keys},markOnlineOnConnect:false,defaultQueryTimeoutMs:500,
      makeSignalRepository:(auth,log,lookup)=>({...DEFAULT_CONNECTION_CONFIG.makeSignalRepository(auth,log,lookup),validateSession:async()=>({exists:true})}),
    });
    const {getBinaryNodeChild,getBinaryNodeChildren}=await import(lib('WABinary/index.js'));
    const nodes=[],answered=new Set(),fetches=[];let stopped=false;
    const pump=async()=>{
      while(nodes.length<f.ws.sent.length)nodes.push(await decodeBinaryNode(f.ws.sent[nodes.length]));
      for(const node of nodes){
        const id=node.attrs.id;
        if(node.tag!=='iq'||!id||answered.has(id))continue;
        answered.add(id);
        const usync=getBinaryNodeChild(node,'usync');
        let content=[{tag:'list',attrs:{}}];
        if(usync){
          const users=getBinaryNodeChildren(getBinaryNodeChild(usync,'list'),'user');
          content=[{tag:'usync',attrs:{},content:[{tag:'list',attrs:{},content:users.map(user=>({tag:'user',attrs:{jid:user.attrs.jid},content:[
            {tag:'devices',attrs:{},content:[{tag:'device-list',attrs:{},content:[{tag:'device',attrs:{id:'0'}}]}]},
            {tag:'lid',attrs:{val:lid}},
          ]}))}]}];
        }else if(node.attrs.xmlns==='encrypt'){
          const users=getBinaryNodeChildren(getBinaryNodeChild(node,'key'),'user');
          fetches.push(users.map(user=>({jid:user.attrs.jid,reason:user.attrs.reason})));
        }
        f.ws.emit('TAG:'+id,{tag:'iq',attrs:{id,type:'result',from:'s.whatsapp.net'},content});
      }
    };
    const responder=(async()=>{while(!stopped){await pump();await sleep(2);}})();
    try{
      if(initial!=='unmapped')await f.sock.signalRepository.lidMapping.storeLIDPNMappings([{lid:initial==='same'?lid:'333333333333333@lid',pn}]);
      for(let i=0;i<3;i++)await f.sock.getUSyncDevices([pn],false,false);
      await pump();
      assert.deepEqual(fetches,initial==='same'?[]:[[{jid:lid,reason:'identity'}]]);
      assert.equal(await f.sock.signalRepository.lidMapping.getLIDForPN(pn,{useUSync:false}),lid);
    }finally{stopped=true;await responder;await f.sock.end(undefined);}
  });
}


// Explicit presence is distinct from the connect preference and does not
// disconnect the transport. Use actual installed socket, no real account.
for (const markOnlineOnConnect of [false, true]) {
  test('explicit presence remains available with connect preference '+markOnlineOnConnect, async () => {
    const creds=initAuthCreds();
    creds.me={id:'100000000001:1@s.whatsapp.net',name:'Synthetic'};
    const f=setup(true,makeMessagesRecvSocket,{markOnlineOnConnect,auth:{creds,keys:{get:async()=>({}),set:async()=>{}}}});
    try {
      f.ws.sent.length=0;
      await f.sock.sendPresenceUpdate('available');
      await f.sock.sendPresenceUpdate('unavailable');
      const nodes=await Promise.all(f.ws.sent.map(decodeBinaryNode));
      assert.deepEqual(nodes.filter(node=>node.tag==='presence').map(node=>node.attrs.type),['available','unavailable']);
      assert.equal(f.ws.isOpen,true);
      assert.equal(f.ws.connects,1);
    } finally { await f.sock.end(undefined); }
  });
}

test('native offline preview reports the server count without marking backlog complete', async () => {
  const logged=[];
  const capture={...logger,level:'trace'};
  for (const level of ['trace','debug','info','warn','error']) capture[level]=(...args)=>logged.push(args);
  const f=setup(true,makeSocket,{logger:capture});
  try {
    await f.receive([preview(137)]);
    const previewLogs=logged.map(args=>JSON.stringify(args,(_key,value)=>typeof value==='bigint'?String(value):value))
      .filter(line=>/offline/i.test(line));
    assert.ok(previewLogs.some(line=>/\b137\b/.test(line)),'offline preview log must include the count: '+previewLogs.join(' '));
    assert.equal(f.updates.some(update=>update.receivedPendingNotifications===true),false);
    assert.equal(await f.batchRequests(),1);
    await f.receive(stanzas(0,100));
    assert.equal(await f.batchRequests(),2);
    assert.equal(f.updates.some(update=>update.receivedPendingNotifications===true),false);
    await f.receive([...stanzas(100,37),end(137)]);
    assert.equal(f.updates.filter(update=>update.receivedPendingNotifications===true).length,1);
  } finally { await f.sock.end(undefined); }
});

test('repeated direct sends reuse valid companion sessions, one encrypted payload per target', {timeout:10000}, async()=>{
  const f=await deviceFixture();
  const nodes=[],answered=new Set();let stopped=false;
  const pump=async()=>{
    while(nodes.length<f.ws.sent.length)nodes.push(await decodeBinaryNode(f.ws.sent[nodes.length]));
    for(const node of nodes){
      const id=node.attrs.id;
      if(node.tag!=='iq'||!id||answered.has(id))continue;
      answered.add(id);
      f.ws.emit('TAG:'+id,{tag:'iq',attrs:{id,type:'result',from:'s.whatsapp.net'},content:[{tag:'list',attrs:{}}]});
    }
  };
  const responder=(async()=>{while(!stopped){await pump();await sleep(2);}})();
  try{
    for(let i=0;i<3;i++){
      f.encrypted.length=0;
      await f.sock.relayMessage(f.to,{conversation:'fixture'},{messageId:'established-'+i});
      assert.deepEqual(f.encrypted.map(item=>item.jid).sort(),[f.primary,f.companion].sort());
    }
    await pump();
    assert.deepEqual(nodes.filter(node=>node.tag==='message').map(node=>node.attrs.id),['established-0','established-1','established-2']);
    assert.equal(nodes.filter(node=>node.tag==='iq'&&node.attrs.xmlns==='encrypt').length,0);
  }finally{stopped=true;await responder;await f.sock.end(undefined);}
});


test('installed group join request emits author display name independently of verified JIDs', async () => {
  const {default:processMessage} = await import(lib('Utils/process-message.js'));
  const {proto}=await import('protococktail');
  const {EventEmitter}=await import('node:events');
  const ev=new EventEmitter();
  const updates=[];
  ev.on('group.join-request', update=>updates.push(update));
  const group='12345@g.us', author='222@lid', authorPn='15550000002@s.whatsapp.net';
  const participant='111@lid', participantPn='15550000001@s.whatsapp.net';
  const creds={...initAuthCreds(),me:{id:'15550000009@s.whatsapp.net',lid:'999@lid',name:'Synthetic'}};
  const context={shouldProcessHistoryMsg:false,ev,creds,keyStore:{},signalRepository:{lidMapping:{}},logger,options:{},getMessage:async()=>undefined};
  const stub=proto.WebMessageInfo.StubType.GROUP_MEMBERSHIP_JOIN_APPROVAL_REQUEST_NON_ADMIN_ADD;
  assert.equal(typeof stub,'number');
  for (const [index,pushName] of ['Display only','',undefined].entries()) {
    await processMessage({
      key:{id:'join-request-'+index,remoteJid:group,participant:author,participantAlt:authorPn,participantUsername:'fixture-user',fromMe:false},
      messageTimestamp:1700000000+index,
      messageStubType:stub,
      messageStubParameters:[JSON.stringify({lid:participant,pn:participantPn}),'created','invite_link'],
      pushName,
    },context);
  }
  assert.equal(updates.length,3);
  assert.deepEqual(updates.map(x=>JSON.parse(JSON.stringify(x))),['Display only',undefined,undefined].map(authorPushName=>({
    id:group,author,authorPn,authorUsername:'fixture-user',...(authorPushName?{authorPushName}:{}),
    participant,participantPn,action:'created',method:'invite_link',
  })));
});
