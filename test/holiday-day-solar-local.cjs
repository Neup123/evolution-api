// Local synthetic smoke, no provider or settings. Not an acceptance test for dispatch.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ts=require('typescript'),sun=require('suncalc');
sun.addTime(-8.5,'campaignDawn','campaignNightfall');
const js=ts.transpileModule(fs.readFileSync('src/campaigns/holiday-day.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
const mod={exports:{}};vm.runInNewContext(js,{module:mod,exports:mod.exports,Intl,Date,Number,Math,Set});
const place={timezone:'America/Los_Angeles',latitude:34.0522,longitude:-118.2437,region:'diaspora'};
const solar=(date,lat,lon)=>{const t=sun.getTimes(date,lat,lon);return {sunset:t.sunset,nightfall:t.campaignNightfall}};
assert.equal(mod.exports.isFestivalBlocked(new Date('2027-04-21T18:00:00Z'),place,solar),false);
assert.equal(mod.exports.isFestivalBlocked(new Date('2027-04-22T03:00:00Z'),place,solar),true);
assert.equal(mod.exports.isFestivalBlocked(new Date('2027-04-22T18:00:00Z'),place,solar),true);
console.log('Synthetic local festival start smoke passed; no dispatch proof');
