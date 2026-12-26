import assert from 'node:assert/strict';
import { test } from 'node:test';

import { projectGroupParticipantEvent, resolveGroupParticipantAddresses } from '../src/utils/whatsappIdentity';
import { fixtureClass } from './helpers/production-method-fixture';

const group = '120363000000000001@g.us';
const pn = '15550001@s.whatsapp.net';
const lid = '111@lid';

async function fixture(mode: 'pn' | 'lid', mapped: string | null, participants: any[] = []) {
  const { isJidGroup, jidNormalizedUser } = await import('baileys');
  const calls: unknown[] = [];
  const response = [{ jid: mode === 'pn' ? pn : lid, status: '200', content: { tag: 'participant', attrs: { jid: mode === 'pn' ? pn : lid } } }];
  const socket = {
    user: { id: '123:2@s.whatsapp.net' },
    groupMetadata: async (id: string) => {
      calls.push(['metadata', id]);
      return { id, addressingMode: mode, participants };
    },
    signalRepository: { lidMapping: {
      getPNForLID: async (id: string) => { calls.push(['pn', id]); return mapped; },
      getLIDForPN: async (id: string) => { calls.push(['lid', id]); return mapped; },
    } },
    groupParticipantsUpdate: async (...args: unknown[]) => { calls.push(['mutation', ...args]); return response; },
    groupRequestParticipantsUpdate: async (...args: unknown[]) => { calls.push(['request', ...args]); return response; },
  };
  const Service = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts',
    'BaileysStartupService', ['mutateGroupParticipants'], {
      isJidGroup, jidNormalizedUser, resolveGroupParticipantAddresses,
      scopedGroupCacheKey: (instance: string, id: string) => instance + ':' + id,
      groupMetadataCache: undefined,
    });
  const service = Object.assign(new Service(), { instanceId: 'fixture', client: socket });
  return { calls, response, socket, service };
}

test('PN group maps a device-qualified LID through native store exactly once', async () => {
  const f = await fixture('pn', '15550001:4@s.whatsapp.net');
  const result = await f.service.mutateGroupParticipants(f.socket, 'groupParticipantsUpdate', group, ['111:2@lid', lid, pn], 'promote');
  assert.equal(result, f.response);
  assert.deepEqual(f.calls, [['metadata', group], ['pn', lid], ['mutation', group, [pn], 'promote']]);
});

test('LID group maps PN through native store and keeps native result shape', async () => {
  const f = await fixture('lid', '111:3@lid');
  const result = await f.service.mutateGroupParticipants(f.socket, 'groupParticipantsUpdate', group, [pn, lid], 'remove');
  assert.deepEqual(result, f.response);
  assert.deepEqual(f.calls, [['metadata', group], ['lid', pn], ['mutation', group, [lid], 'remove']]);
});

test('missing or wrong-domain mapping prevents native participant mutation', async () => {
  for (const mapped of [null, lid, group]) {
    const f = await fixture('pn', mapped);
    await assert.rejects(f.service.mutateGroupParticipants(f.socket, 'groupParticipantsUpdate', group, [lid], 'remove'), /could not be resolved/);
    assert.deepEqual(f.calls, [['metadata', group], ['pn', lid]]);
  }
});

test('participant event preserves native aliases and avoids invented PN mappings', () => {
  const projected = projectGroupParticipantEvent([
    { id: lid, phoneNumber: pn, admin: 'admin' },
    { id: pn, lid },
    { id: '222@lid' },
  ]);
  assert.deepEqual(projected.participants, [lid, '222@lid']);
  assert.equal(projected.participantsData[0].phoneNumber, pn);
  assert.equal(projected.participantsData[0].lid, lid);
  assert.equal(projected.participantsData[1].phoneNumber, null);
});
