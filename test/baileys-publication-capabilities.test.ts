import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { validateEvent, validatePoll } from 'baileys';

import { BAILEYS_VERSION } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { Integration } from '../src/api/types/wa.types';
import { TARGET_NATIVE_BAILEYS_VERSION } from '../src/utils/native-socket-lifecycle';
import {
  checkedBaileysConnectionEvidence,
  checkedBaileysPublicationCapabilities,
} from '../src/validate/baileys.schema';
import { fixtureClass } from './helpers/production-method-fixture';

const nativePath = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const nativeMethod = 'getBaileysPublicationCapabilities';
const caps = { checkedTextPoll: true, checkedEvent: true, pollAddOption: true };

function nativeFixture(
  version: string,
  pollValidator: unknown = validatePoll,
  eventValidator: unknown = validateEvent,
) {
  return fixtureClass(nativePath, 'BaileysStartupService', [nativeMethod], {
    BAILEYS_VERSION: version,
    TARGET_NATIVE_BAILEYS_VERSION,
    validatePoll: pollValidator,
    validateEvent: eventValidator,
  });
}

function neverSend() {
  throw new Error('Capability observation must not invoke a publication');
}

test('connection state exposes only actual checked Baileys publication support independent of readiness', async () => {
  // Actual reviewed same-image route registrations use the same existing
  // instance guard chain. The dedicated route test separately exercises
  // controller/parser/auth without a socket.
  const index = readFileSync('src/api/routes/index.router.ts', 'utf8');
  const messageRouter = readFileSync('src/api/routes/sendMessage.router.ts', 'utf8');
  const instanceRouter = readFileSync('src/api/routes/instance.router.ts', 'utf8');
  assert.match(index, /const guards\s*=\s*\[instanceExistsGuard,\s*instanceLoggedGuard,\s*authGuard\['apikey'\]\]/);
  assert.match(index, /\.use\('\/message',\s*new MessageRouter\(\.\.\.guards\)\.router\)/);
  assert.match(index, /\.use\('\/instance',\s*new InstanceRouter\(configService,\s*\.\.\.guards\)\.router\)/);
  assert.match(messageRouter, /\.post\(\s*this\.routerPath\('sendTypedPoll'\),\s*\.\.\.guards/);
  assert.match(messageRouter, /\.post\(\s*this\.routerPath\('sendEvent'\),\s*\.\.\.guards/);
  assert.match(instanceRouter, /\.get\(\s*this\.routerPath\('connectionState'\),\s*\.\.\.guards/);

  assert.equal(BAILEYS_VERSION, TARGET_NATIVE_BAILEYS_VERSION);
  const Native = nativeFixture(BAILEYS_VERSION);
  const exactEvidence = {
    version: BAILEYS_VERSION,
    nativeSocketStatus: 'connecting',
    sendReady: false,
    authStore: null,
    nativeLifecycleEnabled: null,
    loginFailure: null,
    passkeyRequired: null,
  };
  const makeService = (Type = Native) =>
    Object.assign(new Type(), {
      integration: Integration.WHATSAPP_BAILEYS,
      connectionStatus: { state: 'connecting' },
      getProviderConnectionEvidence: () => exactEvidence,
      typedPollMessage: neverSend,
      eventMessage: neverSend,
      isSendReady: neverSend,
    });
  const service = makeService();
  // Capability does not inspect the current socket or infer readiness from it.
  Object.defineProperty(service, 'client', { get: neverSend });
  assert.deepEqual(service.getBaileysPublicationCapabilities(), caps);

  const Controller = fixtureClass(
    'src/api/controllers/instance.controller.ts',
    'InstanceController',
    ['connectionState'],
    {
      Integration,
      checkedBaileysConnectionEvidence,
      checkedBaileysPublicationCapabilities,
    },
  );
  let nonBaileysCalls = 0;
  const instances: Record<string, any> = {
    a: service,
    b: { connectionStatus: { state: 'open' }, integration: Integration.WHATSAPP_BAILEYS },
    c: makeService(nativeFixture('7.3.1')),
    d: {
      ...makeService(),
      integration: Integration.WHATSAPP_BUSINESS,
      getBaileysPublicationCapabilities: () => {
        nonBaileysCalls++;
        return caps;
      },
    },
    e: makeService(nativeFixture(BAILEYS_VERSION, null, validateEvent)),
  };
  const controller = Object.assign(new Controller(), { waMonitor: { waInstances: instances } });

  assert.deepEqual(await controller.connectionState({ instanceName: 'a' }), {
    instance: { instanceName: 'a', state: 'connecting', baileys: exactEvidence, baileysPublications: caps },
  });
  assert.deepEqual(await controller.connectionState({ instanceName: 'b' }), {
    instance: { instanceName: 'b', state: 'open' },
  });
  for (const instanceName of ['c', 'd']) {
    assert.deepEqual(await controller.connectionState({ instanceName }), {
      instance: { instanceName, state: 'connecting', baileys: exactEvidence },
    });
  }
  assert.equal(nonBaileysCalls, 0);
  assert.deepEqual((await controller.connectionState({ instanceName: 'e' })).instance.baileysPublications, {
    checkedTextPoll: false,
    checkedEvent: true,
    pollAddOption: false,
  });

  // Even a reviewed version, actual methods and a connected legacy status never
  // suffice without an explicit valid marker. Missing actual methods cannot
  // be overridden by a fabricated marker.
  instances.a.typedPollMessage = undefined;
  assert.deepEqual(service.getBaileysPublicationCapabilities(), {
    checkedTextPoll: false,
    checkedEvent: true,
    pollAddOption: false,
  });
  instances.a.getBaileysPublicationCapabilities = () => caps;
  assert.equal((await controller.connectionState({ instanceName: 'a' })).instance.baileysPublications, undefined);
  instances.a.typedPollMessage = neverSend;

  for (const malformed of [
    { ...caps, raw: 'private' },
    { checkedTextPoll: true, checkedEvent: true },
    { ...caps, checkedEvent: 'true' },
    { checkedTextPoll: false, checkedEvent: true, pollAddOption: true },
    { checkedTextPoll: false, checkedEvent: false, pollAddOption: false },
    Object.create(caps),
    {
      ...caps,
      get checkedTextPoll() {
        return neverSend();
      },
    },
  ]) {
    assert.equal(checkedBaileysPublicationCapabilities(malformed), undefined);
    instances.a.getBaileysPublicationCapabilities = () => malformed;
    assert.deepEqual(await controller.connectionState({ instanceName: 'a' }), {
      instance: { instanceName: 'a', state: 'connecting', baileys: exactEvidence },
    });
  }

  // Existing closed provider connection evidence remains a separate sibling.
  // Its absence, failure or a send-ready=false observation never fabricates
  // or hides independently verified route support.
  instances.a.getBaileysPublicationCapabilities = () => caps;
  instances.a.getProviderConnectionEvidence = () => ({ ...exactEvidence, raw: 'private' });
  assert.deepEqual(await controller.connectionState({ instanceName: 'a' }), {
    instance: { instanceName: 'a', state: 'connecting', baileysPublications: caps },
  });
});
