import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getInteractiveResponse } from 'baileys';

import { isArchivedMessageDeleted } from '../src/api/services/message-archive.service';
import {
  evidenceIsoDate,
  legacyInteractiveResponse,
  observedEvidenceIdentifier,
  projectArchiveState,
  projectArchiveStatus,
  projectInteractiveResponse,
  projectLoginFailure,
  projectNativeSocketStatus,
  projectObservedMessageKey,
} from '../src/utils/native-message-evidence';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const nativeKey = { id: 'provider-fixture', remoteJid: '111@lid', fromMe: false, device: 0 };
const normalizer = (message: any) => getInteractiveResponse({ key: nativeKey, message });
const nativeFlow = (name: string, params: unknown) => ({
  interactiveResponseMessage: {
    body: { text: 'private fixture body' },
    nativeFlowResponseMessage: { name, version: 3, paramsJson: JSON.stringify(params) },
    contextInfo: { stanzaId: 'private quoted fixture', participant: '111@lid' },
  },
});

test('native 7.4 replies retain only observed choice evidence, private response fields stay out', () => {
  for (const [message, type, id] of [
    [
      { buttonsResponseMessage: { selectedButtonId: 'button-id', selectedDisplayText: 'private' } },
      'buttons',
      'button-id',
    ],
    [
      { templateButtonReplyMessage: { selectedId: 'template-id', selectedDisplayText: 'private' } },
      'template',
      'template-id',
    ],
    [{ listResponseMessage: { singleSelectReply: { selectedRowId: 'row-id' }, title: 'private' } }, 'list', 'row-id'],
  ] as const) {
    assert.deepEqual(projectInteractiveResponse(normalizer(message)), { type, id });
  }

  for (const name of ['quick_reply', 'single_select']) {
    assert.deepEqual(
      projectInteractiveResponse(normalizer(nativeFlow(name, { id: 'selected-id', private: 'secret' }))),
      {
        type: 'native_flow',
        name,
        id: 'selected-id',
        version: 3,
      },
    );
  }
  assert.equal(projectInteractiveResponse(normalizer(nativeFlow('quick_reply', { id: ' ' }))), null);
  assert.equal(projectInteractiveResponse(normalizer(nativeFlow('payment_request', { id: 'not-a-choice' }))), null);
  assert.equal(projectInteractiveResponse(normalizer(nativeFlow('unknown_provider_flow', { id: 'unknown' }))), null);
  assert.equal(projectInteractiveResponse(normalizer({ conversation: 'ordinary text' })), null);

  const form = normalizer(nativeFlow('form_message', { question: 'private synthetic answer' }));
  assert.ok(form?.type === 'native_flow' && form.answers);
  assert.deepEqual(projectInteractiveResponse(form), {
    type: 'native_flow',
    name: 'form_message',
    hasParsedResponse: true,
    version: 3,
  });
  const unparsed = normalizer(nativeFlow('form_message', { answer: { unsupported: true } }));
  assert.deepEqual(projectInteractiveResponse(unparsed), {
    type: 'native_flow',
    name: 'form_message',
    hasParsedResponse: false,
    version: 3,
  });
  const flow = normalizer(
    nativeFlow('galaxy_message', {
      wa_flow_response_params: {
        flow_id: 'private flow identifier',
        response_message: JSON.stringify({
          version: 2,
          screens: [
            {
              id: 'private screen',
              components: [{ name: 'private field', type: 'text', value: 'secret', sensitive: true }],
            },
          ],
        }),
      },
    }),
  );
  assert.ok(flow?.type === 'native_flow' && flow.flowResponse);
  const projected = projectInteractiveResponse(flow);
  assert.deepEqual(projected, { type: 'native_flow', name: 'galaxy_message', hasParsedResponse: true, version: 3 });
  assert.doesNotMatch(JSON.stringify(projected), /private|secret|params|answers|flowId/);

  // The documented historical generic webhook fields remain; the new parsed
  // structures in 7.4 may never appear merely because the native package changed.
  for (const observed of [form, flow]) {
    assert.ok(observed);
    const legacy = legacyInteractiveResponse(observed);
    assert.deepEqual(Object.keys(legacy).sort(), [
      'id',
      'name',
      'params',
      'paramsJson',
      'quotedId',
      'quotedParticipant',
      'text',
      'type',
      'version',
    ]);
    assert.ok(Object.hasOwn(legacy, 'paramsJson'));
    assert.equal(Object.hasOwn(legacy, 'answers'), false);
    assert.equal(Object.hasOwn(legacy, 'flowResponse'), false);
  }
  assert.deepEqual(projectObservedMessageKey({ ...nativeKey, remoteJidAlt: '15550000001@s.whatsapp.net', device: 0 }), {
    ...nativeKey,
    remoteJidAlt: '15550000001@s.whatsapp.net',
  });
  assert.deepEqual(projectObservedMessageKey({ ...nativeKey, device: -1, addressingMode: 'unknown' }), {
    id: nativeKey.id,
    remoteJid: nativeKey.remoteJid,
    fromMe: false,
  });
  assert.equal(projectObservedMessageKey({ ...nativeKey, fromMe: undefined }), undefined);
});

test('exact archived row reads are instance scoped, reject deleted or ambiguous identity, and do not call a socket', async () => {
  const Fixture = fixtureClass(
    path,
    'BaileysStartupService',
    ['getStoredMessageEvidenceRow', 'getMessageEvidence', 'getInteractiveResponse'],
    {
      observedEvidenceIdentifier,
      projectObservedMessageKey,
      isArchivedMessageDeleted,
      projectArchiveStatus,
      projectArchiveState,
      evidenceIsoDate,
      projectInteractiveResponse,
      getInteractiveResponse,
      NotFoundException: Error,
      InternalServerErrorException: Error,
    },
  );
  const playedAt = new Date('2026-12-30T12:30:10.000Z');
  const original = {
    id: 'db-primary-fixture',
    instanceId: 'fixture-instance',
    waMessageId: nativeKey.id,
    key: { ...nativeKey, remoteJidAlt: '15550000001@s.whatsapp.net', addressingMode: 'lid' },
    status: 'PLAYED',
    archiveState: 'PLAYED',
    playedAt,
    message: nativeFlow('quick_reply', { id: 'choice', private: 'secret' }),
  };
  let supplied: any = original;
  let databaseFailed = false;
  const queries: any[] = [];
  const service = Object.assign(new Fixture(), {
    instanceId: original.instanceId,
    client: new Proxy({}, { get: () => assert.fail('read-only archive must not call native socket') }),
    prismaRepository: {
      message: {
        findFirst: async (query: any) => {
          queries.push(query);
          if (databaseFailed) throw new Error('private database details');
          return supplied?.id === query.where.id ? supplied : null;
        },
      },
    },
  });
  assert.deepEqual(await service.getInteractiveResponse(original.id), {
    messageId: original.id,
    response: { type: 'native_flow', name: 'quick_reply', id: 'choice', version: 3 },
  });
  assert.deepEqual(queries.at(-1).where, { id: original.id, instanceId: original.instanceId });
  assert.equal(queries.at(-1).select.message, true);
  assert.deepEqual(await service.getMessageEvidence(original.id), {
    messageId: original.id,
    key: original.key,
    playedAt: playedAt.toISOString(),
    status: 'PLAYED',
    archiveState: 'PLAYED',
  });
  assert.deepEqual(queries.at(-1).where, { id: original.id, instanceId: original.instanceId });
  assert.equal(queries.at(-1).select.message, false);
  assert.equal(Object.hasOwn(await service.getMessageEvidence(original.id), 'playedTimestamp'), false);
  assert.equal(Object.hasOwn(await service.getMessageEvidence(original.id), 'editTimestampMs'), false);
  // A played status by itself, or a group recipient timestamp, is not
  // aggregate evidence of actual direct playback.
  supplied = { ...original, playedAt: null };
  assert.equal((await service.getMessageEvidence(original.id)).playedAt, null);
  supplied = { ...original, key: { ...nativeKey, remoteJid: 'group@g.us', participant: '111@lid', fromMe: false } };
  assert.equal((await service.getMessageEvidence(original.id)).playedAt, null);
  assert.equal((await service.getMessageEvidence(original.id)).key.fromMe, false);
  supplied = { ...original, key: { ...nativeKey, fromMe: true } };
  assert.deepEqual(await service.getInteractiveResponse(original.id), { messageId: original.id, response: null });

  for (const row of [
    null,
    { ...original, instanceId: 'other-instance' },
    { ...original, status: 'DELETED' },
    { ...original, key: { ...original.key, deleted: true } },
    { ...original, waMessageId: 'conflicting-provider-key' },
    { ...original, key: { ...nativeKey, remoteJid: 'group@g.us', fromMe: false } },
    { ...original, key: { ...nativeKey, fromMe: null } },
  ]) {
    supplied = row;
    await assert.rejects(service.getInteractiveResponse(original.id), /Archived message not found/);
    await assert.rejects(service.getMessageEvidence(original.id), /Archived message not found/);
  }
  supplied = original;
  await assert.rejects(service.getInteractiveResponse(nativeKey.id), /Archived message not found/);
  databaseFailed = true;
  await assert.rejects(service.getInteractiveResponse(original.id), /Message evidence unavailable/);
});

test('connection projection is current owner/attempt proof, not a credential or delivery claim', async () => {
  const Fixture = fixtureClass(
    path,
    'BaileysStartupService',
    [
      'selectedProviderSocket',
      'providerLoginObservation',
      'getProviderConnectionEvidence',
      'observeProviderConnection',
      'defineAuthState',
    ],
    {
      BAILEYS_VERSION: '7.4.0',
      projectNativeSocketStatus,
      projectLoginFailure,
      useMultiFileAuthStateRedisDb: async () => ({ state: { private: 'redis fixture' } }),
      useMultiFileAuthStatePrisma: async () => ({ state: { private: 'db fixture' } }),
    },
  );
  const socket = {
    status: 'connecting',
    getStatus() {
      return this.status;
    },
  };
  let ready = false;
  let provider = true,
    redis = true,
    database = true;
  const service = Object.assign(new Fixture(), {
    client: socket,
    instanceId: 'fixture-instance',
    instance: { id: 'fixture-instance' },
    isSendReady: () => ready,
    authStateProvider: { authStateProvider: async () => ({ state: { private: 'provider fixture' } }) },
    configService: {
      get: (name: string) =>
        name === 'PROVIDER'
          ? { ENABLED: provider }
          : name === 'CACHE'
            ? { REDIS: { ENABLED: redis, SAVE_INSTANCES: redis } }
            : { SAVE_DATA: { INSTANCE: database } },
    },
  });
  assert.equal((await service.defineAuthState()).store, 'provider-files');
  provider = false;
  assert.equal((await service.defineAuthState()).store, 'redis');
  redis = false;
  const selection = await service.defineAuthState();
  assert.equal(selection.store, 'database');
  database = false;
  assert.equal(await service.defineAuthState(), undefined);
  assert.equal(
    service.getProviderConnectionEvidence().authStore,
    null,
    'config selection alone is not actual socket evidence',
  );
  service.selectedProviderSocket = {
    socket,
    instanceId: service.instanceId,
    authStore: selection.store,
    nativeLifecycleEnabled: false,
  };
  assert.equal(service.getProviderConnectionEvidence().authStore, 'database');
  assert.equal(service.getProviderConnectionEvidence().nativeLifecycleEnabled, false);
  const failure = {
    kind: 'temporarily-banned',
    reason: 402,
    expiresAt: new Date('2027-01-02T00:00:00.000Z'),
    code: 'private',
    message: 'private',
    url: 'https://private.invalid/',
    noticeText: 'private',
  };
  const failed = service.observeProviderConnection(socket, { loginFailure: failure, passkeyRequired: true });
  assert.deepEqual(failed(), {
    loginFailure: { kind: 'temporarily-banned', reason: 402, expiresAt: '2027-01-02T00:00:00.000Z' },
    passkeyRequired: true,
  });
  assert.doesNotMatch(JSON.stringify(service.getProviderConnectionEvidence()), /private|credential|noticeText/);
  socket.status = 'closed';
  service.observeProviderConnection(socket, { connection: 'close' });
  assert.equal(service.getProviderConnectionEvidence().loginFailure.reason, 402);
  assert.equal(service.getProviderConnectionEvidence().passkeyRequired, true);
  socket.status = 'connecting';
  service.observeProviderConnection(socket, { connection: 'connecting' });
  assert.deepEqual(failed(), {});
  assert.equal(service.getProviderConnectionEvidence().loginFailure, null);
  assert.equal(service.getProviderConnectionEvidence().passkeyRequired, null);
  socket.status = 'open';
  service.observeProviderConnection(socket, { connection: 'open' });
  assert.equal(service.getProviderConnectionEvidence().sendReady, false);
  ready = true;
  assert.equal(service.getProviderConnectionEvidence().sendReady, true);
  socket.status = 'destroyed';
  assert.equal(service.getProviderConnectionEvidence().authStore, null);
  assert.equal(service.getProviderConnectionEvidence().sendReady, false);
  const next = { ...socket, status: 'connecting' };
  service.client = next;
  assert.equal(service.observeProviderConnection(socket, { loginFailure: failure }), undefined);
  assert.equal(service.getProviderConnectionEvidence().loginFailure, null);
  assert.equal(service.getProviderConnectionEvidence().nativeLifecycleEnabled, null);
});
