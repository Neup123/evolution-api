// Offline synthetic parser test only: no settings persistence or dispatch.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
const source=await readFile(new URL('../src/campaigns/owner-residence-settings.ts',import.meta.url),'utf8');
const {parseOwnerResidence}=await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source)).toString('base64')}`);
const residence={timezone:'Europe/Athens',latitude:37.98,longitude:23.72,holidayRegion:'diaspora'};
assert.deepEqual(parseOwnerResidence(residence),residence);
for(const v of [undefined,null,{}, {...residence,timezone:'Invalid/Zone'}, {...residence,latitude:60}, {...residence,holidayRegion:'unknown'}, {...residence,unexpected:true}])assert.equal(parseOwnerResidence(v),undefined);
console.log('Synthetic owner residence parser passed; settings and dispatch not wired');
