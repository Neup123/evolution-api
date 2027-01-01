// Local synthetic source failure; no sockets or production credentials.
import assert from 'node:assert/strict';
import { initAuthCreds, openSqliteAuthStore, BufferJSON } from 'baileys';
const creds=initAuthCreds();creds.me={id:'15550000000:1@s.whatsapp.net',name:'synthetic'};
creds.account={details:Buffer.alloc(16,1),accountSignature:Buffer.alloc(64,2),accountSignatureKey:Buffer.alloc(32,3),deviceSignature:Buffer.alloc(64,4)};
const before=JSON.stringify(creds,BufferJSON.replacer);let emitted=0;
const keys={async *list(type){if(type==='pre-key'){emitted++;yield ['1',creds.signedPreKey.keyPair];}if(type==='session')throw new Error('synthetic enumeration failure');}};
const store=await openSqliteAuthStore({dbPath:':memory:'});
try {
 await assert.rejects(()=>store.importAccount('synthetic',{creds,keys}),/synthetic enumeration failure/);
 assert.equal(emitted,1);assert.deepEqual(await store.listAccounts(),[]);
 assert.equal(JSON.stringify(creds,BufferJSON.replacer),before);
 console.log('SYNTHETIC_PASS: enumeration failure left no target account and source unchanged');
} finally {await store.close();}
