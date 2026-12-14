import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCipheriv, createHmac, createHash } from 'node:crypto';
import { downloadMediaMessage, getMediaKeys, getContentType } from 'baileys';
import { boundedMediaRead, coalesceArchivedReupload, hydrateMediaBytes } from '../src/utils/archive-media-recovery';
import { selectArchivedMessage, hydrateArchivedMessageSecret } from '../src/api/services/message-key.service';
import { isArchivedMessageDeleted } from '../src/api/services/message-archive.service';
import { fixtureClass } from './helpers/production-method-fixture';
import { MessageSubtype, TypeMediaMessage } from '../src/api/types/wa.types';

const mediaKey = Buffer.alloc(32, 7);
const body = Buffer.from('synthetic media integrity fixture');
const key = { id: 'media-id', remoteJid: '123@lid', fromMe: false };
const row = { instanceId: 'fixture', waMessageId: key.id, remoteJid: key.remoteJid, key,
  message: { imageMessage: { url: 'https://mmg.whatsapp.net/expired', mediaKey: mediaKey.toString('base64'), mimetype: 'image/png' } } };
async function encryptedFixture(type: 'image' | 'sticker' = 'image') {
  const { iv, cipherKey, macKey } = await getMediaKeys(mediaKey, type);
  const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
  const bytes = Buffer.concat([cipher.update(body), cipher.final()]);
  return Buffer.concat([bytes, createHmac('sha256', macKey).update(iv).update(bytes).digest().subarray(0, 10)]);
}
function fixture(rows: any[] = [row]) {
  const Fixture = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts', 'BaileysStartupService', ['getMessage','getBase64FromMediaMessage'], {
    boundedMediaRead, coalesceArchivedReupload, hydrateMediaBytes, selectArchivedMessage, hydrateArchivedMessageSecret, isArchivedMessageDeleted, downloadMediaMessage, getContentType,
    TypeMediaMessage, MessageSubtype,
    mimeTypes: { extension: () => 'png' }, P: () => ({ info() {} }), BadRequestException: Error,
  });
  const calls: any[] = [];
  let refuse = false;
  const service = Object.assign(new Fixture(), {
    instanceId: 'fixture', endSession: false, configService: { get: () => ({ PROVIDER: 'postgresql' }) },
    prismaRepository: { message: { findMany: async ({where}: any) => { assert.equal(where.instanceId, 'fixture'); return rows; } } },
    client: { updateMediaMessage: async (message: any) => {
      calls.push(message.key);
      if (refuse) throw Error('peer refused fixture reupload');
      return { ...message, message: { imageMessage: { ...message.message.imageMessage, url: 'https://mmg.whatsapp.net/fresh' } } };
    } },
    logger: { warn() {}, verbose() {} },
  });
  return { service, calls, refuse: () => { refuse = true; } };
}
test('installed media downloader recovers archived 404 and 410 with one canonical reupload and checks integrity', async (t) => {
  const encrypted = await encryptedFixture();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let expiredStatus = 404;
  let corrupt = false;
  const urls: string[] = [];
  globalThis.fetch = async (input: any, init: any) => {
    const url = String(input); urls.push(url);
    assert.ok(init.signal instanceof AbortSignal);
    assert.ok(url.startsWith('https://mmg.whatsapp.net/'));
    return url.endsWith('/expired') ? new Response(null, {status: expiredStatus}) :
      new Response(corrupt ? Uint8Array.from(encrypted, (v, i) => i === encrypted.length-1 ? v ^ 1 : v) : Uint8Array.from(encrypted));
  };
  for (const status of [404, 410]) {
    expiredStatus = status; urls.length = 0;
    const f = fixture();
    const result = await f.service.getBase64FromMediaMessage({message:{key}});
    assert.deepEqual(f.calls, [key]);
    assert.deepEqual(urls, ['https://mmg.whatsapp.net/expired', 'https://mmg.whatsapp.net/fresh']);
    assert.equal(createHash('sha256').update(Buffer.from(result.base64,'base64')).digest('hex'), createHash('sha256').update(body).digest('hex'));
    assert.equal(row.message.imageMessage.mediaKey, mediaKey.toString('base64'));
  }
  corrupt = true;
  await assert.rejects(fixture().service.getBase64FromMediaMessage({message:{key}}), /Media download/);
});
test('refused, cross-instance, wrong-chat and unarchived media never request an unauthorized reupload', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let requests = 0;
  globalThis.fetch = async () => { requests++; return new Response(null, { status: 404 }); };
  const f = fixture(); f.refuse();
  await assert.rejects(f.service.getBase64FromMediaMessage({message:{key}}), /Media download/);
  assert.deepEqual(f.calls, [key]); assert.equal(requests, 1);
  for (const [candidate, requested] of [[fixture([{...row, instanceId:'other'}]), key], [fixture(), {...key, remoteJid:'other@lid'}]] as const) {
    await assert.rejects(candidate.service.getBase64FromMediaMessage({message:{key:requested}}), /Media download/);
    assert.deepEqual(candidate.calls, []);
  }
  assert.equal(requests, 1);
  const raw = fixture([]);
  await assert.rejects(raw.service.getBase64FromMediaMessage({message:{key, message:row.message}}), /Media download/);
  assert.deepEqual(raw.calls, []); assert.equal(requests, 2);
});

test('concurrent archived requests share one peer reupload, without sharing across sockets or owners', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const encrypted = await encryptedFixture();
  globalThis.fetch = async (input: any) => String(input).endsWith('/expired')
    ? new Response(null, {status:404}) : new Response(Uint8Array.from(encrypted));
  const f = fixture();
  const original = f.service.client.updateMediaMessage;
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>(r => { entered = r; });
  const pending = new Promise<void>(r => { release = r; });
  f.service.client.updateMediaMessage = async (message: any) => {
    entered();
    await pending;
    return original(message);
  };
  const request = () => f.service.getBase64FromMediaMessage({message:{key}});
  const first = request();
  await started;
  const second = request();
  // Let both actual native downloaders reach their 404 reupload callback.
  await new Promise(r => setTimeout(r, 20));
  const other = fixture();
  const independent = await other.service.getBase64FromMediaMessage({message:{key}});
  assert.equal(independent.base64, body.toString('base64'));
  release();
  const results = await Promise.all([first,second]);
  assert.deepEqual(results.map(x=>x.base64), [body.toString('base64'),body.toString('base64')]);
  assert.equal(f.calls.length,1);
  assert.equal(other.calls.length,1);
  await request();
  assert.equal(f.calls.length,2, 'completed operations must not cache media');
});
test('reupload lease distinguishes canonical sender and chat, and releases on rejection', async () => {
  const owner = {}, socket = {}, otherSocket = {};
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const op = async () => { calls++; await gate; return calls; };
  const first = coalesceArchivedReupload(owner,socket,key,op);
  assert.equal(coalesceArchivedReupload(owner,socket,key,op), first);
  const separate = [
    coalesceArchivedReupload(owner,otherSocket,key,op),
    coalesceArchivedReupload(owner,socket,{...key,fromMe:true},op),
    coalesceArchivedReupload(owner,socket,{...key,participant:'321@lid'},op),
    coalesceArchivedReupload(owner,socket,{...key,remoteJid:'other@lid'},op),
  ];
  await Promise.resolve();
  assert.equal(calls,5);
  release();
  await Promise.all([first,...separate]);
  await assert.rejects(coalesceArchivedReupload(owner,socket,key,async()=>{throw Error('refused');}),/refused/);
  assert.equal(await coalesceArchivedReupload(owner,socket,key,async()=>42),42);
});

test('sound sticker archive keeps original wrapper and embedded audio while downloading sticker bytes',async(t)=>{
  const encrypted=await encryptedFixture('sticker');
  const originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  let requests=0;
  globalThis.fetch=async(input:any)=>{
    assert.equal(String(input),'https://mmg.whatsapp.net/sticker-fixture');
    requests++;
    return new Response(Uint8Array.from(encrypted));
  };
  const soundSticker={
    ...row,
    message:{audioStickerMessage:{message:{stickerMessage:{
      url:'https://mmg.whatsapp.net/sticker-fixture',mediaKey:mediaKey.toString('base64'),mimetype:'image/webp',
      audioMessage:{url:'https://mmg.whatsapp.net/audio-fixture',mimetype:'audio/ogg',mediaKey:mediaKey.toString('base64'),seconds:5},
    }}}},
  };
  const before=structuredClone(soundSticker.message);
  const f=fixture([soundSticker]);
  const result=await f.service.getBase64FromMediaMessage({message:{key}});
  assert.equal(result.mediaType,'stickerMessage');
  assert.equal(result.base64,body.toString('base64'));
  assert.equal(requests,1);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(soundSticker.message,before);
  await assert.rejects(fixture([{...soundSticker,instanceId:'other'}]).service.getBase64FromMediaMessage({message:{key}}),/Media download/);
  assert.equal(requests,1);
});

test('a deleted archived message cannot trigger a media reupload', async () => {
  const f = fixture([{...row,status:'DELETED',key:{...key,deleted:true}}]);
  await assert.rejects(() => f.service.getBase64FromMediaMessage({message:{key}}), /deleted/i);
  assert.deepEqual(f.calls, []);
});
