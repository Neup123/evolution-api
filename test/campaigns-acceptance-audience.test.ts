import assert from 'node:assert/strict';
import { test } from 'node:test';

// Issue #168, criteria 1–3 and 8: end-to-end audience and planning contract.
// HTTP import path is proposed; actual router contract takes precedence.
// No synthetic implementation of audience selection or planning is allowed.
type Phone = string;
type Audience = 'AND' | 'OR';
type Assignment = { phone: Phone; instanceId?: string; excluded?: string };
type Attempt = { phone: Phone; instanceId: string };
type Harness = {
  importRecipients(phones: Phone[], key: string): Promise<number>;
  preview(): Promise<Assignment[]>;
  addContact(instanceId: string, phone: Phone, hasConversation: boolean): Promise<void>;
  addSender(instanceId: string, region: string, dailyCap: number): Promise<void>;
  start(key: string): Promise<void>;
  reservations(): Promise<unknown[]>;
  attempts: Attempt[];
};

const shared = '+12025550123';
const importedOnly = '+12025550124';
const contactOnly = '+12025550125';
const later = '+12025550126';
const unrelated = '+12025550127';

// Required seed: actual campaign router, storage, contact discovery adapter,
// worker and controllable synthetic transport. Campaign audience combines
// imported and contacts; sender A is +30, sender B is +1 unless a scenario
// requests only A initially. No real network or WhatsApp contacts.
// Contact fixture injection must feed the real discovery adapter, rather than
// supplying a precomputed audience or a previousInstanceId to the engine.
async function integration(_combine: Audience, _onlyA = false): Promise<Harness> {
  throw new Error('Pending POST /campaigns/:id/recipients/import (proposed), actual contact/conversation discovery and POST /campaigns/:id/start worker wiring');
}

const pendingAudience = 'Missing recipient import endpoint POST /campaigns/:id/recipients/import (proposed path) and actual contact discovery integration';
const pendingWorker = 'Missing POST /campaigns/:id/start to dispatch worker integration';

for (const combine of ['AND', 'OR'] as const) {
  test('168.1–2 HTTP import and existing contacts produce exact ' + combine + ' audience and one send per phone',
    { todo: pendingAudience + '; ' + pendingWorker }, async () => {
      const h = await integration(combine);
      await h.addContact('A', shared, false);
      await h.addContact('B', shared, false);
      await h.addContact('B', contactOnly, false);
      const status = await h.importRecipients([shared, shared, '1 202 555 0123', importedOnly], 'import-one');
      assert.ok(status >= 200 && status < 300);
      const expected = combine === 'AND' ? [shared] : [shared, importedOnly, contactOnly].sort();
      const plan = await h.preview();
      assert.deepEqual(plan.map(row => row.phone).sort(), expected);
      assert.equal(plan.some(row => row.phone === unrelated), false);
      assert.deepEqual(await h.reservations(), []);
      await h.start('start-one');
      assert.deepEqual(h.attempts.map(row => row.phone).sort(), expected);
      assert.equal(h.attempts.filter(row => row.phone === shared).length, 1);
    });
}

test('168.3 previous conversation context from planning source survives preview and actual dispatch', async()=>{
  const {CoreCampaignPlanningSource}=await import('../src/campaigns/planning-source');
  const {createCampaignRouter}=await import('../src/campaigns/router');
  const {CampaignDispatcher}=await import('../src/campaigns/dispatch');
  const {MemoryCampaignStorage}=await import('../src/campaigns/storage');
  const {default:express}=await import('express');
  const {once}=await import('node:events');
  const store=new MemoryCampaignStorage();
  const campaign={id:'sticky-source',name:'Synthetic',audience:{sources:['imported','contacts'] as const,combine:'OR' as const},
    templates:{en:{text:'Synthetic'}},variableDefaults:{},fallbackLanguage:'en',participatingInstances:'all' as const,
    defaultDailyCap:10,routingRules:[],cooldownDays:14,optOutKeywords:{}};
  await store.saveCampaign(campaign);
  const recipient={campaignId:campaign.id,phone:shared,sources:['imported'] as const,variables:{},timezone:'UTC'};
  await store.upsertRecipient(recipient);
  const contextCalls:string[]=[];
  const source=new CoreCampaignPlanningSource({
    instance:{findMany:async()=>[{id:'A',name:'original'},{id:'B',name:'regional'}]},
    contact:{findMany:async()=>[{remoteJid:shared.slice(1)+'@s.whatsapp.net'}]},
    chat:{findMany:async()=>[{remoteJid:shared.slice(1)+'@s.whatsapp.net'}]},
  } as any,()=>true,async id=>({campaignsAllowed:true,region:id==='A'?'+30':'+1',languages:['en'],usedToday:0}),
    async phone=>{contextCalls.push(phone);return {region:'+1',previousInstanceId:'A'};});
  const app=express();app.use('/campaigns',createCampaignRouter(store,source,(_req,_res,next)=>next()));
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const response=await fetch('http://127.0.0.1:'+address.port+'/campaigns/'+campaign.id+'/preview');
    assert.equal(response.status,200);
    const plan=(await response.json()).assignments;
    assert.equal(plan.length,1);assert.equal(plan[0].phone,shared);assert.equal(plan[0].instanceId,'A');
    assert.deepEqual(contextCalls,[shared]);assert.deepEqual(await store.listSends(campaign.id),[]);
    assert.equal(await store.transitionLifecycle(campaign.id,'draft','start'),true);
    const snapshot=await source.snapshot(campaign);
    const context=snapshot.contexts.get(shared);assert.ok(context);
    const attempts:Attempt[]=[];
    const dispatcher=new CampaignDispatcher(store,{send:async(instanceId,phone)=>{
      attempts.push({instanceId,phone});return {messageId:'synthetic-ack'};
    }},{startHour:9,endHour:17,minimumIntervalMs:0,jitterMs:0,failureThreshold:2,breakerPauseMs:60000,isShabbat:()=>false},
      ()=>new Date('2026-01-05T12:00:00Z'),()=>0);
    assert.equal(await dispatcher.dispatch(campaign,recipient,context,snapshot.senders),'sent');
    assert.deepEqual(attempts,[{phone:shared,instanceId:'A'}]);
    assert.equal((await store.listSends(campaign.id))[0].instanceId,'A');
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

test('168.3 previous conversation on A wins over region-matched B in preview and actual send',
  { todo: pendingAudience + '; missing previous conversation discovery; ' + pendingWorker }, async () => {
    const h = await integration('OR');
    await h.addContact('A', shared, true);
    await h.importRecipients([shared], 'import-sticky');
    const plan = await h.preview();
    assert.equal(plan.find(row => row.phone === shared)?.instanceId, 'A');
    await h.start('start-sticky');
    assert.deepEqual(h.attempts.filter(row => row.phone === shared), [{ phone: shared, instanceId: 'A' }]);
  });

test('168.8 preview does not lock audience or assignments; subsequent API additions and sender participate',
  { todo: pendingAudience + '; ' + pendingWorker }, async () => {
    // Fixture A starts with daily cap 1; newly added B has cap 3.
    const h = await integration('OR', true);
    await h.importRecipients([shared, importedOnly], 'import-before-preview');
    const before = await h.preview();
    assert.deepEqual(before.map(row => row.phone).sort(), [shared, importedOnly].sort());
    assert.equal(before.filter(row => row.instanceId).length, 1);
    assert.deepEqual(await h.reservations(), []);
    assert.deepEqual(h.attempts, []);
    await h.addSender('B', '+1', 3);
    const status = await h.importRecipients([later], 'import-after-preview');
    assert.ok(status >= 200 && status < 300);
    await h.addContact('B', contactOnly, false);
    // Deliberately do not request another preview: start itself must replan.
    await h.start('start-after-preview');
    assert.deepEqual(h.attempts.map(row => row.phone).sort(), [shared, importedOnly, later, contactOnly].sort());
    assert.ok(h.attempts.some(row => row.instanceId === 'B'));
    assert.equal(h.attempts.filter(row => row.instanceId === 'A').length, 1);
  });

test('168 existing contacts and chats feed actual planning source and AND/OR selection', async () => {
  const { CoreCampaignPlanningSource } = await import('../src/campaigns/planning-source');
  const { planCampaign } = await import('../src/campaigns/distribution');
  const { MemoryCampaignStorage } = await import('../src/campaigns/storage');
  const jid = (phone: string) => phone.slice(1) + '@s.whatsapp.net';
  const contacts = [{ remoteJid: jid(shared) }, { remoteJid: jid(contactOnly) }, { remoteJid: '12345@lid' }];
  const chats = [{ remoteJid: jid(shared) }, { remoteJid: jid(contactOnly) }, { remoteJid: '12345@g.us' }];
  const reads: string[] = [];
  const contexts: string[] = [];
  const repository = {
    instance: { findMany: async () => [{ id: 'A', name: 'original' }, { id: 'B', name: 'regional' }] },
    contact: { findMany: async () => { reads.push('contact'); return structuredClone(contacts); } },
    chat: { findMany: async () => { reads.push('chat'); return structuredClone(chats); } },
  };
  const source = new CoreCampaignPlanningSource(repository as any, () => true,
    async id => ({ campaignsAllowed: true, region: id === 'A' ? '+30' : '+1', languages: ['en'], usedToday: 0 }),
    async phone => { contexts.push(phone); return { region: '+1', ...(phone === shared ? { previousInstanceId: 'A' } : {}) }; });
  for (const combine of ['AND', 'OR'] as const) {
    const campaign = {
      id: 'core-' + combine, name: 'Synthetic', audience: { sources: ['imported', 'contacts'] as ('imported'|'contacts')[], combine },
      templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all' as const,
      defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: { en: ['STOP'] },
    };
    const storage = new MemoryCampaignStorage();
    await storage.saveCampaign(campaign);
    for (const phone of [shared, shared, importedOnly]) await storage.upsertRecipient({
      campaignId: campaign.id, phone, sources: ['imported'], variables: {},
    });
    const snapshot = await source.snapshot(campaign);
    assert.deepEqual(snapshot.recipients.map(r => r.phone).sort(), [shared, contactOnly].sort());
    const before = await storage.listRecipients(campaign.id);
    const plan = planCampaign(campaign, [...before, ...snapshot.recipients], snapshot.contexts, snapshot.senders, new Date());
    assert.deepEqual(plan.map(r => r.phone).sort(), combine === 'AND' ? [shared] : [shared, importedOnly, contactOnly].sort());
    assert.equal(plan.find(r => r.phone === shared)?.instanceId, 'A');
    assert.deepEqual(await storage.listRecipients(campaign.id), before);
    assert.deepEqual(await storage.listSends(campaign.id), []);
    assert.deepEqual(snapshot.senders.map(s => s.usedToday), [0,0]);
  }
  assert.deepEqual(reads.sort(), ['chat','chat','contact','contact']);
  assert.deepEqual(contexts.sort(), [shared,shared,contactOnly,contactOnly].sort());
});
