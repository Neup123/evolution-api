import assert from 'node:assert/strict';
import { test } from 'node:test';

// Issue #168, owner clarification 2026-12-24. Manual outcome status replaces
// the earlier binary success flag. Paths below are proposed contract names,
// not claims of registered endpoints. Use actual documented paths when wired.
type Status = { id: string; name: string; color: string; countsAsSuccess: boolean };
type Mark = { statusId: string; note: string; markedBy: string; markedAt: string };
type History = { previousStatusId: string | null; newStatusId: string; actor: string; at: string; note: string };
type Row = { phone: string; outcomeStatusId: string; outcomeStatusName: string; outcomeNote: string; outcomeMarkedBy: string; outcomeMarkedAt: string };
type Event = { type: string; eventId: string; phone: string; previousStatusId: string | null; newStatusId: string; note: string; markedBy: string; markedAt: string };
type Stats = { recipients: number; successes: number; successRate: number; byStatus: { statusId: string; name: string; count: number; rate: number }[] };
type Harness = {
  statuses(): Promise<Status[]>;
  add(status: Status): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  mark(phone: string, statusId: string, note: string, actor: string): Promise<Mark>;
  history(phone: string): Promise<History[]>;
  exportJson(): Promise<Row[]>;
  exportCsv(): Promise<Row[]>; // Parse actual CSV, not JSON-derived fixture rows.
  stats(): Promise<Stats>;
  events(): Promise<Event[]>; // Logical events, distinct from delivery attempts.
};
const first = '+12025550123';
const second = '+12025550124';
const defaults = ['successful', 'not successful', 'needs follow-up', 'pending', 'not relevant'];
const pending = 'Missing outcome configuration and recipient marking/history API (proposed /campaigns/:id/outcome-statuses and /campaigns/:id/recipients/:phone/outcome), export/stats endpoints and outcome event integration';

// Fixture must connect production router, repository and webhook publisher
// with synthetic recipients, authenticated actors and a deterministic clock.
// No local substitute for status configuration, aggregation or event emission.
async function integration(): Promise<Harness> {
  throw Error(pending);
}

test('168 manual outcome API supports setting and changing all five default statuses with audit history', { todo: pending }, async () => {
  const h = await integration();
  const statuses = await h.statuses();
  const selected = defaults.map(name => {
    const status = statuses.find(s => s.name.toLowerCase() === name);
    assert.ok(status, 'Missing default status ' + name);
    return status;
  });
  assert.equal(new Set(selected.map(s => s.id)).size, 5);
  const initial = (await h.history(first)).length;
  const marks: Mark[] = [];
  for (const [i, status] of selected.entries()) {
    const actor = 'synthetic-actor-' + i;
    const mark = await h.mark(first, status.id, 'note-' + i, actor);
    assert.equal(mark.statusId, status.id);
    assert.equal(mark.markedBy, actor);
    assert.equal(mark.note, 'note-' + i);
    assert.ok(Number.isFinite(Date.parse(mark.markedAt)));
    marks.push(mark);
  }
  const history = (await h.history(first)).slice(initial);
  assert.equal(history.length, 5);
  for (let i = 0; i < history.length; i++) {
    assert.equal(history[i].newStatusId, marks[i].statusId);
    if (i > 0) assert.equal(history[i].previousStatusId, marks[i - 1].statusId);
    assert.equal(history[i].actor, marks[i].markedBy);
    assert.equal(history[i].at, marks[i].markedAt);
    assert.equal(history[i].note, marks[i].note);
  }
});

test('168 custom status and rename preserve stable marking in CSV, JSON and statistics', { todo: pending }, async () => {
  const h = await integration();
  const custom = { id: 'custom-review', name: 'Awaiting review', color: '#123456', countsAsSuccess: true };
  await h.add(custom);
  assert.deepEqual((await h.statuses()).find(s => s.id === custom.id), custom);
  const mark = await h.mark(first, custom.id, 'custom note', 'synthetic-actor');
  await h.rename(custom.id, 'Review complete');
  const renamed = (await h.statuses()).find(s => s.id === custom.id);
  assert.equal(renamed?.name, 'Review complete');
  assert.equal(renamed?.countsAsSuccess, true);
  const json = await h.exportJson();
  const csv = await h.exportCsv();
  assert.deepEqual(csv.map(r => r.phone).sort(), json.map(r => r.phone).sort());
  for (const rows of [json, csv]) {
    const row = rows.find(r => r.phone === first);
    assert.ok(row);
    assert.equal(row.outcomeStatusId, custom.id);
    assert.equal(row.outcomeStatusName, 'Review complete');
    assert.equal(row.outcomeNote, mark.note);
    assert.equal(row.outcomeMarkedBy, mark.markedBy);
    assert.equal(row.outcomeMarkedAt, mark.markedAt);
  }
  const stats = await h.stats();
  assert.equal(stats.byStatus.find(s => s.statusId === custom.id)?.name, 'Review complete');
  assert.equal(stats.byStatus.find(s => s.statusId === custom.id)?.count, json.filter(r => r.outcomeStatusId === custom.id).length);
});

test('168 per-status counts and rates reconcile with export; success follows configurable flag not display name', { todo: pending }, async () => {
  const h = await integration();
  const custom = { id: 'custom-positive', name: 'Escalated', color: '#123456', countsAsSuccess: true };
  await h.add(custom);
  const ordinary = (await h.statuses()).find(s => !s.countsAsSuccess);
  assert.ok(ordinary);
  await h.mark(first, custom.id, '', 'synthetic-actor');
  await h.mark(second, ordinary.id, '', 'synthetic-actor');
  const rows = await h.exportJson();
  const statuses = await h.statuses();
  const stats = await h.stats();
  assert.ok(rows.length >= 2);
  assert.equal(stats.recipients, rows.length);
  for (const status of statuses) {
    const count = rows.filter(r => r.outcomeStatusId === status.id).length;
    const bucket = stats.byStatus.find(s => s.statusId === status.id);
    if (count > 0) assert.ok(bucket);
    assert.equal(bucket?.count ?? 0, count);
    assert.ok(Math.abs((bucket?.rate ?? 0) - 100 * count / rows.length) <= 0.01);
  }
  const successIds = new Set(statuses.filter(s => s.countsAsSuccess).map(s => s.id));
  const successes = rows.filter(r => successIds.has(r.outcomeStatusId)).length;
  assert.equal(stats.successes, successes);
  assert.ok(Math.abs(stats.successRate - 100 * successes / rows.length) <= 0.01);
});

test('168 one manual outcome change emits exactly one recipient.outcome_changed event with previous and new status', { todo: pending }, async () => {
  const h = await integration();
  const statuses = await h.statuses();
  assert.ok(statuses.length >= 2);
  await h.mark(first, statuses[0].id, 'initial', 'synthetic-actor');
  const before = await h.events();
  const mark = await h.mark(first, statuses[1].id, 'changed', 'synthetic-actor-2');
  const seen = new Set(before.map(e => e.eventId));
  const events = (await h.events()).filter(e => !seen.has(e.eventId) && e.phone === first);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'recipient.outcome_changed');
  assert.ok(events[0].eventId);
  assert.equal(events[0].previousStatusId, statuses[0].id);
  assert.equal(events[0].newStatusId, statuses[1].id);
  assert.equal(events[0].note, mark.note);
  assert.equal(events[0].markedBy, mark.markedBy);
  assert.equal(events[0].markedAt, mark.markedAt);
});

test.todo('168 manual outcome picker in unified reply board: pending configuration/marking API and browser integration; no board interaction verified');
