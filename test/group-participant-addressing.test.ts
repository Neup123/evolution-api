import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveGroupParticipantAddresses } from '../src/utils/whatsappIdentity';
import { fixtureClass } from './helpers/production-method-fixture';

const groupJid = '120363000000000001@g.us';
const pn = '15550001@s.whatsapp.net';
const lid = '111@lid';
const metadata = { id: groupJid, addressingMode: 'lid', participants: [{ id: lid, phoneNumber: pn }] };
const forbiddenLookup = async () => { throw new Error('unexpected network or store lookup'); };

test('group metadata resolves both directions locally, deduplicates aliases and preserves native identifiers', async () => {
  assert.deepEqual(await resolveGroupParticipantAddresses([pn, lid, '222@lid'], metadata, forbiddenLookup), [lid, '222@lid']);
  assert.deepEqual(await resolveGroupParticipantAddresses([lid, pn], { ...metadata, addressingMode: 'pn' }, forbiddenLookup), [pn]);
});

test('missing metadata uses native mapping store, never fabricates a phone number', async () => {
  const calls: unknown[] = [];
  const lookup = async (id: string, mode: string) => { calls.push([id, mode]); return '222:0@lid'; };
  assert.deepEqual(await resolveGroupParticipantAddresses(['15550002@s.whatsapp.net'], metadata, lookup), ['222@lid']);
  assert.deepEqual(calls, [['15550002@s.whatsapp.net', 'lid']]);
  await assert.rejects(resolveGroupParticipantAddresses(['333@lid'], { ...metadata, addressingMode: 'pn' }, async () => null), /could not be resolved/);
});

test('conflicting evidence and non-user JIDs stop before mutation', async () => {
  const conflict = { ...metadata, participants: [...metadata.participants, { id: '222@lid', phoneNumber: pn }] };
  await assert.rejects(resolveGroupParticipantAddresses([pn], conflict, forbiddenLookup), /Conflicting/);
  await assert.rejects(resolveGroupParticipantAddresses([groupJid], metadata, forbiddenLookup), /full PN or LID/);
});

function fixture() {
  const calls: unknown[] = [];
  const nativeResult = [{ jid: lid, phoneNumber: pn, status: '200' }];
  const cache = { get: async (_key: string) => ({ data: metadata, timestamp: Date.now(), owner: '123@s.whatsapp.net' }), delete: async (key: string) => { calls.push(['invalidate', key]); } };
  const socket = {
    user: { id: '123@s.whatsapp.net' },
    groupMetadata: async () => { calls.push(['metadata']); return metadata; },
    groupParticipantsUpdate: async (...args: unknown[]) => { calls.push(['mutation', ...args]); return nativeResult; },
    groupRequestParticipantsUpdate: async (...args: unknown[]) => { calls.push(['request', ...args]); return nativeResult; },
    signalRepository: { lidMapping: { getLIDForPN: forbiddenLookup, getPNForLID: forbiddenLookup } },
  };
  const Service = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts', 'BaileysStartupService',
    ['mutateGroupParticipants', 'updateGParticipant'], {
      resolveGroupParticipantAddresses, isJidGroup: (jid: string) => jid.endsWith('@g.us'),
      scopedGroupCacheKey: (instance: string, jid: string) => instance + ':' + jid,
      jidNormalizedUser: (jid: string) => jid,
      groupMetadataCache: cache, createJid: (jid: string) => jid, BadRequestException: Error,
    });
  const service = Object.assign(new Service(), { instanceId: 'fixture', client: socket, logger: { warn() {} } });
  return { calls, nativeResult, cache, socket, service };
}

test('legacy group mutation and join request use shared cached resolution and native return shape', async () => {
  const f = fixture();
  for (const action of ['add', 'remove', 'promote', 'demote', 'modify']) {
    assert.deepEqual(await f.service.updateGParticipant({ groupJid, participants: [pn], action }), { updateParticipants: f.nativeResult });
    assert.deepEqual(f.calls.at(-2), ['mutation', groupJid, [lid], action]);
  }
  for (const action of ['approve', 'reject']) {
    assert.equal(await f.service.mutateGroupParticipants(f.socket, 'groupRequestParticipantsUpdate', groupJid, [pn], action), f.nativeResult);
    assert.deepEqual(f.calls.at(-2), ['request', groupJid, [lid], action]);
  }
  assert.equal(f.calls.some((item: any) => item[0] === 'metadata'), false);
});

test('socket replacement during mapping cannot mutate the replacement account', async () => {
  const f = fixture();
  f.socket.signalRepository.lidMapping.getLIDForPN = async () => { f.service.client = {}; return '222@lid'; };
  await assert.rejects(f.service.mutateGroupParticipants(f.socket, 'groupParticipantsUpdate', groupJid, ['15550002@s.whatsapp.net'], 'remove'), /Socket changed/);
  assert.deepEqual(f.calls, []);
});

test('metadata cached by a previous account is not trusted for participant mutations', async () => {
  const f = fixture();
  f.cache.get = async () => ({ data: { ...metadata, participants: [{ id: '999@lid', phoneNumber: pn }] }, timestamp: Date.now(), owner: '456@s.whatsapp.net' });
  await f.service.updateGParticipant({ groupJid, participants: [pn], action: 'remove' });
  assert.deepEqual(f.calls[0], ['metadata']);
  assert.deepEqual(f.calls[1], ['mutation', groupJid, [lid], 'remove']);
});


test('join approval preserves an authoritative LID even in a PN-addressed group', async () => {
  const f = fixture();
  f.cache.get = async () => ({ data: { ...metadata, addressingMode: 'pn', participants: [] }, timestamp: Date.now(), owner: '123@s.whatsapp.net' });
  assert.equal(await f.service.mutateGroupParticipants(f.socket, 'groupRequestParticipantsUpdate', groupJid, ['333@lid'], 'approve'), f.nativeResult);
  assert.deepEqual(f.calls[0], ['request', groupJid, ['333@lid'], 'approve']);
});
