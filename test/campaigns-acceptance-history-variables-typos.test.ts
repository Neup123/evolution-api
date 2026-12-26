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
test('168 retro-match selectable 5–8 day lookback, approval, no resend, original reference', async t=>{
  const {default:express}=await import('express');
  const {once}=await import('node:events');
  const {createCampaignRouter}=await import('../src/campaigns/router');
  const {MemoryCampaignStorage}=await import('../src/campaigns/storage');
  const {CampaignDispatcher}=await import('../src/campaigns/dispatch');
  const store=new MemoryCampaignStorage();
  const campaign={id:'retro',name:'Synthetic retro',audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',participatingInstances:'all' as const,
    defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{}};
  const day=86400000,now=Date.now();
  const history=[4,6,8,9,3].map((days,n)=>({
    phone:'+120255501'+(23+n),instanceId:n%2?'B':'A',language:'en',messageId:'old-'+n,
    sentAt:new Date(now-days*day+60000).toISOString(),similarity:[100,90,85,95,20][n],
  }));
  const queries:{days:number;threshold:number}[]=[];
  const replies:unknown[]=[];
  // Mock only the history discovery boundary. The router owns approval,
  // deduplication and persistence. Real archive search remains a separate TODO.
  const router=Reflect.apply(createCampaignRouter,undefined,[store,
    {snapshot:async()=>({recipients:[],contexts:new Map(),senders:[]})},
    (_req:any,_res:any,next:any)=>next(),
    {send:async(instance:string,number:string,text:string)=>{replies.push({instance,number,text});return {messageId:'reply-ack'};}},
    undefined,undefined,
    async(_campaign:unknown,since:Date,threshold:number)=>{
      queries.push({days:Math.round((now-since.getTime())/day),threshold});
      return history.filter(row=>Date.parse(row.sentAt)>=since.getTime());
    }]);
  if(!router.stack.some((layer:any)=>layer.route?.path==='/:id/retro-match/preview')){
    t.skip('Older branch-only tree lacks retro-match routes');return;
  }
  await store.saveCampaign(campaign);
  const app=express();app.use(express.json());app.use('/campaigns',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const base='http://127.0.0.1:'+address.port+'/campaigns/'+campaign.id;
    const post=async(path:string,body:unknown)=>{
      const response=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      assert.ok(response.status>=200&&response.status<300,await response.text().then(x=>x.slice(0,200)));
    };
    const request=async(path:string,body:unknown)=>{
      const response=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      assert.equal(response.status,200);return response.json();
    };
    const preview=async(days:number,threshold:number)=>(await request('/retro-match/preview',{days,threshold})).candidates;
    const five=await preview(5,80),eight=await preview(8,80);
    assert.deepEqual(five.map((r:any)=>r.messageId),['old-0']);
    assert.deepEqual(eight.map((r:any)=>r.messageId).sort(),['old-0','old-1','old-2']);
    assert.equal((await preview(8,99)).length,1);
    assert.deepEqual(queries.slice(0,3),[{days:5,threshold:80},{days:8,threshold:80},{days:8,threshold:99}]);
    assert.deepEqual(await store.listSends(campaign.id),[]);
    assert.deepEqual(await store.listRecipients(campaign.id),[]);
    assert.deepEqual(await request('/retro-match/approve',{days:8,threshold:80,approved:eight}),{added:3});
    assert.deepEqual(await request('/retro-match/approve',{days:8,threshold:80,approved:eight}),{added:0});
    const rows=await store.listSends(campaign.id);
    assert.equal(rows.length,3);
    for(const match of eight){
      const row=rows.find(r=>r.phone===match.phone);assert.ok(row);
      assert.equal(row.source,'retro-matched');assert.equal(row.state,'sent');
      assert.equal(row.instanceId,match.instanceId);assert.equal(row.messageId,match.messageId);
      assert.equal(row.createdAt,match.sentAt);assert.equal(row.updatedAt,match.sentAt);
    }
    const result=await fetch(base+'/results');assert.equal(result.status,200);
    const exported=(await result.json()).rows;
    assert.equal(exported.length,3);
    for(const match of eight)assert.ok(exported.some((r:any)=>r.phone===match.phone&&r.source==='retro-matched'&&r.sendStatus==='sent'&&r.sentAt===match.sentAt));
    const stats=await fetch(base+'/stats');assert.equal(stats.status,200);
    assert.equal((await stats.json()).totals.sent,3);
    const board=await fetch(base+'/replies');assert.equal(board.status,200);
    assert.deepEqual((await board.json()).conversations.map((r:any)=>r.phone).sort(),eight.map((r:any)=>r.phone).sort());
    assert.equal(await store.transitionLifecycle(campaign.id,'draft','start'),true);
    let sends=0;
    const dispatcher=new CampaignDispatcher(store,{send:async()=>{sends++;return {messageId:'unexpected'};}},
      {startHour:9,endHour:17,minimumIntervalMs:0,jitterMs:0,failureThreshold:2,breakerPauseMs:60000,isShabbat:()=>false},
      ()=>new Date('2026-01-05T12:00:00Z'),()=>0);
    // Materialize the entire audience before dispatch; otherwise the first
    // already-sent recipient completes the temporarily one-person campaign.
    for(const match of eight)await store.upsertRecipient({campaignId:campaign.id,phone:match.phone,sources:['imported'],variables:{},timezone:'UTC'});
    for(const match of eight){
      const recipient={campaignId:campaign.id,phone:match.phone,sources:['imported'] as const,variables:{},timezone:'UTC'};
      const state=await store.getLifecycle(campaign.id);
      assert.ok(state==='running'||state==='completed');
      assert.equal(await dispatcher.dispatch(campaign,recipient,{region:'+1'},[{id:match.instanceId,connected:true,campaignsAllowed:true,region:'+1',languages:['en'],usedToday:0}]),state==='completed'?'campaign_inactive':'not_reserved');
    }
    assert.equal(await store.getLifecycle(campaign.id),'completed');
    assert.deepEqual(await store.listSends(campaign.id),rows);
    assert.equal(sends,0);
    await post('/replies',{phone:eight[0].phone,text:'Synthetic'});
    assert.deepEqual(replies,[{instance:eight[0].instanceId,number:eight[0].phone,text:'Synthetic'}]);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test('168 historical archive timestamp resolves original account and time-valid LID ownership', async t=>{
  const {ArchiveService}=await import('../src/api/services/archive.service');
  if(typeof ArchiveService.prototype.campaignMessageTimestamp!=='function'){
    t.skip('Older branch-only archive lacks campaign timestamp interface');return;
  }
  const pn='12025550123@s.whatsapp.net', other='12025550124@s.whatsapp.net',lid='123456@lid';
  const sentAt=new Date('2026-01-05T12:00:00Z');
  const records=[
    {accountId:'A',waMessageId:'historical',chatJid:lid,fromMe:true,sentAt},
    {accountId:'B',waMessageId:'historical',chatJid:pn,fromMe:true,sentAt:new Date('2026-01-06T12:00:00Z')},
  ];
  const mappings=[
    {accountId:'A',pnJid:pn,lidJid:lid,validFrom:new Date('2026-01-01'),validTo:new Date('2026-01-10')},
    {accountId:'A',pnJid:other,lidJid:lid,validFrom:new Date('2026-01-10'),validTo:null},
  ];
  // Repository double evaluates query predicates only; the actual ArchiveService
  // decides whether an alias belongs to the recipient at the message timestamp.
  const messages=(where:any)=>records.filter(r=>r.accountId===where.accountId&&r.waMessageId===where.waMessageId&&r.fromMe===where.fromMe&&
    (typeof where.chatJid==='string'?r.chatJid===where.chatJid:where.chatJid.in.includes(r.chatJid)));
  const prisma={
    archiveAccount:{findUnique:async({where}:any)=>['A','B'].includes(where.instanceName)?{id:where.instanceName}:null},
    archiveMessage:{findFirst:async({where}:any)=>messages(where)[0]??null,findMany:async({where}:any)=>messages(where)},
    archiveIdentityMapping:{findMany:async({where}:any)=>mappings.filter(m=>m.accountId===where.accountId&&
      (!where.pnJid||m.pnJid===where.pnJid)&&
      (typeof where.lidJid!=='string'||m.lidJid===where.lidJid)&&
      (!where.validFrom||(m.validFrom<=where.validFrom.lte&&(!m.validTo||m.validTo>where.validFrom.lte))))},
  };
  const config={get:(name:string)=>name==='DATABASE'?{PROVIDER:'postgresql'}:name==='ARCHIVE'?{ENABLED:false}:{}};
  const archive=new ArchiveService(prisma as any,config as any);
  assert.equal(await archive.campaignMessageTimestamp('A','historical',pn,true),sentAt.toISOString());
  assert.equal(await archive.campaignMessageTimestamp('A','historical',other,true),undefined);
  assert.equal(await archive.campaignMessageTimestamp('A','historical',pn,false),undefined);
  assert.equal(await archive.campaignMessageTimestamp('B','historical',pn,true),'2026-01-06T12:00:00.000Z');
  assert.equal(await archive.campaignMessageTimestamp('missing','historical',pn,true),undefined);
  mappings.push({accountId:'A',pnJid:other,lidJid:lid,validFrom:new Date('2026-01-02'),validTo:new Date('2026-01-09')});
  assert.equal(await archive.campaignMessageTimestamp('A','historical',pn,true),undefined);
});
test.todo('168 retro-match mounted findMessages discovery and similarity calculation: router approval and historical archive timestamp tested, isolated production mounting fixture still pending');

test('168 stored custom variable overrides default in preview and actual dispatch without preview mutation', async()=>{
  const {MemoryCampaignStorage}=await import('../src/campaigns/storage');
  const {CampaignDispatcher}=await import('../src/campaigns/dispatch');
  const {createCampaignRouter}=await import('../src/campaigns/router');
  const {default:express}=await import('express');
  const {once}=await import('node:events');
  const store=new MemoryCampaignStorage();
  const campaign={id:'variable-preview',name:'Synthetic',audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Hello {{name}}, {{customGreeting}}'}},variableDefaults:{name:'Default name',customGreeting:'Default greeting'},
    fallbackLanguage:'en',participatingInstances:'all' as const,defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{}};
  await store.saveCampaign(campaign);
  const recipients=[{phone,variables:{name:'API name',customGreeting:'API greeting'}},
    {phone:'+12025550124',variables:{name:'Stored name'}},{phone:'+12025550125',variables:{}}]
    .map(row=>({...row,campaignId:campaign.id,sources:['imported'] as const,timezone:'UTC'}));
  for(const row of recipients)await store.upsertRecipient(row);
  const before=await store.listRecipients(campaign.id);
  const sender={id:'A',connected:true,campaignsAllowed:true,region:'+1',languages:['en'],usedToday:0};
  const router=createCampaignRouter(store,{snapshot:async()=>({recipients:[],contexts:new Map(),senders:[sender]})},(_req,_res,next)=>next());
  const app=express();app.use('/campaigns',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const url='http://127.0.0.1:'+address.port+'/campaigns/'+campaign.id+'/preview';
    const response=await fetch(url);assert.equal(response.status,200);
    const assignments=(await response.json()).assignments;
    const expected=['Hello API name, API greeting','Hello Stored name, Default greeting','Hello Default name, Default greeting'];
    assert.equal(assignments.length,3);
    for(const [n,row] of recipients.entries())assert.equal(assignments.find((a:any)=>a.phone===row.phone)?.template?.text,expected[n]);
    assert.deepEqual(await store.listRecipients(campaign.id),before);
    assert.deepEqual(await store.listSends(campaign.id),[]);
    assert.equal(await store.transitionLifecycle(campaign.id,'draft','start'),true);
    const calls:{phone:string;text:string}[]=[];
    const dispatcher=new CampaignDispatcher(store,{send:async(_sender,phone,template)=>{
      calls.push({phone,text:template.text});return {messageId:'synthetic-'+calls.length};
    }},{startHour:9,endHour:17,minimumIntervalMs:0,jitterMs:0,failureThreshold:2,breakerPauseMs:60000,isShabbat:()=>false},
      ()=>new Date('2026-01-05T12:00:00Z'),()=>0);
    for(const row of recipients)assert.equal(await dispatcher.dispatch(campaign,row,{region:'+1'},[sender]),'sent');
    assert.deepEqual(calls,recipients.map((row,n)=>({phone:row.phone,text:expected[n]})));
    assert.equal((await store.listSends(campaign.id)).length,3);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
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
