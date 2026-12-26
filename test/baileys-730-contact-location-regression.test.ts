import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureModule } from './helpers/production-method-fixture';

const { getConversationMessage } = fixtureModule('src/utils/getConversationMessage.ts', {
  configService: { get: () => ({ ENABLE: false }) },
});

async function roundTrip(message: object) {
  const { proto } = await import('baileys');
  const envelope = proto.WebMessageInfo.fromObject({
    key: { remoteJid: '15550001@s.whatsapp.net', id: 'CONTACT-LOCATION', fromMe: false },
    message,
  });
  return proto.WebMessageInfo.decode(proto.WebMessageInfo.encode(envelope).finish());
}

test('contact card retains display name and vCard through Baileys and conversation extraction', async () => {
  const vcard = 'BEGIN:VCARD\nVERSION:3.0\nFN:Test Person\nTEL:+15550001\nEND:VCARD';
  const decoded = await roundTrip({ contactMessage: { displayName: 'Test Person', vcard } });
  assert.equal(decoded.message?.contactMessage?.vcard, vcard);
  assert.equal(decoded.key?.id, 'CONTACT-LOCATION');
  assert.equal(getConversationMessage(decoded), 'Test Person');
});

test('location retains negative and fractional coordinates and extracts latitude', async () => {
  const decoded = await roundTrip({ locationMessage: {
    degreesLatitude: -33.8688, degreesLongitude: 151.2093, name: 'Synthetic location',
  } });
  assert.equal(decoded.message?.locationMessage?.degreesLatitude, -33.8688);
  assert.equal(decoded.message?.locationMessage?.degreesLongitude, 151.2093);
  assert.equal(decoded.message?.locationMessage?.name, 'Synthetic location');
  assert.equal(getConversationMessage(decoded), '-33.8688');
});

test('zero latitude remains a valid location rather than being dropped', async () => {
  const decoded = await roundTrip({ locationMessage: { degreesLatitude: 0, degreesLongitude: 12.5 } });
  assert.equal(decoded.message?.locationMessage?.degreesLongitude, 12.5);
  assert.equal(getConversationMessage(decoded), '0');
});

// Synthetic protobuf envelopes exercise the installed Baileys codec and the fork's
// conversation extractor. They do not test transport, device rendering, database
// persistence, reverse geocoding or delivery to a connected WhatsApp account.
