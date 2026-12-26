import assert from 'node:assert/strict';
import { test } from 'node:test';

// #168 criterion 9: mounted reply transport, beyond the isolated router.
// Backend mounting is inline in src/api/routes/index.router.ts. A real
// integration harness must exercise that registration with isolated Prisma
// and WA monitor dependencies; the existing injected-router fixture does
// not exercise the mounting callback. No production service or credentials.

type ServiceCall = { instance: string; number: string; text: string };
type Outbound = { phone: string; instanceId: string; messageId: string; direction: string };
type Harness = {
  reply(body: { phone: string; text: string }): Promise<{ status: number; body: unknown }>;
  outbound(): Promise<Outbound[]>;
  calls: ServiceCall[];
};

const phone = '+12025550123';
const text = 'Synthetic mounted reply';
const acknowledgement = 'synthetic-ack-1';

type Original = 'connected' | 'disconnected' | 'missing' | 'missing-ack' | 'empty-ack';

// Required fixture: use the actual index.router.ts campaign registration,
// PostgreSQL campaign storage or an isolated repository adapter, and
// synthetic waMonitor instances. Seed a confirmed campaign send for phone
// on original instance ID A (name original); another eligible instance B
// (name alternate) stays connected in every scenario. Configure the
// original service according to the requested mode. In connected mode
// textMessage returns { key: { id: acknowledgement } }; missing-ack mode
// returns no key and empty-ack returns { key: { id: '' } }. Capture both
// services' invocations without executing a real WhatsApp transport.
// Do not replicate the mounting callback in the test fixture.
async function mounted(_original: Original): Promise<Harness> {
  throw new Error('Pending isolated harness for src/api/routes/index.router.ts mounted POST /campaigns/:id/replies; mounting code exists but cannot yet be reached by this fixture');
}

const pending = 'Production mounting exists; isolated index.router.ts dependency harness pending';

test('168.9 mounted reply uses only connected original instance and persists acknowledgement ID',
  { todo: pending }, async () => {
    const h = await mounted('connected');
    const result = await h.reply({ phone, text });
    assert.equal(result.status, 201);
    assert.deepEqual(h.calls, [{ instance: 'original', number: phone.slice(1), text }]);
    assert.deepEqual(await h.outbound(), [{
      phone, instanceId: 'A', messageId: acknowledgement, direction: 'outbound',
    }]);
    assert.equal((result.body as { messageId: string }).messageId, acknowledgement);
  });

for (const state of ['disconnected', 'missing'] as const) {
  test('168.9 mounted reply with ' + state + ' original fails without alternate-number fallback',
    { todo: pending }, async () => {
      const h = await mounted(state);
      const result = await h.reply({ phone, text });
      assert.ok(result.status >= 400 && result.status < 600);
      assert.deepEqual(h.calls, []);
      assert.deepEqual(await h.outbound(), []);
    });
}

for (const state of ['missing-ack', 'empty-ack'] as const) {
  test('168.9 mounted reply rejects ' + state + ' and never records success or falls back',
    { todo: pending }, async () => {
      const h = await mounted(state);
      const result = await h.reply({ phone, text });
      assert.ok(result.status >= 400 && result.status < 600);
      assert.deepEqual(h.calls, [{ instance: 'original', number: phone.slice(1), text }]);
      assert.deepEqual(await h.outbound(), []);
    });
}
