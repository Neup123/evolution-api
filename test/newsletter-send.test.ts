import { test } from 'node:test';
import assert from 'node:assert/strict';
import {newsletterMutationKey,canonicalNewsletterKey,validateNewsletterPublication} from '../src/utils/newsletter-send.ts';
const key={id:'a',remoteJid:'1@newsletter',fromMe:true,server_id:'7'};
const row={instanceId:'i',key,serverAcceptedAt:new Date()};
test('channel mutation requires original confirmed same-instance key',()=>{assert.equal(newsletterMutationKey('1@newsletter',{delete:key}),key);assert.equal(canonicalNewsletterKey(row,'i','1@newsletter','a'),key);assert.throws(()=>canonicalNewsletterKey(row,'j','1@newsletter','a'));assert.throws(()=>canonicalNewsletterKey({...row,key:{...key,server_id:undefined}},'i','1@newsletter','a'));assert.throws(()=>newsletterMutationKey('2@newsletter',{delete:key}));});
test('reject invalid combinations',()=>{validateNewsletterPublication({text:'hello'},{newsletterSubscriberOnly:true});assert.throws(()=>validateNewsletterPublication({text:'x',image:{}},{}));assert.throws(()=>validateNewsletterPublication({text:'x'},{newsletterSubscriberOnly:'yes'}));});
