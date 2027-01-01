import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parsePrivacyExceptions } from 'baileys/lib/Utils/privacy-exceptions.js';

import { projectBaileysPrivacyExceptions } from '../src/utils/baileys-privacy-exceptions';

const category = 'status';
const lid = '123456789@lid';
const phone = '123456789@s.whatsapp.net';
const otherPhone = '12025550123@s.whatsapp.net';
const version = 'SYNTHETIC_LIST_VERSION_NEVER_RETURN';
const privacyReply = (list: unknown[] = []) => ({
  tag: 'iq',
  attrs: {},
  content: [{ tag: 'privacy', attrs: {}, content: list }],
});

test('privacy exceptions return only bounded actual primary IDs from a versioned parsed self-account reply', () => {
  // Actual reviewed native parser, no socket or network. A missing list
  // becomes [] and inferred PN mode; the absent version must remain unknown.
  const missingList = parsePrivacyExceptions(privacyReply() as any, category).exceptions;
  assert.deepEqual(missingList.users, []);
  assert.equal(projectBaileysPrivacyExceptions(category, missingList), undefined);

  const actualParsed = parsePrivacyExceptions(
    privacyReply([
      {
        tag: 'list',
        attrs: { name: category, dhash: version },
        content: [
          { tag: 'user', attrs: { jid: lid, pn_jid: otherPhone, username: 'private' } },
          { tag: 'user', attrs: { jid: phone } }, // Same digits, distinct native primary namespace.
          { tag: 'user', attrs: { jid: 'not-an-identity' } }, // Native parser drops this, so completeness is not claimed.
        ],
      },
    ]) as any,
    category,
  ).exceptions;
  const result = projectBaileysPrivacyExceptions(category, actualParsed);
  assert.deepEqual(result, { category, observedExceptionIds: [lid, phone] });
  assert(!JSON.stringify(result).includes(version));
  assert(!JSON.stringify(result).includes(otherPhone));
  assert(!JSON.stringify(result).includes('private'));

  const explicitEmpty = parsePrivacyExceptions(
    privacyReply([
      {
        tag: 'list',
        attrs: { name: category, dhash: version },
        content: [],
      },
    ]) as any,
    category,
  ).exceptions;
  assert.deepEqual(projectBaileysPrivacyExceptions(category, explicitEmpty), { category, observedExceptionIds: [] });

  let privateReads = 0;
  const neverRead = () => {
    privateReads++;
    throw new Error('Unreviewed native private data must not be accessed');
  };
  const makeReply = (users: unknown[], selectedCategory: unknown = category) => ({
    category: selectedCategory,
    dhash: version,
    users,
    get addressingMode() {
      return neverRead();
    },
    get providerRaw() {
      return neverRead();
    },
  });
  assert.deepEqual(
    projectBaileysPrivacyExceptions(
      category,
      makeReply([
        {
          id: lid,
          get phoneNumber() {
            return neverRead();
          },
          get username() {
            return neverRead();
          },
        },
        {
          id: phone,
          get lid() {
            return neverRead();
          },
        },
      ]),
    ),
    { category, observedExceptionIds: [lid, phone] },
  );
  for (const context of ['last', 'profile', 'status', 'groupadd'])
    assert.deepEqual(projectBaileysPrivacyExceptions(context, makeReply([{ id: otherPhone }], context)), {
      category: context,
      observedExceptionIds: [otherPhone],
    });
  const exact100 = Array.from({ length: 100 }, (_, index) => ({ id: 10000 + index + '@lid' }));
  assert.deepEqual(projectBaileysPrivacyExceptions(category, makeReply(exact100)), {
    category,
    observedExceptionIds: exact100.map(({ id }) => id),
  });

  // Malformed/unversioned/unknown is not an authoritative empty exception list.
  for (const invalid of [
    undefined,
    null,
    [],
    {},
    { category, users: [{ id: phone }] },
    { category, dhash: '', users: [] },
    { category, dhash: 'none', users: [] }, // Native update's absent-version sentinel.
    { category, dhash: '   ', users: [] },
    { category, dhash: '\nprivate', users: [] },
    { category, dhash: 'x'.repeat(513), users: [] },
    { category, dhash: 123, users: [] },
    {
      category,
      get dhash() {
        return neverRead();
      },
      users: [],
    },
    Object.defineProperty({ category, users: [] }, 'dhash', { value: version, enumerable: false }),
    { category: 'profile', dhash: version, users: [{ id: phone }] },
    { category, dhash: version, users: null },
    Object.create({ category, dhash: version, users: [] }),
    makeReply(new Array(1)),
    makeReply(Object.assign([{ id: phone }], { extra: 'private' })),
    makeReply([{ id: phone }, { id: phone }]),
    makeReply([{ id: '123456789:1@s.whatsapp.net' }]),
    makeReply([{ id: '123456789@hosted' }]),
    makeReply([{ id: '123456789@hosted.lid' }]),
    makeReply([{ id: '123456789@c.us' }]),
    makeReply([{ id: '123456789' }]),
    makeReply([{ id: '123456789@g.us' }]),
    makeReply([{ id: 'status@broadcast' }]),
    makeReply([{ id: '0@lid' }]),
    makeReply([{ id: '0123@lid' }]),
    makeReply([{ id: '123@lid\n' }]),
    makeReply([{ id: '1'.repeat(81) + '@lid' }]),
    makeReply([{ id: '1'.repeat(16) + '@s.whatsapp.net' }]),
    makeReply([{ lid }]), // Never reconstruct a missing native primary id.
    makeReply([Object.create({ id: phone })]),
    makeReply([
      {
        get id() {
          return neverRead();
        },
      },
    ]),
    makeReply([...exact100, { id: '90000@lid' }]),
  ])
    assert.equal(projectBaileysPrivacyExceptions(category, invalid), undefined);
  for (const unsupported of [undefined, null, '', 'story', 'online', 'STATUS', 'status\n'])
    assert.equal(projectBaileysPrivacyExceptions(unsupported, makeReply([], unsupported)), undefined);
  assert.equal(privateReads, 0);
});
