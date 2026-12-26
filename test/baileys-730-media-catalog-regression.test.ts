import assert from 'node:assert/strict';
import { test } from 'node:test';
import Long from 'long';
import sharp from 'sharp';

import { fixtureClass } from './helpers/production-method-fixture';
import { fixture, path } from './helpers/business-catalog-fixture';

const jid = '15550000001@s.whatsapp.net';
const timestamp = 1800000000;

async function webhookFixture() {
  const { proto, getContentType, getDevice } = await import('baileys');
  const Fixture = fixtureClass(path, 'BaileysStartupService', ['prepareMessage', 'deserializeMessageBuffers'], {
    getContentType,
    getDevice,
    Long,
    statusKind: () => undefined,
    status: { 3: 'DELIVERY_ACK' },
  });
  const service = Object.assign(new Fixture(), { instanceId: 'fixture' });
  const events: any[] = [];
  const socket = {
    receive(message: object) {
      const wire = proto.WebMessageInfo.fromObject({
        key: { remoteJid: jid, fromMe: false, id: 'FIXTURE-INBOUND' },
        messageTimestamp: timestamp,
        message,
      });
      const decoded = proto.WebMessageInfo.decode(proto.WebMessageInfo.encode(wire).finish());
      const normalized = service.prepareMessage(decoded);
      events.push({ event: 'messages.upsert', data: normalized });
      return normalized;
    },
  };
  return { socket, events };
}

test('media preparation uses mocked upload and preserves image metadata in inbound webhook projection', async () => {
  const { prepareWAMessageMedia } = await import('baileys');
  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#3366cc' } }).png().toBuffer();
  let uploads = 0;
  const message = await prepareWAMessageMedia({ image: png, caption: 'Fixture image' }, {
    jid,
    upload: async () => {
      uploads++;
      return { mediaUrl: 'https://example.test/fixture-image', directPath: '/fixture-image' };
    },
  });
  assert.equal(uploads, 1);
  assert.equal(message.imageMessage?.width, 64);
  assert.equal(message.imageMessage?.height, 48);
  assert.ok(message.imageMessage?.jpegThumbnail?.length);
  const { socket, events } = await webhookFixture();
  const data = socket.receive(message);
  assert.equal(events.length, 1);
  assert.equal(data.messageType, 'imageMessage');
  assert.equal(data.message.imageMessage.caption, 'Fixture image');
  assert.equal(data.message.imageMessage.directPath, '/fixture-image');
  assert.equal(data.key.remoteJid, jid);
  assert.equal(data.key.fromMe, false);
  assert.equal(data.messageTimestamp, timestamp);
});

test('catalog product image order and opaque continuation survive mocked native catalog reads', async () => {
  const product = {
    id: 'fixture-product',
    name: 'Fixture product',
    currency: 'EUR',
    price: 2500,
    images: [
      { id: 'first', originalImageUrl: 'https://example.test/first' },
      { id: 'second', originalImageUrl: 'https://example.test/second' },
    ],
    imageUrls: { original: 'https://example.test/first', request: 'https://example.test/first-thumb' },
  };
  const { service, calls } = fixture([
    { products: [product], nextPageCursor: 'opaque:next' },
    { products: [] },
  ]);
  const result = await service.fetchCatalog('fixture', {});
  assert.equal(result.catalogLength, 1);
  assert.deepEqual(result.catalog[0], product);
  assert.deepEqual(result.catalog[0].images.map((image: any) => image.id), ['first', 'second']);
  assert.equal(result.catalogComplete, true);
  assert.equal(calls.filter((call) => call[0] === 'catalog')[1][1].cursor, 'opaque:next');
});

test('product message protobuf preserves catalog image and product identity in webhook projection', async () => {
  const { socket } = await webhookFixture();
  const data = socket.receive({
    productMessage: {
      businessOwnerJid: jid,
      product: {
        productId: 'fixture-product',
        title: 'Fixture product',
        currencyCode: 'EUR',
        priceAmount1000: 2500,
        productImageCount: 1,
        productImage: { mimetype: 'image/jpeg', directPath: '/fixture-product-image' },
      },
    },
  });
  assert.equal(data.messageType, 'productMessage');
  assert.equal(data.message.productMessage.businessOwnerJid, jid);
  assert.equal(data.message.productMessage.product.productId, 'fixture-product');
  assert.equal(data.message.productMessage.product.productImage.directPath, '/fixture-product-image');
});

test('inbound webhook projection flattens extended text and captioned documents', async () => {
  const { socket } = await webhookFixture();
  const text = socket.receive({ extendedTextMessage: { text: 'Fixture text' } });
  assert.equal(text.messageType, 'conversation');
  assert.equal(text.message.conversation, 'Fixture text');
  assert.equal(text.message.extendedTextMessage, undefined);
  const document = socket.receive({
    documentWithCaptionMessage: {
      message: { documentMessage: { mimetype: 'application/pdf', fileName: 'fixture.pdf', caption: 'Fixture document' } },
    },
  });
  assert.equal(document.messageType, 'documentMessage');
  assert.equal(document.message.documentMessage.fileName, 'fixture.pdf');
  assert.equal(document.message.documentMessage.caption, 'Fixture document');
  assert.equal(document.message.documentWithCaptionMessage, undefined);
});
