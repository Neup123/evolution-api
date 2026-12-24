import assert from 'node:assert/strict';
import { test } from 'node:test';

// Issue #168, criterion 10: production inbound-event and history integration.
// The issue specifies an internal event boundary, not a public inbound URL.
// Do not invent a public webhook. Connect the actual inbound handler when it
// lands; until then the deliberately failing fixture is explicitly TODO.
type InboundEvent = {
  instanceId: string;
  phone: string;
  messageId: string;
  text: string;
  receivedAt: string;
};
type SendAttempt = { campaignId: string; instanceId: string; phone: string };
type Harness = {
  receive(event: InboundEvent): Promise<void>;
  start(campaignId: string): Promise<void>;
  advanceTo(at: string): Promise<void>;
  getOptOut(phone: string): Promise<{ sourceCampaignId: string } | undefined>;
  calls: SendAttempt[];
};

const stopped = '+12025550123';
const cooling = '+12025550124';
const control = '+12025550125';
const initial = '2026-01-05T12:00:00Z';
const reply = (phone: string, text: string, messageId: string): InboundEvent => ({
  instanceId: 'A', phone, text, messageId, receivedAt: initial,
});

// Required fixture: real campaign storage, inbound adapter, controllable
// clock and campaign worker, with only synthetic transport. Seed first
// campaign sends from A to stopped and cooling at initial; control has
// no history. Later campaigns target all three through eligible sender B,
// cooldown is two days, and first campaign configures STOP and Greek
// keyword ΔΙΑΓΡΑΦΗ. calls records only subsequent transport attempts.
// Seed no suppression or cooldown hints directly: the production event
// and historical-send lookup must derive those states.
async function integration(): Promise<Harness> {
  throw new Error('Pending internal inbound reply/event handler and campaign send-history lookup connected to POST /campaigns/:id/start worker; no inbound endpoint path specified in issue #168');
}

const pendingInbound = 'Missing internal inbound reply/event handler (no HTTP path specified) and start worker integration';
const pendingHistory = 'Missing persisted campaign send-history lookup in planning/dispatch and POST /campaigns/:id/start worker integration';

test('168.10 STOP inbound reply persists global suppression across campaigns and senders', { todo: pendingInbound }, async () => {
  const h = await integration();
  await h.receive(reply(stopped, 'STOP', 'inbound-stop'));
  assert.equal((await h.getOptOut(stopped))?.sourceCampaignId, 'first');
  await h.advanceTo('2026-01-08T12:00:00Z');
  await h.start('second');
  assert.equal(h.calls.some(c => c.phone === stopped), false);
  assert.ok(h.calls.some(c => c.campaignId === 'second' && c.phone === control && c.instanceId === 'B'));
});

test('168.10 configured localized opt-out keyword and repeated event preserve suppression', { todo: pendingInbound }, async () => {
  const h = await integration();
  const event = reply(stopped, 'ΔΙΑΓΡΑΦΗ', 'inbound-localized-stop');
  await h.receive(event);
  const first = await h.getOptOut(stopped);
  assert.equal(first?.sourceCampaignId, 'first');
  await h.receive(event);
  assert.deepEqual(await h.getOptOut(stopped), first);
  await h.advanceTo('2026-01-08T12:00:00Z');
  await h.start('second');
  assert.equal(h.calls.some(c => c.phone === stopped), false);
  assert.ok(h.calls.some(c => c.phone === control));
});

test('168.10 normal inbound reply does not opt out; history blocks another campaign within cooldown', { todo: pendingHistory + '; ' + pendingInbound }, async () => {
  const h = await integration();
  await h.receive(reply(cooling, 'Thanks', 'inbound-normal'));
  assert.equal(await h.getOptOut(cooling), undefined);
  await h.advanceTo('2026-01-06T12:00:00Z');
  await h.start('second');
  assert.equal(h.calls.some(c => c.phone === cooling), false);
  assert.ok(h.calls.some(c => c.campaignId === 'second' && c.phone === control && c.instanceId === 'B'));
});

test('168.10 cooldown expires at configured boundary but opt-out does not', { todo: pendingHistory + '; ' + pendingInbound }, async () => {
  const h = await integration();
  await h.receive(reply(stopped, 'STOP', 'inbound-stop'));
  await h.advanceTo('2026-01-07T12:00:00Z');
  await h.start('second');
  assert.deepEqual(h.calls.filter(c => c.phone === cooling), [{ campaignId: 'second', instanceId: 'B', phone: cooling }]);
  assert.equal(h.calls.some(c => c.phone === stopped), false);
  assert.ok(await h.getOptOut(stopped));
});
