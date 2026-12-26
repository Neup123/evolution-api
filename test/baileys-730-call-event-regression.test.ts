import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CallOfferDeduplicator, callReplyRecipient } from '../src/utils/call-event-context';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const lid = '111@lid';
const pn = '15550001@s.whatsapp.net';
const offer = { id: 'CALL-1', from: lid, status: 'offer', isVideo: false };

function fixture(nativeVoice = false) {
  const hooks: any[] = [], rejects: any[] = [], replies: any[] = [], warnings: string[] = [];
  const settings = new Map<string, unknown>([['fixture', { rejectCall: true, msgCall: 'Synthetic reply' }]]);
  let receive: (events: any) => Promise<void>;
  const socket = {
    ev: { process: (handler: typeof receive) => { receive = handler; } },
    rejectCall: async (...args: unknown[]) => { rejects.push(args); },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', ['eventHandler'], {
    Events: { CALL: 'call', LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
    callReplyRecipient,
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), configService: { get: () => ({}) },
    findSettings: async () => settings.get('fixture'),
    callOffers: new CallOfferDeduplicator(),
    nativeVoiceRequested: () => nativeVoice,
    sendDataWebhook: async (event: string, data: unknown) => { hooks.push({ event, data }); },
    textMessage: async (data: unknown) => { replies.push(data); },
    logger: { warn: (message: string) => { warnings.push(message); }, error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  return { service, socket, hooks, rejects, replies, warnings, settings,
    emit: async (calls: unknown[]) => { await receive({ call: calls }); await service.eventProcessingQueue; } };
}

test('replayed offer and later call status notify but reject and reply only once', async () => {
  const f = fixture();
  await f.emit([offer, offer, { ...offer, status: 'terminate' }]);
  assert.equal(f.hooks.length, 3);
  assert.deepEqual(f.rejects, [[offer.id, lid]]);
  assert.deepEqual(f.replies, [{ number: lid, text: 'Synthetic reply' }]);
  assert.deepEqual(f.warnings, []);
});

test('explicit caller PN is used for reply while rejection retains native LID', async () => {
  const f = fixture();
  await f.emit([{ ...offer, callerPn: pn }]);
  assert.deepEqual(f.rejects, [[offer.id, lid]]);
  assert.deepEqual(f.replies, [{ number: pn, text: 'Synthetic reply' }]);
  assert.equal(f.hooks[0].data.from, lid);
  assert.equal(f.hooks[0].data.callerPn, pn);
});

test('group and unrecognized caller identities never receive fabricated auto-replies', async () => {
  const f = fixture();
  await f.emit([{ ...offer, groupJid: '120363000000000001@g.us', isGroup: true },
    { ...offer, id: 'CALL-2', from: 'unresolved' },
    { ...offer, id: 'CALL-3', from: '333@hosted.lid' }]);
  assert.equal(f.hooks.length, 3);
  assert.deepEqual(f.replies, [{ number: '333@lid', text: 'Synthetic reply' }]);
});

test('native voice owner suppresses legacy automation and replaced socket events are ignored', async () => {
  const f = fixture(true);
  await f.emit([offer]);
  assert.equal(f.hooks.length, 1);
  assert.deepEqual(f.rejects, []);
  assert.deepEqual(f.replies, []);
  f.service.findSettings = async () => { f.service.client = {}; return f.settings.get('fixture'); };
  await f.emit([{ ...offer, id: 'CALL-2' }]);
  assert.equal(f.hooks.length, 1);
  assert.deepEqual(f.rejects, []);
  assert.deepEqual(f.replies, []);
});

// This tests the real call event dispatcher and recipient/deduplication logic.
// The settings store, native voice ownership flag, rejection and outbound send
// boundaries are mocked. Native media signaling and actual calls are excluded.
