import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CallOfferDeduplicator, callReplyRecipient } from '../src/utils/call-event-context.ts';
const offer = { id: 'one', from: '123@lid', chatId: '123@lid', status: 'offer' };
test('preserve LID and accept explicit PN only', () => {
  assert.equal(callReplyRecipient(offer), '123@lid');
  assert.equal(callReplyRecipient({ ...offer, callerPn: '555@s.whatsapp.net' }), '555@s.whatsapp.net');
  assert.equal(callReplyRecipient({ ...offer, callerPn: '123@lid' }), '123@lid');
  assert.equal(callReplyRecipient({ ...offer, isGroup: true }), undefined);
  assert.equal(callReplyRecipient({ ...offer, chatId: '123@g.us' }), undefined);
  assert.equal(callReplyRecipient({ ...offer, from: 'invalid' }), undefined);
  assert.equal(callReplyRecipient({ ...offer, from: '123:99@hosted.lid' }), '123@lid');
  assert.equal(callReplyRecipient({ ...offer, from: '123:99@hosted.lid', callerPn: '555:99@hosted' }), '555@s.whatsapp.net');
  assert.equal(callReplyRecipient({ ...offer, from: '555:99@hosted' }), '555@s.whatsapp.net');
  assert.equal(callReplyRecipient({ ...offer, groupJid: '1@g.us', callerPn: '555:99@hosted' }), undefined);
});
test('offer effects only once per call, bounded and instance-local', () => {
  const d = new CallOfferDeduplicator(100, 2);
  assert.equal(d.take(offer, 0), true);
  assert.equal(d.take(offer, 1), false);
  assert.equal(d.take({ ...offer, status: 'terminate' }, 2), false);
  assert.equal(d.take({ ...offer, id: 'two' }, 3), true);
  assert.equal(d.take(offer, 101), true);
  assert.equal(new CallOfferDeduplicator().take(offer), true);
});
