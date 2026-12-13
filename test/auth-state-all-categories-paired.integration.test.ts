import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as baileys from 'baileys';
import type { CacheService } from '../src/api/services/cache.service';
import useMultiFileAuthStatePrisma from '../src/utils/use-multi-file-auth-state-prisma';
import { useMultiFileAuthStateRedisDb } from '../src/utils/use-multi-file-auth-state-redis-db';
import { CacheService as RealCacheService } from '../src/api/services/cache.service';
import { RedisCache } from '../src/cache/rediscache';
import { configService } from '../src/config/env.config';
import { redisClient } from '../src/cache/rediscache.client';
import { prismaRepository } from './helpers/paired-auth-prisma-repository';

// Run with @api/server.module aliased to the isolated real Prisma client,
// not the full application bootstrap. The file-backed keys use shared cwd.
async function run() {
  const phase = process.argv[2];
  const mode = process.argv[3];
  assert(['baseline','candidate','rollback'].includes(phase));
  assert(['prisma','redis'].includes(mode));
  assert.equal(process.env.DATABASE_CONNECTION_URI, 'postgresql://postgres@127.0.0.1:5432/evolution_test?schema=public');
  assert.equal(process.env.CACHE_REDIS_URI, 'redis://127.0.0.1:56379');
  assert.equal(process.env.CACHE_REDIS_PREFIX_KEY, 'synthetic-baileys-auth-categories');
  assert.equal(process.env.CACHE_REDIS_ENABLED, mode === 'redis' ? 'true' : 'false');
  assert.equal(process.cwd(), '/fixture');
  const instance = 'paired-auth-categories-' + mode;
  const proto = (baileys as any).proto ?? (baileys as any).WAProto;
  const normalize = (value: any) => JSON.parse(JSON.stringify(value, baileys.BufferJSON.replacer));
  const categories = (version: number): Record<string, any> => ({
    'pre-key': { private: Buffer.alloc(32, version), public: Buffer.alloc(32, version + 1) },
    session: Buffer.alloc(25, version),
    'sender-key': Buffer.alloc(29, version),
    'sender-key-memory': { '123@lid': true },
    'app-state-sync-key': { keyData: Buffer.alloc(32, version) },
    'app-state-sync-version': { version, hash: Buffer.alloc(128, version), indexValueMap: {} },
    'lid-mapping': '123@s.whatsapp.net',
    'device-list': ['1','2'],
    tctoken: { token: Buffer.alloc(32, version), timestamp: '1700000000' },
    'identity-key': Buffer.alloc(32, version),
  });
  const baselineRevision = 'ddc6e9c65d429bf53adffff6866916cabc06925d';
  const repo = process.env.PAIRED_CHECKOUT!;
  assert(['/baseline','/candidate'].includes(repo));
  const source = execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
  assert.equal(source === baselineRevision, phase !== 'candidate');
  const engine = mode === 'redis' ? new RedisCache(configService, 'paired-categories') : null;
  const cache = engine ? new RealCacheService(engine) : ({} as CacheService);
  const client = mode === 'redis' ? redisClient.getConnection() : null;
  const load = () => mode === 'redis'
    ? useMultiFileAuthStateRedisDb(instance, cache)
    : useMultiFileAuthStatePrisma(instance, cache);
  async function verify(state: any, version: number) {
    for (const [type,value] of Object.entries(categories(version))) {
      const expected = type === 'app-state-sync-key' ? proto.Message.AppStateSyncKeyData.create(value) : value;
      const read = await state.keys.get(type, ['fixture-key']);
      assert.ok(isDeepStrictEqual(normalize(read['fixture-key']), normalize(expected)), 'category mismatch: ' + type);
    }
    assert.equal(state.creds.registered, true);
    assert.equal(state.creds.nextPreKeyId, 900 + version);
  }
  try {
    if (client) {
      await client.ping();
      if (phase === 'baseline') assert.equal(await client.exists(engine!.buildKey(instance)), 0);
    } else if (phase === 'baseline') {
      await prismaRepository.instance.create({data:{id:instance,name:instance}});
    }
    const auth = await load();
    const version = phase === 'baseline' ? 1 : 2;
    if (phase !== 'baseline') await verify(auth.state, phase === 'candidate' ? 1 : 2);
    if (phase !== 'rollback') {
      auth.state.creds.registered = true;
      auth.state.creds.nextPreKeyId = 900 + version;
      const data = Object.fromEntries(Object.entries(categories(version)).map(([type,value])=>[type,{'fixture-key':value}]));
      await auth.state.keys.set(data as any);
      await auth.saveCreds();
      await verify((await load()).state, version);
    }
    if (mode === 'prisma' && phase === 'candidate') {
      const previous = await prismaRepository.session.findUniqueOrThrow({where:{sessionId:instance}});
      await prismaRepository.session.update({where:{sessionId:instance},data:{creds:'invalid-synthetic-credentials'}});
      await assert.rejects(load, /corrupt|credential/i);
      await prismaRepository.session.update({where:{sessionId:instance},data:{creds:previous.creds}});
      await verify((await load()).state, version);
    }
    if (phase === 'rollback') {
      if (client) await client.del(engine!.buildKey(instance));
      else await prismaRepository.instance.delete({where:{id:instance}});
    }
    console.log('PAIRED_ALL_CATEGORIES_OK ' + JSON.stringify({source,phase,mode,categoryCount:Object.keys(categories(1)).length,lockSha256:createHash('sha256').update(readFileSync(repo+'/package-lock.json')).digest('hex')}));
  } finally {
    if (client) await client.quit();
    await prismaRepository.$disconnect();
  }
}
run().catch(error => { console.error('PAIRED_ALL_CATEGORIES_FAILED', error?.name, String(error?.message ?? '').split('\n')[0]); process.exitCode = 1; });
