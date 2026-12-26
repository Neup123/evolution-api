import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { planCampaign } from '../src/campaigns/distribution';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 language routing: preferred rules may fall back when the matching
// sender is unavailable; mandatory rules must exclude instead. Synthetic
// transport exercises direct dispatch, not automatic worker scheduling.
test('168 preferred and mandatory language rules select a match and differ when it disconnects', async () => {
  for (const enforcement of ['prefer', 'mandatory'] as const) {
    const campaign = { id: 'language-routing-' + enforcement, name: 'Synthetic',
      audience: { sources: ['imported'] as const, combine: 'OR' as const },
      templates: { en: { text: 'English' }, el: { text: 'Greek' } }, variableDefaults: {}, fallbackLanguage: 'en',
      participatingInstances: 'all' as const, defaultDailyCap: 10,
      routingRules: [{ dimension: 'language' as const, recipientValue: 'el', senderValue: 'el', enforcement }],
      cooldownDays: 14, optOutKeywords: {} };
    const rows = ['23', '24'].map(suffix => ({ campaignId: campaign.id, phone: '+120255501' + suffix,
      sources: ['imported'] as const, variables: {}, explicitLanguage: 'el', timezone: 'UTC' }));
    const a = { id: 'A', connected: true, campaignsAllowed: true, region: '+30', languages: ['el'], usedToday: 0 };
    const b = { id: 'B', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
    const context = { region: '+1' }, now = new Date('2026-01-05T12:00:00Z');
    const store = new MemoryCampaignStorage(); await store.saveCampaign(campaign);
    for (const row of rows) await store.upsertRecipient(row);
    assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
    const calls: { sender: string; phone: string; text: string }[] = [];
    const dispatcher = new CampaignDispatcher(store, { send: async (sender, phone, template) => {
      calls.push({ sender, phone, text: template.text }); return { messageId: 'synthetic-' + calls.length };
    } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
      failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false }, () => now, () => 0);
    const plan = (index: number, senders: typeof a[]) => planCampaign(campaign, [rows[index]],
      new Map([[rows[index].phone, context]]), senders, now)[0];
    const matched = plan(0, [a, b]);
    assert.equal(matched.instanceId, 'A'); assert.equal(matched.language, 'el');
    assert.equal(await dispatcher.dispatch(campaign, rows[0], context, [a, b]), 'sent');
    const available = [{ ...a, connected: false }, b];
    const fallback = plan(1, available);
    if (enforcement === 'prefer') {
      assert.equal(fallback.instanceId, 'B'); assert.equal(fallback.language, 'el');
      assert.equal(await dispatcher.dispatch(campaign, rows[1], context, available), 'sent');
      assert.deepEqual(calls, [{ sender: 'A', phone: rows[0].phone, text: 'Greek' },
        { sender: 'B', phone: rows[1].phone, text: 'Greek' }]);
    } else {
      assert.equal(fallback.excluded, 'no_eligible_sender');
      assert.equal(await dispatcher.dispatch(campaign, rows[1], context, available), 'no_eligible_sender');
      assert.deepEqual(calls, [{ sender: 'A', phone: rows[0].phone, text: 'Greek' }]);
    }
    const sends = await store.listSends(campaign.id);
    assert.equal(sends.length, enforcement === 'prefer' ? 2 : 1);
    assert.equal(sends.some(row => row.phone === rows[1].phone), enforcement === 'prefer');
  }
});
