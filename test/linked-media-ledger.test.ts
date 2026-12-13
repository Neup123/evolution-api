import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claimLinkedMediaPart, linkedMediaPart, LinkedMediaLedger } from '../src/utils/linked-media-ledger';
function memoryLedger() {
  const rows: any[] = [];
  const matches = (row: any, key: any) => Object.entries(key).every(([k, v]) => row[k] === v);
  const ledger: LinkedMediaLedger = {
    async insert(claim) {
      if (rows.some(row => row.instanceId === claim.instanceId && row.parentHash === claim.parentHash &&
        (row.requestKey === claim.requestKey || row.slot === claim.slot))) return false;
      rows.push({ ...claim, state: 'CLAIMED', messageId: null });
      return true;
    },
    async read(key) { return rows.find(row => matches(row, key)) ?? null; },
    async finish(claim, state, messageId) {
      const row = rows.find(row => matches(row, claim) && row.state === 'CLAIMED');
      assert.ok(row);
      Object.assign(row, { state, messageId });
    },
  };
  return { ledger, rows };
}
const association = { type: 'MEDIA_ALBUM', parent: { id: 'parent' } };
const parent = { message: { albumMessage: { expectedImageCount: 2, expectedVideoCount: 1 } } };
const part = (media: string, instance = 'a', messageId?: string) =>
  linkedMediaPart(instance, '1@lid', { image: Buffer.from(media), association }, parent, messageId)!;

test('concurrent album claims cannot exceed image capacity or repeat a request', async () => {
  const { ledger, rows } = memoryLedger();
  const results = await Promise.allSettled([part('A'), part('A'), part('B'), part('C')].map(p => claimLinkedMediaPart(ledger, p)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 2);
  assert.equal(new Set(rows.map(r => r.slot)).size, 2);
  assert.equal(new Set(rows.map(r => r.requestKey)).size, 2);
  await assert.rejects(claimLinkedMediaPart(ledger, part('A')), /outcome unknown/);
  assert.ok(await claimLinkedMediaPart(ledger, part('A', 'b')));
});

test('same media may occupy distinct album slots only with explicit distinct message IDs', async () => {
  const { ledger } = memoryLedger();
  const first = await claimLinkedMediaPart(ledger, part('A', 'a', 'id-one'));
  await ledger.finish(first, 'DISPATCHED', 'sent-one');
  await assert.rejects(claimLinkedMediaPart(ledger, part('A', 'a', 'id-one')), /already dispatched.*sent-one/);
  const second = await claimLinkedMediaPart(ledger, part('A', 'a', 'id-two'));
  assert.notEqual(first.slot, second.slot);
});

test('invalid parent counts and unavailable media type fail before a claim', () => {
  assert.throws(() => linkedMediaPart('a', '1@lid', { image: Buffer.from('A'), association }, { message: { albumMessage: {} } }), /counts/);
  assert.throws(() => linkedMediaPart('a', '1@lid', { image: Buffer.from('A'), association }, { message: { albumMessage: { expectedVideoCount: 2 } } }), /no slot/);
});
