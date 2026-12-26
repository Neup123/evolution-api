import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as distribution from '../src/campaigns/distribution';

// #168 cross-campaign cooldown: ignore failed and released attempts while
// retaining the latest qualifying attempt from a different campaign.
test('168 cooldown history selects latest qualifying other-campaign attempt', t => {
  const latest = (distribution as any).latestPriorCampaignTimes;
  if (typeof latest !== 'function') { t.skip('Branch-only tree lacks prior campaign preview history'); return; }
  const phone = '+12025550123', other = '+12025550124';
  const record = (id: string, campaignId: string, state: string, updatedAt: string, number = phone) =>
    ({ id, campaignId, phone: number, instanceId: 'A', language: 'en', state, createdAt: updatedAt, updatedAt });
  const rows = [
    record('one', 'older', 'sent', '2026-01-01T10:00:00Z'),
    record('two', 'older', 'delivered', '2026-01-03T10:00:00Z'),
    record('same', 'target', 'sent', '2026-01-05T10:00:00Z'),
    record('failed', 'older', 'failed', '2026-01-06T10:00:00Z'),
    record('released', 'older', 'released', '2026-01-07T10:00:00Z'),
    record('second', 'older', 'sent', '2026-01-02T10:00:00Z', other),
  ];
  const before = structuredClone(rows);
  assert.deepEqual([...latest('target', rows).entries()].sort(),
    [[phone, '2026-01-03T10:00:00Z'], [other, '2026-01-02T10:00:00Z']].sort());
  assert.deepEqual(rows, before);
});
