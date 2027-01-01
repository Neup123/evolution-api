import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CallOfferDeduplicator, callReplyRecipient } from '../src/utils/call-event-context';
import { fixtureClass } from './helpers/production-method-fixture';

function fixture() {
  const Fixture = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts', 'BaileysStartupService', ['eventHandler'], { BAILEYS_VERSION: '7.3.1',
    Events: { CALL: 'call', LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
    callReplyRecipient,
  });
  const emitted: any[] = [];
  const replies: any[] = [];
  const rejected: any[] = [];
  let receive: (events: any) => Promise<void>;
  let fail = false;
  const warnings: string[] = [];
  const socket = {
    ev: { process: (handler: typeof receive) => { receive = handler; } },
    rejectCall: async (id: string, from: string) => { rejected.push({ id, from }); },
  };
  const service = Object.assign(new Fixture(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture',
    endSession: false, eventProcessingQueue: Promise.resolve(), callOffers: new CallOfferDeduplicator(),
    configService: { get: () => ({}) }, findSettings: async () => ({ rejectCall: true, msgCall: 'fixture reply' }),
    nativeVoiceRequested: () => false,
    sendDataWebhook: async (_event: string, data: any) => {
      await Promise.resolve();
      if (fail) { fail = false; throw Error('fixture webhook failure'); }
      emitted.push(data);
    },
    textMessage: async (data: any) => { replies.push(data); },
    logger: { warn: (message: string) => warnings.push(message), error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  return { service, emitted, replies, rejected, warnings, socket, failNext: () => { fail = true; },
    send: async (call: any[]) => { await receive({ call }); await service.eventProcessingQueue; },
  };
}

test('actual event adapter keeps call batch order, group metadata, and bounded offer side effects', async () => {
  const f = fixture();
  const offer = { id: 'one', chatId: '123@lid', from: '123:99@hosted.lid', callerPn: '555:99@hosted', status: 'offer', isVideo: true };
  const group = { id: 'two', chatId: '1@g.us', from: '321@lid', groupJid: '1@g.us', isGroup: true, status: 'offer' };
  const end = { ...offer, status: 'terminate' };
  const timeout = { ...group, status: 'timeout' };
  await Promise.all([f.send([offer, group]), f.send([end, timeout, offer])]);
  assert.deepEqual(f.emitted, [offer, group, end, timeout, offer]);
  assert.deepEqual(f.replies, [{ number: '555@s.whatsapp.net', text: 'fixture reply' }]);
  assert.deepEqual(f.rejected, [{id: 'one', from: offer.from}, {id: 'two', from: group.from}]);
  const other = fixture();
  await other.send([offer]);
  assert.equal(other.replies.length, 1);
  // A retired socket cannot publish or auto-reply after replacement.
  f.service.client = {};
  await f.send([{ ...offer, id: 'three' }]);
  assert.equal(f.emitted.length, 5);
  assert.equal(f.replies.length, 1);
});

test('one failed call webhook does not discard the remainder of an event batch', async () => {
  const f = fixture();
  f.failNext();
  const offer = {id: 'one', chatId: '123@lid', from: '123@lid', status: 'offer'};
  const end = {...offer, status: 'terminate'};
  await f.send([offer, end]);
  assert.deepEqual(f.emitted, [end]);
  assert.equal(f.warnings.length, 1);
  assert.equal(f.replies.length, 1);
});
