import { test } from 'node:test';
import assert from 'node:assert/strict';
import {OptionalVoiceCalls} from '../src/utils/optional-voip.ts';
test('disabled adapter cannot attach',()=>assert.throws(()=>new OptionalVoiceCalls({} as any,{},false,()=>{}).attach()));
test('only explicit answer and instance-local call; destroy manager',async()=>{
  let accepted=0,destroyed=0,hung=0;
  const call={id:'a',peer:'1@lid',hangup:async()=>{hung++}};
  const active=new Map();
  const offer={id:'a',isGroup:false,isVideo:false,accept:async()=>{accepted++;active.set('a',call);return call;}};
  const manager={ringing:new Map([['a',offer]]),active,on:()=>{},destroy:async()=>{destroyed++}};
  const plugin={createCallManager:()=>manager,entersState:async()=>{},CallStatus:{Active:'active'}};
  const adapter=new OptionalVoiceCalls(plugin as any,{},true,()=>{});adapter.attach();
  assert.equal(accepted,0);await assert.rejects(adapter.answer('other'));
  assert.deepEqual(await adapter.answer('a'),{id:'a',peer:'1@lid'});
  assert.throws(()=>adapter.receivePcm('a',false));await assert.rejects(adapter.answer('a'));
  await adapter.hangup('a');assert.equal(hung,1);
  await adapter.destroy();assert.equal(destroyed,1);
});
