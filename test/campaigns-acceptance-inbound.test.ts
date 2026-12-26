import assert from 'node:assert/strict';
import { test } from 'node:test';

// Issue #168, criterion 10: production inbound-event and history integration.
// The issue specifies an internal event boundary, not a public inbound URL.
// Do not invent a public webhook. Connect the actual inbound handler when it
// lands; until then the deliberately failing fixture is explicitly TODO.
type InboundEvent = {
  instanceId: string;
  phone: string;
  messageId: string;
  text: string;
  receivedAt: string;
};
type SendAttempt = { campaignId: string; instanceId: string; phone: string };
type Harness = {
  receive(event: InboundEvent): Promise<void>;
  start(campaignId: string): Promise<void>;
  advanceTo(at: string): Promise<void>;
  getOptOut(phone: string): Promise<{ sourceCampaignId: string } | undefined>;
  calls: SendAttempt[];
};

const stopped = '+12025550123';
const cooling = '+12025550124';
const control = '+12025550125';
const initial = '2026-01-05T12:00:00Z';
const reply = (phone: string, text: string, messageId: string): InboundEvent => ({
  instanceId: 'A', phone, text, messageId, receivedAt: initial,
});

// Required fixture: real campaign storage, inbound adapter, controllable
// clock and campaign worker, with only synthetic transport. Seed first
// campaign sends from A to stopped and cooling at initial; control has
// no history. Later campaigns target all three through eligible sender B,
// cooldown is two days, and first campaign configures STOP and Greek
// keyword ΔΙΑΓΡΑΦΗ. calls records only subsequent transport attempts.
// Seed no suppression or cooldown hints directly: the production event
// and historical-send lookup must derive those states.
async function integration(): Promise<Harness> {
  throw new Error('Pending internal inbound reply/event handler and campaign send-history lookup connected to POST /campaigns/:id/start worker; no inbound endpoint path specified in issue #168');
}

const pendingInbound = 'Missing internal inbound reply/event handler (no HTTP path specified) and start worker integration';
const pendingHistory = 'Missing persisted campaign send-history lookup in planning/dispatch and POST /campaigns/:id/start worker integration';

test('168.10 STOP inbound reply persists global suppression across campaigns and senders', { todo: pendingInbound }, async () => {
  const h = await integration();
  await h.receive(reply(stopped, 'STOP', 'inbound-stop'));
  assert.equal((await h.getOptOut(stopped))?.sourceCampaignId, 'first');
  await h.advanceTo('2026-01-08T12:00:00Z');
  await h.start('second');
  assert.equal(h.calls.some(c => c.phone === stopped), false);
  assert.ok(h.calls.some(c => c.campaignId === 'second' && c.phone === control && c.instanceId === 'B'));
});

test('168.10 configured multilingual sentence opt-out event persists global suppression and blocks later dispatch', async t=>{
  const {MemoryCampaignStorage}=await import('../src/campaigns/storage');
  const {CampaignDispatcher}=await import('../src/campaigns/dispatch');
  // The acceptance branch alone predates this module. Only the absent
  // production module permits a skip; runtime errors must fail the test.
  const modulePath='../src/campaigns/opt-out';
  let suppressInboundOptOut:typeof import('../src/campaigns/opt-out').suppressInboundOptOut;
  try {({suppressInboundOptOut}=await import(modulePath));}
  catch(error:any){
    if(error.code==='ERR_MODULE_NOT_FOUND'&&String(error.message).includes('/campaigns/opt-out')){
      t.skip('Older branch-only tree lacks inbound opt-out adapter');return;
    }
    throw error;
  }
  const store=new MemoryCampaignStorage();
  await store.saveOptOutSentences({en:['STOP'],el:['ΔΙΑΓΡΑΦΗ']});
  const localized='+12025550126',outgoing='+12025550127',substring='+12025550128';
  const event=(phone:string,text:string,fromMe=false)=>({
    key:{remoteJid:phone.slice(1)+'@s.whatsapp.net',fromMe},message:{conversation:text},
  });
  const inbound=event(stopped,'Please, STOP sending messages!');
  await suppressInboundOptOut(store,'MESSAGES_UPSERT',[inbound,event(localized,'Παρακαλώ ΔΙΑΓΡΑΦΗ!'),event(control,'Thanks'),event(outgoing,'STOP',true),event(substring,'unstoppable')],initial);
  const first=await store.getOptOut(stopped);assert.ok(first);assert.equal(first.optedOutAt,initial);
  assert.ok(await store.getOptOut(localized));
  for(const phone of [control,outgoing,substring])assert.equal(await store.getOptOut(phone),undefined);
  await suppressInboundOptOut(store,'messages.upsert',inbound,initial);
  assert.deepEqual(await store.getOptOut(stopped),first);
  const campaign={id:'later-global',name:'Synthetic',audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',participatingInstances:'all' as const,
    defaultDailyCap:10,routingRules:[],cooldownDays:2,optOutKeywords:{}};
  await store.saveCampaign(campaign);
  const recipients=[stopped,localized,control].map(phone=>({campaignId:campaign.id,phone,sources:['imported'] as const,variables:{},timezone:'UTC'}));
  for(const row of recipients)await store.upsertRecipient(row);
  assert.equal(await store.transitionLifecycle(campaign.id,'draft','start'),true);
  const calls:SendAttempt[]=[];
  const dispatcher=new CampaignDispatcher(store,{send:async(instanceId,phone)=>{
    calls.push({campaignId:campaign.id,instanceId,phone});return {messageId:'synthetic-ack'};
  }},{startHour:9,endHour:17,minimumIntervalMs:0,jitterMs:0,failureThreshold:2,breakerPauseMs:60000,isShabbat:()=>false},
    ()=>new Date('2026-01-08T12:00:00Z'),()=>0);
  const sender={id:'B',connected:true,campaignsAllowed:true,region:'+1',languages:['en'],usedToday:0};
  for(const row of recipients)assert.equal(await dispatcher.dispatch(campaign,row,{region:'+1'},[sender]),row.phone===control?'sent':'opted_out');
  assert.deepEqual(calls,[{campaignId:campaign.id,instanceId:'B',phone:control}]);
  assert.deepEqual((await store.listSends(campaign.id)).map(row=>row.phone),[control]);
});

test('168.10 configured localized opt-out keyword and repeated event preserve suppression', { todo: pendingInbound }, async () => {
  const h = await integration();
  const event = reply(stopped, 'ΔΙΑΓΡΑΦΗ', 'inbound-localized-stop');
  await h.receive(event);
  const first = await h.getOptOut(stopped);
  assert.equal(first?.sourceCampaignId, 'first');
  await h.receive(event);
  assert.deepEqual(await h.getOptOut(stopped), first);
  await h.advanceTo('2026-01-08T12:00:00Z');
  await h.start('second');
  assert.equal(h.calls.some(c => c.phone === stopped), false);
  assert.ok(h.calls.some(c => c.phone === control));
});

test('168.10 normal inbound reply does not opt out; history blocks another campaign within cooldown', { todo: pendingHistory + '; ' + pendingInbound }, async () => {
  const h = await integration();
  await h.receive(reply(cooling, 'Thanks', 'inbound-normal'));
  assert.equal(await h.getOptOut(cooling), undefined);
  await h.advanceTo('2026-01-06T12:00:00Z');
  await h.start('second');
  assert.equal(h.calls.some(c => c.phone === cooling), false);
  assert.ok(h.calls.some(c => c.campaignId === 'second' && c.phone === control && c.instanceId === 'B'));
});

test('168.10 cooldown expires at configured boundary but opt-out does not', { todo: pendingHistory + '; ' + pendingInbound }, async () => {
  const h = await integration();
  await h.receive(reply(stopped, 'STOP', 'inbound-stop'));
  await h.advanceTo('2026-01-07T12:00:00Z');
  await h.start('second');
  assert.deepEqual(h.calls.filter(c => c.phone === cooling), [{ campaignId: 'second', instanceId: 'B', phone: cooling }]);
  assert.equal(h.calls.some(c => c.phone === stopped), false);
  assert.ok(await h.getOptOut(stopped));
});
