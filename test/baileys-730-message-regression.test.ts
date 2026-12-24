import assert from 'node:assert/strict';
import { test } from 'node:test';

import { hasRemovedButtonsMessage, nativeButtons, nativeList } from '../src/utils/native-interactive';

const jid = '15550000001@s.whatsapp.net';

// Replace only transport; use the installed Baileys generator and protobuf codec.
async function mockSocket() {
  const { generateWAMessageContent, proto } = await import('baileys');
  const sent: { jid: string; message: any }[] = [];
  return {
    sent,
    async sendMessage(remoteJid: string, content: Parameters<typeof generateWAMessageContent>[0]) {
      const message = await generateWAMessageContent(content, {});
      const envelope = proto.WebMessageInfo.fromObject({
        key: { remoteJid, id: 'REGRESSION-1', fromMe: true },
        message,
      });
      const decoded = proto.WebMessageInfo.decode(proto.WebMessageInfo.encode(envelope).finish());
      sent.push({ jid: remoteJid, message: decoded });
      return decoded;
    },
  };
}

function findField(value: unknown, field: string): any {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(record, field) && record[field] != null) return record[field];
  for (const wrapper of ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'ephemeralMessage', 'message']) {
    const found = findField(record[wrapper], field);
    if (found != null) return found;
  }
  return undefined;
}

test('Baileys text send retains message key and text across protobuf round trip', async () => {
  const socket = await mockSocket();
  const result = await socket.sendMessage(jid, { text: 'Regression text' });
  assert.equal(socket.sent.length, 1);
  assert.equal(socket.sent[0].jid, jid);
  assert.equal(result.key?.remoteJid, jid);
  assert.equal(result.key?.id, 'REGRESSION-1');
  assert.equal(result.key?.fromMe, true);
  assert.equal(result.message?.conversation ?? result.message?.extendedTextMessage?.text, 'Regression text');
});

test('native list adapter generates a message retaining selectable row ID', async () => {
  const socket = await mockSocket();
  const content = nativeList({
    title: 'Menu',
    description: 'Choose an option',
    buttonText: 'Select',
    sections: [{ title: 'Options', rows: [{ rowId: 'option-1', title: 'First option' }] }],
  });
  assert.equal(content.list.sections[0].rows[0].id, 'option-1');
  const result = await socket.sendMessage(jid, content as Parameters<typeof socket.sendMessage>[1]);
  const list = findField(result.message, 'listMessage');
  const interactive = findField(result.message, 'interactiveMessage');
  assert.ok(list || interactive, 'Expected a native list or interactive protobuf');
  if (list) {
    assert.equal(list.sections[0].rows[0].rowId, 'option-1');
  } else {
    const buttons = interactive.nativeFlowMessage?.buttons ?? [];
    assert.ok(buttons.some((button: any) => button.buttonParamsJson?.includes('option-1')));
  }
  assert.equal(socket.sent.length, 1);
});

test('native quick reply retains its ID without using removed buttonsMessage', async () => {
  const socket = await mockSocket();
  const content = nativeButtons({
    title: 'Confirm',
    buttons: [{ type: 'reply', displayText: 'Yes', id: 'reply-yes' }],
  });
  assert.deepEqual(content.interactive.nativeFlow.buttons, [{ type: 'quick_reply', text: 'Yes', id: 'reply-yes' }]);
  assert.equal(hasRemovedButtonsMessage(content), false);
  const result = await socket.sendMessage(jid, content as Parameters<typeof socket.sendMessage>[1]);
  const interactive = findField(result.message, 'interactiveMessage');
  assert.ok(interactive, 'Expected native interactive protobuf');
  const reply = interactive.nativeFlowMessage?.buttons?.find((button: any) => button.name === 'quick_reply');
  assert.ok(reply);
  assert.equal(JSON.parse(reply.buttonParamsJson).id, 'reply-yes');
  assert.equal(hasRemovedButtonsMessage(result.message), false);
  assert.equal(socket.sent.length, 1);
});

test('incoming list and native-flow replies preserve selection and sender key', async () => {
  const { proto } = await import('baileys');
  const fixtures = [
    { listResponseMessage: { singleSelectReply: { selectedRowId: 'option-1' } } },
    { interactiveResponseMessage: { nativeFlowResponseMessage: { name: 'quick_reply', paramsJson: JSON.stringify({ id: 'reply-yes' }) } } },
  ];
  for (const message of fixtures) {
    const original = proto.WebMessageInfo.fromObject({ key: { remoteJid: jid, id: 'INCOMING-1', fromMe: false }, message });
    const decoded = proto.WebMessageInfo.decode(proto.WebMessageInfo.encode(original).finish());
    assert.equal(decoded.key?.remoteJid, jid);
    assert.equal(decoded.key?.fromMe, false);
    assert.equal(decoded.key?.id, 'INCOMING-1');
    if ('listResponseMessage' in message) {
      assert.equal(decoded.message?.listResponseMessage?.singleSelectReply?.selectedRowId, 'option-1');
    } else {
      assert.equal(JSON.parse(decoded.message?.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson ?? '{}').id, 'reply-yes');
    }
  }
});
