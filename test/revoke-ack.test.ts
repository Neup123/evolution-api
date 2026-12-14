import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { WASocket } from 'baileys';
import { observeRevokeAck } from '../src/utils/revoke-ack.ts';

const pn = '15551234567@s.whatsapp.net';
const lid = '123456789@lid';
const group = '120363000000000000@g.us';
const ackEvent = 'CB:ack,class:message';
function fixture(chats = [pn, lid], edit: '7' | '8' = '7') {
  const ws = new EventEmitter();
  const ev = new EventEmitter();
  const observer = observeRevokeAck({ ws, ev } as unknown as Pick<WASocket, 'ws' | 'ev'>, 'revoke', chats, edit, {
    serverAck: 2,
    deliveryAck: 3,
  });
  const ack = (attrs = {}) => ws.emit(ackEvent, { tag: 'ack', attrs: { class: 'message', id: 'revoke', from: pn, ...attrs } });
  const clean = () => {
    assert.equal(ws.eventNames().length, 0);
    assert.equal(ev.eventNames().length, 0);
  };
  return { ws, ev, observer, ack, clean };
}

test('raw ordinary revoke ACK can arrive before send returns; known PN/LID alias accepted', async () => {
  const f = fixture();
  f.ack({ from: lid, edit: '7' });
  assert.deepEqual(await f.observer.wait(10), { kind: 'accepted', status: 2 });
  f.clean();
});

test('group admin ACK rejects wrong message, chat, class and edit before accepting exact match', async () => {
  const f = fixture([group], '8');
  f.ack({ id: 'other', from: group });
  f.ack({ from: pn });
  f.ack({ class: 'call', from: group });
  f.ack({ from: group, edit: '7' });
  assert.equal(f.ws.listenerCount(ackEvent), 1);
  f.ack({ from: group, edit: '8' });
  assert.deepEqual(await f.observer.wait(10), { kind: 'accepted', status: 2 });
  f.clean();
});

test('explicit server rejection cannot be converted into a later successful receipt', async () => {
  const f = fixture();
  f.ack({ error: '479' });
  f.ev.emit('message-receipt.update', [{ key: { id: 'revoke', remoteJid: pn, fromMe: true } }]);
  assert.deepEqual(await f.observer.wait(10), { kind: 'rejected' });
  f.clean();
});

test('a pending or foreign update does not count; exact positive receipt remains fallback evidence', async () => {
  const f = fixture();
  f.ev.emit('messages.update', [{ key: { id: 'revoke', remoteJid: pn, fromMe: true }, update: { status: 1 } }]);
  f.ev.emit('messages.update', [{ key: { id: 'revoke', remoteJid: pn, fromMe: false }, update: { status: 3 } }]);
  assert.equal(f.ws.listenerCount(ackEvent), 1);
  f.ev.emit('message-receipt.update', [{ key: { id: 'revoke', remoteJid: lid, fromMe: true } }]);
  assert.deepEqual(await f.observer.wait(10), { kind: 'accepted', status: 3 });
  f.clean();
});

test('timeout, close and explicit cancellation produce unknown and remove every listener', async () => {
  for (const finish of ['timeout', 'close', 'cancel']) {
    const f = fixture();
    const result = f.observer.wait(5);
    if (finish === 'close') f.ws.emit('close');
    if (finish === 'cancel') f.observer.cancel();
    assert.deepEqual(await result, { kind: 'unknown' });
    f.clean();
  }
});
