// Control-flow test only: no PostgreSQL server or live auth data.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const require=createRequire(import.meta.url);
const entry=require.resolve('baileys');
const {openPostgresDatabase}=await import(pathToFileURL(join(dirname(entry),'Utils/auth-store/database.js')).href);
const queries=[];let released=0;
const client={query:async text=>{queries.push(text);return {rows:[],rowCount:0}},release:()=>{released++}};
const db=openPostgresDatabase({connect:async()=>client},{warn:()=>{}});
try {
 await assert.rejects(()=>db.transaction(async()=>{throw new Error('synthetic work failure')}),/synthetic work failure/);
 assert.deepEqual(queries,['BEGIN ISOLATION LEVEL READ COMMITTED','ROLLBACK']);assert.equal(released,1);
 queries.length=0;await db.transaction(async()=>{});
 assert.deepEqual(queries,['BEGIN ISOLATION LEVEL READ COMMITTED','COMMIT']);assert.equal(released,2);
 console.log('Synthetic postgres driver transaction control flow passed; no database connection');
} finally {await db.close()}
