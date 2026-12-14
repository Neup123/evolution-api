import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { proto } from 'protococktail';
import sharp from 'sharp';
import { oggFile, opusHead, vorbisIdentification, flacFile, mp3XingFrame, mp3Frame,
  adtsFrame, amrNbFile, amrWbFile, wavFile, wavFmt, riffChunk } from './helpers/baileys-721-audio.mts';
import { ftyp, mp4Box, mvhd, mdhd, soundTrak, mehd, trex, moof, trak, tkhd, ROTATE_90_MATRIX } from './helpers/baileys-721-mp4.mts';

// Fixture generators are from the upstream 7.2.1 tests (MIT); production
// functions below are loaded exclusively from the installed npm release.
const require = createRequire(import.meta.url);
assert.equal(require('baileys/package.json').version,'7.2.1');
const root=dirname(require.resolve('baileys/package.json'));
const lib=name=>pathToFileURL(join(root,'lib',name)).href;
const {getAudioDuration,getVideoMetadata}=await import(lib('Utils/messages-media.js'));
const {prepareWAMessageMedia,normalizeMessageContent,extractMessageContent,getContentType}=await import(lib('Utils/messages.js'));
const {isRealMessage}=await import(lib('Utils/process-message.js'));
const dir=await mkdtemp(join(tmpdir(),'evo-721-media-'));
after(()=>rm(dir,{recursive:true,force:true}));
let seq=0;
async function duration(bytes,expected){
  const file=join(dir,String(seq++));await writeFile(file,bytes);
  for(const actual of [await getAudioDuration(bytes),await getAudioDuration(file),
    await getAudioDuration(Readable.from([bytes.subarray(0,100),bytes.subarray(100)]))]){
    if(expected===undefined)assert.equal(actual,undefined);
    else assert.ok(Math.abs(actual-expected)<1e-6,'duration '+actual+' expected '+expected);
  }
}
const repeat=(count,make)=>Buffer.concat(Array.from({length:count},make));
test('installed Ogg Opus and Vorbis duration from bytes, file and stream',async()=>{
  await duration(oggFile(opusHead(312),312+48000*7.5),7.5);
  await duration(oggFile(vorbisIdentification(44100),44100*3),3);
  await duration(oggFile(vorbisIdentification(0),48000),undefined);
});
test('installed FLAC, MP3, AAC, AMR and WAV header durations',async()=>{
  await duration(flacFile(16000,32000),2);
  await duration(Buffer.concat([mp3XingFrame(300),mp3Frame(),mp3Frame()]),300*1152/44100);
  await duration(repeat(40,()=>adtsFrame()),40*1024/44100);
  await duration(amrNbFile(100),2);
  await duration(amrWbFile(100),2);
  await duration(wavFile(wavFmt({sampleRate:8000}),riffChunk('data',Buffer.alloc(16000*3))),3);
});
test('installed normal and fragmented MP4 audio durations',async()=>{
  const header=(...children)=>Buffer.concat([ftyp(),mp4Box('moov',...children)]);
  await duration(header(mvhd({timescale:1000,duration:9000}),soundTrak({media:mdhd({timescale:44100,duration:88200})})),2);
  await duration(header(mvhd({timescale:1000,duration:0}),soundTrak({media:mdhd({timescale:48000,duration:0})}),mp4Box('mvex',mehd(4200),trex(1,1024))),4.2);
  await duration(Buffer.concat([header(mvhd({timescale:1000,duration:0}),soundTrak({trackId:1,media:mdhd({timescale:48000,duration:0})}),mp4Box('mvex',trex(1,1024))),moof({durations:[1024,1024,960]}),mp4Box('mdat',Buffer.alloc(64)),moof({count:20})]),(1024+1024+960+1024*20)/48000);
});
test('malformed audio headers fail safely',async()=>{
  await duration(Buffer.alloc(1024),undefined);
  await duration(oggFile(Buffer.from('Speex   '),48000),undefined);
  const bytes=Buffer.concat([ftyp(),mp4Box('moov',mvhd({timescale:0,duration:1000}))]);
  await duration(bytes,undefined);
});
test('installed video parser reads dimensions, duration and rotation; truncated header rejects',async()=>{
  for(const [matrix,expected] of [[undefined,{seconds:11,width:1920,height:1080}],[ROTATE_90_MATRIX,{seconds:11,width:1080,height:1920}]]){
    const bytes=Buffer.concat([ftyp(),mp4Box('mdat',Buffer.alloc(4096)),mp4Box('moov',mvhd({timescale:1000,duration:10200}),trak(tkhd({width:1920,height:1080,matrix}),'vide'))]);
    const file=join(dir,'video-'+seq++);await writeFile(file,bytes);
    assert.deepEqual(await getVideoMetadata(file),expected);
    const truncated=join(dir,'video-'+seq++);await writeFile(truncated,bytes.subarray(0,bytes.length-40));
    assert.equal(await getVideoMetadata(truncated),undefined);
  }
});
const upload=async()=>({mediaUrl:'https://example.test/fixture',directPath:'/fixture'});
function tone(){
  const data=Buffer.alloc(32000);
  for(let i=0;i<16000;i++)data.writeInt16LE(Math.round(Math.sin(i/4)*i),i*2);
  return wavFile(wavFmt({sampleRate:8000}),riffChunk('data',data));
}
test('channel and direct media preserve thumbnails, dimensions, waveform and explicit duration',async()=>{
  const png=await sharp({create:{width:64,height:48,channels:3,background:'#3366cc'}}).png().toBuffer();
  for(const jid of ['5550001111@s.whatsapp.net','120363000000000000@newsletter']){
    const image=(await prepareWAMessageMedia({image:png,height:20},{upload,jid})).imageMessage;
    assert.equal(image.width,64);assert.equal(image.height,20);assert.ok(image.jpegThumbnail.length>0);
    const audio=(await prepareWAMessageMedia({audio:tone(),ptt:true,seconds:7,mimetype:'audio/wav'},{upload,jid})).audioMessage;
    assert.equal(audio.seconds,7);assert.equal(audio.waveform.length,64);
    const inferred=(await prepareWAMessageMedia({audio:tone(),ptt:true,mimetype:'audio/wav'},{upload,jid})).audioMessage;
    assert.equal(inferred.seconds,2);assert.equal(inferred.waveform.length,64);
  }
});
test('sound sticker wire round trip preserves embedded audio and is recognized as media',()=>{
  const message=proto.Message.decode(proto.Message.encode({messageContextInfo:{messageSecret:new Uint8Array(32)},audioStickerMessage:{message:{stickerMessage:{mimetype:'image/webp',directPath:'/v/sticker',mediaKey:new Uint8Array(32),audioMessage:{mimetype:'audio/ogg; codecs=opus',directPath:'/v/audio',mediaKey:new Uint8Array(32),seconds:5}}}}}).finish());
  const normalized=normalizeMessageContent(message);
  assert.equal(getContentType(normalized),'stickerMessage');
  assert.equal(normalized.stickerMessage.audioMessage.seconds,5);
  assert.equal(extractMessageContent(message).stickerMessage.directPath,'/v/sticker');
  assert.equal(isRealMessage({key:{remoteJid:'123@g.us',id:'fixture'},message}),true);
  assert.equal(message.audioStickerMessage.message.stickerMessage.audioMessage.directPath,'/v/audio');
  assert.equal(message.messageContextInfo.messageSecret.length,32);
});

test('installed animated WebP detection covers bytes, stream, file, channel and explicit override',async()=>{
  const {isAnimatedWebp}=await import(lib('Utils/messages-media.js'));
  const vp8x=flags=>{
    const bytes=Buffer.alloc(30);bytes.write('RIFF',0,'latin1');bytes.writeUInt32LE(22,4);bytes.write('WEBP',8,'latin1');bytes.write('VP8X',12,'latin1');bytes.writeUInt32LE(10,16);bytes[20]=flags;return bytes;
  };
  const animated=vp8x(0x02),staticBytes=vp8x(0x10);
  assert.equal(isAnimatedWebp(animated),true);assert.equal(isAnimatedWebp(staticBytes),false);assert.equal(isAnimatedWebp(animated.subarray(0,20)),false);
  const file=join(dir,'animated.webp');await writeFile(file,animated);
  for(const [input,jid] of [[animated,undefined],[{stream:Readable.from([animated])},undefined],[{url:file},undefined],[animated,'120363000000000000@newsletter']]){
    let uploads=0;
    const result=await prepareWAMessageMedia({sticker:input},{jid,upload:async()=>{uploads++;return upload();}});
    assert.equal(result.stickerMessage.isAnimated,true);assert.equal(uploads,1);
  }
  assert.equal(Boolean((await prepareWAMessageMedia({sticker:staticBytes},{upload})).stickerMessage.isAnimated),false);
  assert.equal((await prepareWAMessageMedia({sticker:staticBytes,isAnimated:true},{upload})).stickerMessage.isAnimated,true);
  assert.equal((await prepareWAMessageMedia({sticker:animated,isAnimated:false},{upload})).stickerMessage.isAnimated,false);
});
