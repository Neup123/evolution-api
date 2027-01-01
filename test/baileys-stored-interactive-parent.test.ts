import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { getInteractiveResponse } from 'baileys';

import { isArchivedMessageDeleted } from '../src/api/services/message-archive.service';
import {
  observedEvidenceIdentifier,
  projectInteractiveResponse,
  projectObservedMessageKey,
} from '../src/utils/native-message-evidence';
import {
  prepareStoredInteractiveChoiceEvidence,
  prepareStoredInteractiveParent,
  projectStoredInteractiveParent,
} from '../src/utils/stored-interactive-parent';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';

test('stored interactive choice links only one exact same-instance archived quoted outgoing parent', async () => {
  const Fixture = fixtureClass(
    path,
    'BaileysStartupService',
    ['getStoredMessageEvidenceRow', 'getInteractiveResponse'],
    {
      observedEvidenceIdentifier,
      projectObservedMessageKey,
      isArchivedMessageDeleted,
      projectInteractiveResponse,
      getInteractiveResponse,
      createHash,
      prepareStoredInteractiveChoiceEvidence,
      prepareStoredInteractiveParent,
      projectStoredInteractiveParent,
      NotFoundException: Error,
      InternalServerErrorException: Error,
    },
  );

  const instanceId = 'synthetic-instance';
  const primaryJid = '12025550123@s.whatsapp.net';
  const quote = { stanzaId: 'native-outgoing-fixture', remoteJid: primaryJid };
  const incoming = {
    id: 'archive-incoming-fixture',
    instanceId,
    waMessageId: 'native-incoming-fixture',
    key: { id: 'native-incoming-fixture', remoteJid: primaryJid, fromMe: false },
    remoteJid: primaryJid,
    remoteJidAlt: null,
    participant: null,
    statusKind: null,
    archiveOrigin: 'WHATSAPP_EVENT',
    archiveState: 'AUTHORITATIVE',
    status: 'DELIVERY_ACK',
    playedAt: null,
    messageTimestamp: 1700000000,
    messageType: 'buttonsResponseMessage',
    contextInfo: { ...quote },
    message: {
      buttonsResponseMessage: {
        selectedButtonId: 'selected-fixture',
        selectedDisplayText: 'private selected text',
        contextInfo: { ...quote, quotedMessage: { conversation: 'private quoted text' } },
      },
    },
  };
  const parent = {
    id: 'archive-outgoing-fixture',
    instanceId,
    waMessageId: quote.stanzaId,
    key: { id: quote.stanzaId, remoteJid: primaryJid, fromMe: true },
    remoteJid: primaryJid,
    remoteJidAlt: null,
    participant: null,
    statusKind: null,
    archiveOrigin: 'LOCAL_OUTBOUND',
    archiveState: 'SERVER_ACCEPTED',
    status: 'SERVER_ACK',
    // Same-second equality permits explicit quoted association, but does not
    // imply server ordering, delivery or any selected-option membership.
    messageTimestamp: incoming.messageTimestamp,
  };
  const prior = {
    messageId: incoming.id,
    response: { type: 'buttons', id: 'selected-fixture' },
  };
  let suppliedIncoming: any = incoming;
  let suppliedChild: any = undefined;
  let suppliedParents: any[] = [parent];
  let provider = 'postgresql';
  let failChild = false;
  let failParent = false;
  let replaceInstanceAtChild = false;
  let replaceInstance = false;
  const firstQueries: any[] = [];
  const childQueries: any[] = [];
  const parentQueries: any[] = [];
  const selectRow = (value: any, select: Record<string, boolean>) =>
    value == null
      ? null
      : Object.fromEntries(
          Object.keys(select)
            .filter((key) => select[key])
            .map((key) => [key, value[key]]),
        );
  const service: any = Object.assign(new Fixture(), {
    instanceId,
    client: new Proxy({}, { get: () => assert.fail('stored parent reads cannot call a socket') }),
    configService: { get: () => ({ PROVIDER: provider }) },
    prismaRepository: {
      message: {
        findFirst: async (query: any) => {
          if (query.select.messageTimestamp === true) {
            childQueries.push(query);
            if (replaceInstanceAtChild) service.instanceId = 'other-instance';
            if (failChild) throw new Error('private optional metadata error');
            return selectRow(suppliedChild === undefined ? suppliedIncoming : suppliedChild, query.select);
          }
          firstQueries.push(query);
          return selectRow(suppliedIncoming, query.select);
        },
        findMany: async (query: any) => {
          parentQueries.push(query);
          if (replaceInstance) service.instanceId = 'other-instance';
          if (failParent) throw new Error('private database details');
          return suppliedParents;
        },
      },
    },
  });

  // Exercise the real pinned normalizer and exact production service method.
  for (const db of ['postgresql', 'mysql']) {
    provider = db;
    const response = await service.getInteractiveResponse(incoming.id);
    assert.deepEqual(response, { ...prior, parentMessageId: parent.id });
    assert.doesNotMatch(JSON.stringify(response), /private|native-outgoing|12025550123|quotedParticipant/);
    assert.deepEqual(firstQueries.at(-1).where, { id: incoming.id, instanceId });
    assert.deepEqual(Object.keys(firstQueries.at(-1).select).sort(), [
      'archiveState',
      'id',
      'instanceId',
      'key',
      'message',
      'playedAt',
      'status',
      'waMessageId',
    ]);
    assert.equal(firstQueries.at(-1).select.message, true);
    assert.deepEqual(childQueries.at(-1).where, { id: incoming.id, instanceId });
    assert.equal(childQueries.at(-1).select.contextInfo, true);
    assert.equal(childQueries.at(-1).select.message, true);
    const query = parentQueries.at(-1);
    assert.deepEqual(query.where, {
      instanceId,
      OR: [
        { waMessageId: quote.stanzaId },
        { key: { path: db === 'mysql' ? '$.id' : ['id'], equals: quote.stanzaId } },
      ],
    });
    assert.equal(query.take, 2);
    assert.deepEqual(Object.keys(query.select).sort(), [
      'archiveOrigin',
      'archiveState',
      'id',
      'instanceId',
      'key',
      'messageTimestamp',
      'participant',
      'remoteJid',
      'remoteJidAlt',
      'status',
      'statusKind',
      'waMessageId',
    ]);
  }
  // The original read's fixture succeeds, but no new optional association is
  // claimed for an unreviewed bounce/other schema.
  for (const db of ['psql_bouncer', 'unknown']) {
    provider = db;
    const before = [childQueries.length, parentQueries.length];
    assert.deepEqual(await service.getInteractiveResponse(incoming.id), prior);
    assert.deepEqual([childQueries.length, parentQueries.length], before);
  }
  provider = 'postgresql';

  // Optional metadata failure or a different persisted snapshot is not the
  // original reply. Even a changed display body with identical selected ID
  // and quote is rejected before the parent query.
  for (const changedChild of [
    null,
    { ...incoming, instanceId: 'other-instance' },
    { ...incoming, id: 'different-archive-fixture' },
    { ...incoming, key: { ...incoming.key, device: 1 } },
    {
      ...incoming,
      message: {
        buttonsResponseMessage: {
          ...incoming.message.buttonsResponseMessage,
          selectedDisplayText: 'changed private body',
        },
      },
    },
  ]) {
    suppliedChild = changedChild;
    const before = parentQueries.length;
    assert.deepEqual(await service.getInteractiveResponse(incoming.id), prior);
    assert.equal(parentQueries.length, before);
  }
  suppliedChild = undefined;
  failChild = true;
  {
    const before = parentQueries.length;
    assert.deepEqual(await service.getInteractiveResponse(incoming.id), prior);
    assert.equal(parentQueries.length, before);
  }
  failChild = false;

  // An eligible row must not win over a conflicting older legacy wire key,
  // even where that other row cannot itself supply positive evidence.
  const legacyCollision = {
    ...parent,
    id: 'legacy-collision-fixture',
    waMessageId: null,
    archiveOrigin: 'LEGACY',
    key: { ...parent.key, remoteJid: '12025550124@s.whatsapp.net' },
  };
  for (const candidates of [
    [],
    [parent, legacyCollision],
    [legacyCollision],
    [{ ...parent, instanceId: 'other-instance' }],
    [{ ...parent, key: { ...parent.key, fromMe: false } }],
    [{ ...parent, key: { ...parent.key, remoteJid: '12025550124@s.whatsapp.net' } }],
    [{ ...parent, archiveState: 'PROVISIONAL' }],
    [{ ...parent, status: 'DELETED' }],
    [{ ...parent, archiveState: 'FAILED' }],
    [{ ...parent, archiveOrigin: 'HISTORY_SYNC' }],
    [{ ...parent, messageTimestamp: incoming.messageTimestamp + 1 }],
    [{ ...parent, id: incoming.id }],
  ]) {
    suppliedParents = candidates;
    assert.deepEqual(await service.getInteractiveResponse(incoming.id), prior);
  }
  suppliedParents = [parent];

  // Exact primary LID is a legitimate stored direct chat identity, but its
  // incidental phone alternate is never a replacement or a same-digits alias.
  const lidJid = '12025550123@lid';
  const lidQuote = { ...quote, remoteJid: lidJid };
  const lidIncoming = {
    ...incoming,
    key: { ...incoming.key, remoteJid: lidJid, remoteJidAlt: primaryJid, addressingMode: 'lid' },
    remoteJid: lidJid,
    remoteJidAlt: primaryJid,
    messageType: 'interactiveResponseMessage',
    contextInfo: lidQuote,
    message: {
      interactiveResponseMessage: {
        nativeFlowResponseMessage: {
          name: 'quick_reply',
          version: 3,
          paramsJson: '{"id":"lid-choice-fixture","private":"ignored"}',
        },
        contextInfo: lidQuote,
      },
    },
  };
  const lidParent = {
    ...parent,
    key: { ...parent.key, remoteJid: lidJid, remoteJidAlt: primaryJid, addressingMode: 'lid' },
    remoteJid: lidJid,
    remoteJidAlt: primaryJid,
    archiveOrigin: 'WHATSAPP_EVENT',
    archiveState: 'AUTHORITATIVE',
    status: null,
  };
  const lidPrior = {
    messageId: incoming.id,
    response: { type: 'native_flow', name: 'quick_reply', id: 'lid-choice-fixture', version: 3 },
  };
  suppliedIncoming = lidIncoming;
  suppliedParents = [lidParent];
  assert.deepEqual(await service.getInteractiveResponse(incoming.id), { ...lidPrior, parentMessageId: parent.id });
  suppliedParents = [parent];
  assert.deepEqual(await service.getInteractiveResponse(incoming.id), lidPrior);
  suppliedIncoming = incoming;
  suppliedParents = [parent];

  // Unverified quote-author/contradictory context must not trigger even the
  // optional parent query. Keep previously supported response parsing.
  const quoteCases = [
    { ...quote, participant: '12025550124@s.whatsapp.net' },
    { ...quote, remoteJid: '12025550124@s.whatsapp.net' },
    { ...quote, stanzaId: '' },
  ];
  for (const contextInfo of quoteCases) {
    suppliedIncoming = {
      ...incoming,
      contextInfo,
      message: {
        buttonsResponseMessage: { ...incoming.message.buttonsResponseMessage, contextInfo },
      },
    };
    const numberOfQueries = [childQueries.length, parentQueries.length];
    assert.deepEqual(await service.getInteractiveResponse(incoming.id), prior);
    assert.deepEqual([childQueries.length, parentQueries.length], numberOfQueries);
  }
  suppliedIncoming = { ...incoming, contextInfo: { ...quote, stanzaId: 'contradictory-native-id' } };
  {
    const numberOfQueries = parentQueries.length;
    assert.deepEqual(await service.getInteractiveResponse(incoming.id), prior);
    assert.equal(parentQueries.length, numberOfQueries);
  }

  // Group replies and recognized forms still use the existing response
  // surface, without deriving a parent from other or opaque content.
  suppliedIncoming = {
    ...incoming,
    key: { ...incoming.key, remoteJid: '12345@g.us', participant: primaryJid },
    remoteJid: '12345@g.us',
  };
  {
    const numberOfQueries = parentQueries.length;
    assert.deepEqual(await service.getInteractiveResponse(incoming.id), prior);
    assert.equal(parentQueries.length, numberOfQueries);
  }
  suppliedIncoming = {
    ...incoming,
    messageType: 'interactiveResponseMessage',
    message: {
      interactiveResponseMessage: {
        nativeFlowResponseMessage: { name: 'form_message', version: 3, paramsJson: '{"answer":"private"}' },
        contextInfo: quote,
      },
    },
  };
  {
    const numberOfQueries = parentQueries.length;
    assert.deepEqual(await service.getInteractiveResponse(incoming.id), {
      messageId: incoming.id,
      response: { type: 'native_flow', name: 'form_message', version: 3, hasParsedResponse: true },
    });
    assert.equal(parentQueries.length, numberOfQueries);
  }

  suppliedIncoming = incoming;
  failParent = true;
  assert.deepEqual(await service.getInteractiveResponse(incoming.id), prior);
  failParent = false;
  provider = 'unknown';
  {
    const numberOfQueries = parentQueries.length;
    assert.deepEqual(await service.getInteractiveResponse(incoming.id), prior);
    assert.equal(parentQueries.length, numberOfQueries);
  }
  provider = 'postgresql';
  replaceInstanceAtChild = true;
  {
    const before = parentQueries.length;
    await assert.rejects(service.getInteractiveResponse(incoming.id), /Archived message not found/);
    assert.equal(parentQueries.length, before);
  }
  replaceInstanceAtChild = false;
  service.instanceId = instanceId;
  replaceInstance = true;
  await assert.rejects(service.getInteractiveResponse(incoming.id), /Archived message not found/);
});
