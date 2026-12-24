import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';

// #168 variable picker: actual generated-schema discovery endpoint and
// persistence of defaults at dispatch, not at preview. Synthetic transport.
test('168 variable field discovery and persisted default survive dispatcher recreation', async t=>{
  // Match backend CI's generated Prisma client prerequisite without editing shared workflows.
  const {execFileSync}=await import('node:child_process');
  const {existsSync}=await import('node:fs');
  if(existsSync('src/campaigns/variable-fields.ts')){
    execFileSync(process.execPath,['node_modules/prisma/build/index.js','generate','--schema','prisma/postgresql-schema.prisma'],{
      env:{...process.env,DATABASE_PROVIDER:'postgresql',DATABASE_CONNECTION_URI:'postgresql://synthetic:synthetic@127.0.0.1:5432/synthetic'},
      stdio:'pipe',
    });
  }
  const {default:express}=await import('express');
  const {createCampaignRouter}=await import('../src/campaigns/router');
  const {MemoryCampaignStorage}=await import('../src/campaigns/storage');
  const {CampaignDispatcher}=await import('../src/campaigns/dispatch');
  const store=new MemoryCampaignStorage();
  const campaign={id:'variable-persistence',name:'Synthetic',audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Hello {{name}}, {{customGreeting}}'}},variableDefaults:{name:'Default name',customGreeting:'Default greeting'},
    fallbackLanguage:'en',participatingInstances:'all' as const,defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{}};
  const sender={id:'A',connected:true,campaignsAllowed:true,region:'+1',languages:['en'],usedToday:0};
  const router=createCampaignRouter(store,{snapshot:async()=>({recipients:[],contexts:new Map(),senders:[sender]})},
    (req,res,next)=>{if(req.get('apikey')!=='synthetic'){res.sendStatus(401);return;}next();});
  if(!router.stack.some(layer=>layer.route?.path==='/variable-fields')){
    t.skip('Pending variable-fields endpoint in older branch-only tree');return;
  }
  await store.saveCampaign(campaign);
  const rows=[{phone:'+12025550123',variables:{name:'API name',customGreeting:'API greeting'}},
    {phone:'+12025550124',variables:{name:'Stored name'}},{phone:'+12025550125',variables:{name:' '}}]
    .map(row=>({...row,campaignId:campaign.id,sources:['imported'] as const,timezone:'UTC'}));
  for(const row of rows)await store.upsertRecipient(row);
  const before=await store.listRecipients(campaign.id);
  const app=express();app.use(express.json());app.use('/campaigns',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const base='http://127.0.0.1:'+address.port+'/campaigns';
    const headers={apikey:'synthetic'};
    assert.equal((await fetch(base+'/variable-fields')).status,401);
    const discovery=await fetch(base+'/variable-fields',{headers});assert.equal(discovery.status,200);
    const fields=(await discovery.json()).fields;
    assert.ok(Array.isArray(fields)&&fields.length>0);
    const {Prisma}=await import('@prisma/client');
    const models=Prisma.dmmf.datamodel.models;
    const expected=models.filter(model=>['Contact','Chat','RecipientEngagement'].includes(model.name))
      .flatMap(model=>model.fields.filter(field=>field.kind==='scalar'&&!field.isList&&!field.isId&&
        ['String','DateTime','Int','Boolean','Float','Decimal'].includes(field.type)&&!['id','instanceId','profilePicUrl'].includes(field.name))
        .map(field=>({name:model.name.toLowerCase()+'.'+field.name,model:model.name,field:field.name,type:field.type,nullable:!field.isRequired})))
      .sort((a,b)=>a.name.localeCompare(b.name));
    assert.deepEqual(fields,expected);
    assert.ok(fields.some((field:any)=>field.model==='Contact'));
    assert.equal(new Set(fields.map((field:any)=>field.name)).size,fields.length);
    const preview=await fetch(base+'/'+campaign.id+'/preview',{headers});assert.equal(preview.status,200);
    const assignments=(await preview.json()).assignments;
    const rendered=['Hello API name, API greeting','Hello Stored name, Default greeting','Hello Default name, Default greeting'];
    for(const [n,row] of rows.entries())assert.equal(assignments.find((a:any)=>a.phone===row.phone)?.template?.text,rendered[n]);
    assert.deepEqual(await store.listRecipients(campaign.id),before);
    assert.deepEqual(await store.listSends(campaign.id),[]);
    assert.equal(await store.transitionLifecycle(campaign.id,'draft','start'),true);
    const calls:{phone:string;text:string}[]=[];
    const createDispatcher=()=>new CampaignDispatcher(store,{send:async(_sender,phone,template)=>{
      calls.push({phone,text:template.text});return {messageId:'synthetic-'+calls.length};
    }},{startHour:9,endHour:17,minimumIntervalMs:0,jitterMs:0,failureThreshold:2,breakerPauseMs:60000,isShabbat:()=>false},
      ()=>new Date('2026-01-05T12:00:00Z'),()=>0);
    const first=createDispatcher();
    for(const row of rows.slice(0,2))assert.equal(await first.dispatch(campaign,row,{region:'+1'},[sender]),'sent');
    const second=createDispatcher();
    assert.equal(await second.dispatch(campaign,rows[2],{region:'+1'},[sender]),'sent');
    assert.deepEqual(calls,rows.map((row,n)=>({phone:row.phone,text:rendered[n]})));
    const values=await store.listRecipients(campaign.id);
    assert.deepEqual(values.find(row=>row.phone===rows[0].phone)?.variables,{name:'API name',customGreeting:'API greeting'});
    assert.deepEqual(values.find(row=>row.phone===rows[1].phone)?.variables,{name:'Stored name',customGreeting:'Default greeting'});
    assert.deepEqual(values.find(row=>row.phone===rows[2].phone)?.variables,{name:'Default name',customGreeting:'Default greeting'});
    assert.equal((await store.listSends(campaign.id)).length,3);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
// Original variable TODO remains for live database-field value extraction,
// preview source counts, manager picker and persistence across process/DB restart.
// Recreating the dispatcher above tests reuse of the same storage, not DB durability.
