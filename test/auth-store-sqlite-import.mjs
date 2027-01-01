// Local synthetic fixture only; no WhatsApp socket or production credentials.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initAuthCreds, openSqliteAuthStore, BufferJSON } from 'baileys';
const dir = await mkdtemp(join(tmpdir(), 'evo-auth-synthetic-'));
let store;
try {
 const creds = initAuthCreds();
 creds.me = { id:'15550000000:1@s.whatsapp.net', name:'synthetic-only' };
 creds.account = { details:Buffer.alloc(16,1), accountSignature:Buffer.alloc(64,2), accountSignatureKey:Buffer.alloc(32,3), deviceSignature:Buffer.alloc(64,4) };
 creds.syntheticUnknownField = { sentinel:'shadow-import' };
 const before = JSON.stringify(creds, BufferJSON.replacer);
 const keys = { async *list() {}, async get() { return {}; }, async set() {} };
 store = await openSqliteAuthStore({ dbPath:join(dir,'synthetic.sqlite') });
 await store.importAccount('synthetic-import', { creds, keys });
 assert.equal(JSON.stringify(creds, BufferJSON.replacer), before);
 const imported = await store.account('synthetic-import', { readOnly:true });
 assert.deepEqual(imported.state.creds.syntheticUnknownField, { sentinel:'shadow-import' });
 assert.equal(imported.state.creds.me.id, creds.me.id);
 await imported.close();
 await assert.rejects(() => store.importAccount('synthetic-import', { creds, keys }));
 assert.equal(JSON.stringify(creds, BufferJSON.replacer), before);
 console.log('SQLITE_SYNTHETIC_PASS: import and source preserved');
} finally { if(store) await store.close(); await rm(dir,{recursive:true,force:true}); }
