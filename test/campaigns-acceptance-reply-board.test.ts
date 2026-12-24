import assert from 'node:assert/strict';
import { test } from 'node:test';

// Issue #168, criterion 9. Proposed HTTP paths and JSON field names are
// contract candidates, not an assertion that the backend implements them.
// These executable TODO bodies deliberately fail until a real local router
// harness with injected synthetic reply transport is connected. Never remove
// the TODO marker without connecting the production router and running CI.

type Conversation = {
  phone: string;
  instanceId: string;
  language: string;
  unread: boolean;
  optedOut: boolean;
};
type ReplyRequest = { phone: string; text: string };
type ReplyCall = { instanceId: string; phone: string; text: string };
type BoardHarness = {
  list(query?: { instanceId?: string; language?: string; unread?: boolean }): Promise<{ status: number; conversations: Conversation[] }>;
  reply(body: ReplyRequest): Promise<{ status: number }>;
  unauthorizedList(): Promise<number>;
  unauthorizedReply(body: ReplyRequest): Promise<number>;
  calls: ReplyCall[];
};

const first = '+12025550123';
const second = '+12025550124';
const unrelated = '+12025550125';
const text = 'Synthetic follow-up';

// Required seed: campaign recipient first sent by A, second by B;
// unrelated belongs only to another campaign; A and B both eligible;
// first unread/en/not opted out, second read/el/opted out.
// Replace this stub with a loopback production-router fixture when the
// endpoints land. No fabricated response or locally implemented routing.
async function board(): Promise<BoardHarness> {
  throw new Error('Pending production router GET /campaigns/:id/replies and POST /campaigns/:id/replies, with injectable reply transport');
}

test('168.9 GET /campaigns/:id/replies lists campaign recipients across original senders only', { todo: 'Missing reply-board list endpoint (proposed path)' }, async () => {
  const h = await board();
  const result = await h.list();
  assert.equal(result.status, 200);
  assert.deepEqual(result.conversations.map(c => [c.phone, c.instanceId]).sort(), [[first, 'A'], [second, 'B']]);
  assert.equal(result.conversations.some(c => c.phone === unrelated), false);
  assert.equal(result.conversations.find(c => c.phone === first)?.unread, true);
  assert.equal(result.conversations.find(c => c.phone === second)?.optedOut, true);
});

test('168.9 GET /campaigns/:id/replies filters by sender, language and unread', { todo: 'Missing reply-board list endpoint and filter contract (proposed path)' }, async () => {
  const h = await board();
  for (const query of [{ instanceId: 'A' }, { language: 'en' }, { unread: true }]) {
    const result = await h.list(query);
    assert.equal(result.status, 200);
    assert.deepEqual(result.conversations.map(c => c.phone), [first]);
  }
});

test('168.9 POST /campaigns/:id/replies routes each reply to its persisted original sender', { todo: 'Missing reply endpoint and injected transport (proposed path)' }, async () => {
  const h = await board();
  const result = await h.reply({ phone: first, text });
  assert.ok(result.status >= 200 && result.status < 300);
  assert.deepEqual(h.calls, [{ instanceId: 'A', phone: first, text }]);
});

test('168.9 board rejects non-campaign recipient and unauthorized requests without transport', { todo: 'Missing GET and POST /campaigns/:id/replies (proposed paths)' }, async () => {
  const h = await board();
  assert.equal(await h.unauthorizedList(), 401);
  assert.equal(await h.unauthorizedReply({ phone: first, text }), 401);
  const result = await h.reply({ phone: unrelated, text });
  assert.ok(result.status >= 400 && result.status < 500);
  assert.deepEqual(h.calls, []);
});
