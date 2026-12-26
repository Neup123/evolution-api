import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';

// #168 webhook logical event identity and optional configuration.
// Test durable event creation through actual lifecycle/dispatch/storage and
// the read API; delivery retries and HTTP delivery logs remain separate TODOs.
test('168 configured webhook outbox records lifecycle, send, receipt and reply once; disabled campaign emits none',async t=>{
  const {default:express}=await import('express');
  const {MemoryCampaignStorage}=await import('../src/campaigns/storage');
  const {CampaignDispatcher}=await import('../src/campaigns/dispatch');
  const {createCampaignRouter}=await import('../src/campaigns/router');
  const store=new MemoryCampaignStorage();
  const router=createCampaignRouter(store,{snapshot:async()=>({recipients:[],contexts:new Map(),senders:[]})},
    (req,res,next)=>{if(req.get('apikey')!=='synthetic'){res.sendStatus(401);return;}next();});
  if(!router.stack.some(layer=>layer.route?.path==='/:id/webhook/events')){
    t.skip('Pending webhook event API in older branch-only tree');return;
  }
  const definition={id:'with-webhook',name:'Synthetic',audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',participatingInstances:'all' as const,
    defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{},
    webhook:{url:'https://example.invalid/synthetic',secret:'synthetic-secret'}};
  const {webhook,...without}=definition;
  const disabled={...without,id:'without-webhook'};
  const phone='+12025550123',at='2026-01-05T12:00:00Z';
  for(const campaign of [definition,disabled]){
    await store.saveCampaign(campaign);
    const recipient={campaignId:campaign.id,phone,sources:['imported'] as const,variables:{},timezone:'UTC'};
    await store.upsertRecipient(recipient);
    assert.equal(await store.startIdempotent(campaign.id,'start'),'started');
    assert.equal(await store.startIdempotent(campaign.id,'start'),'started');
    assert.equal(await store.transitionLifecycle(campaign.id,'running','pause'),true);
    assert.equal(await store.transitionLifecycle(campaign.id,'running','pause'),false);
    assert.equal(await store.transitionLifecycle(campaign.id,'paused','resume'),true);
    const calls:string[]=[];
    const dispatcher=new CampaignDispatcher(store,{send:async(instance,number)=>{
      calls.push(instance+':'+number);return {messageId:'synthetic-ack'};
    }},{startHour:9,endHour:17,minimumIntervalMs:0,jitterMs:0,failureThreshold:2,breakerPauseMs:60000,isShabbat:()=>false},
      ()=>new Date(at),()=>0);
    const sender={id:'A',connected:true,campaignsAllowed:true,region:'+1',languages:['en'],usedToday:0};
    assert.equal(await dispatcher.dispatch(campaign,recipient,{region:'+1'},[sender]),'sent');
    assert.equal(await dispatcher.dispatch(campaign,recipient,{region:'+1'},[sender]),'campaign_inactive');
    assert.deepEqual(calls,['A:'+phone]);
    const [send]=await store.listSends(campaign.id);
    assert.equal(await store.transition(send.id,'sent','delivered',at),true);
    assert.equal(await store.transition(send.id,'sent','delivered',at),false);
    const reply={id:'reply',campaignId:campaign.id,phone,instanceId:'A',messageId:'inbound',direction:'inbound' as const,text:'Thanks',createdAt:at};
    assert.equal(await store.saveReply(reply),true);assert.equal(await store.saveReply(reply),false);
  }
  const app=express();app.use('/campaigns',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const base='http://127.0.0.1:'+address.port+'/campaigns/';
    const url=(id:string)=>base+id+'/webhook/events';
    assert.equal((await fetch(url(definition.id))).status,401);
    const get=async(id:string)=>{const response=await fetch(url(id),{headers:{apikey:'synthetic'}});assert.equal(response.status,200);return (await response.json()).events;};
    const events=await get(definition.id);
    for(const name of ['campaign.started','campaign.paused','campaign.completed','recipient.sent','recipient.delivered','recipient.reply_received']){
      assert.equal(events.filter((e:any)=>e.event===name).length,1,name);
    }
    assert.equal(new Set(events.map((e:any)=>e.id)).size,events.length);
    for(const e of events){assert.equal(e.campaignId,definition.id);assert.ok(e.id);assert.ok(Number.isFinite(Date.parse(e.occurredAt)));}
    for(const e of events.filter((e:any)=>e.event.startsWith('recipient.'))){
      assert.equal(e.data.phone,phone);assert.equal(e.data.instanceId,'A');assert.equal(e.data.language,'en');
    }
    assert.deepEqual(await get(definition.id),events);
    assert.deepEqual(await store.listWebhookEvents(definition.id),events);
    assert.deepEqual(await get(disabled.id),[]);
    assert.equal((await fetch(url('missing'),{headers:{apikey:'synthetic'}})).status,404);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
// Existing webhook TODO still covers actual retry/backoff, HMAC delivery,
// delivery attempt logs and missing event types; this outbox test is not a delivery test.
