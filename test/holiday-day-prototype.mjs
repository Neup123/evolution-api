// Civil-date prototype only; no sunset, production or dispatch proof.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
const source=await readFile(new URL('../src/campaigns/holiday-day.ts',import.meta.url),'utf8');
const {isFestivalCivilDay}=await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source)).toString('base64')}`);
assert.equal(isFestivalCivilDay(new Date('2027-10-02T12:00:00Z'),'UTC','diaspora'),true);
assert.equal(isFestivalCivilDay(new Date('2027-04-22T12:00:00Z'),'UTC','israel'),true);
assert.equal(isFestivalCivilDay(new Date('2027-06-11T12:00:00Z'),'UTC','israel'),true);
assert.equal(isFestivalCivilDay(new Date('2027-10-17T12:00:00Z'),'UTC','diaspora'),true);
assert.equal(isFestivalCivilDay(new Date('2027-10-17T12:00:00Z'),'UTC','israel'),false);
assert.equal(isFestivalCivilDay(new Date('2027-01-03T12:00:00Z'),'UTC','diaspora'),false);
assert.throws(()=>isFestivalCivilDay(new Date(),'Invalid/Zone','israel'));
assert.throws(()=>isFestivalCivilDay(new Date(),'UTC','unknown'));
console.log('Synthetic holiday civil-date prototype passed; no sunset or dispatch proof');
