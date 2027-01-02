import assert from 'node:assert/strict';
import { requireShadowTarget } from './support/shadow-target-guard.mjs';
const allowed='postgresql://shadow_test@127.0.0.1:1009/shadow_test';
assert.equal(requireShadowTarget(allowed,'1'),allowed);
for (const [url,flag] of [[allowed,'0'],['postgresql://shadow_test@127.0.0.1:5432/shadow_test','1'],['postgresql://shadow_test@localhost:1009/shadow_test','1'],['postgresql://shadow_test@127.0.0.1:1009/production','1'],['postgresql://shadow_test:secret@127.0.0.1:1009/shadow_test','1']]) assert.throws(()=>requireShadowTarget(url,flag));
console.log('Synthetic target guard smoke passed; no database connection');
