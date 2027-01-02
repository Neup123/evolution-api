import assert from 'node:assert/strict';
import { cleanupCrashArtifacts } from './support/shadow-crash-cleanup.mjs';
const queries=[];const pool={query:async sql=>queries.push(sql)};
await cleanupCrashArtifacts(pool,{fn:false,trigger:false});assert.deepEqual(queries,[]);
await cleanupCrashArtifacts(pool,{fn:true,trigger:false});assert.deepEqual(queries,['DROP FUNCTION IF EXISTS shadow_delay_save()']);
queries.length=0;await cleanupCrashArtifacts(pool,{fn:true,trigger:true});assert.deepEqual(queries,['DROP TRIGGER IF EXISTS shadow_delay ON baileys_sql_accounts','DROP FUNCTION IF EXISTS shadow_delay_save()']);
console.log('Synthetic crash fixture cleanup smoke passed; no database connection');
