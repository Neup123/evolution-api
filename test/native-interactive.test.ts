import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeButtons,nativeList } from '../src/utils/native-interactive.ts';
test('legacy reply maps to native flow',()=>assert.deepEqual(nativeButtons({title:'Choose',buttons:[{type:'reply',id:'a',displayText:'A'}]}).interactive.nativeFlow.buttons,[{type:'quick_reply',id:'a',text:'A'}]));
test('reject duplicates and incompatible mixtures',()=>{const a={type:'reply',id:'a',displayText:'A'};assert.throws(()=>nativeButtons({title:'X',buttons:[a,a]}));assert.throws(()=>nativeButtons({title:'X',buttons:[a,{type:'copy',displayText:'B',copyCode:'1'}]}));});
test('list maps legacy rowId',()=>assert.equal(nativeList({title:'Choose',buttonText:'Open',sections:[{title:'Options',rows:[{rowId:'a',title:'A'}]}]}).list.sections[0].rows[0].id,'a'));
