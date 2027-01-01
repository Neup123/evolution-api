import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  executeScopedGroupMetadataBatch,
  ScopedGroupBatchError,
  type ScopedGroupBatchErrorCode,
  scopedGroupBatchPublicError,
} from '../src/api/services/scoped-group-metadata-batch.service';

const now = 5_000_000;
const owner = '12345@s.whatsapp.net';
const selfLid = '99999@lid';
const groups = {
  one: '120363001@g.us',
  two: '12345-67890@g.us', // historical valid canonical bare group JID
  three: '120363003@g.us',
  four: '120363004@g.us',
  five: '120363005@g.us',
  six: '120363006@g.us',
};
const member = { id: owner, admin: null };
const participantLid = { id: selfLid, admin: null };
const meta = (id: string, value: Record<string, unknown> = {}) => ({
  id,
  subject: 'Actual group',
  participants: [member],
  missingParticipantIdentification: false,
  size: 1,
  ...value,
});
const cache = (id: string, data = meta(id)) => ({
  owner,
  timestamp: now - 1000,
  data,
});
const code = (expected: ScopedGroupBatchErrorCode) => (error: unknown) =>
  error instanceof ScopedGroupBatchError && error.code === expected;

function fixture(
  raw: unknown,
  caches: Map<string, unknown> = new Map(Object.values(groups).map((jid) => [jid, cache(jid)])),
) {
  const local: string[] = [];
  const native: string[][] = [];
  let current = true;
  let clock = now;
  const deps = {
    ownerJid: owner,
    selfIds: [owner, selfLid],
    current: () => current,
    now: () => clock,
    readCache: async (jid: string) => {
      local.push(jid);
      return caches.get(jid);
    },
    fetch: async (jids: string[]) => {
      native.push(jids);
      return raw;
    },
  };
  return {
    deps,
    local,
    native,
    setCurrent: (next: boolean) => (current = next),
    setClock: (next: number) => (clock = next),
  };
}

test('7.4 scoped group batch uses one selected native read, verifies membership and projects closed requested-order categories', async () => {
  const { one, two, three, four, five, six } = groups;
  const raw = {
    groups: {
      [five]: meta(five, {
        participants: [{ id: '12345@lid' }], // same digits as PN do not prove self
        owner: 'private-provider-owner',
      }),
      [six]: meta(six, {
        subject: 'Actual LID group',
        participants: [participantLid],
        size: 3,
        missingParticipantIdentification: true,
        addressingMode: 'lid',
        announce: false,
        restrict: true,
        isCommunity: false,
        isCommunityAnnounce: true,
        joinApprovalMode: false,
        ephemeralDuration: 86400,
        desc: 'private description',
        inviteCode: 'private invite',
        owner: 'private provider owner',
        unknown: { secret: 'private native details' },
      }),
      [one]: meta(one, {
        subject: 'Actual group one',
        addressingMode: 'pn', // native defaults absent attr to PN, don't claim proof
        size: 1,
        announce: true,
        owner: 'private provider owner',
        participants: [member],
      }),
    },
    errors: [{ jid: two, status: 'private provider error' }],
    truncated: [{ jid: three, size: 300 }],
    missing: [four],
  };
  const order = [six, one, three, four, five, two];
  const f = fixture(raw);
  assert.deepEqual(await executeScopedGroupMetadataBatch({ jids: order }, f.deps), {
    method: 'groupMetadataBatch',
    result: {
      groups: [
        {
          id: six,
          subject: 'Actual LID group',
          size: 3,
          addressingMode: 'lid',
          announce: false,
          restrict: true,
          isCommunity: false,
          isCommunityAnnounce: true,
          joinApprovalMode: false,
          ephemeralDuration: 86400,
        },
        { id: one, subject: 'Actual group one', size: 1, announce: true },
      ],
      errors: [{ jid: five }, { jid: two }],
      truncated: [{ jid: three }],
      missing: [four],
    },
  });
  assert.deepEqual(f.local, order);
  assert.deepEqual(f.native, [order]);
});

test('7.4 group batch rejects arbitrary targets and unproven cached owner/membership before any native lookup', async () => {
  const { one, two } = groups;
  const valid = cache(one);
  const target = cache(two);
  const invalidCases = [
    undefined,
    { ...target, owner: '12345@lid' },
    { ...target, timestamp: now - 3600001 },
    { ...target, timestamp: now + 1 },
    { ...target, data: meta(one) },
    { ...target, data: meta(two, { participants: [{ id: '12345@lid' }] }) },
    { ...target, data: meta(two, { participants: [{ id: owner, error: '403' }] }) },
    { ...target, data: meta(two, { participants: [{ id: owner, joinRequestPending: true }] }) },
    { ...target, data: meta(two, { groupJoinContext: true }) },
  ];
  for (const bad of invalidCases) {
    const f = fixture(
      {},
      new Map<string, unknown>([
        [one, valid],
        [two, bad],
      ]),
    );
    await assert.rejects(
      executeScopedGroupMetadataBatch({ jids: [one, two] }, f.deps),
      code('group_membership_unproven'),
    );
    assert.equal(f.native.length, 0);
  }
  const f = fixture({});
  for (const invalid of [
    {},
    { jids: [] },
    { jids: [one, one] },
    { jids: [one, '12345'] },
    { jids: [one, '12345@s.whatsapp.net'] },
    { jids: [one, 'https://chat.whatsapp.com/private-invite'] },
    { jids: [one, one + '\n'] },
    { jids: [one], raw: {} },
    { jids: Array.from({ length: 21 }, (_, i) => 100 + i + '@g.us') },
  ]) {
    await assert.rejects(executeScopedGroupMetadataBatch(invalid, f.deps), code('group_batch_invalid_request'));
  }
  assert.equal(f.local.length, 0);
  assert.equal(f.native.length, 0);
  // Freshness is checked after cache lookup, not just at initial admission.
  const expiring = fixture({}, new Map([[one, { ...valid, timestamp: now - 3600000 }]]));
  await assert.rejects(
    executeScopedGroupMetadataBatch(
      { jids: [one] },
      {
        ...expiring.deps,
        readCache: async () => {
          expiring.setClock(now + 1);
          return { ...valid, timestamp: now - 3600000 };
        },
      },
    ),
    code('group_membership_unproven'),
  );
  assert.equal(expiring.native.length, 0);
});

test('7.4 group batch fails closed on malformed/foreign/overlapping response and owner replacement, with no raw diagnostic', async () => {
  const { one, two } = groups;
  const valid = { groups: { [one]: meta(one) }, errors: [], truncated: [], missing: [two] };
  const malformed = [
    { ...valid, groups: { [one]: meta(two) } },
    { ...valid, groups: { ...valid.groups, '123456789@g.us': meta('123456789@g.us') } },
    { ...valid, errors: [{ jid: one, status: 'private marker' }] },
    { ...valid, missing: [two, two] },
    { ...valid, truncated: [{ jid: two, size: 0 }] },
    { ...valid, missing: [] },
    { ...valid, groups: { [one]: meta(one, { participants: null }) } },
  ];
  for (const raw of malformed) {
    const f = fixture(raw);
    await assert.rejects(executeScopedGroupMetadataBatch({ jids: [one, two] }, f.deps), code('group_batch_unverified'));
    assert.deepEqual(f.native, [[one, two]]);
  }

  const f = fixture(valid);
  f.setCurrent(false);
  await assert.rejects(executeScopedGroupMetadataBatch({ jids: [one, two] }, f.deps), code('group_batch_unavailable'));
  assert.equal(f.local.length, 0);
  f.setCurrent(true);
  await assert.rejects(
    executeScopedGroupMetadataBatch(
      { jids: [one, two] },
      {
        ...f.deps,
        readCache: async (jid) => {
          f.setCurrent(false);
          return cache(jid);
        },
      },
    ),
    code('group_batch_unavailable'),
  );
  assert.equal(f.native.length, 0);
  f.setCurrent(true);
  await assert.rejects(
    executeScopedGroupMetadataBatch(
      { jids: [one, two] },
      {
        ...f.deps,
        fetch: async (jids) => {
          f.native.push(jids);
          f.setCurrent(false);
          return valid;
        },
      },
    ),
    code('group_batch_unavailable'),
  );
  assert.equal(f.native.length, 1);
  f.setCurrent(true);
  await assert.rejects(
    executeScopedGroupMetadataBatch(
      { jids: [one, two] },
      {
        ...f.deps,
        fetch: async (jids) => {
          f.native.push(jids);
          throw new Error('private provider details, signed invite, recipient id');
        },
      },
    ),
    (error) => {
      assert(code('group_batch_unavailable')(error));
      const response = scopedGroupBatchPublicError(error);
      assert.equal(response.message[0].retryable, false);
      assert(!JSON.stringify(response).includes('private provider details'));
      return true;
    },
  );
  assert.equal(f.native.length, 2);

  const uncertain = fixture({
    groups: {
      [one]: meta(one, {
        size: 1,
        missingParticipantIdentification: true,
        subject: '\u0001unsafe',
        addressingMode: 'pn',
      }),
    },
    errors: [],
    truncated: [{ jid: two, size: 0 }],
    missing: [],
  });
  assert.deepEqual(await executeScopedGroupMetadataBatch({ jids: [one, two] }, uncertain.deps), {
    method: 'groupMetadataBatch',
    result: { groups: [{ id: one }], errors: [], truncated: [{ jid: two }], missing: [] },
  });
  // A native list may include device-qualified copies of the same member;
  // never infer group size from duplicate user identity records.
  const duplicateDevices = fixture({
    groups: {
      [one]: meta(one, {
        subject: '',
        size: 2,
        missingParticipantIdentification: false,
        participants: [{ id: '12345:1@s.whatsapp.net' }, { id: '12345:2@s.whatsapp.net' }],
      }),
    },
    errors: [],
    truncated: [],
    missing: [],
  });
  assert.deepEqual(await executeScopedGroupMetadataBatch({ jids: [one] }, duplicateDevices.deps), {
    method: 'groupMetadataBatch',
    result: { groups: [{ id: one }], errors: [], truncated: [], missing: [] },
  });
});
