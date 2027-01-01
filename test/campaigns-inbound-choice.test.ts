import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { captureInboundReplies } from '../src/campaigns/inbound-replies';
import { suppressInboundOptOut } from '../src/campaigns/opt-out';

test('choice replies show only matching bounded native labels and keep original parent attribution', async () => {
  const saved: any[] = [];
  const store = { recordInboundReply: async (value: any, quoted: string | undefined) => { saved.push({ ...value, quoted }); } };
  const row = (id: string, response: unknown, evidence: unknown, messageType = 'interactiveResponseMessage') => ({
    key: { id, fromMe: false, remoteJid: '15550001001@s.whatsapp.net' },
    messageTimestamp: 1760000000,
    message: { [messageType]: { contextInfo: { stanzaId: 'original-send' } } },
    interactiveResponse: response, interactiveResponseEvidence: evidence,
  });
  await captureInboundReplies(store, 'sender', [
    row('a', { type: 'native_flow', name: 'quick_reply', id: 'yes', text: 'Yes please' }, { type: 'native_flow', name: 'quick_reply', id: 'yes' }),
    row('b', { type: 'list', id: 'pick', title: 'Selected option' }, { type: 'list', id: 'pick' }, 'listResponseMessage'),
    row('c', { type: 'native_flow', name: 'quick_reply', id: 'other', text: 'Mismatch' }, { type: 'native_flow', name: 'quick_reply', id: 'yes' }),
    row('d', { type: 'native_flow', name: 'form_message', id: 'form', text: 'Private answer' }, { type: 'native_flow', name: 'form_message', id: 'form' }),
    row('e', { type: 'native_flow', name: 'quick_reply', id: 'yes', text: 'x'.repeat(4097) }, { type: 'native_flow', name: 'quick_reply', id: 'yes' }),
    row('f', { type: 'list', id: 'pick', title: 'Wrong wire type' }, { type: 'list', id: 'pick' }),
  ], new Date('2027-01-01T12:00:00Z'));
  assert.deepEqual(saved.map(({ text, quoted }) => ({ text, quoted })), [
    { text: 'Yes please', quoted: 'original-send' },
    { text: 'Selected option', quoted: 'original-send' },
    { text: '', quoted: 'original-send' },
    { text: '', quoted: 'original-send' },
    { text: '', quoted: 'original-send' },
    { text: '', quoted: 'original-send' },
  ]);
});


test('native quick reply opt-out is matched by campaign suppression with the original evidence', async () => {
  const optedOut: any[] = [];
  const store = {
    getOptOutSentences: async () => ({ en: ['STOP'] }),
    listCampaigns: async () => [],
    optOut: async (value: any) => { optedOut.push(value); },
  };
  const row = {
    key: { id: 'inbound-choice', fromMe: false, remoteJid: '15550001001@s.whatsapp.net' },
    messageTimestamp: 1760000000,
    message: { interactiveResponseMessage: {} },
    interactiveResponse: { type: 'native_flow', name: 'quick_reply', id: 'stop', text: 'STOP' },
    interactiveResponseEvidence: { type: 'native_flow', name: 'quick_reply', id: 'stop' },
  };
  const at = '2027-01-01T12:00:00.000Z';
  assert.equal(await suppressInboundOptOut(store as any, 'messages.upsert', row, at, 'sender'), true);
  assert.equal(optedOut.length, 1);
  assert.equal(optedOut[0].phone, '+15550001001');
  assert.equal(optedOut[0].instanceId, 'sender');
  assert.equal(optedOut[0].messageId, 'inbound-choice');
  const mismatch = { ...row, interactiveResponseEvidence: { ...row.interactiveResponseEvidence, id: 'other' } };
  assert.equal(await suppressInboundOptOut(store as any, 'messages.upsert', mismatch, at, 'sender'), false);
  assert.equal(optedOut.length, 1);
});
