import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { proto } from 'protococktail';

// Installed native capability only. The fork must independently verify
// hidden-participant projection/authorization before exposing voter lists.
const require = createRequire(import.meta.url);
assert.equal(require('baileys/package.json').version, '7.2.4');
const root = dirname(require.resolve('baileys/package.json'));
const lib = name => pathToFileURL(join(root, 'lib', name)).href;
const { getAggregateVotesInPollMessage, getContentType, normalizeMessageContent } = await import(lib('Utils/messages.js'));
const { isRealMessage } = await import(lib('Utils/process-message.js'));
const { isGroupHistoryShareableMessage } = await import(lib('Utils/group-history.js'));
const group = '120363000000000000@g.us';
const poll = proto.Message.decode(proto.Message.encode({ pollCreationMessageV6: {
  name: 'Synthetic poll', options: [{ optionName: 'A' }, { optionName: 'B' }],
  selectableOptionsCount: 1, endTime: 1800000000, hideParticipantName: true,
} }).finish());
test('V6 preserves end time and hidden-participant flag and is a real group-history message', () => {
  assert.equal(getContentType(normalizeMessageContent(poll)), 'pollCreationMessageV6');
  assert.equal(poll.pollCreationMessageV6.endTime.toString(), '1800000000');
  assert.equal(poll.pollCreationMessageV6.hideParticipantName, true);
  assert.equal(isRealMessage({ key: { remoteJid: group, id: 'fixture-poll' }, message: poll }), true);
  assert.equal(isGroupHistoryShareableMessage({ message: poll }), true);
});
test('native V6 aggregation recognizes selected option hash; no fork privacy claim', () => {
  const result = getAggregateVotesInPollMessage({ message: poll, pollUpdates: [{
    pollUpdateMessageKey: { remoteJid: group, id: 'fixture-vote', participant: '111@s.whatsapp.net' },
    vote: { selectedOptions: [createHash('sha256').update('A').digest()] },
  }] });
  assert.deepEqual(result.map(x => ({ name: x.name, count: x.voters.length })), [{ name: 'A', count: 1 }, { name: 'B', count: 0 }]);
});
