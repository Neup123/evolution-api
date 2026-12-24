import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';

// #168 morning package, comments 8019952686, 8020023625, 8020431082.
// Exercise existing webhook pipeline and actual results endpoints when wired.
// These adapter shapes describe observations, not new production interfaces.
type Row = { phone: string; language: string; instanceId: string; sendStatus: string; replied: boolean; optedOut: boolean; statusId: string; statusName: string; note: string; markedBy: string; markedAt: string };
type Counts = { recipients: number; sent: number; failed: number; replied: number; optOuts: number; successes: number; replyRate: number; optOutRate: number; successRate: number };
type Delivery = { event: string; key: string; body: string; signature: string; at: number; status: number };
type H = {
  runEvents(webhook: boolean): Promise<{ sends: number; deliveries: Delivery[]; log: { key: string; attempts: number; statusCodes: number[]; lastError: string | null }[] }>;
  csv(): Promise<Row[]>; json(): Promise<Row[]>;
  stats(): Promise<Counts & { byNumber: Record<string, Counts>; byLanguage: Record<string, Counts> }>;
  statuses(): Promise<{ id: string; countsAsSuccess: boolean }[]>;
};
const pending = 'Campaign webhook existing-pipeline integration, delivery-log API, CSV/JSON export and stats routes missing from acceptance base';
async function fixture(): Promise<H> { throw Error(pending); }
const secret = 'synthetic-only-signing-secret';
test('168 webhook logical event identity, retry backoff, HMAC and delivery log', { todo: pending }, async () => {
  const h = await fixture();
  // Fixture generates each event once, including a supported delivery receipt;
  // receiver returns 503 twice for recipient.sent then 200.
  const result = await h.runEvents(true);
  assert.ok(result.sends > 0);
  const names = ['recipient.sent','recipient.failed','recipient.delivered','recipient.reply_received','recipient.opt_out','recipient.outcome_changed','campaign.started','campaign.paused','campaign.completed'];
  assert.deepEqual([...new Set(result.deliveries.map(d => d.event))].sort(), names.sort());
  for (const name of names) {
    const attempts = result.deliveries.filter(d => d.event === name);
    assert.equal(new Set(attempts.map(d => d.key)).size, 1);
    assert.ok(attempts[0].key);
    assert.equal(attempts.length, name === 'recipient.sent' ? 3 : 1);
    for (const d of attempts) {
      // Adapter strips only documented signature encoding/prefix.
      assert.equal(d.signature, createHmac('sha256', secret).update(d.body).digest('hex'));
      const payload = JSON.parse(d.body);
      assert.ok(payload.campaignId);
      if (name.startsWith('recipient.')) {
        assert.ok(payload.phone); assert.ok(payload.instanceId); assert.ok(payload.language);
      }
    }
    const log = result.log.find(l => l.key === attempts[0].key);
    assert.ok(log);
    assert.equal(log.attempts, attempts.length);
    assert.deepEqual(log.statusCodes, attempts.map(d => d.status));
  }
  assert.equal(new Set(result.deliveries.map(d => d.key)).size, names.length);
  const retry = result.deliveries.filter(d => d.event === 'recipient.sent');
  assert.deepEqual(retry.map(d => d.status), [503,503,200]);
  assert.ok(retry[1].at > retry[0].at);
  assert.ok(retry[2].at - retry[1].at >= 2 * (retry[1].at - retry[0].at));
});
test('168 optional webhook absent does not change sending', { todo: pending }, async () => {
  const h = await fixture();
  const result = await h.runEvents(false);
  assert.ok(result.sends > 0);
  assert.deepEqual(result.deliveries, []);
  assert.deepEqual(result.log, []);
});
test('168 actual CSV and JSON one row per recipient, totals and breakdowns reconcile', { todo: pending }, async () => {
  const h = await fixture();
  // Seed pending, failed, sent, delivered, replied, opted-out and custom-outcome
  // recipients across two languages and two numbers; CSV parsed independently.
  const json = await h.json(), csv = await h.csv();
  assert.ok(json.length >= 6);
  assert.equal(new Set(json.map(r => r.phone)).size, json.length);
  assert.deepEqual(csv.sort((a,b) => a.phone.localeCompare(b.phone)), json.sort((a,b) => a.phone.localeCompare(b.phone)));
  const successes = new Set((await h.statuses()).filter(s => s.countsAsSuccess).map(s => s.id));
  const check = (actual: Counts, rows: Row[]) => {
    const replied = rows.filter(r => r.replied).length;
    const optOuts = rows.filter(r => r.optedOut).length;
    const success = rows.filter(r => successes.has(r.statusId)).length;
    assert.equal(actual.recipients, rows.length);
    assert.equal(actual.sent, rows.filter(r => ['sent','delivered','read','replied'].includes(r.sendStatus)).length);
    assert.equal(actual.failed, rows.filter(r => r.sendStatus === 'failed').length);
    assert.equal(actual.replied, replied); assert.equal(actual.optOuts, optOuts); assert.equal(actual.successes, success);
    for (const [rate, count] of [[actual.replyRate,replied],[actual.optOutRate,optOuts],[actual.successRate,success]]) {
      assert.ok(Math.abs(rate - (rows.length ? 100 * count / rows.length : 0)) <= 0.01);
    }
  };
  const stats = await h.stats();
  check(stats,json);
  for (const [field, buckets] of [['instanceId',stats.byNumber],['language',stats.byLanguage]] as const) {
    assert.deepEqual(Object.keys(buckets).sort(), [...new Set(json.map(r => r[field]))].sort());
    for (const [key, counts] of Object.entries(buckets)) check(counts,json.filter(r => r[field] === key));
  }
});
