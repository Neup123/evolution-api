import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalGroupStatusTarget, statusKind, statusReadEnabled, validateStatusOptions } from '../src/utils/baileys-status.ts';
test('audience is explicit, never inferred from ordinary group chat', () => {
  assert.equal(statusKind({key:{remoteJid:'status@broadcast'}}), 'personal');
  assert.equal(statusKind({key:{remoteJid:'1@g.us'}}), undefined);
  assert.equal(statusKind({isGroupStatus:true}), 'group');
  assert.equal(statusKind({statusKind:'channel'}), 'channel');
  assert.equal(statusReadEnabled({key:{fromMe:false,remoteJid:'status@broadcast'}},{readMessages:true}),false);
});
test('native status validates opt-in, audience and mention bound', () => {
  assert.throws(()=>validateStatusOptions('1@g.us',{}, {groupStatus:true},false));
  assert.throws(()=>validateStatusOptions('1@lid',{}, {groupStatus:true},true));
  assert.throws(()=>validateStatusOptions('1@g.us',{delete:{remoteJid:'2@g.us'}},{groupStatus:true},true));
  assert.throws(()=>validateStatusOptions('status@broadcast',{}, {statusMentions:Array.from({length:6},(_,i)=>i+'@lid'),statusJidList:['1@lid']},true));
  validateStatusOptions('1@g.us',{text:'hello'},{groupStatus:true},true);
});

test('group status operations require original archived status, not an ordinary group message', () => {
  const key={id:'status-id',remoteJid:'1@g.us',fromMe:false,participant:'2@lid',participantAlt:'3@s.whatsapp.net'};
  const row={instanceId:'a',key,message:{groupStatusMessageV2:{}}};
  assert.deepEqual(canonicalGroupStatusTarget(row,'a','1@g.us',{...key,participant:'3@s.whatsapp.net'}),key);
  assert.throws(()=>canonicalGroupStatusTarget({...row,message:{conversation:'ordinary'}},'a','1@g.us',key));
  assert.throws(()=>canonicalGroupStatusTarget(row,'b','1@g.us',key));
  assert.throws(()=>canonicalGroupStatusTarget(row,'a','1@g.us',{...key,fromMe:true}));
  assert.throws(()=>canonicalGroupStatusTarget(row,'a','1@g.us',{...key,participant:'4@lid'}));
  assert.throws(()=>validateStatusOptions('1@g.us',{}, {groupStatus:false},true));
});

test('archive retains classification of unwrapped status addons and recognizes legacy posts',()=>{
  assert.equal(statusKind({message:{groupStatusMessage:{message:{conversation:'old'}}}}),'group');
  assert.equal(statusKind({statusKind:'group',message:{reactionMessage:{}}}),'group');
  const key={id:'old',remoteJid:'1@g.us',fromMe:true};
  assert.throws(()=>canonicalGroupStatusTarget({instanceId:'a',key,statusKind:'group',status:'DELETED'},'a','1@g.us',key));
  assert.throws(()=>validateStatusOptions('1@g.us',{edit:{...key,remoteJid:'2@g.us'}},{groupStatus:true},true));
});
