import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

// #168 resolves recipient language before rendering and sending. This checks
// direct synthetic dispatch; automatic start-to-worker wiring remains pending.
test('168 dispatch renders the first available explicit, previous, country or fallback language', async () => {
  const campaign = { id: 'dispatch-language-fallback', name: 'Synthetic',
    audience: { sources: ['imported'] as const, combine: 'OR' as const },
    templates: { en: { text: 'EN {{name}}' }, el: { text: 'EL {{name}}' }, fr: { text: 'FR {{name}}' } },
    variableDefaults: { name: 'Friend' }, fallbackLanguage: 'en', participatingInstances: 'all' as const,
    defaultDailyCap: 20, routingRules: [], cooldownDays: 14, optOutKeywords: {} };
  const examples = [
    { explicitLanguage: 'fr', previousLanguage: 'el', countryLanguage: 'en', language: 'fr', text: 'FR Ada' },
    { explicitLanguage: 'missing', previousLanguage: 'el', countryLanguage: 'fr', language: 'el', text: 'EL Friend' },
    { explicitLanguage: 'missing', previousLanguage: 'missing', countryLanguage: 'fr', language: 'fr', text: 'FR Friend' },
    { explicitLanguage: 'missing', previousLanguage: 'missing', countryLanguage: 'missing', language: 'en', text: 'EN Friend' },
  ];
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  const rows = examples.map((example, index) => ({ campaignId: campaign.id, phone: '+1202555012' + (index + 3),
    sources: ['imported'] as const, variables: { name: index === 0 ? 'Ada' : ' ' },
    explicitLanguage: example.explicitLanguage, timezone: 'UTC' }));
  for (const row of rows) await store.upsertRecipient(row);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const calls: { sender: string; phone: string; text: string }[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (sender, phone, template) => {
    calls.push({ sender, phone, text: template.text });
    return { messageId: 'synthetic-' + calls.length };
  } }, { startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false },
  () => new Date('2026-01-05T12:00:00Z'), () => 0);
  const sender = { id: 'A', connected: true, campaignsAllowed: true, region: '+1',
    languages: ['en', 'el', 'fr'], usedToday: 0 };
  for (const [index, row] of rows.entries()) {
    const example = examples[index];
    assert.equal(await dispatcher.dispatch(campaign, row, { region: '+1', previousLanguage: example.previousLanguage,
      countryLanguage: example.countryLanguage }, [sender]), 'sent');
  }
  assert.deepEqual(calls, rows.map((row, index) => ({ sender: 'A', phone: row.phone, text: examples[index].text })));
  const sends = await store.listSends(campaign.id);
  assert.equal(sends.length, rows.length);
  for (const [index, row] of rows.entries()) {
    const matching = sends.filter(send => send.phone === row.phone);
    assert.equal(matching.length, 1);
    assert.equal(matching[0].language, examples[index].language);
    assert.equal(matching[0].state, 'sent');
  }
});
