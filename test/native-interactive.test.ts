import { test } from 'node:test';
import { generateWAMessageContent, getBizNodeForMessage, getInteractiveResponse } from 'baileys';
import assert from 'node:assert/strict';
import { hasRemovedButtonsMessage,nativeButtons,nativeList } from '../src/utils/native-interactive.ts';
test('legacy reply maps to native flow',()=>assert.deepEqual(nativeButtons({title:'Choose',buttons:[{type:'reply',id:'a',displayText:'A'}]}).interactive.nativeFlow.buttons,[{type:'quick_reply',id:'a',text:'A'}]));
test('reject duplicates and incompatible mixtures',()=>{const a={type:'reply',id:'a',displayText:'A'};assert.throws(()=>nativeButtons({title:'X',buttons:[a,a]}));assert.throws(()=>nativeButtons({title:'X',buttons:[a,{type:'copy',displayText:'B',copyCode:'1'}]}));});
test('list maps legacy rowId',()=>assert.equal(nativeList({title:'Choose',buttonText:'Open',sections:[{title:'Options',rows:[{rowId:'a',title:'A'}]}]}).list.sections[0].rows[0].id,'a'));

test('native CTA mapping preserves URL, phone and copy values',()=>{
  const data=nativeButtons({title:'Choose',description:'Actions',buttons:[
    {type:'url',displayText:'Website',url:'https://example.com/a'},
    {type:'call',displayText:'Call',phoneNumber:'+15550000001'},
    {type:'copy',displayText:'Copy',copyCode:'fixture-code'},
  ]});
  assert.equal(data.interactive.body,'Choose\n\nActions');
  assert.deepEqual(data.interactive.nativeFlow.buttons,[
    {type:'cta_url',text:'Website',url:'https://example.com/a'},
    {type:'cta_call',text:'Call',phoneNumber:'+15550000001'},
    {type:'cta_copy',text:'Copy',code:'fixture-code'},
  ]);
});
test('native interactive rejects unsupported variants, unsafe URL, counts and duplicate rows',()=>{
  const reply={type:'reply',id:'a',displayText:'A'};
  assert.throws(()=>nativeButtons({title:'X',buttons:[]}));
  assert.throws(()=>nativeButtons({title:'X',buttons:[reply],thumbnailUrl:'https://example.com/a'}));
  assert.throws(()=>nativeButtons({title:'X',buttons:[{type:'pix',displayText:'Pay'}]}));
  assert.throws(()=>nativeButtons({title:'X',buttons:[{type:'url',displayText:'Open',url:'http://example.com'}]}));
  assert.throws(()=>nativeButtons({title:'X',buttons:Array.from({length:11},(_,i)=>({...reply,id:String(i)}))}));
  assert.throws(()=>nativeButtons({title:'X',buttons:[reply,{...reply,id:''}]}));
  const row={rowId:'r',title:'Row'};
  const list={title:'Menu',buttonText:'Open',sections:[{title:'Options',rows:[row]}]};
  assert.throws(()=>nativeList({...list,sections:[{title:'Options',rows:[row,row]}]}));
  assert.throws(()=>nativeList({...list,sections:[{title:'Options',rows:Array.from({length:11},(_,i)=>({...row,rowId:String(i)}))}]}));
});

test('installed reply normalizer retains IDs and original raw event',()=>{
  const key={remoteJid:'123@lid',id:'reply-event',fromMe:false};
  for(const [message,id] of [
    [{buttonsResponseMessage:{selectedButtonId:'button-a',selectedDisplayText:'A'}},'button-a'],
    [{templateButtonReplyMessage:{selectedId:'template-a',selectedDisplayText:'A'}},'template-a'],
    [{listResponseMessage:{singleSelectReply:{selectedRowId:'row-a'},title:'A'}},'row-a'],
    [{interactiveResponseMessage:{nativeFlowResponseMessage:{name:'quick_reply',paramsJson:'{"id":"flow-a"}'}}},'flow-a'],
  ] as const){
    const raw={key,message};
    const original=JSON.stringify(raw);
    assert.equal(getInteractiveResponse(raw as any)?.id,id);
    assert.equal(JSON.stringify(raw),original);
  }
  assert.equal(getInteractiveResponse({key,message:{conversation:'ordinary'}} as any),undefined);
});


test('installed 7.3.1 encoder rejects raw buttons and emits versioned native flow with mixed biz stanza', async () => {
  const logger = { trace(){}, debug(){}, info(){}, warn(){}, error(){}, child(){ return this; } };
  const options = { logger } as any;
  await assert.rejects(generateWAMessageContent({ buttonsMessage: {} } as any, options), (e: any) => e.output?.statusCode === 400);
  const message = await generateWAMessageContent(nativeButtons({ title: 'Choose', buttons: [{ type: 'reply', id: 'a', displayText: 'A' }] }) as any, options);
  assert.equal(message.interactiveMessage?.nativeFlowMessage?.messageVersion, 1);
  assert.ok(message.buttonsMessage == null);
  assert.deepEqual(getBizNodeForMessage(message), { tag: 'biz', attrs: {}, content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }] });
  assert.ok(hasRemovedButtonsMessage({ forward: { message: { buttonsMessage: {} } } }));
  assert.equal(hasRemovedButtonsMessage({ text: 'fixture', contextInfo: { quotedMessage: { buttonsMessage: {} } } }), false);
});
