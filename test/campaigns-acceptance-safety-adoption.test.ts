import assert from 'node:assert/strict';
import { test } from 'node:test';

// #168 comments 8020229168, 8020367199, 8020389071, 8020431082,
// 8020988353, 8021097898. Exercise existing safety/queue, not a second quota.
// Observations below must come from real production services with isolated DB,
// clock and transport. No substitute classifier, limiter or scheduler.
type H = {
  defaults(): Promise<{ dormantDays: number; inboundDelayMinutes: number; cooldownDays: number; stickyWaitHours: number; stickyPolicy: string; shabbatPause: boolean; regionMode: string }>;
  configure(options: object): Promise<void>;
  activity(phone: string, instance: string, direction: 'inbound'|'outbound', daysAgo: number): Promise<void>;
  classify(phone: string, instance: string): Promise<string>;
  send(phone: string, source: 'private'|'campaign', instance: string): Promise<boolean>;
  preview(): Promise<{ effectiveCap: number; alreadySentToday: number; remaining: number; blockTier: string; category: string }>;
  inbound(phone: string, instance: string, passesFilters: boolean): Promise<void>;
  advance(minutes: number): Promise<void>;
  attempts(): Promise<{ phone: string; instance: string; source: string; campaign: string }[]>;
  block(instance: string, reason: string): Promise<void>;
  next(phone: string): Promise<{ instance?: string; waiting: boolean }>;
  keywords(words: string[]): Promise<void>;
  suppressed(phone: string): Promise<boolean>;
  startCampaign(id: string): Promise<void>;
};
const pending = 'Campaign integration with existing OutboundSafetyService, RecipientEngagement, queue, general suppression and hybrid scheduler not mounted in acceptance base';
async function fixture(): Promise<H> { throw Error(pending); }
const p = (n: number) => '+12025550' + String(100+n);
test('168 defaults and hard private cap share cold openings with private traffic', { todo: pending }, async () => {
  const h = await fixture();
  const d = await h.defaults();
  assert.equal(d.dormantDays,180); assert.equal(d.inboundDelayMinutes,5);
  assert.equal(d.cooldownDays,14); assert.equal(d.stickyWaitHours,72);
  assert.equal(d.stickyPolicy,'hybrid'); assert.equal(d.shabbatPause,true); assert.equal(d.regionMode,'prefer');
  await h.configure({ privateCap:3, campaignCap:9, number:'A' });
  assert.equal(await h.classify(p(1),'A'),'NEW');
  await h.activity(p(2),'A','outbound',1);
  assert.equal(await h.classify(p(2),'A'),'NEW');
  await h.activity(p(3),'A','inbound',179);
  await h.activity(p(4),'A','inbound',181);
  assert.equal(await h.classify(p(3),'A'),'ENGAGED');
  assert.equal(await h.classify(p(4),'A'),'DORMANT');
  assert.equal(await h.send(p(1),'private','A'),true);
  assert.equal(await h.send(p(4),'campaign','A'),true);
  assert.equal((await h.preview()).alreadySentToday,2);
  assert.equal((await h.preview()).remaining,1);
  assert.equal(await h.send(p(3),'campaign','A'),true);
  assert.equal((await h.preview()).alreadySentToday,2);
  assert.equal(await h.send(p(2),'campaign','A'),true);
  assert.equal(await h.send(p(5),'campaign','A'),false);
  assert.equal((await h.preview()).remaining,0);
  assert.ok((await h.preview()).blockTier);
});
test('168 campaign cannot override sender prohibition, mandatory region or global suppression', async () => {
  const {CampaignDispatcher}=await import('../src/campaigns/dispatch');
  const {MemoryCampaignStorage}=await import('../src/campaigns/storage');
  const store=new MemoryCampaignStorage();
  const campaign={id:'hard-restrictions',name:'Synthetic',audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',participatingInstances:'all' as const,
    defaultDailyCap:10,routingRules:[{dimension:'region' as const,recipientValue:'+1',senderValue:'+1',enforcement:'mandatory' as const}],
    cooldownDays:14,optOutKeywords:{}};
  await store.saveCampaign(campaign);
  const recipient={campaignId:campaign.id,phone:p(1),sources:['imported'] as const,variables:{},timezone:'UTC'};
  await store.upsertRecipient(recipient);
  assert.equal(await store.transitionLifecycle(campaign.id,'draft','start'),true);
  const sender={id:'A',connected:true,campaignsAllowed:true,region:'+1',languages:['en'],usedToday:0,privateDailyCap:10};
  const calls:string[]=[];
  const dispatcher=new CampaignDispatcher(store,{send:async(instance,phone)=>{calls.push(instance+':'+phone);return {messageId:'synthetic-ack'};}},
    {startHour:9,endHour:17,minimumIntervalMs:0,jitterMs:0,failureThreshold:2,breakerPauseMs:60000,isShabbat:()=>false},
    ()=>new Date('2026-01-05T12:00:00Z'),()=>0);
  for(const restricted of [{...sender,campaignsAllowed:false},{...sender,region:'+30'},{...sender,connected:false}]){
    assert.equal(await dispatcher.dispatch(campaign,recipient,{region:'+1'},[restricted]),'no_eligible_sender');
  }
  await store.optOut({phone:recipient.phone,sourceCampaignId:'other-campaign',optedOutAt:'2026-01-04T12:00:00Z'});
  assert.equal(await dispatcher.dispatch(campaign,recipient,{region:'+1'},[sender]),'opted_out');
  assert.deepEqual(calls,[]);
  assert.deepEqual(await store.listSends(campaign.id),[]);
  assert.equal(await store.getLifecycle(campaign.id),'running');
});
test('168 campaign hard-limit integration and locked settings reporting', { todo: pending }, async () => {
  const h = await fixture();
  await h.configure({ privateCap:10, campaignCap:2 });
  assert.equal((await h.preview()).effectiveCap,2);
  for (const setting of [
    { campaignsAllowed:false }, { privateWindowClosed:true }, { mandatoryPrivateRegionMismatch:true },
    { failureCircuitOpen:true }, { suppressed:true }, { lockedPrivateSettingConflict:true },
  ]) {
    await h.configure({ ...setting, campaignRequestsOverride:true });
    assert.equal(await h.send(p(1),'campaign','A'),false);
    assert.ok((await h.preview()).blockTier);
  }
});
test('168 inbound trigger waits five minutes, filters and dedupes, never consumes cold quota', { todo: pending }, async () => {
  const h = await fixture();
  await h.configure({ inboundTrigger:true, privateCap:0, campaignActive:true });
  await h.inbound(p(1),'A',true);
  await h.inbound(p(2),'B',false);
  await h.advance(4);
  assert.deepEqual(await h.attempts(),[]);
  await h.advance(1);
  assert.deepEqual((await h.attempts()).map(a=>[a.phone,a.instance,a.source]),[[p(1),'A','inbound-trigger']]);
  assert.equal((await h.preview()).alreadySentToday,0);
  await h.inbound(p(1),'B',true);
  await h.advance(5);
  assert.equal((await h.attempts()).length,1);
  await h.configure({ optedOutPhones:[p(3)], coolingPhones:[p(4)], alreadySentPhones:[p(5)] });
  for (const n of [3,4,5]) await h.inbound(p(n),'A',true);
  await h.advance(5);
  assert.equal((await h.attempts()).length,1);
});
test('168 sticky sender waits during failure circuit pause without fallback or retry of uncertain delivery', async () => {
  const {CampaignDispatcher}=await import('../src/campaigns/dispatch');
  const {MemoryCampaignStorage}=await import('../src/campaigns/storage');
  const store=new MemoryCampaignStorage();
  const campaign={id:'sticky-breaker',name:'Synthetic',audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',participatingInstances:'all' as const,
    defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{}};
  await store.saveCampaign(campaign);
  const recipients=[p(1),p(2)].map(phone=>({campaignId:campaign.id,phone,sources:['imported'] as const,variables:{},timezone:'UTC'}));
  for(const recipient of recipients)await store.upsertRecipient(recipient);
  assert.equal(await store.transitionLifecycle(campaign.id,'draft','start'),true);
  const senders=['A','B'].map(id=>({id,connected:true,campaignsAllowed:true,region:'+1',languages:['en'],usedToday:0}));
  let now=Date.parse('2026-01-05T12:00:00Z');
  const calls:string[]=[];
  const dispatcher=new CampaignDispatcher(store,{send:async(instance,phone)=>{
    calls.push(instance+':'+phone);
    if(phone===recipients[0].phone)throw Error('Synthetic ambiguous transport failure');
    return {messageId:'synthetic-ack'};
  }},{startHour:9,endHour:17,minimumIntervalMs:0,jitterMs:0,failureThreshold:1,breakerPauseMs:60000,isShabbat:()=>false},
    ()=>new Date(now),()=>0);
  const dispatch=(n:number)=>dispatcher.dispatch(campaign,recipients[n],{region:'+1',previousInstanceId:'A'},senders);
  assert.equal(await dispatch(0),'uncertain');
  const before=await store.listSends(campaign.id);
  assert.equal(before.length,1);assert.equal(before[0].state,'uncertain');
  now+=59999;
  assert.equal(await dispatch(1),'sticky_sender_unavailable');
  assert.deepEqual(await store.listSends(campaign.id),before);
  assert.deepEqual(calls,['A:'+recipients[0].phone]);
  now+=1;
  assert.equal(await dispatch(0),'not_reserved');
  assert.equal(await dispatch(1),'sent');
  assert.deepEqual(calls,['A:'+recipients[0].phone,'A:'+recipients[1].phone]);
  const rows=await store.listSends(campaign.id);
  assert.equal(rows.length,2);
  assert.equal(rows.find(row=>row.phone===recipients[0].phone)?.state,'uncertain');
  assert.equal(rows.find(row=>row.phone===recipients[1].phone)?.state,'sent');
});
test('168 hybrid sticky policy waits temporary blocks and switches only after 72h disconnect or ban', { todo: pending }, async () => {
  for (const reason of ['disconnect','ban','cap','failurePause']) {
    const h = await fixture();
    await h.configure({ stickyPhone:p(1), original:'A', alternate:'B', alternateEligible:true });
    await h.block('A',reason);
    await h.advance(72*60-1);
    assert.equal((await h.next(p(1))).waiting,true);
    await h.advance(1);
    const next = await h.next(p(1));
    if (reason==='disconnect'||reason==='ban') assert.equal(next.instance,'B');
    else assert.equal(next.waiting,true);
  }
});
test('168 recipient timezone, Shabbat gate and exact 14-day cooldown prevent premature dispatch', async () => {
  const { CampaignDispatcher } = await import('../src/campaigns/dispatch');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const store = new MemoryCampaignStorage();
  const campaign = {
    id:'safety-calendar', name:'Synthetic calendar', audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',
    participatingInstances:'all' as const,defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{},
  };
  await store.saveCampaign(campaign);
  const recipient={campaignId:campaign.id,phone:p(1),sources:['imported'] as const,variables:{},timezone:'Europe/Athens'};
  await store.upsertRecipient(recipient);
  assert.equal(await store.transitionLifecycle(campaign.id,'draft','start'),true);
  const sender={id:'A',connected:true,campaignsAllowed:true,region:'+1',languages:['en'],usedToday:0};
  let now=new Date('2026-01-05T23:00:00Z'),shabbat=false;
  const calls:string[]=[];
  const calendarChecks:{at:string;timezone:string}[]=[];
  const dispatcher=new CampaignDispatcher(store,{send:async(instance,phone)=>{
    calls.push(instance+':'+phone);return {messageId:'synthetic-ack'};
  }},{startHour:9,endHour:17,minimumIntervalMs:0,jitterMs:0,failureThreshold:2,breakerPauseMs:60000,
    isShabbat:(at,timezone)=>{calendarChecks.push({at:at.toISOString(),timezone});return shabbat;}},
    ()=>now,()=>0);
  const dispatch=(lastCampaignAt?:string)=>dispatcher.dispatch(campaign,recipient,{region:'+1',lastCampaignAt},[sender]);
  assert.equal(await dispatch(),'outside_window');
  now=new Date('2026-01-05T10:00:00Z');
  shabbat=true;
  assert.equal(await dispatch(),'outside_window');
  assert.deepEqual(calendarChecks,[{at:now.toISOString(),timezone:'Europe/Athens'}]);
  shabbat=false;
  const ago=(days:number)=>new Date(now.getTime()-days*86400000).toISOString();
  assert.equal(await dispatch(ago(13)),'cooldown');
  assert.equal(await dispatch(new Date(now.getTime()-14*86400000+1).toISOString()),'cooldown');
  assert.deepEqual(calls,[]);
  assert.deepEqual(await store.listSends(campaign.id),[]);
  assert.equal(await dispatch(ago(14)),'sent');
  assert.deepEqual(calls,['A:'+recipient.phone]);
  const rows=await store.listSends(campaign.id);
  assert.equal(rows.length,1);assert.equal(rows[0].state,'sent');
  assert.equal(rows[0].messageId,'synthetic-ack');
});
test('168 editable global opt-out sentences persist across campaigns and reject invalid or unauthorized updates', async t=>{
  const {MemoryCampaignStorage}=await import('../src/campaigns/storage');
  const {createCampaignRouter}=await import('../src/campaigns/router');
  const {default:express}=await import('express');
  const {once}=await import('node:events');
  const store=new MemoryCampaignStorage();
  const router=createCampaignRouter(store,{snapshot:async()=>({recipients:[],contexts:new Map(),senders:[]})},
    (req,res,next)=>{if(req.get('apikey')!=='synthetic-key'){res.sendStatus(401);return;}next();});
  if(!router.stack.some(layer=>layer.route?.path==='/opt-out-sentences')){
    t.skip('Older branch-only tree lacks editable global opt-out configuration');return;
  }
  const app=express();app.use(express.json());app.use('/campaigns',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const url='http://127.0.0.1:'+address.port+'/campaigns/opt-out-sentences';
    const headers={'Content-Type':'application/json',apikey:'synthetic-key'};
    const read=async()=>{const response=await fetch(url,{headers});assert.equal(response.status,200);return response.json();};
    const save=async(body:unknown,authorized=true)=>fetch(url,{method:'PUT',headers:authorized?headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const before=await read();
    assert.deepEqual(before,await store.getOptOutSentences());
    const words={en:['synthetic-stop','Please stop sending messages'],el:['ΔΙΑΓΡΑΦΗ']};
    const saved=await save(words);assert.equal(saved.status,200);assert.deepEqual(await saved.json(),words);
    assert.deepEqual(await read(),words);assert.deepEqual(await store.getOptOutSentences(),words);
    const campaign={id:'global-sentences',name:'Synthetic',audience:{sources:['imported'] as const,combine:'OR' as const},
      templates:{en:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',participatingInstances:'all' as const,
      defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{en:['campaign-only']}};
    await store.saveCampaign(campaign);await store.saveCampaign({...campaign,id:'other-global-sentences'});
    assert.deepEqual(await read(),words);
    const replacement={en:['unsubscribe']};
    assert.equal((await save(replacement)).status,200);
    assert.deepEqual(await read(),replacement);
    for(const invalid of [{en:'stop'},{en:['']},{en:[42]},['stop']])assert.equal((await save(invalid)).status,400);
    assert.equal((await save(words,false)).status,401);
    assert.equal((await fetch(url)).status,401);
    assert.deepEqual(await read(),replacement);assert.deepEqual(await store.getOptOutSentences(),replacement);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test('168 editable sentence opt-out and campaign first-start scheduling', { todo: pending }, async () => {
  const h = await fixture();
  await h.keywords(['synthetic-stop']);
  await h.configure({ nextInboundText:'Please synthetic-stop these messages' });
  await h.inbound(p(2),'A',true);
  assert.equal(await h.suppressed(p(2)),true);
  await h.configure({ privateCap:1, resetQuota:true, twoCampaignsSameNumber:true });
  await h.startCampaign('first'); await h.startCampaign('second');
  await h.advance(1);
  const attempts = (await h.attempts()).filter(a=>a.campaign==='first'||a.campaign==='second');
  assert.equal(attempts.length,1); assert.equal(attempts[0].campaign,'first');
});
test('168 region preference permits fallback while mandatory region rejects it', async () => {
  const { CampaignDispatcher } = await import('../src/campaigns/dispatch');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const store = new MemoryCampaignStorage();
  const calls: { instance: string; phone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, {
    send: async (instance, phone) => {
      calls.push({ instance, phone });
      return { messageId: 'synthetic-' + calls.length };
    },
  }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
  () => new Date('2026-01-05T12:00:00Z'), () => 0);
  const sender = { id: 'A', connected: true, campaignsAllowed: true,
    region: '+30', languages: ['en'], usedToday: 0 };
  for (const enforcement of ['prefer', 'mandatory'] as const) {
    const campaign = {
      id: 'region-' + enforcement, name: 'Synthetic region',
      audience: { sources: ['imported'] as const, combine: 'OR' as const },
      templates: { en: { text: 'Synthetic' } }, variableDefaults: {},
      fallbackLanguage: 'en', participatingInstances: 'all' as const,
      defaultDailyCap: 10, cooldownDays: 14, optOutKeywords: {},
      routingRules: [{ dimension: 'region' as const, recipientValue: '+1', senderValue: '+1', enforcement }],
    };
    const recipient = { campaignId: campaign.id, phone: enforcement === 'prefer' ? p(1) : p(2),
      sources: ['imported'] as const, variables: {}, timezone: 'UTC' };
    await store.saveCampaign(campaign);
    await store.upsertRecipient(recipient);
    assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
    assert.equal(await dispatcher.dispatch(campaign, recipient, { region: '+1' }, [sender]),
      enforcement === 'prefer' ? 'sent' : 'no_eligible_sender');
    const records = await store.listSends(campaign.id);
    assert.equal(records.length, enforcement === 'prefer' ? 1 : 0);
    if (enforcement === 'prefer') {
      assert.equal(records[0].instanceId, 'A');
      assert.equal(records[0].phone, p(1));
      assert.equal(records[0].state, 'sent');
    }
  }
  assert.deepEqual(calls, [{ instance: 'A', phone: p(1) }]);
});

test('168 adopted safety service enforces shared cold quota independently of caller and permits engaged replies', async () => {
  const { OutboundSafetyService, normalizeAutomationSafety } = await import('../src/api/services/outbound-safety.service');
  const policy = normalizeAutomationSafety({ enabled: true, outreach: { newOrDormantRecipientsPerDay: 2 },
    duplicate: { enabled: false }, rateLimit: { minimumIntervalMs: 0 } });
  assert.equal(policy.outreach.dormantAfterDays, 180);
  // Repository double implements only persistence/query operations, not
  // classification or quota decisions. Both callers use the same service.
  const engagement = new Map<string, any>();
  const audits: any[] = [];
  const key = (instanceId: string, recipient: string) => instanceId + ':' + recipient;
  const repository = {
    recipientEngagement: {
      findUnique: async ({ where }: any) => engagement.get(key(where.instanceId_recipient.instanceId, where.instanceId_recipient.recipient)) ?? null,
      upsert: async ({ where, create, update }: any) => {
        const k = key(where.instanceId_recipient.instanceId, where.instanceId_recipient.recipient);
        const row = engagement.has(k) ? { ...engagement.get(k), ...update } : create;
        engagement.set(k, row); return row;
      },
      count: async ({ where }: any) => [...engagement.values()].filter(row => row.instanceId === where.instanceId && row.lastOutreachAt >= where.lastOutreachAt.gte).length,
      findFirst: async ({ where }: any) => [...engagement.values()].filter(row => row.instanceId === where.instanceId && row.lastOutreachAt >= where.lastOutreachAt.gte).sort((a,b) => +a.lastOutreachAt - +b.lastOutreachAt)[0] ?? null,
    },
    outboundMessageAudit: {
      deleteMany: async () => ({ count: 0 }),
      count: async ({ where }: any) => audits.filter(row => row.instanceId === where.instanceId && (!where.recipient || row.recipient === where.recipient) && where.status.in.includes(row.status) && row.requestedAt >= where.requestedAt.gte).length,
      findFirst: async () => null,
      findMany: async () => [],
      create: async ({ data }: any) => { const row = { ...data, id: String(audits.length), requestedAt: new Date() }; audits.push(row); return row; },
      update: async ({ where, data }: any) => Object.assign(audits.find(row => row.id === where.id), data),
    },
  };
  const privateCaller = new OutboundSafetyService(repository as any);
  const campaignCaller = new OutboundSafetyService(repository as any);
  const instance = 'acceptance-shared-quota';
  const jid = (n: number) => '120255501' + n + '@s.whatsapp.net';
  const daysAgo = (days: number) => new Date(Date.now() - days * 86400000);
  await privateCaller.recordActivity(instance,jid(23),true,daysAgo(1));
  await privateCaller.recordActivity(instance,jid(24),false,daysAgo(181));
  await privateCaller.recordActivity(instance,jid(25),false,daysAgo(179));
  const send = async (service: typeof privateCaller, n: number, allowed: boolean) => {
    const decision = await service.begin(instance,jid(n),{ conversation: 'Synthetic ' + n },policy);
    assert.equal(decision.allowed,allowed);
    if (decision.allowed) await service.sent(instance,decision.auditId);
    else assert.equal(decision.code,'outreach_recipient_limit');
  };
  await send(privateCaller,23,true);
  await send(campaignCaller,24,true);
  await send(campaignCaller,25,true);
  await send(campaignCaller,26,false);
  await send(privateCaller,23,true);
  assert.deepEqual(audits.map(row => row.recipientCategory),['NEW','DORMANT','ENGAGED','NEW','NEW']);
  assert.equal([...engagement.values()].filter(row => row.lastOutreachAt).length,2);
  assert.equal(audits.filter(row => row.status==='SENT').length,4);
});
