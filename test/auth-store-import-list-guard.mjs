// Offline synthetic interface check: never reads actual sessions or opens a socket.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initAuthCreds, openSqliteAuthStore, BufferJSON } from 'baileys';
for (const path of ['src/utils/use-multi-file-auth-state-prisma.ts','src/utils/use-multi-file-auth-state-redis-db.ts']) {
 const source = await readFile(path,'utf8');
 const section = source.split('      keys: {')[1]?.split('\n    saveCreds:')[0];
 assert.ok(section, `${path}: keys section missing`);
 assert.match(section,/listIds:/);
 assert.doesNotMatch(section,/\blist\s*:/);
}
const creds=initAuthCreds();creds.me={id:'15550000000:1@s.whatsapp.net',name:'synthetic'};
creds.account={details:Buffer.alloc(16,1),accountSignature:Buffer.alloc(64,2),accountSignatureKey:Buffer.alloc(32,3),deviceSignature:Buffer.alloc(64,4)};
const before=JSON.stringify(creds,BufferJSON.replacer);
const keys={listIds:async()=>[],get:async()=>({}),set:async()=>{}};
const store=await openSqliteAuthStore({dbPath:':memory:'});
try {
 await assert.rejects(()=>store.importAccount('synthetic',{creds,keys}),/no `list\(\)`/);
 assert.equal(JSON.stringify(creds,BufferJSON.replacer),before);
 assert.deepEqual(await store.listAccounts(),[]);
 console.log('SYNTHETIC_PASS: missing list refuses import without modifying source');
} finally { await store.close(); }
