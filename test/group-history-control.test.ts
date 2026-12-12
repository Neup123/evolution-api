import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateHistoryImport, validateHistoryPolicy, requireHistoryMembership, prepareHistoryImport, dispatchHistoryOnce } from '../src/utils/group-history-control.ts';
import type { HistoryImportLedger, ImportRecord } from '../src/utils/group-history-control.ts';
const request = { groupJid: '12@g.us', messageId: 'local-id', confirm: true };
const selection = validateHistoryImport(request);
const now = 2000000;
const self = ['123@lid'];
const bytes = new Uint8Array(32);
const bundle = { directPath: '/v/t62/fixture', url: 'https://untrusted.invalid', messageHistoryMetadata: { historyReceivers: ['123:3@lid'], messageCount: 1 }, mediaKey: bytes, fileSha256: bytes, fileEncSha256: bytes };
const row = { id: 'local-id', instanceId: 'i', key: { remoteJid: '12@g.us', id: 'bundle', fromMe: false, participant: '456@lid' }, messageTimestamp: now - 60, message: { messageHistoryBundle: bundle } };
const hydrate = (value: unknown) => { if (!(value instanceof Uint8Array) || value.length !== 32) throw Error('bad bytes'); return value; };
const prepare = (value: unknown) => prepareHistoryImport(value, selection, 'i', self, hydrate, now);
test('requires confirmation, exact group/instance and valid policy', () => {
  assert.throws(() => validateHistoryImport({...request,confirm:false}));
  assert.throws(() => validateHistoryImport({...request,groupJid:'x@g.us'}));
  for (const enabled of [true,false]) assert.deepEqual(validateHistoryPolicy({groupJid:'12@g.us',kind:'default-share',enabled,confirm:true}),{groupJid:'12@g.us',kind:'default-share',enabled});
  for (const mode of ['admin_share','all_member_share']) assert.equal(validateHistoryPolicy({groupJid:'12@g.us',kind:'member-share-mode',mode,confirm:true}).kind,'member-share-mode');
  assert.throws(() => validateHistoryPolicy({groupJid:'12@g.us',kind:'default-share',enabled:'true',confirm:true}));
  assert.throws(() => prepare({...row,instanceId:'other'}));
  assert.throws(() => prepare({...row,key:{...row.key,remoteJid:'13@g.us'}}));
});
test('current membership and domain-specific identities', () => {
  assert.deepEqual(requireHistoryMembership([{id:'123@lid',admin:'admin'}],['123:4@lid'],true),self);
  assert.deepEqual(requireHistoryMembership([{id:'123@lid'}],self,false),self);
  assert.throws(() => requireHistoryMembership([{id:'123@lid'}],self,true));
  assert.throws(() => requireHistoryMembership([{id:'123@s.whatsapp.net'}],self,false));
});
test('received bundle scope, expiry, size, bytes, host stripping', () => {
  const prepared = prepare(row);
  assert.equal(prepared.bundleId,'bundle');
  assert.equal('url' in prepared.message.message.messageHistoryBundle,false);
  assert.equal(prepared.message.message.messageHistoryBundle.mediaKey,bytes);
  for (const bad of [ {...row,key:{...row.key,fromMe:true}}, {...row,key:{...row.key,participant:'123@lid'}}, {...row,messageTimestamp:now-14*86400-1}, {...row,messageTimestamp:now+1}, {...row,message:{messageHistoryBundle:{...bundle,messageHistoryMetadata:{historyReceivers:['123@s.whatsapp.net'],messageCount:1}}}}, {...row,message:{messageHistoryBundle:{...bundle,messageHistoryMetadata:{...bundle.messageHistoryMetadata,messageCount:101}}}}, {...row,message:{messageHistoryBundle:{...bundle,directPath:'//untrusted.invalid/a'}}}, {...row,message:{messageHistoryBundle:{...bundle,mediaKey:'bad'}}} ]) assert.throws(() => prepare(bad));
});
function memoryLedger() {
  const records = new Map<string,ImportRecord>();
  const ledger: HistoryImportLedger = { async claim(k) { const key=JSON.stringify(k);if(records.has(key)) return false;records.set(key,{state:'CLAIMED',count:null});return true; }, async read(k) { return records.get(JSON.stringify(k))??null; },async finish(k,state,count) { const key=JSON.stringify(k);assert.equal(records.get(key)?.state,'CLAIMED');records.set(key,{state,count}); } };
  return {ledger,records};
}
const importKey = {instanceId:'i',groupJid:'12@g.us',bundleId:'bundle'};
test('parallel duplicate is not dispatched, completed repeat returns prior evidence', async () => {
  const {ledger}=memoryLedger();let calls=0;let release!:()=>void;const pending=new Promise<void>(r=>{release=r;});
  const first=dispatchHistoryOnce(ledger,importKey,async()=>{calls++;await pending;return 3;});
  await assert.rejects(dispatchHistoryOnce(ledger,importKey,async()=>{calls++;return 1;}));
  release();assert.deepEqual(await first,{state:'DISPATCHED',repeated:false,count:3,persistenceVerified:false});
  assert.deepEqual(await dispatchHistoryOnce(ledger,importKey,async()=>{calls++;return 5;}),{state:'DISPATCHED',repeated:true,count:3,persistenceVerified:false});assert.equal(calls,1);
  await dispatchHistoryOnce(ledger,{...importKey,instanceId:'other'},async()=>{calls++;return 2;});assert.equal(calls,2);
});
test('partial failure and process crash preserve uncertain claim without retry', async () => {
  const {ledger}=memoryLedger();let calls=0;
  await assert.rejects(dispatchHistoryOnce(ledger,importKey,async()=>{calls++;throw Error('partial');}));
  assert.deepEqual(await ledger.read(importKey),{state:'UNCERTAIN',count:null});
  await assert.rejects(dispatchHistoryOnce(ledger,importKey,async()=>{calls++;return 1;}));assert.equal(calls,1);
  const crashed={...importKey,bundleId:'crashed'};await ledger.claim(crashed);
  await assert.rejects(dispatchHistoryOnce(ledger,crashed,async()=>{calls++;return 1;}));assert.equal(calls,1);
});

test('share membership is scoped to a current recipient and rejects self or domain confusion', () => {
  const members = [{ id: '123:4@lid', admin: 'admin' }, { id: '456:2@lid' }];
  assert.deepEqual(requireHistoryMembership(members, self, true, '456@lid'), self);
  assert.throws(() => requireHistoryMembership(members, self, true, '123@lid'), /another current group member/);
  assert.throws(() => requireHistoryMembership(members, self, true, '456@s.whatsapp.net'), /another current group member/);
  assert.throws(() => requireHistoryMembership(members, self, true, '789@lid'), /another current group member/);
  assert.throws(() => requireHistoryMembership(members, ['456@lid'], true, '123@lid'), /administrator/);
});
