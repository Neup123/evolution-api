import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';

import { CampaignDispatcher } from '../src/campaigns/dispatch';
import { assignRecipient, RecipientContext, SenderSnapshot } from '../src/campaigns/distribution';
import { CampaignDefinition, CampaignRecipient } from '../src/campaigns/model';
import { createCampaignRouter } from '../src/campaigns/router';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

const campaign: CampaignDefinition = {
  id: 'acceptance-2', name: 'Synthetic acceptance',
  audience: { sources: ['imported', 'contacts'], combine: 'OR' },
  templates: { en: { text: 'Hello {{name}}' }, el: { text: 'EL {{name}}' }, fr: { text: 'FR {{name}}' } },
  variableDefaults: { name: 'friend' }, fallbackLanguage: 'en', participatingInstances: 'all',
  defaultDailyCap: 2, routingRules: [], cooldownDays: 2, optOutKeywords: { en: ['STOP'] },
};
const a: SenderSnapshot = {
  id: 'A', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0,
};
const b: SenderSnapshot = { ...a, id: 'B' };
const now = new Date('2026-01-05T12:00:00Z');
const person = (suffix: string): CampaignRecipient => ({
  campaignId: campaign.id, phone: '+120255501' + suffix, sources: ['imported'], variables: {}, timezone: 'UTC',
});
const context: RecipientContext = { region: '+1' };

async function harness() {
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  // The stacked base introduced lifecycle storage after this branch was cut.
  // Start through the real storage transition when available.
  const lifecycle = store as MemoryCampaignStorage & {
    transitionLifecycle?: (id: string, expected: 'draft', command: 'start') => Promise<boolean>;
  };
  if (lifecycle.transitionLifecycle) {
    assert.equal(await lifecycle.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  }
  const calls: string[] = [];
  const dispatcher = new CampaignDispatcher(store, {
    send: async (sender, phone) => {
      calls.push(sender + ':' + phone);
      return { messageId: 'synthetic-' + calls.length };
    },
  }, {
    startHour: 9, endHour: 17, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false,
  }, () => now, () => 0);
  return { store, calls, dispatcher };
}

test('168.5 campaign may tighten but cannot exceed private cap at exact boundary', async () => {
  const { dispatcher, calls } = await harness();
  assert.equal(await dispatcher.dispatch(campaign, person('23'), context,
    [{ ...a, privateDailyCap: 1, usedToday: 1 }]), 'no_eligible_sender');
  assert.equal(await dispatcher.dispatch(campaign, person('24'), context,
    [{ ...a, privateDailyCap: 3, usedToday: 1 }]), 'sent');
  assert.equal(await dispatcher.dispatch(campaign, person('27'), context,
    [{ ...a, privateDailyCap: 3, usedToday: 2 }]), 'no_eligible_sender');
  assert.equal(await dispatcher.dispatch(campaign, person('25'), context,
    [{ ...a, privateDailyCap: 3, usedToday: 3 }]), 'no_eligible_sender');
  assert.equal(await dispatcher.dispatch(campaign, person('26'), context,
    [{ ...a, privateDailyCap: 0 }]), 'no_eligible_sender');
  assert.deepEqual(calls, ['A:' + person('24').phone]);
});

test('168.6 forbidden sender excluded even when all or explicitly participating', async () => {
  const { dispatcher, calls } = await harness();
  const forbidden = { ...a, campaignsAllowed: false };
  assert.equal(await dispatcher.dispatch(campaign, person('23'), context, [forbidden]), 'no_eligible_sender');
  assert.equal(await dispatcher.dispatch(campaign, person('24'), context, [forbidden, b]), 'sent');
  assert.equal(await dispatcher.dispatch({ ...campaign, participatingInstances: ['A'] },
    person('25'), context, [forbidden, b]), 'no_eligible_sender');
  assert.deepEqual(calls, ['B:' + person('24').phone]);
});

test('168.7 variable defaults and language resolution follow explicit, previous, country, fallback', () => {
  const row = person('23');
  const hints = { ...context, previousLanguage: 'el', countryLanguage: 'fr' };
  const cases: [CampaignRecipient, RecipientContext, string, string][] = [
    [{ ...row, explicitLanguage: 'fr', variables: { name: 'Ada' } }, hints, 'fr', 'FR Ada'],
    [{ ...row, explicitLanguage: 'unsupported', variables: { name: '' } }, hints, 'el', 'EL friend'],
    [{ ...row, variables: { name: '   ' } }, { ...hints, previousLanguage: 'unsupported' }, 'fr', 'FR friend'],
    [row, { ...context, countryLanguage: 'unsupported' }, 'en', 'Hello friend'],
  ];
  for (const [recipient, ctx, language, text] of cases) {
    assert.deepEqual(assignRecipient(campaign, recipient, ctx, [a], now),
      { instanceId: 'A', language, template: { text } });
  }
});

test('168.8 HTTP preview leaves no reservations and recomputes after new sender and recipients', async () => {
  const { store, dispatcher, calls } = await harness();
  const definition = { ...campaign, defaultDailyCap: 2 };
  await store.saveCampaign(definition);
  await store.upsertRecipient(person('23'));
  await store.upsertRecipient(person('24'));
  const senders = [{ ...a, privateDailyCap: 1 }];
  const app = express();
  app.use('/campaigns', createCampaignRouter(store, {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders }),
  }, (_req, _res, next) => next()));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const preview = async () => {
      const response = await fetch('http://127.0.0.1:' + address.port + '/campaigns/' + definition.id + '/preview');
      assert.equal(response.status, 200);
      return (await response.json()).assignments as { phone: string; instanceId?: string; excluded?: string }[];
    };
    const first = await preview();
    assert.equal(first.length, 2);
    assert.equal(first.filter(row => row.instanceId).length, 1);
    assert.deepEqual(await store.listSends(definition.id), []);
    senders.push({ ...b, privateDailyCap: 2 });
    await store.upsertRecipient(person('25'));
    const second = await preview();
    assert.deepEqual(second.map(row => row.phone).sort(), ['23', '24', '25'].map(n => person(n).phone).sort());
    assert.equal(second.filter(row => row.instanceId === 'A').length, 1);
    assert.equal(second.filter(row => row.instanceId === 'B').length, 2);
    assert.deepEqual(await store.listSends(definition.id), []);
    assert.deepEqual(senders.map(sender => sender.usedToday), [0, 0]);
    // Recompute dispatch from current state, not the earlier preview.
    const current = senders.map(sender => ({ ...sender }));
    for (const row of await store.listRecipients(definition.id)) {
      const assignment = assignRecipient(definition, row, context, current, now);
      assert.ok('instanceId' in assignment);
      assert.equal(await dispatcher.dispatch(definition, row, context, current), 'sent');
      current.find(sender => sender.id === assignment.instanceId)!.usedToday++;
    }
    assert.equal(calls.length, 3);
    assert.equal(calls.filter(call => call.startsWith('B:')).length, 2);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test.todo('168.8 full HTTP preview then API import then start: pending recipient import endpoint POST /campaigns/:id/recipients/import (proposed URL) and start-to-dispatch worker wiring; storage seeding above is not API import');
