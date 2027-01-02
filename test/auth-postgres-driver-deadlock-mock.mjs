// Driver retry control-flow only; no PostgreSQL server or live auth data.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const require=createRequire(import.meta.url);
const {openPostgresDatabase}=await import(pathToFileURL(join(dirname(require.resolve('baileys')),'Utils/auth-store/database.js')).href);
const queries=[];let released=0;
const client={query:async text=>{queries.push(text);if(text==='SYNTHETIC DEADLOCK'){const e=new Error('synthetic');e.severity='ERROR';e.code='40P01';throw e;}return {rows:[],rowCount:0}},release:()=>{released++}};
const db=openPostgresDatabase({connect:async()=>client},{warn:()=>{}});
try {
 await assert.rejects(()=>db.transaction(async sql=>sql.run('SYNTHETIC DEADLOCK')));
 assert.equal(released,5);assert.equal(queries.filter(x=>x==='SYNTHETIC DEADLOCK').length,5);assert.equal(queries.filter(x=>x==='ROLLBACK').length,5);assert.equal(queries.includes('COMMIT'),false);
 console.log('Synthetic deadlock retry bound passed; no database connection');
} finally {await db.close()}
