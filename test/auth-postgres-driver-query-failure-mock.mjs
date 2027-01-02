// Driver control-flow test only. No database or live authentication data.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const require=createRequire(import.meta.url);
const {openPostgresDatabase}=await import(pathToFileURL(join(dirname(require.resolve('baileys')),'Utils/auth-store/database.js')).href);
for (const recoverable of [true,false]) {
 const commands=[];let releaseArgument='not-released';
 const client={query:async text=>{commands.push(text);if(text==='SYNTHETIC FAILURE'){const e=new Error('synthetic failure');if(recoverable)e.severity='ERROR';throw e;}return {rows:[],rowCount:0}},release:error=>{releaseArgument=error}};
 const db=openPostgresDatabase({connect:async()=>client},{warn:()=>{}});
 try {
  await assert.rejects(()=>db.transaction(async sql=>{await sql.run('SYNTHETIC FAILURE')})); 
  assert.deepEqual(commands,recoverable?['BEGIN ISOLATION LEVEL READ COMMITTED','SYNTHETIC FAILURE','ROLLBACK']:['BEGIN ISOLATION LEVEL READ COMMITTED','SYNTHETIC FAILURE']);
  if(recoverable)assert.equal(releaseArgument,undefined);else assert.ok(releaseArgument instanceof Error);
 } finally {await db.close()}
}
console.log('Synthetic postgres driver query failure control flow passed; no database connection');
