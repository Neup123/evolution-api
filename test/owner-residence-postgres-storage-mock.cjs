// Offline test of the actual storage method bodies with a fake database; no sockets.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ts=require('typescript');
const source=fs.readFileSync('src/campaigns/postgres-storage.ts','utf8');
const first=source.indexOf('  async getOwnerResidence() {'),last=source.indexOf('  async getOptOutSentences() {',first);
assert.ok(first>=0&&last>first,'owner residence methods not found');
const parserSource=fs.readFileSync('src/campaigns/owner-residence-settings.ts','utf8');
const parserJs=ts.transpileModule(parserSource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
const parserModule={exports:{}};vm.runInNewContext(parserJs,{module:parserModule,exports:parserModule.exports,Intl,Date,Number,Math});
const body=source.slice(first,last),js=ts.transpileModule(`class Storage { ${body} }; globalThis.Storage = Storage;`,{compilerOptions:{module:ts.ModuleKind.None,target:ts.ScriptTarget.ES2020}}).outputText;
const context=vm.createContext({parseOwnerResidence:parserModule.exports.parseOwnerResidence,JSON,Error});vm.runInContext(js,context);
const storage=new context.Storage();let rows=[],write;storage.rows=async()=>rows;storage.db={$executeRawUnsafe:async(sql,value)=>{write={sql,value}}};
(async()=>{assert.equal(await storage.getOwnerResidence(),undefined);rows=[{timezone:'Invalid/Zone',latitude:1,longitude:1,holidayRegion:'diaspora'}];assert.equal(await storage.getOwnerResidence(),undefined);
const value={timezone:'Europe/Athens',latitude:37.98,longitude:23.72,holidayRegion:'diaspora'};await storage.saveOwnerResidence(value);assert.match(write.sql,/\$1::jsonb/);assert.deepEqual(JSON.parse(write.value),value);
write=undefined;await assert.rejects(()=>storage.saveOwnerResidence({...value,latitude:90}));assert.equal(write,undefined);
console.log('Synthetic owner residence storage mock passed; no database connection');})().catch(error=>{console.error(error);process.exitCode=1});
