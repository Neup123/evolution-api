// Prototype control-flow test: synthetic calendar, not real Shabbat/holiday proof.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
const source=await readFile(new URL('../src/campaigns/owner-residence-gate.ts',import.meta.url),'utf8');
const {ownerResidenceGate}=await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source)).toString('base64')}`);
const owner={timezone:'Europe/Athens',latitude:37.98,longitude:23.72},recipient={timezone:'America/New_York',latitude:40.71,longitude:-74};
const now=new Date('2027-01-01T22:16:00Z');
assert.equal(ownerResidenceGate('automated',now,owner,recipient,(_at,p)=>p===owner),false);
assert.equal(ownerResidenceGate('automated',now,owner,recipient,(_at,p)=>p===recipient),false);
assert.equal(ownerResidenceGate('automated',now,owner,recipient,()=>false),true);
assert.equal(ownerResidenceGate('automated',now,{...owner,timezone:'Invalid/Zone'},recipient,()=>false),false);
assert.equal(ownerResidenceGate('automated',now,undefined,recipient,()=>false),false);
assert.equal(ownerResidenceGate('automated',now,owner,recipient,()=>{throw Error('synthetic')}),false);
assert.equal(ownerResidenceGate('manual-reply',now,undefined,undefined,()=>true),true);
console.log('Prototype owner gate control flow passed; synthetic calendar only');
