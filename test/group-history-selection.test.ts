import { test } from 'node:test';
import assert from 'node:assert/strict';
import {validateHistorySelection,selectGroupHistoryRows} from '../src/utils/group-history-selection.ts';
const input={groupJid:'1@g.us',recipient:'2@lid',messageIds:['a'],confirm:true};
const row={id:'a',instanceId:'i',key:{id:'wa',remoteJid:'1@g.us',fromMe:false},messageType:'conversation',message:{conversation:'hello'},messageTimestamp:100};
test('explicit selection and scope',()=>{const selection=validateHistorySelection(input);assert.equal(selectGroupHistoryRows([row],selection,'i',100000)[0].message.conversation,'hello');assert.throws(()=>selectGroupHistoryRows([row],selection,'other',100000));assert.throws(()=>selectGroupHistoryRows([{...row,key:{...row.key,remoteJid:'3@g.us'}}],selection,'i',100000));assert.throws(()=>validateHistorySelection({...input,confirm:false}));});
