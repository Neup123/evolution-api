// Control-flow test only: no PostgreSQL server or live auth data.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const require=createRequire(import.meta.url);
const {openPostgresDatabase}=await import(pathToFileURL(join(dirname(require.resolve('baileys')),'Utils/auth-store/database.js')).href);
const commands=[];let released=0;
const client={query:async text=>{commands.push(text);return {rows:[],rowCount:0}},release:()=>{released++}};
const db=openPostgresDatabase({connect:async()=>client},{warn:()=>{}});
try {
 await db.snapshot(async sql=>{await sql.all('SELECT synthetic')});
 assert.deepEqual(commands,['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY','SELECT synthetic','COMMIT']);assert.equal(released,1);
 commands.length=0;await assert.rejects(()=>db.snapshot(async()=>{throw new Error('synthetic snapshot failure')}),/synthetic snapshot failure/);
 assert.deepEqual(commands,['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY','ROLLBACK']);assert.equal(released,2);
 console.log('Synthetic postgres snapshot control flow passed; no database connection');
} finally {await db.close()}
