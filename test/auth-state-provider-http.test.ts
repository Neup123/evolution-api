import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { addTransactionCapability, makeCacheableSignalKeyStore } from 'baileys';
import pino from 'pino';
import { ProviderFiles } from '../src/api/provider/sessions';
import { AuthStateProvider } from '../src/utils/use-multi-file-auth-state-provider-files';

test('native secret retention and strict logout through actual HTTP auth adapter', async () => {
  const namespaces = new Map<string, Map<string, string>>();
  let failDelete = false;
  const server = createServer(async (req, res) => {
    const parts = new URL(req.url!, 'http://127.0.0.1').pathname.split('/').filter(Boolean);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const reply = (status: number, value: unknown) => {
      res.writeHead(status, {'content-type':'application/json'});
      res.end(JSON.stringify(value));
    };
    if (req.headers.apikey !== 'synthetic-fixture-only' || parts[0] !== 'session' || parts[1] !== 'fixture') return reply(403,{});
    if (req.method === 'POST' && parts.length === 2) {
      const {instance} = JSON.parse(Buffer.concat(chunks).toString());
      if (!namespaces.has(instance)) namespaces.set(instance,new Map());
      return reply(200,{});
    }
    const records=namespaces.get(parts[2]);
    if (!records) return reply(404,{});
    if (req.method === 'DELETE' && parts.length === 3) {
      if (failDelete) return reply(503,{error:'synthetic sensitive response'});
      namespaces.delete(parts[2]);
      return reply(200,{});
    }
    const id=parts[3];
    if (req.method === 'POST') {
      records.set(id,JSON.parse(Buffer.concat(chunks).toString()).data);
      return reply(200,{});
    }
    if (req.method === 'GET') return records.has(id)?reply(200,records.get(id)):reply(404,{});
    if (req.method === 'DELETE') {
      records.delete(id);
      return reply(200,{});
    }
    return reply(405,{});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=(server.address() as any).port;
  const configuration={get:(name:string)=>name==='PROVIDER'
    ? {HOST:'127.0.0.1',PORT:port,PREFIX:'fixture',ENABLED:true}
    : {API_KEY:{KEY:'synthetic-fixture-only'}}};
  const provider=new AuthStateProvider(new ProviderFiles(configuration as any));
  const require=createRequire(import.meta.url);
  const root=dirname(require.resolve('baileys/package.json'));
  const {MessageSecretStore}=await import(pathToFileURL(join(root,'lib/Utils/message-secret-store.js')).href);
  const logger=pino({level:'silent'});
  const me='999@s.whatsapp.net';
  const createStore=(auth:any)=>new MessageSecretStore(addTransactionCapability(makeCacheableSignalKeyStore(auth.state.keys,logger),logger,{maxCommitRetries:2,delayBetweenTriesMs:1}),()=>me,logger);
  const now=Math.floor(Date.now()/1000);
  const key={id:'remote-parent',remoteJid:'123@lid',fromMe:false};
  const expired={...key,id:'expired'};
  const secret=Buffer.alloc(32,7), otherSecret=Buffer.alloc(32,8);
  const message=(messageSecret:Buffer)=>({messageContextInfo:{messageSecret}});
  const stores:any[]=[];
  try {
    const a=await provider.authStateProvider('fixture-a'), b=await provider.authStateProvider('fixture-b');
    a.state.creds.registered=true;await a.saveCreds();
    const store=createStore(a), other=createStore(b);stores.push(store,other);
    store.remember(key,message(secret),now-10);
    store.remember(expired,message(secret),now-100,1);
    other.remember(key,message(otherSecret),now-10);
    await Promise.all([store.flush(),other.flush()]);
    store.close();
    const restored=await provider.authStateProvider('fixture-a');
    assert.equal(restored.state.creds.registered,true);
    const restarted=createStore(restored);stores.push(restarted);
    assert.deepEqual(Buffer.from((await restarted.get(key)).messageSecret),secret);
    assert.deepEqual(Buffer.from((await other.get(key)).messageSecret),otherSecret);
    assert.equal(await restarted.get(expired),undefined);
    await restarted.flush();
    await restarted.forget([key]);
    assert.equal(await restarted.get(key),undefined);
    restarted.remember(key,message(secret),now);
    await restarted.flush();
    restarted.close();
    failDelete=true;
    await assert.rejects(restored.removeCreds(),/^Error: Remote auth credential removal failed$/);
    assert.ok(namespaces.has('fixture-a'));
    failDelete=false;
    await restored.removeCreds();
    await restored.removeCreds(); // missing remote instance is idempotent
    assert.equal(namespaces.has('fixture-a'),false);
    assert.ok(namespaces.has('fixture-b'));
    assert.deepEqual(Buffer.from((await other.get(key)).messageSecret),otherSecret);
    console.log('REMOTE_AUTH_HTTP_OK restart expiry revoke delete failure retry tenant isolation');
  } finally {
    for(const store of stores)store.close();
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});
