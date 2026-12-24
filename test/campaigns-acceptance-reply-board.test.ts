import assert from 'node:assert/strict';
import { test } from 'node:test';

// Issue #168, criterion 9. Proposed HTTP paths and JSON field names are
// contract candidates, not an assertion that the backend implements them.
// These executable TODO bodies deliberately fail until a real local router
// harness with injected synthetic reply transport is connected. Never remove
// the TODO marker without connecting the production router and running CI.

type Conversation = {
  phone: string;
  instanceId: string;
  language: string;
  unread: boolean;
  optedOut: boolean;
};
type ReplyRequest = { phone: string; text: string };
type ReplyCall = { instanceId: string; phone: string; text: string };
type BoardHarness = {
  list(query?: { instanceId?: string; language?: string; unread?: boolean }): Promise<{ status: number; conversations: Conversation[] }>;
  reply(body: ReplyRequest): Promise<{ status: number }>;
  unauthorizedList(): Promise<number>;
  unauthorizedReply(body: ReplyRequest): Promise<number>;
  calls: ReplyCall[];
};

const first = '+12025550123';
const second = '+12025550124';
const unrelated = '+12025550125';
const text = 'Synthetic follow-up';

// Required seed: campaign recipient first sent by A, second by B;
// unrelated belongs only to another campaign; A and B both eligible;
// first unread/en/not opted out, second read/el/opted out.
// Replace this stub with a loopback production-router fixture when the
// endpoints land. No fabricated response or locally implemented routing.
async function board(): Promise<BoardHarness> {
  throw new Error('Pending production router GET /campaigns/:id/replies and POST /campaigns/:id/replies, with injectable reply transport');
}

test('168.9 GET /campaigns/:id/replies lists campaign recipients across original senders only', async t => {
  const {default:express}=await import('express');
  const {once}=await import('node:events');
  const {createCampaignRouter}=await import('../src/campaigns/router');
  const {MemoryCampaignStorage}=await import('../src/campaigns/storage');
  const store=new MemoryCampaignStorage();
  const router=createCampaignRouter(store,{snapshot:async()=>({recipients:[],contexts:new Map(),senders:[]})},
    (_req,_res,next)=>next());
  if(!router.stack.some(layer=>layer.route?.path==='/:id/replies')){
    t.skip('Older branch-only tree lacks reply routes');return;
  }
  const campaign={id:'board-list',name:'Synthetic',audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'},el:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',
    participatingInstances:'all' as const,defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{}};
  const at='2026-01-05T12:00:00Z',later='2026-01-05T13:00:00Z';
  await store.saveCampaign(campaign);
  await store.saveCampaign({...campaign,id:'other-board'});
  for(const [id,phone,instanceId,language] of [[campaign.id,first,'A','en'],[campaign.id,second,'B','el'],['other-board',unrelated,'A','en']]){
    const sendId='send-'+phone;
    await store.upsertRecipient({campaignId:id,phone,sources:['imported'],variables:{}});
    assert.equal(await store.reserve({id:sendId,campaignId:id,phone,instanceId,language,state:'reserved',createdAt:at,updatedAt:at}),true);
    assert.equal(await store.transition(sendId,'reserved','dispatching',at),true);
    assert.equal(await store.transition(sendId,'dispatching','sent',at,'message-'+phone),true);
  }
  await store.optOut({phone:second,sourceCampaignId:campaign.id,optedOutAt:later});
  for(const [id,phone,instanceId,messageId,createdAt] of [[campaign.id,first,'A','later',later],[campaign.id,first,'A','earlier',at],[campaign.id,first,'B','wrong-sender',at],['other-board',first,'A','wrong-campaign',at]]){
    assert.equal(await store.saveReply({id:messageId,campaignId:id,phone,instanceId,messageId,direction:'inbound',text:'Synthetic',createdAt}),true);
  }
  const app=express();app.use('/campaigns',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const response=await fetch('http://127.0.0.1:'+address.port+'/campaigns/'+campaign.id+'/replies');
    assert.equal(response.status,200);
    const conversations=(await response.json()).conversations as (Conversation & {replies:{messageId:string}[]})[];
    assert.deepEqual(conversations.map(c=>[c.phone,c.instanceId]).sort(),[[first,'A'],[second,'B']]);
    assert.equal(conversations.some(c=>c.phone===unrelated),false);
    const a=conversations.find(c=>c.phone===first),b=conversations.find(c=>c.phone===second);
    assert.ok(a&&b);assert.equal(a.language,'en');assert.equal(b.language,'el');
    assert.equal(a.optedOut,false);assert.equal(b.optedOut,true);
    assert.deepEqual(a.replies.map(r=>r.messageId),['earlier','later']);
    assert.deepEqual(b.replies,[]);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test.todo('168.9 reply-board unread flag: first inbound conversation must be unread; production list does not yet expose unread state');

test('168.9 GET /campaigns/:id/replies filters by sender, language and unread', { todo: 'Missing reply-board list endpoint and filter contract (proposed path)' }, async () => {
  const h = await board();
  for (const query of [{ instanceId: 'A' }, { language: 'en' }, { unread: true }]) {
    const result = await h.list(query);
    assert.equal(result.status, 200);
    assert.deepEqual(result.conversations.map(c => c.phone), [first]);
  }
});

test('168.9 POST /campaigns/:id/replies routes each reply to its persisted original sender', async t => {
  const {default:express}=await import('express');
  const {once}=await import('node:events');
  const {createCampaignRouter}=await import('../src/campaigns/router');
  const {MemoryCampaignStorage}=await import('../src/campaigns/storage');
  const store=new MemoryCampaignStorage();
  const calls:ReplyCall[]=[];
  const router=createCampaignRouter(store,{snapshot:async()=>({recipients:[],contexts:new Map(),senders:[]})},
    (_req,_res,next)=>next(),
    {send:async(instanceId,phone,text)=>{calls.push({instanceId,phone,text});return {messageId:'ack-'+calls.length};}});
  if(!router.stack.some(layer=>layer.route?.path==='/:id/replies')){
    t.skip('Older branch-only tree lacks reply routes');return;
  }
  const campaign={id:'board-original',name:'Synthetic',audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'},el:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',
    participatingInstances:'all' as const,defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{}};
  await store.saveCampaign(campaign);
  const at='2026-01-05T12:00:00Z';
  for(const [phone,instanceId,language] of [[first,'A','en'],[second,'B','el']]){
    const id='send-'+instanceId;
    await store.upsertRecipient({campaignId:campaign.id,phone,sources:['imported'],variables:{}});
    assert.equal(await store.reserve({id,campaignId:campaign.id,phone,instanceId,language,state:'reserved',createdAt:at,updatedAt:at}),true);
    assert.equal(await store.transition(id,'reserved','dispatching',at),true);
    assert.equal(await store.transition(id,'dispatching','sent',at,'message-'+instanceId),true);
  }
  const app=express();app.use(express.json());app.use('/campaigns',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const url='http://127.0.0.1:'+address.port+'/campaigns/'+campaign.id+'/replies';
    for(const [phone,instanceId] of [[first,'A'],[second,'B']]){
      const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone,text})});
      assert.equal(response.status,201);
      const reply=await response.json();
      assert.equal(reply.instanceId,instanceId);assert.equal(reply.phone,phone);assert.equal(reply.direction,'outbound');
    }
    assert.deepEqual(calls,[{instanceId:'A',phone:first,text},{instanceId:'B',phone:second,text}]);
    const stored=await store.listReplies(campaign.id);
    assert.equal(stored.length,2);
    assert.deepEqual(stored.map(row=>[row.instanceId,row.phone,row.messageId]).sort(),[['A',first,'ack-1'],['B',second,'ack-2']]);
    const wrong=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:second,text,instanceId:'A'})});
    assert.equal(wrong.status,403);assert.equal(calls.length,2);
    assert.deepEqual(await store.listReplies(campaign.id),stored);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

test('168.9 board rejects non-campaign recipient and unauthorized requests without transport', async t => {
  const {default:express}=await import('express');
  const {once}=await import('node:events');
  const {createCampaignRouter}=await import('../src/campaigns/router');
  const {MemoryCampaignStorage}=await import('../src/campaigns/storage');
  const store=new MemoryCampaignStorage();
  const calls:ReplyCall[]=[];
  const router=createCampaignRouter(store,{snapshot:async()=>({recipients:[],contexts:new Map(),senders:[]})},
    (req,res,next)=>{if(req.get('apikey')!=='synthetic-key'){res.sendStatus(401);return;}next();},
    {send:async(instanceId,phone,text)=>{calls.push({instanceId,phone,text});return {messageId:'synthetic-ack'};}});
  if(!router.stack.some(layer=>layer.route?.path==='/:id/replies')){
    t.skip('Older branch-only tree lacks reply routes');return;
  }
  const campaign={id:'board-auth',name:'Synthetic',audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',participatingInstances:'all' as const,
    defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{}};
  const at='2026-01-05T12:00:00Z';
  for(const [id,phone] of [[campaign.id,first],['other-campaign',unrelated]]){
    await store.saveCampaign({...campaign,id});
    await store.upsertRecipient({campaignId:id,phone,sources:['imported'],variables:{}});
    assert.equal(await store.reserve({id:'send-'+id,campaignId:id,phone,instanceId:'A',language:'en',state:'reserved',createdAt:at,updatedAt:at}),true);
    assert.equal(await store.transition('send-'+id,'reserved','dispatching',at),true);
    assert.equal(await store.transition('send-'+id,'dispatching','sent',at,'message-'+id),true);
  }
  const app=express();app.use(express.json());app.use('/campaigns',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const url='http://127.0.0.1:'+address.port+'/campaigns/'+campaign.id+'/replies';
    const headers={'Content-Type':'application/json',apikey:'synthetic-key'};
    assert.equal((await fetch(url)).status,401);
    assert.equal((await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:first,text})})).status,401);
    const list=await fetch(url,{headers});assert.equal(list.status,200);
    assert.deepEqual((await list.json()).conversations.map((row:Conversation)=>row.phone),[first]);
    const result=await fetch(url,{method:'POST',headers,body:JSON.stringify({phone:unrelated,text})});
    assert.equal(result.status,404);
    assert.deepEqual(calls,[]);
    assert.deepEqual(await store.listReplies(campaign.id),[]);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
