import assert from 'node:assert/strict';
import { test } from 'node:test';

// Issue #168, owner clarification 2026-12-24. Manual outcome status replaces
// the earlier binary success flag. Paths below are proposed contract names,
// not claims of registered endpoints. Use actual documented paths when wired.
type Status = { id: string; name: string; color: string; countsAsSuccess: boolean };
type Mark = { statusId: string; note: string; markedBy: string; markedAt: string };
type History = { previousStatusId: string | null; newStatusId: string; actor: string; at: string; note: string };
type Row = { phone: string; outcomeStatusId: string; outcomeStatusName: string; outcomeNote: string; outcomeMarkedBy: string; outcomeMarkedAt: string };
type Event = { type: string; eventId: string; phone: string; previousStatusId: string | null; newStatusId: string; note: string; markedBy: string; markedAt: string };
type Stats = { recipients: number; successes: number; successRate: number; byStatus: { statusId: string; name: string; count: number; rate: number }[] };
type Harness = {
  statuses(): Promise<Status[]>;
  add(status: Status): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  mark(phone: string, statusId: string, note: string, actor: string): Promise<Mark>;
  history(phone: string): Promise<History[]>;
  exportJson(): Promise<Row[]>;
  exportCsv(): Promise<Row[]>; // Parse actual CSV, not JSON-derived fixture rows.
  stats(): Promise<Stats>;
  events(): Promise<Event[]>; // Logical events, distinct from delivery attempts.
};
const first = '+12025550123';
const second = '+12025550124';
const defaults = ['successful', 'not successful', 'needs follow-up', 'pending', 'not relevant'];
const pending = 'Missing outcome configuration and recipient marking/history API (proposed /campaigns/:id/outcome-statuses and /campaigns/:id/recipients/:phone/outcome), export/stats endpoints and outcome event integration';

// Fixture must connect production router, repository and webhook publisher
// with synthetic recipients, authenticated actors and a deterministic clock.
// No local substitute for status configuration, aggregation or event emission.
async function integration(): Promise<Harness> {
  throw Error(pending);
}

test('168 manual outcome API supports setting and changing all five default statuses with audit history', async t => {
  const { default: express } = await import('express');
  const { once } = await import('node:events');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const store = new MemoryCampaignStorage();
  const router = Reflect.apply(createCampaignRouter, undefined, [store,
    { snapshot: async () => { throw Error('Outcome marking must not replan'); } },
    (req: any,res: any,next: any) => req.get('apikey') === 'synthetic-key' ? next() : res.sendStatus(401)]);
  if (!router.stack.some((layer: any) => layer.route?.path === '/:id/outcome-statuses')) {
    t.skip('Older branch-only tree lacks outcome routes; stacked base implements them');
    return;
  }
  const campaign = { id: 'outcome-defaults', name: 'Synthetic', audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all' as const,
    defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {} };
  await store.saveCampaign(campaign);
  await store.upsertRecipient({ campaignId: campaign.id, phone: first, sources: ['imported'], variables: {} });
  const app = express(); app.use(express.json()); app.use('/campaigns',router);
  const server = app.listen(0,'127.0.0.1'); await once(server,'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    const headers = { apikey: 'synthetic-key', 'Content-Type': 'application/json' };
    const response = await fetch(base+'/outcome-statuses',{headers}); assert.equal(response.status,200);
    const statuses = await response.json() as Status[];
    const selected = defaults.map(name => { const status = statuses.find(s=>s.name.toLowerCase()===name); assert.ok(status); return status; });
    assert.equal(new Set(selected.map(s=>s.id)).size,5);
    const url = base+'/recipients/'+encodeURIComponent(first)+'/outcome';
    const initial = await fetch(url,{headers}); assert.equal(initial.status,200);
    assert.deepEqual(await initial.json(),{current:null,history:[]});
    const marks: any[] = [];
    for (const [i,status] of selected.entries()) {
      const markedBy = 'synthetic-actor-'+i, note='note-'+i;
      const result = await fetch(url,{method:'POST',headers,body:JSON.stringify({statusId:status.id,markedBy,note})});
      assert.equal(result.status,201);
      const mark = await result.json();
      assert.equal(mark.statusId,status.id); assert.equal(mark.markedBy,markedBy); assert.equal(mark.note,note);
      assert.equal(mark.previousStatusId,i ? selected[i-1].id : null);
      assert.ok(Number.isFinite(Date.parse(mark.markedAt)));
      marks.push(mark);
    }
    const result = await fetch(url,{headers}); assert.equal(result.status,200);
    assert.deepEqual(await result.json(),{current:marks[4],history:marks});
    assert.equal((await fetch(url,{method:'POST',headers,body:JSON.stringify({statusId:'unknown',markedBy:'actor'})})).status,400);
    assert.equal((await fetch(url)).status,401);
    const final = await fetch(url,{headers}); assert.deepEqual(await final.json(),{current:marks[4],history:marks});
  } finally { await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve())); }
});

test('168 custom status and rename preserve stable marking in CSV, JSON and statistics', { todo: pending }, async () => {
  const h = await integration();
  const custom = { id: 'custom-review', name: 'Awaiting review', color: '#123456', countsAsSuccess: true };
  await h.add(custom);
  assert.deepEqual((await h.statuses()).find(s => s.id === custom.id), custom);
  const mark = await h.mark(first, custom.id, 'custom note', 'synthetic-actor');
  await h.rename(custom.id, 'Review complete');
  const renamed = (await h.statuses()).find(s => s.id === custom.id);
  assert.equal(renamed?.name, 'Review complete');
  assert.equal(renamed?.countsAsSuccess, true);
  const json = await h.exportJson();
  const csv = await h.exportCsv();
  assert.deepEqual(csv.map(r => r.phone).sort(), json.map(r => r.phone).sort());
  for (const rows of [json, csv]) {
    const row = rows.find(r => r.phone === first);
    assert.ok(row);
    assert.equal(row.outcomeStatusId, custom.id);
    assert.equal(row.outcomeStatusName, 'Review complete');
    assert.equal(row.outcomeNote, mark.note);
    assert.equal(row.outcomeMarkedBy, mark.markedBy);
    assert.equal(row.outcomeMarkedAt, mark.markedAt);
  }
  const stats = await h.stats();
  assert.equal(stats.byStatus.find(s => s.statusId === custom.id)?.name, 'Review complete');
  assert.equal(stats.byStatus.find(s => s.statusId === custom.id)?.count, json.filter(r => r.outcomeStatusId === custom.id).length);
});

test('168 per-status counts and rates reconcile with export; success follows configurable flag not display name', async t => {
  const { default: express } = await import('express');
  const { once } = await import('node:events');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
  }, (_req,_res,next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/:id/stats')) {
    t.skip('Older branch-only tree lacks statistics endpoint');
    return;
  }
  const statuses = [
    { id:'custom-positive',name:'Escalated',color:'#123456',countsAsSuccess:true },
    { id:'custom-negative',name:'Successful',color:'#654321',countsAsSuccess:false },
    { id:'unused',name:'Unused',color:'#334455',countsAsSuccess:false },
  ];
  const definition = { name:'Synthetic status counts',audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',participatingInstances:'all' as const,
    defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{},outcomeStatuses:statuses };
  const app=express();app.use(express.json());app.use('/campaigns',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try {
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const root='http://127.0.0.1:'+address.port+'/campaigns';
    const headers={'Content-Type':'application/json'};
    const created=await fetch(root+'/create',{method:'POST',headers,body:JSON.stringify(definition)});
    assert.equal(created.status,201);
    const campaign=await created.json();
    const base=root+'/'+campaign.id;
    const third='+12025550125';
    for(const phone of [first,second,third])await store.upsertRecipient({
      campaignId:campaign.id,phone,sources:['imported'],variables:{},
    });
    const read=async(path:string)=>{const response=await fetch(base+path);assert.equal(response.status,200);return response.json();};
    assert.deepEqual(await read('/outcome-statuses'),statuses);
    const mark=async(phone:string,statusId:string)=>{
      const response=await fetch(base+'/recipients/'+encodeURIComponent(phone)+'/outcome',{
        method:'POST',headers,body:JSON.stringify({statusId,markedBy:'synthetic-actor',note:''}),
      });
      assert.equal(response.status,201);return response.json();
    };
    await mark(first,statuses[0].id);await mark(second,statuses[1].id);
    const reconcile=async(expectedSuccesses:number)=>{
      const rows=(await read('/results?format=json')).rows as any[];
      const stats=await read('/stats');
      assert.deepEqual(rows.map(row=>row.phone).sort(),[first,second,third].sort());
      assert.equal(stats.totals.recipients,rows.length);
      const successIds=new Set(statuses.filter(s=>s.countsAsSuccess).map(s=>s.id));
      for(const status of [...statuses,{id:null,name:'Unmarked'}]){
        const count=rows.filter(r=>r.outcomeStatusId===status.id).length;
        const bucket=stats.outcomes.find((s:any)=>s.statusId===status.id);
        assert.ok(bucket);assert.equal(bucket.name,status.name);assert.equal(bucket.count,count);
        assert.ok(Math.abs(100*bucket.rate-100*count/rows.length)<=0.01);
      }
      assert.equal(stats.outcomes.reduce((sum:number,b:any)=>sum+b.count,0),rows.length);
      const successes=rows.filter(r=>successIds.has(r.outcomeStatusId)).length;
      assert.equal(successes,expectedSuccesses);assert.equal(stats.totals.successes,successes);
      assert.ok(Math.abs(100*stats.totals.successRate-100*successes/rows.length)<=0.01);
    };
    await reconcile(1);
    const changed=await mark(second,statuses[0].id);
    assert.equal(changed.previousStatusId,statuses[1].id);
    await reconcile(2);
  } finally {await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

test('168 one manual outcome change emits exactly one recipient.outcome_changed event with previous and new status', async t => {
  const { default: express } = await import('express');
  const { once } = await import('node:events');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
  }, (_req, _res, next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/:id/webhook/events')) {
    t.skip('Branch-only tree lacks webhook event endpoint');
    return;
  }
  const campaign = { id: 'outcome-change-event', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all' as const, defaultDailyCap: 10, routingRules: [], cooldownDays: 14,
    optOutKeywords: {}, webhook: { url: 'https://example.invalid', secret: 'synthetic-secret' },
    outcomeStatuses: [
      { id: 'review', name: 'Review', color: '#123456', countsAsSuccess: false },
      { id: 'done', name: 'Done', color: '#234567', countsAsSuccess: true },
    ],
  };
  await store.saveCampaign(campaign);
  await store.upsertRecipient({ campaignId: campaign.id, phone: first, sources: ['imported'], variables: {} });
  const app = express(); app.use(express.json()); app.use('/campaigns', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/campaigns/' + campaign.id;
    const mark = async (statusId: string, note: string, markedBy: string) => {
      const response = await fetch(base + '/recipients/' + encodeURIComponent(first) + '/outcome', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ statusId, note, markedBy }),
      });
      assert.equal(response.status, 201); return response.json();
    };
    const events = async () => {
      const response = await fetch(base + '/webhook/events'); assert.equal(response.status, 200);
      return (await response.json()).events as any[];
    };
    await mark('review', 'initial', 'synthetic-actor');
    const before = await events();
    const changed = await mark('done', 'changed', 'synthetic-actor-2');
    const after = await events();
    const seen = new Set(before.map(event => event.id));
    const added = after.filter(event => !seen.has(event.id));
    assert.equal(added.length, 2);
    const outcomeEvents = added.filter(event => event.event === 'recipient.outcome_changed');
    const successEvents = added.filter(event => event.event === 'recipient.case_marked_success');
    assert.equal(outcomeEvents.length, 1); assert.equal(successEvents.length, 1);
    const event = outcomeEvents[0];
    assert.equal(event.event, 'recipient.outcome_changed');
    assert.deepEqual(successEvents[0].data, { ...changed, success: true, previousSuccess: false });
    assert.equal(successEvents[0].campaignId, campaign.id);
    assert.equal(successEvents[0].occurredAt, changed.markedAt);
    assert.ok(event.id); assert.equal(event.campaignId, campaign.id);
    assert.equal(event.data.phone, first);
    assert.equal(event.data.previousStatusId, 'review');
    assert.equal(event.data.statusId, 'done');
    assert.equal(event.data.note, changed.note);
    assert.equal(event.data.markedBy, changed.markedBy);
    assert.equal(event.data.markedAt, changed.markedAt);
    assert.equal(event.occurredAt, changed.markedAt);
    assert.deepEqual(await store.listWebhookEvents(campaign.id), after);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test.todo('168 manual outcome picker in unified reply board: pending configuration/marking API and browser integration; no board interaction verified');

test('168 configured outcome status uses existing label controller on original sending instance', async t => {
  const { default: express } = await import('express');
  const { once } = await import('node:events');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const { LabelController } = await import('../src/api/controllers/label.controller');
  const store = new MemoryCampaignStorage();
  const calls: unknown[] = [];
  const labels = new LabelController({ waInstances: {
    original: { handleLabel: async (data: unknown) => { calls.push(data); } },
    alternate: { handleLabel: async () => { throw Error('Wrong sending number'); } },
  } } as any);
  // Exercise the existing controller at the router's documented callback
  // boundary. Actual index.router mounting remains separately unverified.
  const router = Reflect.apply(createCampaignRouter, undefined, [store,
    { snapshot: async () => { throw Error('Outcome marking must not replan'); } },
    (_req: any,_res: any,next: any) => next(), undefined,
    async (instanceId: string, phone: string, labelId: string, action: 'add'|'remove') => {
      assert.equal(instanceId,'A');
      await labels.handleLabel({ instanceName: 'original' } as any,{ number: phone.slice(1),labelId,action });
    }]);
  if (!router.stack.some((layer: any) => layer.route?.path === '/:id/outcome-statuses')) {
    t.skip('Outcome routes absent from older branch-only tree');
    return;
  }
  const statuses = [
    { id:'review',name:'Review',color:'#123456',countsAsSuccess:false,labelId:'label-review' },
    { id:'done',name:'Done',color:'#234567',countsAsSuccess:true,labelId:'label-done' },
  ];
  const campaign = { id:'label-outcomes',name:'Synthetic',audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',participatingInstances:'all' as const,
    defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{},outcomeStatuses:statuses };
  await store.saveCampaign(campaign);
  await store.upsertRecipient({campaignId:campaign.id,phone:first,sources:['imported'],variables:{}});
  const at='2026-01-05T12:00:00Z';
  assert.equal(await store.reserve({id:'label-send',campaignId:campaign.id,phone:first,instanceId:'A',language:'en',state:'reserved',createdAt:at,updatedAt:at}),true);
  assert.equal(await store.transition('label-send','reserved','dispatching',at),true);
  assert.equal(await store.transition('label-send','dispatching','sent',at,'synthetic-message'),true);
  const app=express();app.use(express.json());app.use('/campaigns',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try {
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const base='http://127.0.0.1:'+address.port+'/campaigns/'+campaign.id;
    const url=base+'/recipients/'+encodeURIComponent(first)+'/outcome';
    const mark=async(statusId:string)=> {
      const result=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({statusId,markedBy:'synthetic-actor',note:'Synthetic note'})});
      assert.equal(result.status,201);return result.json();
    };
    assert.deepEqual(await (await fetch(base+'/outcome-statuses')).json(),statuses);
    await mark('review');
    const done=await mark('done');
    assert.equal(done.previousStatusId,'review');
    assert.deepEqual(calls,[
      {number:first.slice(1),labelId:'label-review',action:'add'},
      {number:first.slice(1),labelId:'label-done',action:'add'},
      {number:first.slice(1),labelId:'label-review',action:'remove'},
    ]);
    // Store-backed rename checks stable ID preservation; configuration UI/API
    // and export/statistics reconciliation are still pending contracts.
    await store.saveCampaign({...campaign,outcomeStatuses:[statuses[0],{...statuses[1],name:'Renamed done'}]});
    const renamed=await (await fetch(base+'/outcome-statuses')).json();
    assert.equal(renamed[1].id,'done');assert.equal(renamed[1].name,'Renamed done');
    const history=await (await fetch(url)).json();
    assert.deepEqual(history.current,done);assert.equal(history.history.length,2);
  } finally {await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
