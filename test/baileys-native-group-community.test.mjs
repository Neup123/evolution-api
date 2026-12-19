import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Native 7.2.4 parser/response regression; the IQ transport is mocked.
// Adapted from upstream communities.test.ts and groupParticipantsUpdate.
const require = createRequire(import.meta.url);
// Load production TypeScript before installing native ESM mocks; scoped tsx
// requires append a namespace query that conflicts with Node's mock loader.
const unregister = require('tsx/cjs/api').register();
const { fixtureClass } = require('./helpers/production-method-fixture.ts');
const { resolveGroupParticipantAddresses } = require('../src/utils/whatsappIdentity.ts');
const { BadRequestException } = require('../src/exceptions/400.exception.ts');
unregister();
assert.equal(require('baileys/package.json').version, '7.2.4');
const root = dirname(require.resolve('baileys/package.json'));
const lib = name => pathToFileURL(join(root, 'lib', name)).href;
let response;
let failure;
let sent = [];
const ev = new EventEmitter();
// Only query/response behavior is exercised here; no buffered callback is invoked.
ev.createBufferedFunction = fn => fn;
const learnedUsernames = [];
const base = { learnUsernames: updates => learnedUsernames.push(...updates), authState: { creds: {} }, ev, ws: new EventEmitter(), query: async node => {
  sent.push(node);
  if (failure) throw failure;
  return response;
} };
mock.module(lib('Socket/chats.js'), { namedExports: { makeChatsSocket: () => base } });
mock.module(lib('Socket/business.js'), { namedExports: { makeBusinessSocket: () => base } });
const { DEFAULT_CONNECTION_CONFIG } = await import(lib('Defaults/index.js'));
const { makeGroupsSocket } = await import(lib('Socket/groups.js'));
const { makeCommunitiesSocket } = await import(lib('Socket/communities.js'));
const groups = makeGroupsSocket(DEFAULT_CONNECTION_CONFIG);
const communities = makeCommunitiesSocket(DEFAULT_CONNECTION_CONFIG);
const parent = '120363000000000001@g.us';
const lid = '147261644390421@lid';
const pn = '15550000001@s.whatsapp.net';
const group = (id, isParent = true, tag = 'group') => ({
  tag, attrs: { id, subject: 'Fixture', creation: '1700000000', s_t: '1700000000', addressing_mode: 'lid' },
  content: [
    ...(isParent ? [{ tag: 'parent', attrs: { default_membership_approval_mode: 'request_required' } }] : []),
    { tag: 'participant', attrs: { jid: lid, phone_number: pn, type: 'superadmin' } },
  ],
});
const iq = content => ({ tag: 'iq', attrs: { type: 'result' }, content });
test('native community metadata supports both server node shapes and retains group-node PN/LID', async () => {
  response = iq([group(parent)]);
  const result = await communities.communityMetadata(parent);
  assert.equal(result.isCommunity, true);
  assert.equal(result.id, parent);
  assert.equal(result.participants[0].id, lid);
  assert.equal(result.participants[0].phoneNumber, pn);
  assert.equal(sent.at(-1).attrs.xmlns, 'w:g2');
  response = iq([group(parent, true, 'community')]);
  const legacy = await communities.communityMetadata(parent);
  assert.equal(legacy.id, parent);
  assert.equal(legacy.subject, 'Fixture');
  response = { tag: 'iq', attrs: { type: 'error' }, content: [
    { tag: 'error', attrs: { code: '404', text: 'item-not-found' } },
  ] };
  await assert.rejects(communities.communityMetadata(parent), /item-not-found/);
});
test('native community list filters regular groups and distinguishes empty result from transport rejection', async () => {
  response = iq([{ tag: 'groups', attrs: {}, content: [
    group(parent), group('120363000000000002@g.us', false),
  ] }]);
  const updates = [];
  const listener = result => updates.push(result);
  ev.on('groups.update', listener);
  try {
    const result = await communities.communityFetchAllParticipating();
    assert.deepEqual(Object.keys(result), [parent]);
    assert.equal(result[parent].participants[0].phoneNumber, pn);
    assert.equal(updates[0].length, 1);
    response = iq([{ tag: 'groups', attrs: {}, content: [] }]);
    assert.deepEqual(await communities.communityFetchAllParticipating(), {});
    failure = Error('synthetic query timeout');
    await assert.rejects(communities.communityFetchAllParticipating(), /query timeout/);
    assert.equal(updates.length, 2);
  } finally {
    failure = undefined;
    ev.off('groups.update', listener);
  }
});
test('native participant mutation response preserves original JID, optional PN and individual errors', async () => {
  response = iq([{ tag: 'add', attrs: {}, content: [
    { tag: 'participant', attrs: { jid: lid, phone_number: pn } },
    { tag: 'participant', attrs: { jid: '999@lid', error: '403' } },
  ] }]);
  const result = await groups.groupParticipantsUpdate(parent, [lid, '999@lid'], 'add');
  assert.equal(result[0].jid, lid);
  assert.equal(result[0].phoneNumber, pn);
  assert.equal(result[0].status, '200');
  assert.equal(result[1].jid, '999@lid');
  assert.equal(result[1].status, '403');
  assert.equal(Object.hasOwn(result[1], 'phoneNumber'), false);
  assert.equal(sent.at(-1).attrs.type, 'set');
});


test('installed group parser exposes the addressing mode used by Evolution participant translation', async () => {
  for (const mode of ['lid', 'pn']) {
    const node = group(parent, false);
    node.attrs.addressing_mode = mode;
    response = iq([node]);
    node.content[0].attrs.username = 'fixture_user';
    const metadata = await groups.groupMetadata(parent);
    assert.ok(learnedUsernames.some(update => update.username === 'fixture_user'));
    assert.equal(metadata.id, parent);
    assert.equal(metadata.addressingMode, mode);
    assert.equal(metadata.participants[0].id, lid);
    assert.equal(metadata.participants[0].phoneNumber, pn);
  }
});


test('installed group join-request list and approval preserve LID-only moderation identity', async () => {
  response = iq([{ tag: 'membership_approval_requests', attrs: {}, content: [
    { tag: 'membership_approval_request', attrs: { jid: lid, username: 'fixture-user', request_time: '1700000000' } },
  ] }]);
  const pending = await groups.groupRequestParticipantsList(parent);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].jid, lid);
  assert.equal(pending[0].username, 'fixture-user');
  assert.equal(sent.at(-1).attrs.type, 'get');
  response = iq([{ tag: 'membership_requests_action', attrs: {}, content: [
    { tag: 'approve', attrs: {}, content: [
      { tag: 'participant', attrs: { jid: lid } },
      { tag: 'participant', attrs: { jid: '999@lid', error: '403' } },
    ] },
  ] }]);
  const approved = await groups.groupRequestParticipantsUpdate(parent, [lid, '999@lid'], 'approve');
  assert.deepEqual(approved, [{ jid: lid, status: '200' }, { jid: '999@lid', status: '403' }]);
  assert.equal(sent.at(-1).attrs.type, 'set');
  assert.equal(sent.at(-1).content[0].content[0].content[0].attrs.jid, lid);
});

test('Evolution removal resolves PN/LID through the installed native socket, with one remove IQ per call', async () => {
  const own = '123@s.whatsapp.net';
  const other = '999@lid';
  const lookup = async () => { throw Error('unexpected mapping lookup'); };
  for (const mode of ['lid', 'pn']) {
    const node = group(parent, false);
    node.attrs.addressing_mode = mode;
    const second = mode === 'lid' ? other : '15550000002@s.whatsapp.net';
    if (mode === 'pn') node.content[0].attrs = { jid: pn, lid, type: 'superadmin' };
    response = iq([node]);
    const metadata = await groups.groupMetadata(parent);
    const target = mode === 'lid' ? lid : pn;
    // The parser exposes the authoritative pair; no network mapping is needed.
    const expected = mode === 'lid' ? [lid, second] : [pn, second];
    const cache = { get: async () => ({ data: metadata, timestamp: Date.now(), owner: own }), delete: async () => {} };
    const socket = { ...groups, user: { id: own }, signalRepository: { lidMapping: { getLIDForPN: lookup, getPNForLID: lookup } } };
    const Service = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts', 'BaileysStartupService',
      ['mutateGroupParticipants', 'updateGParticipant'], {
        resolveGroupParticipantAddresses, isJidGroup: jid => jid.endsWith('@g.us'),
        scopedGroupCacheKey: (instance, jid) => instance + ':' + jid,
        jidNormalizedUser: jid => jid, groupMetadataCache: cache, createJid: jid => jid, BadRequestException,
      });
    const service = Object.assign(new Service(), { instanceId: 'fixture', client: socket, logger: { warn() {} } });
    response = iq([{ tag: 'remove', attrs: {}, content: [
      { tag: 'participant', attrs: { jid: target, ...(mode === 'lid' ? { phone_number: pn } : {}) } },
      { tag: 'participant', attrs: { jid: second, error: '403' } },
    ] }]);
    const before = sent.length;
    const result = await service.updateGParticipant({ groupJid: parent, participants: [pn, lid, second], action: 'remove' });
    assert.equal(sent.length, before + 1);
    const request = sent.at(-1);
    assert.equal(request.attrs.to, parent);
    assert.equal(request.attrs.type, 'set');
    assert.equal(request.attrs.xmlns, 'w:g2');
    assert.equal(request.content[0].tag, 'remove');
    assert.deepEqual(request.content[0].content.map(p => p.attrs.jid), expected);
    assert.deepEqual(result.updateParticipants.map(p => [p.jid, p.status]), [[target, '200'], [second, '403']]);

    // Conflicting opposite-mode evidence must fail before emitting any IQ.
    const conflict = mode === 'lid' ? { id: '888@lid', phoneNumber: pn } : { id: '15550000003@s.whatsapp.net', lid };
    cache.get = async () => ({ data: { ...metadata, participants: [...metadata.participants, conflict] }, timestamp: Date.now(), owner: own });
    const beforeConflict = sent.length;
    await assert.rejects(service.updateGParticipant({ groupJid: parent, participants: [mode === 'lid' ? pn : lid], action: 'remove' }), error =>
      error?.status === 400 && error.message?.[0] === 'Error updating participants' && /Conflicting/.test(error.message?.[1]));
    assert.equal(sent.length, beforeConflict);
  }
});
