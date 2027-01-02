import assert from 'node:assert/strict';
import { cleanupCrashArtifacts } from './support/shadow-crash-cleanup.mjs';
const queries=[];const pool={query:async sql=>queries.push(sql)};
await cleanupCrashArtifacts(pool,{fn:false,trigger:false});assert.deepEqual(queries,[]);
await cleanupCrashArtifacts(pool,{fn:true,trigger:false});assert.deepEqual(queries,['DROP FUNCTION IF EXISTS shadow_delay_save()']);
queries.length=0;await cleanupCrashArtifacts(pool,{fn:true,trigger:true});assert.deepEqual(queries,['DROP TRIGGER IF EXISTS shadow_delay ON baileys_sql_accounts','DROP FUNCTION IF EXISTS shadow_delay_save()']);
const failed=[];const failingPool={query:async sql=>{failed.push(sql);throw Error('synthetic failure')}};
await assert.rejects(()=>cleanupCrashArtifacts(failingPool,{fn:true,trigger:true}),/cleanup failed/);assert.equal(failed.length,2);
console.log('Synthetic crash fixture cleanup smoke passed; no database connection');
