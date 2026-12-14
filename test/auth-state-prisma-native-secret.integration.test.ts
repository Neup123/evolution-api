import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rm } from 'node:fs/promises';
import { proto, makeCacheableSignalKeyStore, addTransactionCapability } from 'baileys';
import pino from 'pino';
import { CacheService } from '../src/api/services/cache.service';
import { RedisCache } from '../src/cache/rediscache';
import { configService } from '../src/config/env.config';
import { redisClient } from '../src/cache/rediscache.client';
import useMultiFileAuthStatePrisma from '../src/utils/use-multi-file-auth-state-prisma';
import { prismaRepository } from './helpers/paired-auth-prisma-repository';
import { INSTANCE_DIR } from '../src/config/path.config';

async function main() {
  assert.equal(process.env.DATABASE_CONNECTION_URI,'postgresql://postgres@127.0.0.1:5432/evolution_test?schema=public');
  const hybrid = process.argv.includes('--hybrid');
  assert.equal(process.env.CACHE_REDIS_ENABLED, String(hybrid));
  if (hybrid) {
    assert.equal(process.env.CACHE_REDIS_URI, 'redis://127.0.0.1:56379');
    assert.equal(process.env.CACHE_REDIS_PREFIX_KEY, 'synthetic-hybrid-auth');
  }
  assert.equal(process.cwd(),'/fixture');
  const a='secret-a-'+randomUUID(), b='secret-b-'+randomUUID();
  const require=createRequire(import.meta.url);
  const root=dirname(require.resolve('baileys/package.json'));
  const load=(name:string)=>import(pathToFileURL(join(root,'lib/Utils',name+'.js')).href);
  const {MessageSecretStore}=await load('message-secret-store');
  const {decryptMessageAddon}=await load('message-addon');
  const {nodeMessageSecretCrypto}=await load('message-secret-crypto');
  const logger=pino({level:'silent'});
  const engine=hybrid ? new RedisCache(configService,'fixture') : null;
  const cache=engine ? new CacheService(engine) : {} as CacheService;
  const redis=hybrid ? redisClient.getConnection() : null;
  const wrap=(keys:any)=>addTransactionCapability(makeCacheableSignalKeyStore(keys,logger),logger,{maxCommitRetries:2,delayBetweenTriesMs:1});
  const me='15550000009@s.whatsapp.net', myLid='999@lid', voter='222@lid';
  const chat='12345@g.us';
  const now=Math.floor(Date.now()/1000);
  const secret=Buffer.alloc(32,23), wrong=Buffer.alloc(32,24);
  const parent={id:'own-poll',remoteJid:chat,fromMe:true};
  const incoming={...parent,fromMe:false,participant:voter};
  const expiring={...parent,id:'expiry'};
  const msg=(s:Buffer)=>({messageContextInfo:{messageSecret:s}});
  let storeA:any, storeB:any, restarted:any;
  try {
    await prismaRepository.instance.createMany({data:[{id:a,name:a},{id:b,name:b}]});
    const authA=await useMultiFileAuthStatePrisma(a,cache);
    const authB=await useMultiFileAuthStatePrisma(b,cache);
    storeA=new MessageSecretStore(wrap(authA.state.keys),()=>me,logger);
    storeB=new MessageSecretStore(wrap(authB.state.keys),()=>me,logger);
    storeA.remember(parent,msg(secret),now-10);
    storeA.remember(incoming,msg(wrong),now-10);
    storeA.remember(expiring,msg(secret),now-100,1);
    // Concurrent flushes cannot lose the newly queued record.
    const first=storeA.flush();
    const newer={...parent,id:'newer'};
    storeA.remember(newer,msg(secret),now);
    await Promise.all([first,storeA.flush(),storeA.flush()]);
    storeB.remember(parent,msg(wrong),now-10);
    await storeB.flush();
    storeA.close();
    const authReloaded=await useMultiFileAuthStatePrisma(a,cache);
    restarted=new MessageSecretStore(wrap(authReloaded.state.keys),()=>me,logger);
    assert.ok(await restarted.get(newer));
    assert.deepEqual(Buffer.from((await restarted.get(parent)).messageSecret),secret);
    assert.deepEqual(Buffer.from((await restarted.get(incoming)).messageSecret),wrong);
    assert.equal(await restarted.get(expiring),undefined);
    await restarted.flush();
    const selected=createHash('sha256').update('synthetic option').digest();
    const iv=Buffer.alloc(12,5);
    const vote={encIv:iv,encPayload:nodeMessageSecretCrypto.encryptAddon(proto.Message.PollVoteMessage.encode({selectedOptions:[selected]}).finish(),secret,iv,parent.id,{originalSender:myLid,addonSender:voter},'Poll Vote')};
    const input={key:{id:'vote',remoteJid:chat,fromMe:false,participant:voter},message:{pollUpdateMessage:{pollCreationMessageKey:parent,vote}}};
    const deps={me:{id:me,lid:myLid},getParent:async()=>undefined,getStoredParent:(key:any)=>restarted.get(key)};
    const result=await decryptMessageAddon(input,deps);
    assert.equal(result.ok,true);
    assert.equal(result.kind,'pollVote');
    assert.deepEqual(Buffer.from(result.message.selectedOptions[0]),selected);
    const foreign=await decryptMessageAddon(input,{...deps,getStoredParent:(key:any)=>storeB.get(key)});
    assert.equal(foreign.ok,false);
    assert.equal(foreign.reason,'decrypt-failed');
    await restarted.forget([parent]);
    assert.equal(await restarted.get(parent),undefined);
    assert.ok(await restarted.get(incoming));
    await restarted.forgetChat(chat);
    assert.equal(await restarted.get(incoming),undefined);
    assert.equal(await restarted.get(newer),undefined);
    const ids=[];
    for await(const id of (authReloaded.state.keys as any).listIds('message-secret'))ids.push(id);
    assert.deepEqual(ids,[]);
    // Logout removes native secrets stored by this Prisma/file-backed adapter.
    const logout={...parent,id:'logout'};
    restarted.remember(logout,msg(secret),now);
    await restarted.flush();
    restarted.close();
    if (hybrid) {
      // An unavailable key backend must not report successful logout or
      // delete the credential row before the operation can be retried.
      const remove = cache.deleteStrict.bind(cache);
      cache.deleteStrict = async () => { throw Error('synthetic unavailable backend'); };
      await assert.rejects(authReloaded.removeCreds(), /Auth credential removal failed/);
      assert.ok(await prismaRepository.session.findUnique({where:{sessionId:a}}));
      cache.deleteStrict = remove;
    }
    await authReloaded.removeCreds();
    if (redis) assert.equal(await redis.exists(engine!.buildKey(a)),0);
    assert.equal(await prismaRepository.session.findUnique({where:{sessionId:a}}),null);
    const afterLogout=await useMultiFileAuthStatePrisma(a,cache);
    const remaining=[];
    for await(const id of (afterLogout.state.keys as any).listIds('message-secret'))remaining.push(id);
    assert.deepEqual(remaining,[]);
    assert.ok(await storeB.get(parent));
    console.log('PRISMA_NATIVE_SECRET_OK '+(hybrid?'hybrid':'file')+' own-poll concurrent flush restart expiry revoke clear logout direction tenant isolation');
  } finally {
    storeA?.close();storeB?.close();restarted?.close();
    await prismaRepository.instance.deleteMany({where:{id:{in:[a,b]}}});
    await Promise.all([a,b].map(id=>rm(join(INSTANCE_DIR,id),{recursive:true,force:true})));
    if (redis) { await redis.del([engine!.buildKey(a),engine!.buildKey(b)]); await redis.quit(); }
    await prismaRepository.$disconnect();
  }
}
main().catch(error=>{console.error('PRISMA_NATIVE_SECRET_FAILED',error?.name,String(error?.message??'').split('\n')[0]);process.exitCode=1;});
