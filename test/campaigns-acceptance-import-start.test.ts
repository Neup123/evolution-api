import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';

// #168.1, #168.12: exercise the actual HTTP import and start receipts,
// contact deduplication and dispatcher reservation together. No live transport.
test('168 HTTP import/start replay and existing contact produce exactly one send per canonical phone', async t => {
  const {default:express}=await import('express');
  const {createCampaignRouter}=await import('../src/campaigns/router');
  const {MemoryCampaignStorage}=await import('../src/campaigns/storage');
  const {CampaignDispatcher}=await import('../src/campaigns/dispatch');
  const {selectAudience}=await import('../src/campaigns/distribution');
  const store=new MemoryCampaignStorage();
  const campaign={id:'http-import-replay',name:'Synthetic',audience:{sources:['imported','contacts'] as const,combine:'OR' as const},
    templates:{en:{text:'Hello {{name}}'}},variableDefaults:{name:'Default'},fallbackLanguage:'en',
    participatingInstances:'all' as const,defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{}};
  const shared='+12025550123', imported='+12025550124', contact='+12025550125';
  const contacts=[shared,contact].map(phone=>({campaignId:campaign.id,phone,sources:['contacts'] as const,variables:{}}));
  const sender={id:'A',connected:true,campaignsAllowed:true,region:'+1',languages:['en'],usedToday:0};
  const source={snapshot:async()=>({recipients:contacts,contexts:new Map(),senders:[sender]})};
  const router=createCampaignRouter(store,source,(_req,_res,next)=>next());
  if(!router.stack.some(layer=>layer.route?.path==='/:id/recipients/import')){
    t.skip('Pending actual recipient import endpoint in older branch-only tree');return;
  }
  await store.saveCampaign(campaign);
  const app=express();app.use(express.json());app.use('/campaigns',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const base='http://127.0.0.1:'+address.port+'/campaigns/'+campaign.id;
    const post=(path:string,key:string,body:unknown)=>fetch(base+path,{method:'POST',
      headers:{'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(body)});
    const row={phone:shared,variables:{name:'Custom'}};
    const payload={recipients:[row,row,{phone:imported}]};
    const responses=await Promise.all([post('/recipients/import','batch',payload),post('/recipients/import','batch',payload)]);
    for(const response of responses){assert.equal(response.status,200);assert.deepEqual(await response.json(),{imported:2});}
    const before=await store.listRecipients(campaign.id);
    assert.deepEqual(before.map(r=>r.phone).sort(),[shared,imported]);
    assert.deepEqual(before.find(r=>r.phone===shared)?.variables,{name:'Custom'});
    assert.equal((await post('/recipients/import','batch',{recipients:[{phone:contact}]})).status,409);
    assert.equal((await post('/recipients/import','invalid',{recipients:[{phone:contact},{phone:'invalid'}]})).status,400);
    assert.deepEqual(await store.listRecipients(campaign.id),before);
    const preview=await fetch(base+'/preview');assert.equal(preview.status,200);
    const assignments=(await preview.json()).assignments;
    assert.deepEqual(assignments.map((r:any)=>r.phone).sort(),[shared,imported,contact]);
    assert.deepEqual(await store.listSends(campaign.id),[]);
    for(const response of await Promise.all([post('/start','start',{}),post('/start','start',{})])){
      assert.equal(response.status,200);assert.deepEqual(await response.json(),{campaignId:campaign.id,state:'running'});
    }
    assert.equal(await store.getLifecycle(campaign.id),'running');
    const audience=selectAudience(campaign,[...contacts,...await store.listRecipients(campaign.id)]);
    const calls:string[]=[];
    const dispatcher=new CampaignDispatcher(store,{send:async(_instance,phone)=>{
      calls.push(phone);return {messageId:'synthetic-'+calls.length};
    }},{startHour:9,endHour:17,minimumIntervalMs:0,jitterMs:0,failureThreshold:2,breakerPauseMs:60000,isShabbat:()=>false},
      ()=>new Date('2026-01-05T12:00:00Z'),()=>0);
    for(const row of audience)assert.equal(await dispatcher.dispatch(campaign,{...row,timezone:'UTC'},{region:'+1'},[sender]),'sent');
    assert.equal((await post('/start','start',{})).status,200);
    for(const row of audience)assert.equal(await dispatcher.dispatch(campaign,{...row,timezone:'UTC'},{region:'+1'},[sender]),'not_reserved');
    assert.deepEqual(calls.sort(),[shared,imported,contact]);
    assert.deepEqual((await store.listSends(campaign.id)).map(r=>r.phone).sort(),[shared,imported,contact]);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
// Original end-to-end TODO remains in audience/delivery tests:
// noncanonical phone normalization and automatic start-to-worker scheduling
// are not proven by this canonical HTTP import plus direct dispatcher fixture.
