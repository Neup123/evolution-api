import assert from 'node:assert/strict';
import { test } from 'node:test';

import { processSyncAction } from 'baileys/lib/Utils/chat-utils.js';

import { CurrentObservedStatusMutes, type ObservedStatusMuteScope } from '../src/utils/baileys-observed-status-mutes';

const owner = '12025550123@s.whatsapp.net';
const selfLid = '987654321@lid';
const phone = '123456789@s.whatsapp.net';
const lid = '123456789@lid';
const group = '120363012345678901@g.us';
const oldGroup = '123456789-1234567890@g.us';

test('status mute observations remain exact bounded local events and reset across current owner scope', () => {
  const ledger = new CurrentObservedStatusMutes();
  const scope: ObservedStatusMuteScope = {
    socket: {},
    generation: 1,
    ownerJid: owner,
    instanceId: 'instance',
    selfLid,
  };
  assert.equal(ledger.project(), undefined);
  assert.deepEqual(ledger.project(scope), { observations: [] });

  // Actual reviewed native pure app-state parser, no socket/network. It
  // emits only explicit boolean SET observations; REMOVE is silently ignored.
  let events = 0;
  let privateReads = 0;
  const neverRead = () => {
    privateReads++;
    throw new Error('Unreviewed private native alias must not be accessed');
  };
  const emit = (event: string, value: unknown) => {
    assert.equal(event, 'status-mute.update');
    assert(ledger.observe(scope, value));
    events++;
  };
  const nativeChange = (id: string, muted: unknown, remove = false) =>
    processSyncAction(
      {
        operation: remove ? 1 : 0, // Native proto.SyncdOperation.REMOVE / SET.
        index: ['userStatusMute', id],
        syncAction: { value: { userStatusMuteAction: { muted } } },
      } as any,
      { emit } as any,
      { id: owner },
      undefined,
      undefined,
      new Map([[phone, '666666666@lid']]),
    );

  nativeChange(phone, true);
  nativeChange(lid, false); // Same digits, distinct primary namespace.
  nativeChange(group, true);
  nativeChange(phone, false); // Explicit observed false, not default or guessed.
  nativeChange(group, false, true); // No native event on REMOVE: retain only the last observation.
  nativeChange(oldGroup, null);
  assert.equal(events, 4);
  const recent = {
    observations: [
      { id: lid, muted: false },
      { id: group, muted: true },
      { id: phone, muted: false },
    ],
  };
  assert.deepEqual(ledger.project(scope), recent);
  assert(!JSON.stringify(ledger.project(scope)).includes('666666666@lid'));

  // Only copied primitives survive the event boundary.
  const native = {
    id: oldGroup,
    muted: true,
    get idAlt() {
      return neverRead();
    },
    get providerRaw() {
      return neverRead();
    },
  };
  assert(ledger.observe(scope, native));
  native.id = phone;
  native.muted = false;
  const snapshot = ledger.project(scope)!;
  assert.deepEqual(snapshot.observations.at(-1), { id: oldGroup, muted: true });
  snapshot.observations[0].muted = true;
  snapshot.observations.push({ id: '99999@lid', muted: false });
  assert.deepEqual(ledger.project(scope), {
    observations: [...recent.observations, { id: oldGroup, muted: true }],
  });

  for (const invalid of [
    undefined,
    null,
    [],
    {},
    { id: phone },
    { muted: true, idAlt: phone },
    { id: phone, muted: 'false' },
    { id: phone, muted: 0 },
    { id: phone, muted: null },
    { id: '123456789:1@s.whatsapp.net', muted: true },
    { id: '123456789@hosted', muted: true },
    { id: '123456789@hosted.lid', muted: true },
    { id: '123456789@c.us', muted: true },
    { id: '123456789', muted: true },
    { id: '01@lid', muted: true },
    { id: '0@lid', muted: true },
    { id: 'status@broadcast', muted: true },
    { id: '123@newsletter', muted: true },
    { id: '123-@g.us', muted: true },
    { id: '123@g.us\n', muted: true },
    { id: '1'.repeat(101) + '@g.us', muted: true },
    { id: '1'.repeat(81) + '@lid', muted: true },
    { id: '1'.repeat(16) + '@s.whatsapp.net', muted: true },
    {
      get id() {
        return neverRead();
      },
      muted: true,
    },
    {
      id: phone,
      get muted() {
        return neverRead();
      },
    },
    Object.defineProperty({ id: phone }, 'muted', { value: true, enumerable: false }),
    Object.create({ id: phone, muted: true }),
  ])
    assert.equal(ledger.observe(scope, invalid), false);
  assert.equal(privateReads, 0);
  assert.deepEqual(ledger.project(scope), {
    observations: [...recent.observations, { id: oldGroup, muted: true }],
  });

  // Same exact owner scope: max100 distinct rows, latest locally observed
  // row moves to the newest position; eviction is missing/unknown, not false.
  ledger.clear();
  const rows = Array.from({ length: 101 }, (_, index) => ({ id: 10000 + index + '@lid', muted: index % 2 === 0 }));
  rows.forEach((value) => assert(ledger.observe(scope, value)));
  assert.deepEqual(ledger.project(scope), { observations: rows.slice(1) });
  const corrected = { id: rows[1].id, muted: true };
  assert(ledger.observe(scope, corrected));
  assert.deepEqual(ledger.project(scope), { observations: [...rows.slice(2), corrected] });

  // Any observed identity/physical/generation change invalidates all prior
  // observations. Changing back cannot resurrect the previous ledger.
  for (const next of [
    { ...scope, socket: {} },
    { ...scope, generation: 2 },
    { ...scope, instanceId: 'another-instance' },
    { ...scope, ownerJid: '12025550124@s.whatsapp.net' },
    { ...scope, selfLid: '987654322@lid' },
    { ...scope, selfLid: null },
  ]) {
    assert(ledger.observe(scope, { id: phone, muted: true }));
    assert(ledger.synchronize(next));
    assert.deepEqual(ledger.project(next), { observations: [] });
    assert.deepEqual(ledger.project(scope), { observations: [] });
  }

  // Private scope may observe a device-qualified native self LID. It is
  // never projected, and raw exact changes on the same socket reset the ledger.
  const deviceScope = { ...scope, selfLid: '987654321:2@lid' };
  assert(ledger.observe(deviceScope, { id: phone, muted: true }));
  assert.deepEqual(ledger.project(deviceScope), { observations: [{ id: phone, muted: true }] });
  assert.equal(ledger.observe(deviceScope, { id: '123456789:2@lid', muted: true }), false);
  assert.deepEqual(ledger.project({ ...deviceScope, selfLid: '987654321:3@lid' }), { observations: [] });
  assert.deepEqual(ledger.project(deviceScope), { observations: [] });
  assert(ledger.observe(deviceScope, { id: phone, muted: true }));
  for (const invalidLid of ['987654321:256@lid', '987654321:02@lid', '987654321:-1@lid', '987654321:2@hosted.lid']) {
    assert.equal(ledger.project({ ...deviceScope, selfLid: invalidLid }), undefined);
    assert.deepEqual(ledger.project(deviceScope), { observations: [] });
  }

  const mutableScope = { ...scope };
  assert(ledger.observe(mutableScope, { id: phone, muted: true }));
  mutableScope.generation = 3;
  assert.deepEqual(ledger.project(mutableScope), { observations: [] });
  assert.deepEqual(ledger.project(scope), { observations: [] });
  assert(ledger.observe(scope, { id: phone, muted: true }));
  assert.equal(ledger.project({ ...scope, selfLid: group }), undefined);
  assert.deepEqual(ledger.project(scope), { observations: [] });
  assert(ledger.observe(scope, { id: phone, muted: true }));
  assert.equal(ledger.synchronize(undefined), false);
  assert.equal(ledger.project(undefined), undefined);
  assert.deepEqual(ledger.project(scope), { observations: [] });
  assert(ledger.observe(scope, { id: phone, muted: true }));
  ledger.clear();
  assert.deepEqual(ledger.project(scope), { observations: [] });
});
