import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PendingLinkedParentAcks } from '../src/utils/pending-linked-parent-ack';
import {validateLinkedMedia,canonicalMediaParent,normalizeLinkedMedia,legacyLinkedMediaContent,legacyImagePollContent} from '../src/utils/linked-media.ts';
test('reject invalid albums and image hashes',()=>{assert.throws(()=>validateLinkedMedia('1@lid',{album:{expectedImageCount:20}}));assert.throws(()=>validateLinkedMedia('1@lid',{poll:{contentType:'IMAGE',values:['A','B'],optionImageHashes:[new Uint8Array(32)]}}));});
test('parent must be own same-chat acknowledged row',()=>{const key={id:'a',remoteJid:'1@lid',fromMe:true};const a=validateLinkedMedia('1@lid',{image:Buffer.from('x'),association:{type:'HD_IMAGE_DUAL_UPLOAD',parent:key}})!;const row={instanceId:'i',key,message:{imageMessage:{}},serverAcceptedAt:new Date()};assert.deepEqual(canonicalMediaParent(row,'i','1@lid',a),{type:a.type,parent:key});assert.throws(()=>canonicalMediaParent({...row,serverAcceptedAt:null},'i','1@lid',a));assert.throws(()=>canonicalMediaParent(row,'j','1@lid',a));assert.throws(()=>validateLinkedMedia('2@lid',{image:{},association:{type:a.type,parent:key}}));});

test('HD video requires matching video parent and rejects ambiguous or special media',()=>{const key={id:'video',remoteJid:'1@lid',fromMe:true};const association={type:'HD_VIDEO_DUAL_UPLOAD',parent:key};const a=validateLinkedMedia('1@lid',{video:Buffer.from('x'),association})!;const row={instanceId:'i',key,message:{videoMessage:{}},serverAcceptedAt:new Date()};assert.deepEqual(canonicalMediaParent(row,'i','1@lid',a),{type:a.type,parent:key});assert.throws(()=>canonicalMediaParent({...row,message:{imageMessage:{}}},'i','1@lid',a),/type mismatch/);assert.throws(()=>validateLinkedMedia('1@lid',{image:Buffer.from('x'),association}));assert.throws(()=>validateLinkedMedia('1@lid',{video:Buffer.from('x'),gifPlayback:true,association}));assert.throws(()=>validateLinkedMedia('1@lid',{video:Buffer.from('x'),image:Buffer.from('x'),association}));});
test('image poll child requires exact archived option caption and bytes',()=>{const key={id:'poll',remoteJid:'1@lid',fromMe:true};const association={type:'MEDIA_POLL',parent:key};const image=Buffer.from('fixture');const digest=createHash('sha256').update(image).digest('base64');const optionHash=createHash('sha256').update(createHash('sha256').update('A').digest('hex')+digest).digest('hex');const a=validateLinkedMedia('1@lid',{image,caption:'A',association})!;const row={instanceId:'i',key,message:{pollCreationMessageV3:{options:[{optionName:'A',optionHash}]}},serverAcceptedAt:new Date()};assert.deepEqual(canonicalMediaParent(row,'i','1@lid',a,{image,caption:'A'}),{type:a.type,parent:key});assert.throws(()=>canonicalMediaParent(row,'i','1@lid',a,{image,caption:'B'}),/option hash/);assert.throws(()=>canonicalMediaParent(row,'i','1@lid',a,{image:Buffer.from('other'),caption:'A'}),/option hash/);assert.throws(()=>canonicalMediaParent(row,'i','1@lid',a,{image:{url:'https://example.test/a'},caption:'A'}),/binary image/);});

test('legacy album key enters the same canonical guard, never a parallel send path',()=>{
  const key={id:'album',remoteJid:'1@lid',fromMe:true};
  const media={image:Buffer.from('fixture'),albumParentKey:key};
  const normalized=normalizeLinkedMedia(media) as any;
  assert.equal(normalized.albumParentKey,undefined);
  assert.deepEqual(normalized.association,{type:'MEDIA_ALBUM',parent:key});
  assert.deepEqual(validateLinkedMedia('1@lid',media),{type:'MEDIA_ALBUM',id:'album'});
  assert.throws(()=>validateLinkedMedia('2@lid',media));
  assert.throws(()=>normalizeLinkedMedia({...media,association:normalized.association}));
});
test('revoked parent and ambiguous image poll options cannot be used',()=>{
  const key={id:'p',remoteJid:'1@lid',fromMe:true,deleted:true};
  assert.throws(()=>canonicalMediaParent({instanceId:'a',key,message:{imageMessage:{}},serverAcceptedAt:new Date()},'a','1@lid',{id:'p',type:'HD_IMAGE_DUAL_UPLOAD'}));
  assert.throws(()=>validateLinkedMedia('1@lid',{poll:{contentType:'IMAGE',values:['A','A'],optionImageHashes:[Buffer.alloc(32),Buffer.alloc(32)]}}));
});

test('legacy album and image poll DTOs reject mixed content and invalid byte hashes',()=>{
  const key={id:'p',remoteJid:'1@lid',fromMe:true};
  const media=legacyLinkedMediaContent({mediatype:'image',media:Buffer.from('x').toString('base64'),albumParentKey:key});
  assert.deepEqual(validateLinkedMedia('1@lid',media),{type:'MEDIA_ALBUM',id:'p'});
  assert.throws(()=>legacyLinkedMediaContent({album:{expectedImageCount:2},media:'YQ=='}));
  assert.throws(()=>validateLinkedMedia('1@lid',{album:{expectedImageCount:2},text:'ambiguous'}));
  assert.throws(()=>legacyImagePollContent({contentType:'IMAGE',values:['A','B'],selectableCount:1,optionImageHashes:['bad','bad']}));
});

test('early parent ACK evidence is exact, socket scoped, bounded and consumed once',()=>{
  const pending=new PendingLinkedParentAcks(), socket={};
  const key={id:'p',remoteJid:'1@lid',fromMe:true};
  const entry=pending.begin(socket,key.remoteJid,key.id);
  assert.equal(pending.defer(socket,{...key,remoteJid:'2@lid'},{status:2}),false);
  assert.equal(pending.defer(socket,{...key,fromMe:false},{status:2}),false);
  assert.equal(pending.defer({},key,{status:2}),false);
  assert.equal(pending.defer(socket,key,{status:2,message:{conversation:'wrong'}}),false);
  assert.equal(pending.defer(socket,key,{status:1}),false);
  assert.equal(pending.defer(socket,key,{status:2}),true);
  assert.equal(pending.defer(socket,key,{status:2}),true);
  assert.equal(pending.defer(socket,key,{status:0}),true);
  assert.deepEqual(pending.finish(entry),[{key,update:{status:2}},{key,update:{status:0}}]);
  assert.deepEqual(pending.finish(entry),[]);
  assert.equal(pending.defer(socket,key,{status:2}),false);
  for(let i=0;i<16;i++)pending.begin(socket,'1@lid',String(i));
  assert.throws(()=>pending.begin(socket,'1@lid','overflow'),/capacity/);
});
test('failed parent is never usable even if an earlier ACK was recorded',()=>{
  const key={id:'p',remoteJid:'1@lid',fromMe:true};
  const row={instanceId:'i',key,message:{imageMessage:{}},serverAcceptedAt:new Date(),archiveState:'FAILED'};
  assert.throws(()=>canonicalMediaParent(row,'i','1@lid',{id:'p',type:'HD_IMAGE_DUAL_UPLOAD'}),/confirmed/i);
});
