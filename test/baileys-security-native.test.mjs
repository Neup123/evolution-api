// Synthetic regression fixtures against the exact installed Baileys 7.2.0 package.
// Certificate-chain cases adapted from WhiskeySockets/Baileys v7.2.0
// packages/baileys/src/__tests__/Utils/noise-certificate.test.ts (MIT).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createServer, Agent } from 'node:https';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { proto } from 'protococktail';
import { Curve } from 'baileys';

const require = createRequire(import.meta.url);
const root = dirname(require.resolve('baileys/package.json'));
const lib = name => pathToFileURL(join(root, 'lib', name)).href;
assert.equal(require('baileys/package.json').version, '7.2.0');
const { verifyNoiseCertificateChain } = await import(lib('Utils/noise-handler.js'));
const { WebSocketClient } = await import(lib('Socket/Client/websocket.js'));

test('installed Noise chain validates root, issuer, signature, static key and malformed certificates', () => {
  const root = Curve.generateKeyPair();
  const intermediate = Curve.generateKeyPair();
  const leaf = Curve.generateKeyPair();
  const unrelated = Curve.generateKeyPair();
  const details = (serial, issuerSerial, key) =>
    proto.CertChain.NoiseCertificate.Details.encode({ serial, issuerSerial, key, notBefore: 0, notAfter: 253402300799 }).finish();
  const chain = ({ issuer = 1, signer = intermediate, omitLeaf = false } = {}) => {
    const parent = details(1, 0, intermediate.public);
    const child = details(2, issuer, leaf.public);
    return proto.CertChain.encode({
      intermediate: { details: parent, signature: Curve.sign(root.private, parent) },
      ...(omitLeaf ? {} : { leaf: { details: child, signature: Curve.sign(signer.private, child) } }),
    }).finish();
  };
  const trust = { publicKey: root.public, serial: 0 };
  assert.doesNotThrow(() => verifyNoiseCertificateChain(chain(), leaf.public, trust));
  assert.throws(() => verifyNoiseCertificateChain(chain(), leaf.public));
  assert.throws(() => verifyNoiseCertificateChain(chain(), unrelated.public, trust));
  assert.throws(() => verifyNoiseCertificateChain(chain({ issuer: 9 }), leaf.public, trust));
  assert.throws(() => verifyNoiseCertificateChain(chain({ signer: unrelated }), leaf.public, trust));
  assert.throws(() => verifyNoiseCertificateChain(chain({ omitLeaf: true }), leaf.public, trust));
  assert.throws(() => verifyNoiseCertificateChain(Buffer.from([255, 255, 255]), leaf.public, trust));
});

test('installed WebSocket client rejects untrusted TLS and accepts an explicitly trusted fixture certificate', { timeout: 15000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'evo-tls-'));
  let server, wss, client, agent;
  try {
    execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1','-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem')], { stdio: 'ignore' });
    const cert = readFileSync(join(dir,'cert.pem'));
    server = createServer({ key: readFileSync(join(dir,'key.pem')), cert });
    wss = new WebSocketServer({ server });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = new URL('wss://127.0.0.1:' + server.address().port);
    client = new WebSocketClient(url, { connectTimeoutMs: 2000, options: {} });
    const rejected = new Promise((resolve, reject) => {
      client.once('error', resolve);
      client.once('open', () => reject(new Error('Untrusted TLS opened')));
    });
    client.connect();
    const error = await rejected;
    assert.match(String(error.code || error.message), /SELF_SIGNED|CERT|certificate/i);
    await client.close();
    agent = new Agent({ ca: cert });
    client = new WebSocketClient(url, { connectTimeoutMs: 2000, options: {}, agent });
    const opened = once(client, 'open');
    client.connect();
    await opened;
    assert.equal(client.isOpen, true);
    await client.close();
  } finally {
    await client?.close().catch(() => undefined);
    agent?.destroy();
    for (const socket of wss?.clients || []) socket.terminate();
    await new Promise(resolve => wss ? wss.close(resolve) : resolve());
    await new Promise(resolve => server ? server.close(resolve) : resolve());
    rmSync(dir, { recursive: true, force: true });
  }
});
