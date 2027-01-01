import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { applyReviewedRequests, assertReviewedResponseShapes, readGeneratedMethodMetadata, readReviewedRequestPolicy, requestFingerprint } from '../scripts/baileys-request-compat.mjs';

// Static installed-declaration/contract receipt only. Never import Baileys JS,
// open a socket, or exercise any live provider or mutation.
test('Baileys 7.4 security core preserves reviewed public requests and typed response wire', () => {
  const installed = JSON.parse(fs.readFileSync('node_modules/baileys/package.json', 'utf8'));
  const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.equal(installed.version, '7.4.0');
  assert.equal(manifest.dependencies.baileys, installed.version);
  assert.equal(installed.types ?? installed.typings, 'lib/index.d.ts');
  assert.ok(fs.existsSync('node_modules/baileys/lib/Types/WASocket/groups.d.ts'));
  const review = readReviewedRequestPolicy(process.cwd());
  const metadata = readGeneratedMethodMetadata(fs.readFileSync('src/api/integrations/channel/whatsapp/baileys.generated.ts', 'utf8'));
  const contract = JSON.parse(fs.readFileSync('docs/baileys/contract-version.json', 'utf8'));
  assert.equal(contract.evolution, manifest.version);
  assert.equal(contract.baileys, installed.version);
  assert.equal(Object.keys(metadata).length, 135);
  assert.deepEqual(Object.keys(metadata).sort(), contract.methods);
  assert.equal(contract.unsupportedMethods.length, 30);
  assert.equal(requestFingerprint(metadata), review.requestSha256);
  assertReviewedResponseShapes(metadata, review);
  for (const hidden of ['getCatalogProduct', 'registerConnectionEndHandler', 'registerSocketEndHandler', 'getUsername'])
    assert.equal(Object.hasOwn(metadata, hidden), false);
  assert.deepEqual(metadata.getOrderDetails.parameters.map(p => p.name), ['orderId', 'tokenBase64']);
  assert.deepEqual(metadata.readMessages.parameters.map(p => p.name), ['keys']);
  assert.deepEqual(metadata.updateMemberLabel.parameters.map(p => p.name), ['jid', 'memberLabel']);
  assert.deepEqual(metadata.updateProfileStatus.parameters.map(p => p.name), ['status']);
  assert.deepEqual(metadata.newsletterFetchMessages.parameters.map(p => [p.name, p.required]),
    [['jid', true], ['count', true], ['since', true], ['after', true]]);
  assert.ok(!JSON.stringify(metadata.sendMessage.parameters).includes('"raw":{"description":"any"}'));

  // The actual 7.4 optional native argument is not a public security-core
  // expansion, and a required/reordered or unreviewed argument is refused.
  const optionalNative = structuredClone(metadata);
  optionalNative.getOrderDetails.parameters.push({ name: 'sellerJid', required: false, rest: false, schema: { type: 'string' } });
  assert.equal(requestFingerprint(applyReviewedRequests(optionalNative, review, installed.version)), review.requestSha256);
  const requiredNative = structuredClone(metadata);
  requiredNative.getOrderDetails.parameters.push({ name: 'sellerJid', required: true, rest: false, schema: { type: 'string' } });
  assert.throws(() => applyReviewedRequests(requiredNative, review, installed.version), /incompatible/);
  const reordered = structuredClone(metadata);
  reordered.getOrderDetails.parameters.reverse();
  assert.throws(() => applyReviewedRequests(reordered, review, installed.version), /incompatible/);
  const newPublicField = structuredClone(metadata);
  newPublicField.groupInviteCode.parameters.push({ name: 'unreviewed', required: false, rest: false, schema: { type: 'string' } });
  assert.throws(() => applyReviewedRequests(newPublicField, review, installed.version), /schema drift/);
  const degraded = structuredClone(metadata);
  degraded.groupParticipantsUpdate.response = { description: 'any' };
  assert.throws(() => assertReviewedResponseShapes(degraded, review), /degradation|Incomplete/);
});

