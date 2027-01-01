import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  NewChatMessageCappingMVStatusType,
  NewChatMessageCappingOTEStatusType,
  NewChatMessageCappingStatusType,
} from 'baileys';

import {
  projectBaileysDefaultDisappearingMode,
  projectBaileysNewChatThreadCap,
} from '../src/utils/baileys-account-diagnostics';

test('self-account diagnostics project only observed timer and thread facts without defaults or derived eligibility', () => {
  let privateReads = 0;
  const neverRead = () => {
    privateReads++;
    throw new Error('Unreviewed native attribute must not be accessed');
  };
  const actualTimer = {
    duration: 0,
    timestamp: 0,
    get raw() {
      return neverRead();
    },
  };
  assert.deepEqual(projectBaileysDefaultDisappearingMode(actualTimer), { duration: 0, timestamp: 0 });
  assert.deepEqual(projectBaileysDefaultDisappearingMode({ duration: 86400, timestamp: Number.MAX_SAFE_INTEGER }), {
    duration: 86400,
    timestamp: Number.MAX_SAFE_INTEGER,
  });
  for (const invalid of [
    undefined,
    null,
    [],
    {},
    { duration: 0 },
    { timestamp: 0 },
    { duration: null, timestamp: 0 },
    { duration: 0, timestamp: undefined },
    { duration: '0', timestamp: 1 },
    { duration: -1, timestamp: 1 },
    { duration: 1, timestamp: -1 },
    { duration: 1.5, timestamp: 1 },
    { duration: 1, timestamp: Number.MAX_SAFE_INTEGER + 1 },
    { duration: Infinity, timestamp: 1 },
    { duration: 1, timestamp: NaN },
    Object.create({ duration: 0, timestamp: 0 }),
    {
      duration: 0,
      get timestamp() {
        return neverRead();
      },
    },
  ])
    assert.equal(projectBaileysDefaultDisappearingMode(invalid), undefined);

  const actualThread = {
    total_quota: -1,
    used_quota: -3,
    cycle_start_timestamp: '00000000',
    cycle_end_timestamp: '18446744073709551615',
    server_sent_timestamp: '0',
    capping_status: 'NONE',
    ote_status: 'ACTIVE_IN_CURRENT_CYCLE',
    mv_status: 'ACTIVE_UPGRADE_AVAILABLE',
    get subscription_status() {
      return neverRead();
    },
    get arbitrary() {
      return neverRead();
    },
  };
  assert.deepEqual(projectBaileysNewChatThreadCap(actualThread), {
    total_quota: -1,
    used_quota: -3,
    cycle_start_timestamp: '00000000',
    cycle_end_timestamp: '18446744073709551615',
    server_sent_timestamp: '0',
    capping_status: 'NONE',
    ote_status: 'ACTIVE_IN_CURRENT_CYCLE',
    mv_status: 'ACTIVE_UPGRADE_AVAILABLE',
  });
  assert.deepEqual(
    projectBaileysNewChatThreadCap({
      total_quota: null,
      used_quota: 0,
      cycle_start_timestamp: null,
      cycle_end_timestamp: undefined,
      capping_status: null,
      subscription_status: { status: 'private', name: 'Never return this' },
      remaining: 100,
      unlimited: true,
      eligible: true,
    }),
    { used_quota: 0 },
  );
  assert.deepEqual(
    projectBaileysNewChatThreadCap({
      total_quota: Number.MIN_SAFE_INTEGER,
      used_quota: Number.MAX_SAFE_INTEGER,
    }),
    { total_quota: Number.MIN_SAFE_INTEGER, used_quota: Number.MAX_SAFE_INTEGER },
  );

  // Preserve every exact enum value of the reviewed installed provider.
  for (const capping_status of Object.values(NewChatMessageCappingStatusType))
    assert.deepEqual(projectBaileysNewChatThreadCap({ capping_status }), { capping_status });
  for (const ote_status of Object.values(NewChatMessageCappingOTEStatusType))
    assert.deepEqual(projectBaileysNewChatThreadCap({ ote_status }), { ote_status });
  for (const mv_status of Object.values(NewChatMessageCappingMVStatusType))
    assert.deepEqual(projectBaileysNewChatThreadCap({ mv_status }), { mv_status });

  // Even a single malformed known field invalidates the response; missing or
  // unsupported fields alone never become a no-limit/zero/eligible success.
  for (const invalid of [
    undefined,
    null,
    [],
    {},
    { used_quota: null, capping_status: undefined },
    { subscription_status: { status: 'unknown', name: 'private' } },
    { arbitrary: 'private' },
    Object.create({ used_quota: 0 }),
    { total_quota: 1, used_quota: '0' },
    { total_quota: 1, used_quota: 0.1 },
    { total_quota: Number.MAX_SAFE_INTEGER + 1, used_quota: 0 },
    { total_quota: 1, used_quota: Infinity },
    { total_quota: 1, cycle_start_timestamp: 0 },
    { total_quota: 1, cycle_start_timestamp: '' },
    { total_quota: 1, cycle_start_timestamp: ' 0' },
    { total_quota: 1, cycle_start_timestamp: '0\n' },
    { total_quota: 1, cycle_start_timestamp: '-1' },
    { total_quota: 1, cycle_start_timestamp: '1e3' },
    { total_quota: 1, cycle_end_timestamp: '1'.repeat(21) },
    { total_quota: 1, server_sent_timestamp: '0.5' },
    { total_quota: 1, capping_status: 'none' },
    { total_quota: 1, ote_status: 'UNKNOWN' },
    { total_quota: 1, mv_status: 'ACTIVE\n' },
    {
      total_quota: 1,
      get used_quota() {
        return neverRead();
      },
    },
    Object.defineProperty({ total_quota: 1 }, 'used_quota', { value: 0, enumerable: false }),
  ])
    assert.equal(projectBaileysNewChatThreadCap(invalid), undefined);

  assert.equal(privateReads, 0);
});
