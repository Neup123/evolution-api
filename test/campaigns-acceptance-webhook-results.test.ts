import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';

// #168 morning package, comments 8019952686, 8020023625, 8020431082.
// Exercise existing webhook pipeline and actual results endpoints when wired.
// These adapter shapes describe observations, not new production interfaces.
type Row = { phone: string; language: string; instanceId: string; sendStatus: string; replied: boolean; optedOut: boolean; statusId: string; statusName: string; note: string; markedBy: string; markedAt: string };
type Counts = { recipients: number; sent: number; failed: number; replied: number; optOuts: number; successes: number; replyRate: number; optOutRate: number; successRate: number };
type Delivery = { event: string; key: string; body: string; signature: string; at: number; status: number };
type H = {
  runEvents(webhook: boolean): Promise<{ sends: number; deliveries: Delivery[]; log: { key: string; attempts: number; statusCodes: number[]; lastError: string | null }[] }>;
  csv(): Promise<Row[]>; json(): Promise<Row[]>;
  stats(): Promise<Counts & { byNumber: Record<string, Counts>; byLanguage: Record<string, Counts> }>;
  statuses(): Promise<{ id: string; countsAsSuccess: boolean }[]>;
};
const pending = 'Campaign webhook existing-pipeline integration, delivery-log API, CSV/JSON export and stats routes missing from acceptance base';
async function fixture(): Promise<H> { throw Error(pending); }
const secret = 'synthetic-only-signing-secret';
test('168 webhook logical event identity, retry backoff, HMAC and delivery log', { todo: pending }, async () => {
  const h = await fixture();
  // Fixture generates each event once, including a supported delivery receipt;
  // receiver returns 503 twice for recipient.sent then 200.
  const result = await h.runEvents(true);
  assert.ok(result.sends > 0);
  const names = ['recipient.sent','recipient.failed','recipient.delivered','recipient.reply_received','recipient.opt_out','recipient.outcome_changed','campaign.started','campaign.paused','campaign.completed'];
  assert.deepEqual([...new Set(result.deliveries.map(d => d.event))].sort(), names.sort());
  for (const name of names) {
    const attempts = result.deliveries.filter(d => d.event === name);
    assert.equal(new Set(attempts.map(d => d.key)).size, 1);
    assert.ok(attempts[0].key);
    assert.equal(attempts.length, name === 'recipient.sent' ? 3 : 1);
    for (const d of attempts) {
      // Adapter strips only documented signature encoding/prefix.
      assert.equal(d.signature, createHmac('sha256', secret).update(d.body).digest('hex'));
      const payload = JSON.parse(d.body);
      assert.ok(payload.campaignId);
      if (name.startsWith('recipient.')) {
        assert.ok(payload.phone); assert.ok(payload.instanceId); assert.ok(payload.language);
      }
    }
    const log = result.log.find(l => l.key === attempts[0].key);
    assert.ok(log);
    assert.equal(log.attempts, attempts.length);
    assert.deepEqual(log.statusCodes, attempts.map(d => d.status));
  }
  assert.equal(new Set(result.deliveries.map(d => d.key)).size, names.length);
  const retry = result.deliveries.filter(d => d.event === 'recipient.sent');
  assert.deepEqual(retry.map(d => d.status), [503,503,200]);
  assert.ok(retry[1].at > retry[0].at);
  assert.ok(retry[2].at - retry[1].at >= 2 * (retry[1].at - retry[0].at));
});
test('168 optional webhook absent does not change sending', async () => {
  const { CampaignDispatcher } = await import('../src/campaigns/dispatch');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const store = new MemoryCampaignStorage();
  const campaign = {
    id:'no-webhook',name:'Synthetic without webhook',
    audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',
    participatingInstances:'all' as const,defaultDailyCap:10,routingRules:[],
    cooldownDays:14,optOutKeywords:{},
  };
  await store.saveCampaign(campaign);
  assert.equal((await store.getCampaign(campaign.id))?.webhook,undefined);
  const phone='+12025550123';
  const recipient={campaignId:campaign.id,phone,sources:['imported'] as const,variables:{},timezone:'UTC'};
  await store.upsertRecipient(recipient);
  assert.equal(await store.transitionLifecycle(campaign.id,'draft','start'),true);
  const calls:unknown[]=[];
  const dispatcher=new CampaignDispatcher(store,{
    send:async(instance,number,template)=>{
      calls.push({instance,number,template});
      return {messageId:'synthetic-ack'};
    },
  },{startHour:9,endHour:17,minimumIntervalMs:0,jitterMs:0,failureThreshold:2,breakerPauseMs:60000,isShabbat:()=>false},
    ()=>new Date('2026-01-05T12:00:00Z'),()=>0);
  const result=await dispatcher.dispatch(campaign,recipient,{region:'+1'},[
    {id:'A',connected:true,campaignsAllowed:true,region:'+1',languages:['en'],usedToday:0},
  ]);
  assert.equal(result,'sent');
  assert.deepEqual(calls,[{instance:'A',number:phone,template:{text:'Synthetic'}}]);
  const records=await store.listSends(campaign.id);
  assert.equal(records.length,1);
  assert.equal(records[0].state,'sent');
  assert.equal(records[0].messageId,'synthetic-ack');
  // No delivery log is exposed on this base. Absence of webhook attempts
  // is a separate pending integration assertion, not an invented empty log.
});
test.todo('168 optional webhook absent: verify zero delivery attempts and zero delivery-log rows once campaign webhook pipeline is wired');
test('168 actual CSV and JSON one row per recipient, totals and breakdowns reconcile', async t => {
  const { default: express } = await import('express');
  const { once } = await import('node:events');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const store = new MemoryCampaignStorage();
  const router = createCampaignRouter(store, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }),
  }, (_req,_res,next) => next());
  if (!router.stack.some(layer => layer.route?.path === '/:id/results')) {
    t.skip('Older branch-only tree lacks results and statistics routes');
    return;
  }
  const campaign = {
    id:'results', name:'Synthetic results', audience:{sources:['imported'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'},el:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',
    participatingInstances:'all' as const,defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{},
    outcomeStatuses:[{id:'custom',name:'Reviewed',color:'#123456',countsAsSuccess:true}],
  };
  await store.saveCampaign(campaign);
  const phones=Array.from({length:6},(_,n)=>'+120255501'+(23+n));
  const at='2026-01-05T12:00:00.000Z', later='2026-01-05T13:00:00.000Z';
  for (const [n,phone] of phones.entries()) {
    const language=n%2?'el':'en',instanceId=n%2?'B':'A';
    await store.upsertRecipient({campaignId:campaign.id,phone,sources:['imported'],variables:{},explicitLanguage:language});
    if(n===0)continue;
    const id='send-'+n;
    assert.equal(await store.reserve({id,campaignId:campaign.id,phone,instanceId,language,state:'reserved',createdAt:at,updatedAt:at}),true);
    assert.equal(await store.transition(id,'reserved','dispatching',at),true);
    if(n===1)assert.equal(await store.transition(id,'dispatching','failed',at),true);
    else {
      assert.equal(await store.transition(id,'dispatching','sent',at,'message-'+n),true);
      if(n===3)assert.equal(await store.transition(id,'sent','delivered',later),true);
      if(n===4) {
        assert.equal(await store.transition(id,'sent','replied',later),true);
        await store.saveReply({id:'reply',campaignId:campaign.id,phone,instanceId,messageId:'reply-message',direction:'inbound',text:'Synthetic reply',createdAt:later});
      }
    }
    if(n===5)await store.optOut({phone,sourceCampaignId:campaign.id,optedOutAt:later});
  }
  const app=express();app.use(express.json());app.use('/campaigns',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try {
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const base='http://127.0.0.1:'+address.port+'/campaigns/'+campaign.id;
    const mark=await fetch(base+'/recipients/'+encodeURIComponent(phones[4])+'/outcome',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({statusId:'custom',markedBy:'synthetic-actor',note:'Reviewed, "confirmed"'})});
    assert.equal(mark.status,201);
    const marked=await mark.json();
    const before=await store.listSends(campaign.id);
    const response=await fetch(base+'/results?format=json');assert.equal(response.status,200);
    const rows=(await response.json()).rows as any[];
    assert.equal(rows.length,6);assert.deepEqual(rows.map(row=>row.phone).sort(),phones);
    assert.deepEqual(rows.map(row=>row.sendStatus),['pending','failed','sent','delivered','replied','sent']);
    assert.equal(rows[4].replied,true);assert.equal(rows[4].firstReplyAt,later);
    assert.equal(rows[5].optedOut,true);assert.equal(rows[5].optedOutAt,later);
    assert.equal(rows[4].outcomeStatusId,'custom');assert.equal(rows[4].outcomeStatusName,'Reviewed');
    assert.equal(rows[4].note,marked.note);assert.equal(rows[4].markedBy,marked.markedBy);assert.equal(rows[4].markedAt,marked.markedAt);
    const csvResponse=await fetch(base+'/results?format=csv');assert.equal(csvResponse.status,200);
    assert.match(csvResponse.headers.get('content-type')??'',/text\/csv/);
    const [header,...lines]=(await csvResponse.text()).split('\r\n');
    const columns=header.split(',');
    assert.deepEqual(columns,Object.keys(rows[0]));
    // Parse quoted CSV independently, including embedded commas and quotes.
    const decoded=lines.map(line=>{
      const cells=[...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(match=>match[1].replace(/""/g,'"'));
      assert.equal(cells.length,columns.length);
      return Object.fromEntries(columns.map((column,n)=>[column,cells[n]]));
    });
    assert.equal(decoded.length,rows.length);
    for(const [n,row] of rows.entries())for(const column of columns){
      // CSV formula-injection guard intentionally prefixes phone numbers.
      const raw=String(row[column]??'');
      assert.equal(decoded[n][column],typeof row[column]==='string'&&/^[\s]*[=+@-]/.test(raw)?"'"+raw:raw);
    }
    const statsResponse=await fetch(base+'/stats');assert.equal(statsResponse.status,200);
    const stats=await statsResponse.json();
    const check=(actual:Counts,items:any[])=>{
      const replied=items.filter(r=>r.replied).length,optOuts=items.filter(r=>r.optedOut).length;
      const successes=items.filter(r=>r.outcomeStatusId==='custom').length;
      assert.equal(actual.recipients,items.length);
      assert.equal(actual.sent,items.filter(r=>['sent','delivered','read','replied'].includes(r.sendStatus)).length);
      assert.equal(actual.failed,items.filter(r=>r.sendStatus==='failed').length);
      assert.equal(actual.replied,replied);assert.equal(actual.optOuts,optOuts);assert.equal(actual.successes,successes);
      for(const [rate,count] of [[actual.replyRate,replied],[actual.optOutRate,optOuts],[actual.successRate,successes]])
        assert.ok(Math.abs(100*rate-(items.length?100*count/items.length:0))<=0.01);
    };
    check(stats.totals,rows);
    assert.equal(stats.totals.sent,4);assert.equal(stats.totals.failed,1);
    assert.equal(stats.totals.replied,1);assert.equal(stats.totals.optOuts,1);assert.equal(stats.totals.successes,1);
    for(const [field,buckets] of [['instanceId',stats.byInstance],['language',stats.byLanguage]] as const){
      assert.deepEqual(new Set(buckets.map((b:any)=>b[field])),new Set(rows.map(r=>r[field])));
      for(const bucket of buckets)check(bucket,rows.filter(r=>r[field]===bucket[field]));
    }
    assert.equal(stats.outcomes.find((s:any)=>s.statusId==='custom').count,1);
    assert.deepEqual(await store.listSends(campaign.id),before);
  } finally {await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
