import assert from 'node:assert/strict';
import { initAuthCreds, openSqliteAuthStore } from 'baileys';
import { syntheticImportEnumerator, syntheticKeyTypes } from './support/synthetic-import-enumerator.mjs';
const creds=initAuthCreds();creds.me={id:'15550000000:1@s.whatsapp.net',name:'synthetic'};
creds.account={details:Buffer.alloc(16,1),accountSignature:Buffer.alloc(64,2),accountSignatureKey:Buffer.alloc(32,3),deviceSignature:Buffer.alloc(64,4)};
const snapshot=Object.fromEntries(syntheticKeyTypes.map(type=>[type,[]]));snapshot['pre-key']=[['1',creds.signedPreKey.keyPair]];
const list=syntheticImportEnumerator(snapshot);snapshot['pre-key'].length=0;
const store=await openSqliteAuthStore({dbPath:':memory:'});
try {
 await store.importAccount('synthetic',{creds,keys:list});
 const imported=await store.account('synthetic',{readOnly:true});
 const keys=await imported.state.keys.get('pre-key',['1']);
 assert.deepEqual(Buffer.from(keys['1'].private),Buffer.from(creds.signedPreKey.keyPair.private));
 await imported.close();
 assert.throws(()=>syntheticImportEnumerator({}));
 const invalid=Object.fromEntries(syntheticKeyTypes.map(type=>[type,[]]));invalid['session']=[['x',{}],['x',{}]];
 assert.throws(()=>syntheticImportEnumerator(invalid));
 console.log('SYNTHETIC_PASS: explicit snapshot pre-key enumerated and imported');
} finally {await store.close();}
