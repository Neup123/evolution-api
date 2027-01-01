import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  hasCurrentCommunityAdmin,
  hasScopedCachedCommunityAdmin,
  type ScopedCommunityAdminCacheOwner,
} from '../src/api/services/scoped-group-metadata-batch.service';
import { projectBaileysCommunitySubgroupCounts } from '../src/utils/baileys-community-subgroup-counts';

const parent = '120363000000000001@g.us';
const child = '120363000000000002@g.us';
const historicalChild = '12025550123-1234567890@g.us';
const owner = '12025550101@s.whatsapp.net';
const selfLid = '999999:2@lid';
const selfIds = [owner, selfLid];
const now = 1760000000000;
const expected: ScopedCommunityAdminCacheOwner = {
  nonce: 'synthetic-current-service',
  generation: 7,
  instanceId: 'fixture-instance',
  ownerJid: owner,
  selfLid,
};
const metadata = {
  id: parent,
  isCommunity: true,
  isCommunityAnnounce: false,
  missingParticipantIdentification: false,
  participants: [
    { id: '999999@lid', admin: 'admin' },
    { id: '12025550102@s.whatsapp.net', admin: null },
  ],
};
const cached = {
  owner,
  timestamp: now - 1,
  data: metadata,
  nativeOwnerScope: expected,
};

test('community subgroup counts require exact current parent admin evidence and project only bounded observed count rows', () => {
  assert(hasCurrentCommunityAdmin(metadata, parent, selfIds));
  assert(
    hasCurrentCommunityAdmin(
      {
        ...metadata,
        participants: [{ id: owner, admin: 'superadmin' }],
      },
      parent,
      selfIds,
    ),
  );
  assert(hasScopedCachedCommunityAdmin(cached, parent, owner, selfIds, expected, now));
  assert(hasScopedCachedCommunityAdmin({ ...cached, timestamp: now - 3600000 }, parent, owner, selfIds, expected, now));

  // The actual current LID is a provider-observed alternate self identity;
  // matching digits in a different namespace alone are never authority.
  const sameDigits = {
    ...metadata,
    participants: [{ id: '12025550101@lid', admin: 'admin' }],
  };
  assert(!hasCurrentCommunityAdmin(sameDigits, parent, [owner]));
  for (const invalid of [
    { ...metadata, id: child },
    { ...metadata, isCommunity: false },
    { ...metadata, isCommunityAnnounce: true },
    { ...metadata, linkedParent: child },
    { ...metadata, joinRequestPending: true },
    { ...metadata, groupJoinContext: true },
    { ...metadata, missingParticipantIdentification: true },
    { ...metadata, missingParticipantIdentification: undefined }, // Native direct <community> parser omits this.
    { ...metadata, participants: [] },
    { ...metadata, owner, participants: [{ id: owner, admin: null }] },
    { ...metadata, participants: [{ id: '999999@lid', admin: 'admin', error: '403' }] },
    { ...metadata, participants: [{ id: '999999@lid', admin: 'admin', joinRequestPending: true }] },
    {
      ...metadata,
      participants: [
        { id: '999999@lid', admin: 'admin' },
        { id: '999999:3@lid', admin: null },
      ],
    },
    {
      ...metadata,
      participants: [
        { id: '999999@lid', admin: 'admin' },
        { id: owner, admin: null },
      ],
    },
  ])
    assert(!hasCurrentCommunityAdmin(invalid, parent, selfIds));

  for (const invalid of [
    undefined,
    { ...cached, owner: '12025550111@s.whatsapp.net' },
    { ...cached, timestamp: now + 1 },
    { ...cached, timestamp: now - 3600001 },
    { ...cached, data: { ...metadata, isCommunity: false } },
    { ...cached, nativeOwnerScope: undefined }, // Existing unmarked cache must not authorize this new read.
    { ...cached, nativeOwnerScope: { ...expected, nonce: 'old-restarted-service' } },
    { ...cached, nativeOwnerScope: { ...expected, generation: expected.generation - 1 } },
    { ...cached, nativeOwnerScope: { ...expected, instanceId: 'other-instance' } },
    { ...cached, nativeOwnerScope: { ...expected, ownerJid: '12025550111@s.whatsapp.net' } },
    { ...cached, nativeOwnerScope: { ...expected, selfLid: '333333@lid' } },
  ])
    assert(!hasScopedCachedCommunityAdmin(invalid, parent, owner, selfIds, expected, now));
  assert(!hasScopedCachedCommunityAdmin(cached, parent, owner, [owner, '333333@lid'], expected, now));

  let privateReads = 0;
  const neverRead = () => {
    privateReads++;
    throw new Error('Unreviewed private subgroup fields must not be accessed');
  };
  const nativeCounts = [
    {
      id: historicalChild,
      participantCount: 0,
      get owner() {
        return neverRead();
      },
    },
    {
      id: child,
      participantCount: 123,
      get participants() {
        return neverRead();
      },
      get inviteCode() {
        return neverRead();
      },
    },
  ];
  assert.deepEqual(projectBaileysCommunitySubgroupCounts(parent, nativeCounts), {
    parentJid: parent,
    counts: [
      { id: historicalChild, participantCount: 0 },
      { id: child, participantCount: 123 },
    ],
  });
  assert.deepEqual(projectBaileysCommunitySubgroupCounts(parent, []), { parentJid: parent, counts: [] });
  assert.deepEqual(
    projectBaileysCommunitySubgroupCounts(parent, [{ id: child, participantCount: Number.MAX_SAFE_INTEGER }]),
    {
      parentJid: parent,
      counts: [{ id: child, participantCount: Number.MAX_SAFE_INTEGER }],
    },
  );
  const exact100 = Array.from({ length: 100 }, (_, index) => ({ id: index + 2000 + '@g.us', participantCount: index }));
  assert.deepEqual(projectBaileysCommunitySubgroupCounts(parent, exact100), { parentJid: parent, counts: exact100 });
  for (const invalid of [
    undefined,
    null,
    {},
    { counts: [] },
    new Array(1),
    Object.assign([{ id: child, participantCount: 0 }], { extra: 'unreviewed' }),
    [{ id: parent, participantCount: 1 }],
    [
      { id: child, participantCount: 1 },
      { id: child, participantCount: 2 },
    ],
    [{ id: '120363000000000002', participantCount: 0 }],
    [{ id: child + '\n', participantCount: 0 }],
    [{ id: '12025550101@s.whatsapp.net', participantCount: 0 }],
    [{ id: '12025550101@lid', participantCount: 0 }],
    [{ id: child }],
    [{ id: child, participantCount: null }],
    [{ id: child, participantCount: '0' }],
    [{ id: child, participantCount: -1 }],
    [{ id: child, participantCount: 1.5 }],
    [{ id: child, participantCount: Infinity }],
    [{ id: child, participantCount: Number.MAX_SAFE_INTEGER + 1 }],
    [Object.create({ id: child, participantCount: 0 })],
    [
      {
        id: child,
        get participantCount() {
          return neverRead();
        },
      },
    ],
    [...exact100, { id: '3000@g.us', participantCount: 0 }],
  ])
    assert.equal(projectBaileysCommunitySubgroupCounts(parent, invalid), undefined);
  assert.equal(projectBaileysCommunitySubgroupCounts(parent + '\n', []), undefined);
  assert.equal(privateReads, 0);
});
