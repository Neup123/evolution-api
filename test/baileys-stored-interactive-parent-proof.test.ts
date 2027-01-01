import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getInteractiveResponse } from 'baileys';

import { projectInteractiveResponse } from '../src/utils/native-message-evidence';
import {
  prepareStoredInteractiveChoiceEvidence,
  prepareStoredInteractiveParent,
  projectStoredInteractiveParent,
  type StoredInteractiveIncomingRow,
  type StoredInteractiveParentRow,
} from '../src/utils/stored-interactive-parent';

const instanceId = 'synthetic-instance';
const pn = '12025550123@s.whatsapp.net';
const lid = '12025550123@lid';
const quotedId = 'SYNTHETIC_OUTGOING_KEY';
const timestamp = 1767225600;
const quote = { stanzaId: quotedId, remoteJid: pn };
const childKey = {
  id: 'SYNTHETIC_INCOMING_KEY',
  remoteJid: pn,
  remoteJidAlt: lid,
  fromMe: false,
  addressingMode: 'pn',
};
const parentKey = { id: quotedId, remoteJid: pn, remoteJidAlt: lid, fromMe: true, addressingMode: 'pn' };

const buttonBody = {
  buttonsResponseMessage: {
    selectedButtonId: 'selection-id',
    selectedDisplayText: 'private label',
    contextInfo: { ...quote, quotedMessage: { conversation: 'private quoted fixture body' } },
  },
};
const incoming: StoredInteractiveIncomingRow = {
  id: 'synthetic-incoming-row',
  instanceId,
  key: childKey,
  waMessageId: childKey.id,
  remoteJid: pn,
  remoteJidAlt: lid,
  participant: null,
  statusKind: null,
  status: 'DELIVERY_ACK',
  archiveOrigin: 'WHATSAPP_EVENT',
  archiveState: 'DELIVERED',
  messageTimestamp: timestamp,
  messageType: 'buttonsResponseMessage',
  contextInfo: quote,
  message: buttonBody,
};
const parent: StoredInteractiveParentRow = {
  id: 'synthetic-outgoing-row',
  instanceId,
  key: parentKey,
  waMessageId: quotedId,
  remoteJid: pn,
  remoteJidAlt: lid,
  participant: null,
  statusKind: null,
  status: 'SERVER_ACK',
  archiveOrigin: 'LOCAL_OUTBOUND',
  archiveState: 'SERVER_ACCEPTED',
  messageTimestamp: timestamp,
};

function derive(row: StoredInteractiveIncomingRow) {
  // Actual reviewed native response parser and existing closed projection.
  // This is a pure synthetic archive read; no socket/provider interaction.
  const native = getInteractiveResponse({ key: row.key as any, message: row.message as any });
  const response = projectInteractiveResponse(native);
  const first = prepareStoredInteractiveChoiceEvidence(row, native, response);
  return { response, first, lookup: first ? prepareStoredInteractiveParent(row, native, response, first) : undefined };
}

test('selected interactive response adds only a uniquely verified same-primary archived parent', () => {
  const { response, first, lookup } = derive(incoming);
  assert.ok(first);
  assert.deepEqual(response, { type: 'buttons', id: 'selection-id' });
  assert.ok(lookup);
  assert(Object.isFrozen(lookup));
  assert.deepEqual(lookup, {
    instanceId,
    incomingMessageId: incoming.id,
    quotedId,
    primaryJid: pn,
    incomingTimestamp: timestamp,
  });
  assert.equal(projectStoredInteractiveParent(lookup, [parent]), parent.id);
  // Same-second explicit quote association is legitimate; it is not
  // ordering or a delivery/content/choice claim. Known remote-authoritative
  // parent observations can also be associated without delivery inference.
  assert.equal(
    projectStoredInteractiveParent(lookup, [
      {
        ...parent,
        archiveOrigin: 'WHATSAPP_EVENT',
        archiveState: 'AUTHORITATIVE',
        status: null,
      },
    ]),
    parent.id,
  );
  // A direct legacy relay can redundantly set participant to the recipient;
  // never infer that this is a historical author when no quote asserts one.
  assert.equal(
    projectStoredInteractiveParent(lookup, [{ ...parent, key: { ...parentKey, participant: pn } }]),
    parent.id,
  );

  // Other admitted existing parser discriminants, no option/body
  // membership check and no private native-flow JSON reparse.
  const variants = [
    {
      field: 'templateButtonReplyMessage',
      body: { selectedId: 'selected-template', selectedDisplayText: 'private', contextInfo: quote },
      projected: { type: 'template', id: 'selected-template' },
    },
    {
      field: 'listResponseMessage',
      body: { singleSelectReply: { selectedRowId: 'selected-list' }, title: 'private', contextInfo: quote },
      projected: { type: 'list', id: 'selected-list' },
    },
    {
      field: 'interactiveResponseMessage',
      body: {
        nativeFlowResponseMessage: {
          name: 'quick_reply',
          version: 3,
          paramsJson: JSON.stringify({ id: 'selected-quick', private: 'secret' }),
        },
        contextInfo: quote,
      },
      projected: { type: 'native_flow', name: 'quick_reply', id: 'selected-quick', version: 3 },
    },
    {
      field: 'interactiveResponseMessage',
      body: {
        nativeFlowResponseMessage: {
          name: 'single_select',
          version: 3,
          paramsJson: JSON.stringify({ id: 'selected-row', private: 'secret' }),
        },
        contextInfo: quote,
      },
      projected: { type: 'native_flow', name: 'single_select', id: 'selected-row', version: 3 },
    },
  ];
  for (const variant of variants) {
    const variantRow = {
      ...incoming,
      messageType: variant.field,
      message: { [variant.field]: variant.body, messageContextInfo: { messageSecret: 'private fixture' } },
    };
    const result = derive(variantRow);
    assert.deepEqual(result.response, variant.projected);
    assert.ok(result.lookup);
    assert.equal(projectStoredInteractiveParent(result.lookup, [parent]), parent.id);
  }

  // A bare primary LID is a separate identity even if the actual incidental
  // alternate PN has identical digits. Never use that alternate as authority.
  const lidQuote = { stanzaId: quotedId, remoteJid: lid };
  const lidRow = {
    ...incoming,
    key: { ...childKey, remoteJid: lid, remoteJidAlt: pn, addressingMode: 'lid' },
    remoteJid: lid,
    remoteJidAlt: pn,
    contextInfo: lidQuote,
    message: { buttonsResponseMessage: { selectedButtonId: 'selection-id', contextInfo: lidQuote } },
  };
  const lidLookup = derive(lidRow).lookup;
  assert.ok(lidLookup);
  const lidParent = {
    ...parent,
    key: { ...parentKey, remoteJid: lid, remoteJidAlt: pn, addressingMode: 'lid' },
    remoteJid: lid,
    remoteJidAlt: pn,
  };
  assert.equal(projectStoredInteractiveParent(lidLookup, [lidParent]), parent.id);
  assert.equal(projectStoredInteractiveParent(lidLookup, [parent]), undefined);
  assert.equal(projectStoredInteractiveParent(lookup, [lidParent]), undefined);

  // A raw quote/body can be unproven without changing the existing selected
  // response. No parent query should be made for any of these results.
  const rawContextRow = (contextInfo: unknown, extra: Record<string, unknown> = {}) => ({
    ...incoming,
    message: { buttonsResponseMessage: { selectedButtonId: 'selection-id', contextInfo }, ...extra },
  });
  for (const invalidRow of [
    rawContextRow({}),
    rawContextRow({ ...quote, stanzaId: 'invalid quote id' }),
    rawContextRow({ ...quote, stanzaId: quotedId + '\n' }),
    rawContextRow({ ...quote, stanzaId: 'X'.repeat(101) }),
    rawContextRow({ ...quote, stanzaId: childKey.id }),
    rawContextRow({ ...quote, remoteJid: lid }), // A valid incidental alias is not the primary chat.
    rawContextRow({ ...quote, remoteJid: '12025550125@s.whatsapp.net' }),
    rawContextRow({ ...quote, participant: pn }), // Not independently proved historical author.
    rawContextRow({ ...quote, participant: '12025550124@s.whatsapp.net' }),
    rawContextRow({ ...quote, placeholderKey: { id: quotedId, remoteJid: pn, fromMe: true } }),
    rawContextRow({ ...quote, parentGroupJid: '123-234@g.us' }),
    rawContextRow({ ...quote, isGroupStatus: true }),
    rawContextRow({ ...quote, posterStatusId: 'status-id' }),
    rawContextRow(quote, {
      listResponseMessage: { singleSelectReply: { selectedRowId: 'other' }, contextInfo: quote },
    }),
    { ...incoming, contextInfo: { ...quote, stanzaId: 'different' } },
    { ...incoming, contextInfo: { ...quote, remoteJid: lid } },
    { ...incoming, contextInfo: { ...quote, participant: pn } },
    { ...incoming, contextInfo: { ...quote, placeholderKey: { id: quotedId } } },
    { ...incoming, messageType: 'listResponseMessage' },
    { ...incoming, messageType: 'ephemeralMessage', message: { ephemeralMessage: { message: buttonBody } } },
    { ...incoming, messageTimestamp: null },
    { ...incoming, messageTimestamp: 0 },
    { ...incoming, waMessageId: null },
    { ...incoming, remoteJid: null },
    { ...incoming, statusKind: 'PERSONAL' },
    { ...incoming, archiveOrigin: 'HISTORY_SYNC' },
    { ...incoming, archiveOrigin: 'LEGACY' },
    { ...incoming, archiveOrigin: 'LOCAL_OUTBOUND' },
    { ...incoming, archiveState: 'PROVISIONAL' },
    { ...incoming, status: 'DELETED' },
    { ...incoming, status: 'UNKNOWN_FUTURE_STATUS' },
    { ...incoming, status: undefined },
    { ...incoming, key: { ...childKey, fromMe: true } },
    { ...incoming, key: { ...childKey, addressingMode: 'lid' } },
    { ...incoming, key: { ...childKey, remoteJid: '123-234@g.us' }, remoteJid: '123-234@g.us' },
  ]) {
    const result = derive(invalidRow);
    assert.equal(result.lookup, undefined);
    // The projected selection is not erased just because this proof is
    // absent. A direct, authorized incoming row's existing response stays.
    if (result.response && 'id' in result.response) assert.equal(typeof result.response.id, 'string');
  }
  assert.deepEqual(derive(rawContextRow({ ...quote, remoteJid: lid })).response, response);
  assert.deepEqual(
    derive({ ...incoming, messageType: 'ephemeralMessage', message: { ephemeralMessage: { message: buttonBody } } })
      .response,
    response,
  );

  // Only actual selected-id branches qualify, even with an explicit quote.
  const formRow = {
    ...incoming,
    messageType: 'interactiveResponseMessage',
    message: {
      interactiveResponseMessage: {
        nativeFlowResponseMessage: {
          name: 'form_message',
          paramsJson: JSON.stringify({ id: 'private-form-selection' }),
        },
        contextInfo: quote,
      },
    },
  };
  assert.equal(derive(formRow).lookup, undefined);
  assert.equal(derive(rawContextRow({ ...quote, stanzaId: undefined })).lookup, undefined);
  assert.equal(
    prepareStoredInteractiveParent(incoming, { type: 'buttons', id: 'different', quotedId }, response, first),
    undefined,
  );
  assert.equal(
    prepareStoredInteractiveParent(
      incoming,
      { type: 'buttons', id: 'selection-id', quotedId: 'different' },
      response,
      first,
    ),
    undefined,
  );
  assert.equal(
    prepareStoredInteractiveParent(incoming, { type: 'buttons', id: 'selection-id', quotedId }, null, first),
    undefined,
  );

  // The actual original archive select has no timestamp/primary column/
  // origin/statusKind/messageType/contextInfo yet. A coherent selected
  // quote can request the extra scoped child metadata, not a parent proof.
  const originalOnly = {
    id: incoming.id,
    instanceId,
    waMessageId: incoming.waMessageId,
    key: incoming.key,
    status: incoming.status,
    archiveState: incoming.archiveState,
    message: incoming.message,
  };
  const initialNative = getInteractiveResponse({ key: originalOnly.key as any, message: originalOnly.message as any });
  const initialResponse = projectInteractiveResponse(initialNative);
  const originalEvidence = prepareStoredInteractiveChoiceEvidence(originalOnly, initialNative, initialResponse);
  assert.deepEqual(originalEvidence, first);
  assert.equal(prepareStoredInteractiveParent(originalOnly, initialNative, initialResponse, first), undefined);
  assert.deepEqual(prepareStoredInteractiveParent(incoming, initialNative, initialResponse, originalEvidence!), lookup);

  // Even an individually coherent second read cannot silently rebind the
  // first chosen response to a different selected ID, explicit quote,
  // primary key or native flow version/selection.
  const drift = [
    { ...incoming, message: { buttonsResponseMessage: { selectedButtonId: 'different-choice', contextInfo: quote } } },
    {
      ...incoming,
      message: {
        buttonsResponseMessage: {
          selectedButtonId: 'selection-id',
          contextInfo: { stanzaId: 'OTHER_QUOTE', remoteJid: pn },
        },
      },
      contextInfo: null,
    },
    { ...incoming, key: { ...childKey, id: 'OTHER_INCOMING' }, waMessageId: 'OTHER_INCOMING' },
    { ...incoming, key: { ...childKey, device: 1 } },
    { ...incoming, key: { ...childKey, remoteJidAlt: '987654321@lid' }, remoteJidAlt: '987654321@lid' },
    {
      ...incoming,
      message: { buttonsResponseMessage: { selectedButtonId: 'selection-id', contextInfo: { stanzaId: quotedId } } },
      contextInfo: null,
    },
    lidRow,
  ];
  for (const changed of drift) {
    const native = getInteractiveResponse({ key: changed.key as any, message: changed.message as any });
    const projected = projectInteractiveResponse(native);
    assert.ok(prepareStoredInteractiveChoiceEvidence(changed, native, projected));
    assert.equal(prepareStoredInteractiveParent(changed, native, projected, first), undefined);
  }
  const quick = {
    ...incoming,
    messageType: 'interactiveResponseMessage',
    message: {
      interactiveResponseMessage: {
        nativeFlowResponseMessage: {
          name: 'quick_reply',
          version: 3,
          paramsJson: JSON.stringify({ id: 'chosen-id', private: 'secret' }),
        },
        contextInfo: quote,
      },
    },
  };
  const originalQuick = derive(quick).first;
  assert.ok(originalQuick);
  for (const update of [
    { version: 4, id: 'chosen-id' },
    { version: 3, id: 'changed-id' },
  ]) {
    const changed = {
      ...quick,
      message: {
        interactiveResponseMessage: {
          nativeFlowResponseMessage: {
            name: 'quick_reply',
            version: update.version,
            paramsJson: JSON.stringify({ id: update.id }),
          },
          contextInfo: quote,
        },
      },
    };
    const native = getInteractiveResponse({ key: changed.key as any, message: changed.message as any });
    assert.equal(
      prepareStoredInteractiveParent(changed, native, projectInteractiveResponse(native), originalQuick),
      undefined,
    );
  }

  let privateReads = 0;
  const privateQuote = {
    ...quote,
    get quotedMessage() {
      privateReads++;
      throw new Error('quoted content must not be accessed');
    },
  };
  const privateLookup = derive(rawContextRow(privateQuote)).lookup;
  assert.ok(privateLookup);
  assert.equal(projectStoredInteractiveParent(privateLookup, [parent]), parent.id);
  assert.equal(privateReads, 0);

  // OR lookup includes matching legacy or conflicting key.id rows before
  // the helper: zero, multiple, foreign or unverified parents all omit.
  for (const rows of [
    [],
    [parent, { ...parent, id: 'duplicate-row' }],
    [parent, { ...parent, id: 'legacy-row', waMessageId: null, archiveOrigin: 'LEGACY' }],
    [{ ...parent, instanceId: 'foreign-instance' }],
    [{ ...parent, id: incoming.id }],
    [{ ...parent, id: 'not an archive id' }],
    [{ ...parent, waMessageId: null }],
    [{ ...parent, waMessageId: 'different' }],
    [{ ...parent, key: { ...parentKey, id: 'different' } }],
    [{ ...parent, key: { ...parentKey, fromMe: false } }],
    [{ ...parent, key: { ...parentKey, deleted: true } }],
    [{ ...parent, key: { ...parentKey, addressingMode: 'lid' } }],
    [{ ...parent, remoteJid: null }],
    [
      {
        ...parent,
        key: { ...parentKey, remoteJid: '12025550125@s.whatsapp.net' },
        remoteJid: '12025550125@s.whatsapp.net',
      },
    ],
    [{ ...parent, key: { ...parentKey, remoteJid: '123-234@g.us' }, remoteJid: '123-234@g.us' }],
    [{ ...parent, archiveOrigin: 'HISTORY_SYNC' }],
    [{ ...parent, archiveOrigin: 'LEGACY' }],
    [{ ...parent, archiveOrigin: null }],
    [{ ...parent, archiveState: 'PROVISIONAL' }],
    [{ ...parent, archiveState: 'FAILED' }],
    [{ ...parent, archiveState: 'AUTHORITATIVE' }], // Local-origin parent not explicitly accepted.
    [{ ...parent, status: 'FAILED' }],
    [{ ...parent, status: 'ERROR' }],
    [{ ...parent, status: 'PENDING' }],
    [{ ...parent, status: 'DELETED' }],
    [{ ...parent, status: 'UNKNOWN_FUTURE_STATUS' }],
    [{ ...parent, status: undefined }],
    [{ ...parent, statusKind: 'PERSONAL' }],
    [{ ...parent, messageTimestamp: timestamp + 1 }],
    [{ ...parent, messageTimestamp: 0 }],
    [{ ...parent, messageTimestamp: timestamp + 0.1 }],
    [{ ...parent, messageTimestamp: null }],
  ])
    assert.equal(projectStoredInteractiveParent(lookup, rows), undefined);
});
