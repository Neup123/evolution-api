import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { getAggregateVotesInPollMessage, jidNormalizedUser } from 'baileys';
import { fixtureClass } from './helpers/production-method-fixture';
import { isArchivedMessageDeleted } from '../src/api/services/message-archive.service';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const group = '120363000000000000@g.us';
const user = '111@s.whatsapp.net';
const self = '222@s.whatsapp.net';
const key = { id: 'poll', remoteJid: group, fromMe: true };
const selection = createHash('sha256').update('A').digest();
const variants = ['pollCreationMessage','pollCreationMessageV2','pollCreationMessageV3','pollCreationMessageV5','pollCreationMessageV6'];

function fixture(message: any) {
  const calls: any[] = [];
  let decryptions = 0;
  const Fixture = fixtureClass(path, 'BaileysStartupService', [
    'pollCreationForProjection', 'isPollVoter', 'pollAuthorCandidates', 'pollChatMatches', 'projectIncomingPollVote', 'projectPollAggregate',
  ], {
    createHash, getAggregateVotesInPollMessage, jidNormalizedUser, isArchivedMessageDeleted,
    hydrateArchivedMessageSecret: (value: any) => value,
    decryptPollVote: () => { decryptions++; throw Error('unexpected decryption'); },
  });
  const service = Object.assign(new Fixture(), {
    instance: { wuid: self }, client: { user: { lid: '333@lid' } },
    getMessage: async (lookup: any, full: boolean, strict: boolean) => {
      calls.push({lookup, full, strict});
      return message && (full ? {key, message} : message);
    },
  });
  const incoming = () => ({
    messageType: 'pollUpdateMessage',
    message: { pollUpdateMessage: { pollCreationMessageKey: key, vote: { selectedOptions: [Buffer.from(selection)] } } },
  });
  return {service, calls, incoming, decryptions: () => decryptions};
}
function creation(variant: string, hidden = false) {
  return { [variant]: { options: [{optionName:'A'}, {optionName:'B'}], hideParticipantName: hidden, endTime: 1800000000 } };
}
const received = {key: {id:'vote',remoteJid:group,fromMe:false,participant:user}};
const updates = [{pollUpdateMessageKey:received.key,vote:{selectedOptions:[selection]}}];

test('poll aggregation keeps the latest valid vote per voter regardless of input order', async () => {
  const f = fixture(creation('pollCreationMessage'));
  const choiceB = createHash('sha256').update('B').digest();
  const results = await f.service.projectPollAggregate(key, [
    { pollUpdateMessageKey: received.key, vote: { selectedOptions: [choiceB] }, senderTimestampMs: 200 },
    { pollUpdateMessageKey: received.key, vote: { selectedOptions: [selection] }, senderTimestampMs: 100 },
    { pollUpdateMessageKey: received.key, vote: { selectedOptions: [Buffer.from('invalid')] }, senderTimestampMs: 300 },
  ]);
  assert.deepEqual(results, [{ name: 'A', voters: [] }, { name: 'B', voters: [user] }]);
});
for (const variant of variants) {
  test('visible '+variant+' projects both paths without losing option names', async () => {
    const f = fixture(creation(variant)); const raw = f.incoming();
    const original = await f.service.projectIncomingPollVote(received,raw);
    assert.deepEqual(raw.message.pollUpdateMessage.vote.selectedOptions,['A']);
    assert.deepEqual(original.pollUpdateMessage.vote.selectedOptions,[selection]);
    const expected=[{name:'A',voters:[user]},{name:'B',voters:[]}];
    assert.deepEqual((raw as any).pollUpdates,expected);
    assert.deepEqual(await f.service.projectPollAggregate(key,updates),expected);
    assert.ok(f.calls.every(c=>c.strict));
  });
}
test('hidden V6, missing parent and ambiguous variants do not derive voter identities or mutate raw vote',async()=>{
  for(const message of [creation('pollCreationMessageV6',true),undefined,{...creation('pollCreationMessage'),...creation('pollCreationMessageV6',true)}]){
    const f=fixture(message);const raw=f.incoming();
    await f.service.projectIncomingPollVote(received,raw);
    assert.equal((raw as any).pollUpdates,undefined);
    assert.deepEqual(raw.message.pollUpdateMessage.vote.selectedOptions,[selection]);
    assert.equal(await f.service.projectPollAggregate(key,updates),undefined);
    assert.equal(f.decryptions(),0);
  }
});
test('a missing group participant cannot be presented as a voter',async()=>{
  const f=fixture(creation('pollCreationMessageV6'));const raw=f.incoming();
  await f.service.projectIncomingPollVote({key:{id:'vote',remoteJid:group,fromMe:false}},raw);
  assert.equal((raw as any).pollUpdates,undefined);
  const aggregated=await f.service.projectPollAggregate(key,[{pollUpdateMessageKey:{remoteJid:group,id:'vote'},vote:{selectedOptions:[selection]}}]);
  assert.ok(aggregated.every((entry:any)=>entry.voters.length===0));
});

test('foreign chat, absent direction and self identity on incoming votes never become inferred voters',async()=>{
  const f=fixture(creation('pollCreationMessageV6'));
  for(const key of [
    {...received.key,remoteJid:'999@g.us'},
    {...received.key,fromMe:undefined},
    {id:'vote',remoteJid:group,fromMe:false},
  ]){
    const raw=f.incoming();
    await f.service.projectIncomingPollVote({key},raw);
    assert.equal((raw as any).pollUpdates,undefined);
    const aggregate=await f.service.projectPollAggregate({id:'poll',remoteJid:group,fromMe:true},[{pollUpdateMessageKey:key,vote:{selectedOptions:[selection]}}]);
    assert.ok(aggregate.every((entry:any)=>entry.voters.length===0));
  }
  assert.deepEqual(f.service.pollAuthorCandidates(received.key),[user]);
  assert.deepEqual(f.service.pollAuthorCandidates({...received.key,fromMe:true}),[self,'333@lid']);
});

test('aggregate ignores malformed hashes and deduplicates replayed voter entries',async()=>{
  const f=fixture(creation('pollCreationMessageV6'));
  const forged={pollUpdateMessageKey:received.key,vote:{selectedOptions:[Buffer.alloc(32,99)]}};
  assert.deepEqual(await f.service.projectPollAggregate(key,[...updates,...updates,forged]),[
    {name:'A',voters:[user]},{name:'B',voters:[]},
  ]);
});

test('native protobuf Uint8Array vote hashes aggregate exactly like Buffer hashes',async()=>{
  const f=fixture(creation('pollCreationMessageV6'));
  const typedVote={pollUpdateMessageKey:received.key,vote:{selectedOptions:[Uint8Array.from(selection)]}};
  assert.deepEqual(await f.service.projectPollAggregate(key,[typedVote]),[
    {name:'A',voters:[user]},{name:'B',voters:[]},
  ]);
});
