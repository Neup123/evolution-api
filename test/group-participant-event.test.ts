import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectGroupParticipantEvent } from '../src/utils/whatsappIdentity';

test('native group participant objects preserve original JIDs and socket PN/LID even without metadata', () => {
  const actual = projectGroupParticipantEvent([
    { id: '111@lid', phoneNumber: '15550001@s.whatsapp.net', name: 'Alice' },
    { id: '222@lid' },
    '333@s.whatsapp.net',
  ]);
  assert.deepEqual(actual.participants, ['111@lid', '222@lid', '333@s.whatsapp.net']);
  assert.equal(actual.participantsData[0].phoneNumber, '15550001@s.whatsapp.net');
  assert.equal(actual.participantsData[0].lid, '111@lid');
  assert.equal(actual.participantsData[1].phoneNumber, null);
  assert.equal(actual.participantsData[0].name, 'Alice');
});

test('metadata enriches missing names without overriding explicit conflicting identity', () => {
  const actual = projectGroupParticipantEvent(
    [{ id: '111@lid', phoneNumber: '15550001@s.whatsapp.net' }, { id: '222@lid', name: '' }],
    [{ id: '111@lid', phoneNumber: '999@s.whatsapp.net', name: 'Wrong' }, { id: '222@lid', name: 'Known' }],
  );
  assert.equal(actual.participantsData[0].phoneNumber, '15550001@s.whatsapp.net');
  assert.equal(actual.participantsData[0].name, undefined);
  assert.equal(actual.participantsData[1].name, 'Known');
});

test('explicit aliases can be deduplicated without inferring an unobserved mapping', () => {
  const actual = projectGroupParticipantEvent([
    { id: '111@lid', phoneNumber: '15550001@s.whatsapp.net' },
    { id: '15550001@s.whatsapp.net', lid: '111@lid' },
    '222@lid',
    '222@s.whatsapp.net',
  ]);
  assert.deepEqual(actual.participants, ['111@lid', '222@lid', '222@s.whatsapp.net']);
});
