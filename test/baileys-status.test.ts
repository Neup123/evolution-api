import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusKind, statusReadEnabled, validateStatusOptions } from '../src/utils/baileys-status.ts';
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
