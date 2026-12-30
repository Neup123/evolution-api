import assert from 'node:assert/strict';
import { test } from 'node:test';

import { migrateLegacyAutomationSafety } from '../src/api/services/outbound-safety.service';
import { fixtureClass } from './helpers/production-method-fixture';

const Channel = fixtureClass('src/api/services/channel.service.ts', 'ChannelStartupService', [
  'loadSettings',
  'applyPersistedSettings',
  'setSettings',
], { migrateLegacyAutomationSafety });

function setup() {
  const instance = new Channel();
  instance.instanceId = 'synthetic-instance';
  let row: Record<string, unknown> = {
    rejectCall: false,
    msgCall: '',
    groupsIgnore: false,
    alwaysOnline: true,
    readMessages: false,
    readStatus: false,
    syncFullHistory: true,
    wavoipToken: 'synthetic-existing-value',
    automationSafety: { enabled: true },
    mistakesGenerator: { enabled: false, minLetters: 1, maxLetters: 2, probability: 0 },
  };
  const calls: string[] = [];
  instance.localSettings = {};
  instance.client = { ws: { close: () => calls.push('close'), connect: () => calls.push('connect') } };
  instance.prismaRepository = { setting: {
    findUnique: async () => ({ ...row }),
    upsert: async ({ update }: { update: Record<string, unknown> }) => {
      row = { ...row, ...Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined)) };
      return { ...row };
    },
  } };
  return { instance, calls, getRow: () => row };
}

test('saving unrelated settings keeps persisted outbound safety in the running instance', async () => {
  const { instance, calls, getRow } = setup();
  await instance.loadSettings();
  await instance.setSettings({ rejectCall: true });
  assert.equal(instance.localSettings.rejectCall, true);
  assert.deepEqual(instance.localSettings.automationSafety, migrateLegacyAutomationSafety(getRow().automationSafety as any));
  assert.equal('enabled' in instance.localSettings.automationSafety, false);
  assert.deepEqual(instance.localSettings.mistakesGenerator, getRow().mistakesGenerator);
  assert.equal(instance.localSettings.wavoipToken, getRow().wavoipToken);
  assert.deepEqual(calls, []);
});

test('same explicit legacy VoIP token does not reconnect', async () => {
  const { instance, calls } = setup();
  await instance.loadSettings();
  await instance.setSettings({ wavoipToken: 'synthetic-existing-value' });
  assert.deepEqual(calls, []);
});

test('changed explicit nonempty legacy VoIP token retains the existing reconnect behavior', async () => {
  const { instance, calls } = setup();
  await instance.loadSettings();
  await instance.setSettings({ wavoipToken: 'synthetic-replacement-value' });
  assert.deepEqual(calls, ['close', 'connect']);
});

test('persistence failure does not mutate live settings or reconnect', async () => {
  const { instance, calls } = setup();
  await instance.loadSettings();
  const before = { ...instance.localSettings };
  instance.prismaRepository.setting.upsert = async () => { throw new Error('synthetic write failure'); };
  await assert.rejects(instance.setSettings({ rejectCall: true }), /synthetic write failure/);
  assert.deepEqual(instance.localSettings, before);
  assert.deepEqual(calls, []);
});

test('legacy switch is removed on write while explicit protection values and waits survive', async () => {
  const { instance, getRow } = setup();
  await instance.loadSettings();
  await instance.setSettings({ automationSafety: { enabled: false, typing: { minMs: 1200, maxMs: 1800 }, rateLimit: { instancePerHour: 4 }, suppression: { recipients: ['15550000000'] } } });
  const saved = getRow().automationSafety as any;
  assert.equal('enabled' in saved, false);
  assert.equal(saved.rateLimit.instancePerHour, 4);
  assert.equal(saved.typing.minMs, 1200);
  assert.equal(saved.typing.maxMs, 1800);
  assert.deepEqual(saved.suppression.recipients, ['15550000000']);
  assert.equal(saved.duplicate.enabled, true);
});
