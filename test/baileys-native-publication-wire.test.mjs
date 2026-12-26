import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';

// Adapted from stable v7.2.0's newsletter-media, hd-association and
// group-status-send fixtures. The actual installed send/receive stack
// constructs stanzas; the socket, Signal transport and CDN are synthetic.
const require=createRequire(import.meta.url);
const root=dirname(require.resolve('baileys/package.json'));
const lib=name=>pathToFileURL(join(root,'lib',name)).href;
assert.equal(require('baileys/package.json').version,'7.3.0');
const {proto}=await import('protococktail');
const {getBinaryNodeChild,getBinaryNodeChildBuffer,getBinaryNodeChildren}=await import(lib('WABinary/index.js'));
const {unpadRandomMax16}=await import(lib('Utils/generics.js'));
const {makeKeyedMutex}=await import(lib('Utils/make-mutex.js'));
const me='11111:1@s.whatsapp.net',group='33333@g.us',channel='1234567890@newsletter';
let active;
mock.module(lib('Socket/newsletter.js'),{namedExports:{makeNewsletterSocket:()=>active.base}});
const {DEFAULT_CONNECTION_CONFIG}=await import(lib('Defaults/index.js'));
const {makeMessagesRecvSocket}=await import(lib('Socket/messages-recv.js'));
const logger={level:'silent',trace(){},debug(){},info(){},warn(){},error(){},fatal(){},child(){return this;}};
function setup(t,autoAck=true,timeout=400){
  const nodes=[],uploads=[],cleanup=[],connectionCleanup=[],ev=new EventEmitter(),ws=new EventEmitter();
  const raw=Buffer.from('synthetic media');
  const mediaConn={auth:'fixture',ttl:60,hosts:[{hostname:'upload.example.test',maxContentLengthBytes:1024}],fetchDate:new Date()};
  const fetchAgent={
    dispatch(){ throw Error('fixture uses the dispatcher request interface'); },
    async request({origin,path,body}){
      assert.equal(new URL(origin).hostname,'upload.example.test');
      const chunks=[];
      for await(const chunk of body)chunks.push(Buffer.from(chunk));
      uploads.push({url:origin+path,body:Buffer.concat(chunks)});
      return {statusCode:200,headers:{},body:Readable.from([Buffer.from(JSON.stringify({direct_path:'/fixture-media',handle:'fixture-handle'}))])};
    },
  };
  const ack=(node,attrs={})=>ws.emit('CB:ack,class:message',{tag:'ack',attrs:{from:node.attrs.to,id:node.attrs.id,class:'message',...attrs}});
  active={base:{
    authState:{creds:{me:{id:me}},keys:{get:async(type,ids)=>type==='tctoken'?Object.fromEntries(ids.map(id=>[id,{senderTimestamp:Math.floor(Date.now()/1000)}])):{},set:async()=>{},transaction:async fn=>fn()}},
    groupMetadata:async()=>({addressingMode:'pn',participants:[]}),
    signalRepository:{lidMapping:{getLIDForPN:async()=>null},validateSession:async()=>({exists:true}),encryptMessage:async({data})=>({type:'msg',ciphertext:data}),encryptGroupMessage:async({data})=>({ciphertext:data})},
    serverProps:{},ev,ws,messageMutex:makeKeyedMutex(),refreshMediaConn:async()=>mediaConn,
    registerSocketEndHandler:fn=>cleanup.push(fn),registerConnectionEndHandler:fn=>connectionCleanup.push(fn),
    sendNode:async node=>{nodes.push(node);if(autoAck)ack(node,node.attrs.to===channel?{server_id:'42'}:{});},
    messageSecretStore:{remember(){},get:async()=>undefined,forget:async()=>{}},
  }};
  const sock=makeMessagesRecvSocket({...DEFAULT_CONNECTION_CONFIG,emitOwnEvents:false,defaultQueryTimeoutMs:timeout,logger,fetchAgent});
  t.after(async()=>{for(const fn of cleanup)await fn();});
  return {sock,nodes,uploads,ack,raw,ev};
}
const groupPayload=node=>proto.Message.decode(unpadRandomMax16(getBinaryNodeChildBuffer(node,'enc')));
const plaintext=node=>proto.Message.decode(getBinaryNodeChildBuffer(node,'plaintext'));
async function waitNode(f,count=1){
  for(const deadline=Date.now()+1000;Date.now()<deadline;){
    if(f.nodes.length>=count)return f.nodes[count-1];
    await sleep(5);
  }
  throw Error('fixture send not observed');
}

test('guarded channel waits for actual publication ACK and preserves server ID, subscriber metadata and mutation identity',async t=>{
  const f=setup(t,false,800);
  let settled=false;
  const pending=f.sock.sendMessage(channel,{text:'fixture'},{messageId:'post',newsletterSubscriberOnly:true,awaitServerAck:true}).then(x=>{settled=true;return x;});
  const node=await waitNode(f);
  assert.equal(node.attrs.to,channel);
  assert.equal(getBinaryNodeChild(node,'meta').attrs.is_wamo_sub,'true');
  assert.equal(plaintext(node).extendedTextMessage.text,'fixture');
  assert.equal(settled,false);
  f.ack(node,{from:'9876543210@newsletter',server_id:'999'});
  await sleep(10);
  assert.equal(settled,false);
  f.ack(node,{server_id:'42'});
  const post=await pending;
  assert.equal(post.key.server_id,'42');
  assert.equal(post.status,proto.WebMessageInfo.Status.SERVER_ACK);
  const edit=f.sock.sendMessage(channel,{text:'updated',edit:post.key},{awaitServerAck:true});
  const editNode=await waitNode(f,2);
  assert.equal(editNode.attrs.id,'post');
  assert.equal(editNode.attrs.edit,'3');
  assert.equal(plaintext(editNode).extendedTextMessage.text,'updated');
  f.ack(editNode,{edit:'3'});
  await edit;
  const revoke=f.sock.sendMessage(channel,{delete:post.key},{awaitServerAck:true});
  const revokeNode=await waitNode(f,3);
  assert.equal(revokeNode.attrs.id,'post');
  assert.equal(revokeNode.attrs.edit,'8');
  assert.ok(!getBinaryNodeChildBuffer(revokeNode,'plaintext')?.length);
  f.ack(revokeNode,{edit:'8'});
  await revoke;
  assert.equal(f.nodes.length,3);
});

test('native channel media and poll wire variants carry raw upload handle and metadata',async t=>{
  const f=setup(t,true);
  for(const [type,content,key] of [
    ['image',{image:f.raw},'imageMessage'],
    ['video',{video:f.raw},'videoMessage'],
    ['ptt',{audio:f.raw,ptt:true},'audioMessage'],
    ['document',{document:f.raw,mimetype:'application/pdf'},'documentMessage'],
    ['sticker',{sticker:f.raw},'stickerMessage'],
  ]){
    const post=await f.sock.sendMessage(channel,content,{messageId:'post-'+type,awaitServerAck:true});
    const node=f.nodes.at(-1),upload=f.uploads.at(-1);
    assert.equal(node.attrs.media_id,'fixture-handle');
    assert.equal(getBinaryNodeChild(node,'plaintext').attrs.mediatype,type);
    assert.equal(plaintext(node)[key].directPath,'/fixture-media');
    assert.deepEqual(upload.body,f.raw);
    assert.equal(post.key.server_id,'42');
  }
  await f.sock.sendMessage(channel,{poll:{name:'Question',values:['A','B']}},{awaitServerAck:true,newsletterSubscriberOnly:true});
  const poll=f.nodes.at(-1);
  assert.equal(getBinaryNodeChild(poll,'meta').attrs.polltype,'creation');
  assert.equal(getBinaryNodeChild(poll,'meta').attrs.is_wamo_sub,'true');
  assert.ok(plaintext(poll).pollCreationMessage);
  assert.equal(f.uploads.length,5);
});

test('native channel publish ACK timeout and rejected ACK do not return a confirmed result',async t=>{
  const f=setup(t,false,100);
  const timeout=f.sock.sendMessage(channel,{text:'fixture'},{messageId:'timeout',awaitServerAck:true});
  const rejected=assert.rejects(timeout);
  await waitNode(f);
  await rejected;
  const fail=f.sock.sendMessage(channel,{text:'fixture'},{messageId:'reject',awaitServerAck:true});
  const failAssertion=assert.rejects(fail);
  f.ack(await waitNode(f,2),{error:'403'});
  await failAssertion;
  assert.equal(f.nodes.length,2);
});

test('installed group status wire separates post, reaction and revoke',async t=>{
  const f=setup(t,true);
  await f.sock.userDevicesCache.set('11111@s.whatsapp.net',[]);
  const post=await f.sock.sendMessage(group,{text:'fixture status'},{groupStatus:true,messageId:'group-post'});
  assert.equal(post.isGroupStatus,true);
  assert.equal(getBinaryNodeChild(f.nodes[0],'meta').attrs.is_group_status,'true');
  assert.equal(groupPayload(f.nodes[0]).groupStatusMessageV2.message.extendedTextMessage.text,'fixture status');
  const key={remoteJid:group,fromMe:false,id:'target',participant:'66666@s.whatsapp.net'};
  await f.sock.sendMessage(group,{react:{key,text:'A'}},{groupStatus:true});
  assert.equal(getBinaryNodeChild(f.nodes[1],'meta').attrs.is_group_status,'true');
  assert.equal(groupPayload(f.nodes[1]).reactionMessage.key.id,'target');
  assert.ok(!groupPayload(f.nodes[1]).groupStatusMessageV2);
  await f.sock.sendMessage(group,{delete:key},{groupStatus:true});
  assert.equal(f.nodes[2].attrs.edit,'8');
  assert.equal(groupPayload(f.nodes[2]).protocolMessage.key.id,'target');
  assert.equal(getBinaryNodeChild(f.nodes[2],'meta').attrs.is_group_status,'true');
});

test('installed linked album, HD and image poll use original parent identity on wire',async t=>{
  const f=setup(t,true);
  await f.sock.userDevicesCache.set('11111@s.whatsapp.net',[]);
  const album=await f.sock.sendMessage(group,{album:{expectedImageCount:2,expectedVideoCount:0}},{messageId:'album'});
  assert.equal(groupPayload(f.nodes[0]).albumMessage.expectedImageCount,2);
  await f.sock.sendMessage(group,{image:f.raw,association:{type:'MEDIA_ALBUM',parent:album.key}});
  assert.equal(groupPayload(f.nodes[1]).messageContextInfo.messageAssociation.parentMessageKey.id,'album');
  assert.equal(groupPayload(f.nodes[1]).messageContextInfo.messageAssociation.associationType,proto.MessageAssociation.AssociationType.MEDIA_ALBUM);
  const parent=await f.sock.sendMessage(group,{image:f.raw},{messageId:'standard'});
  await f.sock.sendMessage(group,{image:f.raw,association:{type:'HD_IMAGE_DUAL_UPLOAD',parent:parent.key}});
  const hd=groupPayload(f.nodes[3]);
  assert.equal(hd.messageContextInfo.messageAssociation.parentMessageKey.id,'standard');
  assert.equal(hd.messageContextInfo.messageAssociation.associationType,proto.MessageAssociation.AssociationType.HD_IMAGE_DUAL_UPLOAD);
  assert.equal(hd.associatedChildMessage.message.imageMessage.directPath,'/fixture-media');
  const digest=createHash('sha256').update(f.raw).digest();
  const poll=await f.sock.sendMessage(group,{poll:{name:'Question',values:['A','B'],contentType:'IMAGE',optionImageHashes:[digest,digest]}},{messageId:'poll'});
  const wirePoll=groupPayload(f.nodes[4]).pollCreationMessageV3;
  const expected=createHash('sha256').update(createHash('sha256').update('A').digest('hex')+digest.toString('base64')).digest('hex');
  assert.equal(wirePoll.options[0].optionHash,expected);
  await f.sock.sendMessage(group,{image:f.raw,caption:'A',association:{type:'MEDIA_POLL',parent:poll.key}});
  const child=groupPayload(f.nodes[5]);
  assert.equal(child.messageContextInfo.messageAssociation.parentMessageKey.id,'poll');
  assert.equal(child.pollCreationOptionImageMessage.message.imageMessage.directPath,'/fixture-media');
  assert.equal(f.nodes.length,6);
});

test('installed HD video associates only its original video parent',async t=>{
  const f=setup(t,true);
  await f.sock.userDevicesCache.set('11111@s.whatsapp.net',[]);
  const parent=await f.sock.sendMessage(group,{video:f.raw},{messageId:'standard-video'});
  await f.sock.sendMessage(group,{video:f.raw,association:{type:'HD_VIDEO_DUAL_UPLOAD',parent:parent.key}});
  const child=groupPayload(f.nodes[1]);
  assert.equal(child.messageContextInfo.messageAssociation.parentMessageKey.id,'standard-video');
  assert.equal(child.messageContextInfo.messageAssociation.associationType,proto.MessageAssociation.AssociationType.HD_VIDEO_DUAL_UPLOAD);
  assert.equal(child.videoMessage.directPath,'/fixture-media');
  assert.equal(f.nodes.length,2);
});

test('installed personal status publishes bounded mention metadata and independent group/user notices',async t=>{
  const f=setup(t,true);
  const viewer='55555@s.whatsapp.net',otherGroup='44444@g.us';
  for(const user of ['11111','55555'])await f.sock.userDevicesCache.set(user+'@s.whatsapp.net',[]);
  const status=await f.sock.sendMessage('status@broadcast',{text:'fixture'},{statusJidList:[viewer],statusMentions:[otherGroup,viewer]});
  const node=f.nodes.find(n=>n.attrs.to==='status@broadcast');
  const mentions=getBinaryNodeChild(getBinaryNodeChild(node,'meta'),'mentioned_users');
  assert.deepEqual(getBinaryNodeChildren(mentions,'to').map(n=>n.attrs.jid),[otherGroup,viewer]);
  const notice=f.nodes.find(n=>n.attrs.to===otherGroup);
  assert.equal(getBinaryNodeChild(notice,'meta').attrs.is_group_status_mention,'true');
  const protocol=groupPayload(notice).groupStatusMentionMessage.message.protocolMessage;
  assert.equal(protocol.type,proto.Message.ProtocolMessage.Type.STATUS_MENTION_MESSAGE);
  assert.equal(protocol.key.id,status.key.id);
  assert.equal(protocol.key.remoteJid,'status@broadcast');
  assert.ok(f.nodes.some(n=>n.attrs.to===viewer&&getBinaryNodeChild(n,'meta')?.attrs.is_status_mention==='true'));
  const count=f.nodes.length;
  await assert.rejects(f.sock.sendMessage('status@broadcast',{text:'invalid'},{statusJidList:[viewer],statusMentions:Array.from({length:6},(_,i)=>String(i+1)+'@g.us')}));
  assert.equal(f.nodes.length,count);
});
