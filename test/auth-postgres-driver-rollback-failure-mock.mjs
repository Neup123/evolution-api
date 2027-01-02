// Control-flow test only: no PostgreSQL server or live auth data.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const require=createRequire(import.meta.url);
const {openPostgresDatabase}=await import(pathToFileURL(join(dirname(require.resolve('baileys')),'Utils/auth-store/database.js')).href);
const commands=[];let releaseArgument='not-released';
const client={query:async text=>{commands.push(text);if(text==='ROLLBACK')throw new Error('synthetic rollback disconnect');return {rows:[],rowCount:0}},release:error=>{releaseArgument=error}};
const db=openPostgresDatabase({connect:async()=>client},{warn:()=>{}});
try {
 await assert.rejects(()=>db.transaction(async()=>{throw new Error('synthetic work failure')}),/synthetic work failure/);
 assert.deepEqual(commands,['BEGIN ISOLATION LEVEL READ COMMITTED','ROLLBACK']);
 assert.ok(releaseArgument instanceof Error);assert.match(releaseArgument.message,/synthetic rollback disconnect/);
 console.log('Synthetic rollback failure releases broken connection; no database connection');
} finally {await db.close()}
