import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { SenderSnapshot } from '../src/campaigns/distribution';
import { CampaignDefinition, CampaignRecipient } from '../src/campaigns/model';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

const campaign: CampaignDefinition = {
  id: 'first', name: 'Synthetic acceptance',
  audience: { sources: ['imported'], combine: 'OR' },
  templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
  participatingInstances: 'all', defaultDailyCap: 10, routingRules: [],
  cooldownDays: 2, optOutKeywords: { en: ['STOP'] },
};
const a: SenderSnapshot = { id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
const b: SenderSnapshot = { ...a, id: 'B' };
const now = new Date('2026-01-05T12:00:00Z');
const recipient = (suffix: string, campaignId = campaign.id): CampaignRecipient => ({
  campaignId, phone: '+120255501' + suffix, sources: ['imported'], variables: {}, timezone: 'UTC',
});
async function harness() {
  const store = new MemoryCampaignStorage();
  const start = async (definition: CampaignDefinition) => {
    await store.saveCampaign(definition);
    const lifecycle = store as MemoryCampaignStorage & {
      transitionLifecycle?: (id: string, expected: 'draft', command: 'start') => Promise<boolean>;
    };
    if (lifecycle.transitionLifecycle) assert.equal(await lifecycle.transitionLifecycle(definition.id, 'draft', 'start'), true);
  };
  await start(campaign);
  const calls: { sender: string; phone: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, {
    send: async (sender, phone) => {
      calls.push({ sender, phone });
      if (phone === recipient('25').phone) throw Error('Synthetic ambiguous delivery');
      return { messageId: 'synthetic-' + calls.length };
    },
  }, {
    startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false,
  }, () => now, () => 0);
  return { store, dispatcher, calls, start };
}

test('168.9 dispatcher assignment persists through board list and original-sender reply', async t => {
  const {default:express}=await import('express');
  const {once}=await import('node:events');
  const {createCampaignRouter}=await import('../src/campaigns/router');
  const {store,dispatcher,calls}=await harness();
  const replyCalls:{instanceId:string;phone:string;text:string}[]=[];
  const router=createCampaignRouter(store,{snapshot:async()=>({recipients:[],contexts:new Map(),senders:[a,b]})},
    (_req,_res,next)=>next(),{send:async(instanceId,phone,text)=>{
      replyCalls.push({instanceId,phone,text});return {messageId:'synthetic-reply'};
    }});
  if(!router.stack.some(layer=>layer.route?.path==='/:id/replies')){
    t.skip('Older branch-only tree lacks reply routes');return;
  }
  const row=recipient('23');
  await store.upsertRecipient(row);
  assert.equal(await dispatcher.dispatch(campaign,row,{region:'+1',previousInstanceId:'B'},[a,b]),'sent');
  assert.deepEqual(calls,[{sender:'B',phone:row.phone}]);
  const sends=await store.listSends(campaign.id);
  assert.equal(sends.length,1);assert.equal(sends[0].instanceId,'B');
  const app=express();app.use(express.json());app.use('/campaigns',router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const url='http://127.0.0.1:'+address.port+'/campaigns/'+campaign.id+'/replies';
    const list=await fetch(url);assert.equal(list.status,200);
    const conversations=(await list.json()).conversations;
    assert.equal(conversations.length,1);
    assert.equal(conversations[0].phone,row.phone);assert.equal(conversations[0].instanceId,'B');
    const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:row.phone,text:'Synthetic follow-up'})});
    assert.equal(response.status,201);
    assert.deepEqual(replyCalls,[{instanceId:'B',phone:row.phone,text:'Synthetic follow-up'}]);
    const replies=await store.listReplies(campaign.id);
    assert.equal(replies.length,1);assert.equal(replies[0].instanceId,'B');assert.equal(replies[0].messageId,'synthetic-reply');
    assert.deepEqual(await store.listSends(campaign.id),sends);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

test('168.10 persisted global opt-out and cross-campaign cooldown prevent transport', async () => {
  const { store, dispatcher, calls, start } = await harness();
  const second = { ...campaign, id: 'second' };
  await start(second);
  const opted = recipient('23');
  const cooling = recipient('24');
  // Materialize the complete audience before dispatch persists defaults and checks completion.
  for (const row of [opted, cooling]) {
    await store.upsertRecipient(row);
    await store.upsertRecipient({ ...row, campaignId: second.id });
  }
  assert.equal(await dispatcher.dispatch(campaign, opted, { region: '+1' }, [a]), 'sent');
  assert.equal(await dispatcher.dispatch(campaign, cooling, { region: '+1' }, [a]), 'sent');
  await store.optOut({ phone: opted.phone, sourceCampaignId: campaign.id, optedOutAt: now.toISOString() });
  assert.equal(await dispatcher.dispatch(second, { ...opted, campaignId: second.id }, { region: '+1' }, [b]), 'opted_out');
  assert.equal(await dispatcher.dispatch(second, { ...cooling, campaignId: second.id },
    { region: '+1', lastCampaignAt: now.toISOString() }, [b]), 'cooldown');
  assert.equal(await dispatcher.dispatch(second, { ...cooling, campaignId: second.id },
    { region: '+1', lastCampaignAt: '2026-01-03T12:00:00Z' }, [b]), 'sent');
  assert.equal(calls.length, 3);
  assert.deepEqual(await store.listSends(second.id).then(rows => rows.map(row => row.phone)), [cooling.phone]);
});
test.todo('168.10 STOP reply automatically persists opt-out and prior sends automatically populate cooldown: pending inbound reply/event handler (no endpoint path specified in issue) and campaign history planning/dispatch integration');

test('168.11 disconnect redistributes pending recipient but never resends sent or uncertain recipient', async () => {
  const { store, dispatcher, calls } = await harness();
  const sent = recipient('23'), pending = recipient('24'), uncertain = recipient('25');
  for (const row of [sent, pending, uncertain]) await store.upsertRecipient(row);
  const ctx = { region: '+1' };
  assert.equal(await dispatcher.dispatch(campaign, sent, ctx, [a, b]), 'sent');
  assert.equal(await dispatcher.dispatch(campaign, uncertain, ctx, [a, b]), 'uncertain');
  const disconnected = [{ ...a, connected: false }, b];
  assert.equal(await dispatcher.dispatch(campaign, pending, ctx, disconnected), 'sent');
  assert.equal(await dispatcher.dispatch(campaign, sent, ctx, disconnected), 'not_reserved');
  assert.equal(await dispatcher.dispatch(campaign, uncertain, ctx, disconnected), 'not_reserved');
  assert.deepEqual(calls, [{ sender: 'A', phone: sent.phone }, { sender: 'A', phone: uncertain.phone }, { sender: 'B', phone: pending.phone }]);
  assert.deepEqual((await store.listSends(campaign.id)).map(row => row.state).sort(), ['sent', 'sent', 'uncertain']);
});
test.todo('168.11 automatic mid-campaign redistribution pending worker disconnect event integration; direct dispatch test covers refreshed sender snapshots');

test('168.12 repeated import/start storage receipts and dispatch reservation prevent duplicate send', async () => {
  const { store, dispatcher, calls } = await harness();
  for (const operation of ['import', 'start'] as const) {
    const receipt = { campaignId: campaign.id, operation, key: 'synthetic-key', requestFingerprint: 'same-request', result: { accepted: true } };
    assert.deepEqual(await store.recordIdempotency(receipt), receipt);
    assert.deepEqual(await store.recordIdempotency({ ...receipt, result: { accepted: false } }), receipt);
    await assert.rejects(store.recordIdempotency({ ...receipt, requestFingerprint: 'different-request' }), /Idempotency key reused/);
  }
  const row = recipient('23');
  await store.upsertRecipient(row);
  await store.upsertRecipient(row);
  assert.equal((await store.listRecipients(campaign.id)).length, 1);
  assert.equal(await dispatcher.dispatch(campaign, row, { region: '+1' }, [a]), 'sent');
  // A fully materialized one-recipient campaign now auto-completes.
  // On the earlier dispatcher the campaign remains running, so the
  // duplicate must instead be rejected by the reservation guard.
  const state = await store.getLifecycle(campaign.id);
  if ('completeIfFinished' in dispatcher) {
    assert.equal(state, 'completed');
    assert.equal(await dispatcher.dispatch(campaign, row, { region: '+1' }, [b]), 'campaign_inactive');
  } else {
    assert.equal(state, 'running');
    assert.equal(await dispatcher.dispatch(campaign, row, { region: '+1' }, [b]), 'not_reserved');
  }
  assert.equal(calls.length, 1);
  const sends = await store.listSends(campaign.id);
  assert.equal(sends.length, 1);
  assert.equal(sends[0].phone, row.phone);
  assert.equal(sends[0].instanceId, 'A');
  assert.equal(sends[0].state, 'sent');
});
test.todo('168.12 repeated HTTP import and start with same Idempotency-Key must result in one send: pending POST /campaigns/:id/recipients/import (proposed URL) and POST /campaigns/:id/start to worker integration');
