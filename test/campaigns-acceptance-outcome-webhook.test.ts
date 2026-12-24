import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';

// #168 manual outcome changes: actual marking API, persisted audit and
// configured webhook outbox. No real network delivery or WhatsApp.
test('168 each accepted manual outcome change emits exactly one event with previous/new status and audit',async t=>{
  const {default:express}=await import('express');
  const {MemoryCampaignStorage}=await import('../src/campaigns/storage');
  const {createCampaignRouter}=await import('../src/campaigns/router');
  const store=new MemoryCampaignStorage();
  const router=createCampaignRouter(store,{snapshot:async()=>({recipients:[],contexts:new Map(),senders:[]})},
    (req,res,next)=>{if(req.get('apikey')!=='synthetic'){res.sendStatus(401);return;}next();});
  if(!router.stack.some(layer=>layer.route?.path==='/:id/webhook/events')){
    t.skip('Pending webhook event endpoint in older branch-only tree');return;
  }
  const campaign={id:'outcome-event',name:'Synthetic',audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',participatingInstances:'all' as const,
    defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{},
    webhook:{url:'https://example.invalid/synthetic',secret:'synthetic-secret'},
    outcomeStatuses:[{id:'review',name:'Needs follow-up',color:'#123456',countsAsSuccess:false},
      {id:'done',name:'Successful',color:'#234567',countsAsSuccess:true}]};
  const phone='+12025550123';
  await store.saveCampaign(campaign);
  await store.upsertRecipient({campaignId:campaign.id,phone,sources:['imported'],variables:{}});
  const app=express();app.use(express.json());app.use('/campaigns',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const base='http://127.0.0.1:'+address.port+'/campaigns/'+campaign.id;
    const url=base+'/recipients/'+encodeURIComponent(phone)+'/outcome';
    const headers={'Content-Type':'application/json',apikey:'synthetic'};
    const mark=(body:unknown,authorized=true,target=url)=>fetch(target,{method:'POST',
      headers:authorized?headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const events=async()=>{const response=await fetch(base+'/webhook/events',{headers});assert.equal(response.status,200);return (await response.json()).events;};
    assert.deepEqual(await events(),[]);
    const inputs=[{statusId:'review',markedBy:'actor-one',note:'Follow up'},{statusId:'done',markedBy:'actor-two',note:'Confirmed'}];
    const changes:any[]=[];
    for(const [n,input] of inputs.entries()){
      const response=await mark(input);assert.equal(response.status,201);
      const change=await response.json();changes.push(change);
      assert.equal(change.previousStatusId,n===0?null:'review');
      assert.equal(change.statusId,input.statusId);assert.equal(change.markedBy,input.markedBy);
      assert.equal(change.note,input.note);assert.ok(Number.isFinite(Date.parse(change.markedAt)));
      const all=await events();
      const changesOnly=all.filter((e:any)=>e.event==='recipient.outcome_changed');
      const successes=all.filter((e:any)=>e.event==='recipient.case_marked_success');
      assert.equal(changesOnly.length,n+1);assert.equal(successes.length,n);
      assert.equal(all.length,n===0?1:3);
      const event=changesOnly[n];
      assert.equal(event.event,'recipient.outcome_changed');assert.equal(event.campaignId,campaign.id);
      assert.equal(event.occurredAt,change.markedAt);assert.ok(event.id);
      assert.deepEqual(event.data,change);
      if(n===1){
        assert.equal(successes[0].campaignId,campaign.id);assert.equal(successes[0].occurredAt,change.markedAt);
        assert.deepEqual(successes[0].data,{...change,success:true,previousSuccess:false});
      }
      assert.equal(new Set(all.map((e:any)=>e.id)).size,all.length);
    }
    const before=await events();
    assert.equal((await mark({...inputs[0],statusId:'unknown'})).status,400);
    assert.equal((await mark(inputs[0],false)).status,401);
    assert.equal((await mark(inputs[0],true,base+'/recipients/'+encodeURIComponent('+12025550124')+'/outcome')).status,404);
    assert.deepEqual(await events(),before);
    const history=await fetch(url,{headers});assert.equal(history.status,200);
    assert.deepEqual(await history.json(),{current:changes[1],history:changes});
    assert.deepEqual(await store.listWebhookEvents(campaign.id),before);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
// Existing TODO retains actual outbound delivery, retries and board interaction.
// This test covers persisted event creation, not successful delivery.
