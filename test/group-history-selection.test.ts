import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateHistorySelection, selectGroupHistoryRows } from '../src/utils/group-history-selection.ts';

const input = { groupJid: '1@g.us', recipient: '2@lid', messageIds: ['a'], confirm: true };
const row = {
  id: 'a', instanceId: 'i',
  key: { id: 'wa', remoteJid: '1@g.us', fromMe: false, participant: '3@lid' },
  messageType: 'conversation', message: { conversation: 'hello' }, messageTimestamp: 100,
};
const selection = validateHistorySelection(input);
const select = (rows: unknown[]) => selectGroupHistoryRows(rows, selection, 'i', 100000);

test('explicit selection and scope', () => {
  assert.equal(select([row])[0].message.conversation, 'hello');
  assert.throws(() => selectGroupHistoryRows([row], selection, 'other', 100000));
  assert.throws(() => select([{ ...row, key: { ...row.key, remoteJid: '3@g.us' } }]));
  assert.throws(() => validateHistorySelection({ ...input, confirm: false }));
  assert.throws(() => validateHistorySelection({ ...input, groupJid: ['1@g.us'] }));
  assert.throws(() => validateHistorySelection({ ...input, messageIds: ['a b'] }));
  assert.throws(() => validateHistorySelection({ ...input, messageIds: ['a', 'a'] }));
  assert.throws(() => validateHistorySelection({ ...input, messageIds: [] }));
  assert.throws(() => validateHistorySelection({ ...input, messageIds: Array.from({ length: 101 }, (_, i) => String(i)) }));
});

test('selected payload contains only original text and canonical identity', () => {
  const result = select([{
    ...row,
    key: { ...row.key, participantAlt: '123@s.whatsapp.net', arbitrary: 'secret' },
    messageType: 'extendedTextMessage',
    message: { extendedTextMessage: { text: 'hello', contextInfo: { quotedMessage: { conversation: 'private' } } } },
  }]);
  assert.deepEqual(result, [{ key: row.key, message: { conversation: 'hello' }, messageTimestamp: 100 }]);
  assert.throws(() => select([{ ...row, key: { ...row.key, participant: undefined } }]), /author unavailable/);
  assert.throws(() => select([{ ...row, key: { ...row.key, participant: '3@g.us' } }]), /author unavailable/);
});

test('fails closed for missing, expired, failed, provisional, ephemeral, status and media rows', () => {
  assert.throws(() => select([]));
  for (const invalid of [
    { ...row, messageTimestamp: 0 },
    { ...row, messageTimestamp: 101 },
    { ...row, archiveState: 'FAILED' },
    { ...row, archiveState: 'PROVISIONAL' },
    { ...row, status: 'ERROR' },
    { ...row, messageType: 'imageMessage' },
    { ...row, message: { ...row.message, groupStatusMessageV2: {} } },
    { ...row, contextInfo: { expiration: 60 } },
    { ...row, message: { ...row.message, ephemeralMessage: {} } },
    { ...row, message: { extendedTextMessage: { text: 'hello', contextInfo: { expiration: 60 } } } },
  ]) assert.throws(() => select([invalid]), /ordinary non-disappearing text/);
  assert.throws(() => selectGroupHistoryRows([row], selection, 'i', (100 + 31 * 86400) * 1000), /recent/);
});

test('different local records cannot duplicate the same original message', () => {
  const two = validateHistorySelection({ ...input, messageIds: ['a', 'b'] });
  assert.throws(() => selectGroupHistoryRows([row, { ...row, id: 'b' }], two, 'i', 100000), /Duplicate original/);
});
