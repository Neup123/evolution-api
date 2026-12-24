import assert from 'node:assert/strict';
import { test } from 'node:test';

// #168 comments 8020229168, 8021808184, 8021840223, 8021891834.
// Use existing mistakes generator, findMessages/ArchiveService and contact
// fields. These observation adapters must not implement product logic.
type H = {
  typo(phone:string,text:string,interval:number):Promise<{ text:string; mutations:number; cumulative:number; deferred:number }>;
  restart():Promise<void>;
  thread(phone:string,cursor?:string):Promise<{ entries:{id:string; kind:string; at:string; instance:string}[]; older?:string }>;
  reply(phone:string,text:string):Promise<{instance:string}>;
  retroPreview(days:number,threshold:number):Promise<{phone:string; messageId:string; instance:string; at:string}[]>;
  approve(ids:string[]):Promise<void>;
  recipients():Promise<{phone:string; source:string; state:string; instance:string; messageId:string}[]>;
  dispatch():Promise<string[]>;
  export():Promise<{phone:string; source:string; state:string}[]>;
  stats():Promise<{sent:number}>;
  variables():Promise<string[]>;
  addVariable(name:string,defaultValue:string):Promise<void>;
  importValues(phone:string,values:Record<string,string>):Promise<void>;
  previewVariables():Promise<Record<string,{custom:number; database:number; defaults:number}>>;
  persistedValues(phone:string):Promise<Record<string,string>>;
  rendered(phone:string):Promise<string>;
};
const pending = 'Missing cumulative mistakes integration, full-history/archive retro-match approval and variable resolution/picker interfaces on acceptance base';
async function fixture():Promise<H>{throw Error(pending);}
const phone='+12025550123';
test('168 cumulative typo thresholds 75+75, exact end, fixed multiples and multiple mutations', {todo:pending},async()=>{
  const h=await fixture();
  const first=await h.typo(phone,'a'.repeat(75),100);
  assert.equal(first.mutations,0); assert.equal(first.cumulative,75);
  const second=await h.typo(phone,'b'.repeat(75),100);
  assert.equal(second.mutations,1); assert.equal(second.cumulative,150);
  await h.restart();
  const third=await h.typo(phone,'c'.repeat(50),100);
  assert.equal(third.mutations,1); assert.equal(third.cumulative,200);
  const long=await h.typo(phone,'d'.repeat(300),100);
  assert.equal(long.mutations,3); assert.equal(long.cumulative,500);
});
test('168 fully protected link defers typo and protected token survives crossing threshold', {todo:pending},async()=>{
  const h=await fixture();
  const link='https://example.invalid/'+ 'a'.repeat(78);
  const n=link.length;
  const first=await h.typo(phone,link,n);
  assert.equal(first.text,link); assert.equal(first.mutations,0); assert.equal(first.deferred,1);
  await h.restart();
  const next=await h.typo(phone,'ordinary words',n);
  assert.equal(next.mutations,1); assert.equal(next.deferred,0);
  const other='+12025550124';
  const mixed='safe words '+link+' safe words';
  const result=await h.typo(other,mixed,n);
  assert.ok(result.text.includes(link)); assert.equal(result.mutations,1);
});
test('168 full original-number history paginated around campaign marker', {todo:pending},async()=>{
  const h=await fixture();
  // Seed pre-campaign message, campaign message, later reply, and unrelated
  // instance history. First page has campaign marker; older page has history.
  const page=await h.thread(phone);
  assert.ok(page.older);
  const older=await h.thread(phone,page.older);
  const entries=[...older.entries,...page.entries];
  assert.equal(entries.filter(e=>e.kind==='campaign-start').length,1);
  const marker=entries.findIndex(e=>e.kind==='campaign-start');
  assert.ok(marker>0);
  assert.ok(entries.slice(0,marker).some(e=>e.kind==='message'));
  assert.ok(entries.every(e=>e.instance==='A'));
  assert.deepEqual(entries.map(e=>e.at),entries.map(e=>e.at).sort());
  assert.equal((await h.reply(phone,'Synthetic')).instance,'A');
  const empty=await h.thread('+12025550124');
  assert.equal(empty.entries[0].kind,'campaign-start');
});
test('168 retro-match selectable 5–8 day lookback, approval, no resend, original reference', {todo:pending},async()=>{
  const h=await fixture();
  // Seed similar outgoing at 4,6,8,9 days and dissimilar at 3 days.
  const before=await h.recipients();
  const five=await h.retroPreview(5,0.8);
  const eight=await h.retroPreview(8,0.8);
  assert.equal(five.length,1); assert.equal(eight.length,3);
  assert.ok((await h.retroPreview(8,0.99)).length<eight.length);
  assert.deepEqual(await h.recipients(),before);
  await h.approve(eight.map(r=>r.messageId));
  const rows=await h.recipients();
  for(const match of eight){
    const row=rows.find(r=>r.phone===match.phone);
    assert.ok(row); assert.equal(row.source,'retro-matched'); assert.equal(row.state,'sent');
    assert.equal(row.instance,match.instance); assert.equal(row.messageId,match.messageId);
    assert.ok((await h.export()).some(r=>r.phone===match.phone&&r.source==='retro-matched'&&r.state==='sent'));
  }
  assert.ok((await h.stats()).sent>=eight.length);
  assert.ok((await h.dispatch()).every(p=>!eight.some(r=>r.phone===p)));
  assert.equal((await h.reply(eight[0].phone,'Synthetic')).instance,eight[0].instance);
});
test('168 variable discovery, API override, database value, persisted default and non-locking preview', {todo:pending},async()=>{
  const h=await fixture();
  // Fixture seeds existing contact name for second recipient, none for third.
  const names=await h.variables();
  assert.ok(names.includes('name'));
  await h.addVariable('customGreeting','Default greeting');
  assert.ok((await h.variables()).includes('customGreeting'));
  await h.importValues(phone,{name:'API name',customGreeting:'API greeting'});
  const second='+12025550124',third='+12025550125';
  const before=await h.persistedValues(third);
  const report=await h.previewVariables();
  assert.deepEqual(report.name,{custom:1,database:1,defaults:1});
  assert.deepEqual(await h.persistedValues(third),before);
  await h.dispatch();
  assert.equal((await h.persistedValues(phone)).name,'API name');
  assert.equal((await h.persistedValues(second)).name,'Database name');
  assert.equal((await h.persistedValues(third)).customGreeting,'Default greeting');
  assert.ok((await h.rendered(third)).includes('Default greeting'));
  await h.restart();
  assert.equal((await h.persistedValues(third)).customGreeting,'Default greeting');
});
test.todo('168 manager variable picker inserts existing database field and new custom variable; actual browser/manager integration pending');

test('168 adopted mistakes generator preserves protected tokens even with forced mutation', async () => {
  const { generateNaturalMistakes } = await import('../src/api/services/mistakes-generator.service');
  const policy = { enabled: true, probability: 100, minLetters: 1, maxLetters: 1 };
  const tokens = ['https://example.invalid/path','example.com','user@example.com','@contact','+12025550123'];
  for (const token of tokens) {
    assert.equal(generateNaturalMistakes(token,policy,()=>0),token);
    const input = 'ordinary words ' + token;
    const output = generateNaturalMistakes(input,policy,()=>0);
    assert.ok(output.endsWith(token));
    assert.equal(output.length,input.length);
    assert.equal([...output].filter((c,i)=>c!==input[i]).length,1);
  }
  // Existing per-message protection passes independently; cumulative
  // scheduling and persistent deferral remain the separate TODOs above.
});
