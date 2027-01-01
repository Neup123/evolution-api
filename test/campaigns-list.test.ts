import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { applyCumulativeMistakes } from '../src/api/services/mistakes-generator.service';
import { assignRecipient } from '../src/campaigns/distribution';
import { validCampaignQuickReplies } from '../src/campaigns/interactive-template';
import type { CampaignDefinition } from '../src/campaigns/model';
import { fixtureClass } from './helpers/production-method-fixture';

const list = { title: 'Choose {{name}}', buttonText: 'Open', sections: [{ title: 'Options', rows: [{ id: 'one', title: 'Hello {{name}}' }] }] };
const campaign: CampaignDefinition = {
  id: 'list', name: 'Synthetic list', audience: { sources: ['imported'], combine: 'OR' },
  templates: { en: { text: 'Message for {{name}}', list } }, variableDefaults: {}, fallbackLanguage: 'en',
  participatingInstances: 'all', defaultDailyCap: 5, routingRules: [], cooldownDays: 0, optOutKeywords: { en: ['STOP'] },
};
const sender = { id: 'sender', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0 };
const recipient = { campaignId: 'list', phone: '+12025550123', sources: ['imported'], variables: { name: 'Maya' } } as const;

test('campaign list renders per recipient and validates native choices before admission', () => {
  assert.equal(validCampaignQuickReplies({ text: 'Test', list }), true);
  assert.equal(validCampaignQuickReplies({ text: 'Test', list, buttons: [{ id: 'x', label: 'X' }] }), false);
  assert.equal(validCampaignQuickReplies({ text: 'Test', list: { ...list, sections: [{ title: 'A', rows: [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }] }] } }), false);
  const assignment = assignRecipient(campaign, recipient as any, { region: '+1' }, [sender], new Date('2027-01-01T10:00:00Z'));
  assert.ok('template' in assignment);
  if (!('template' in assignment)) return;
  assert.equal(assignment.template.list?.title, 'Choose Maya');
  assert.equal(assignment.template.list?.sections[0].rows[0].title, 'Hello Maya');
  assert.ok(assignment.template.text.endsWith(assignment.template.optOutLine!));
  assert.equal(assignment.template.text.split(assignment.template.optOutLine!).length, 2);
  const noName = assignRecipient(campaign, { ...recipient, variables: { name: '' } } as any, { region: '+1' }, [sender], new Date('2027-01-01T10:00:00Z'));
  assert.ok('template' in noName); // Partial interpolation remains valid when the resulting text is nonempty.
});

test('campaign list reuses individual list transport with caps and protected footer', async () => {
  const Sender = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts', 'BaileysStartupService', ['sendCampaignMessage'], { CampaignQueueWindowError: Error, validCampaignQuickReplies });
  const service = new Sender();
  const calls: any[] = [];
  service.listMessage = async (...args: any[]) => { calls.push(args); return { key: { id: 'provider-list-id' } }; };
  const template = { text: 'Body\nSTOP', optOutLine: 'STOP', list: { title: 'Choose', buttonText: 'Open', sections: [{ title: 'Options', rows: [{ id: 'one', title: 'One' }] }] } };
  assert.deepEqual(await service.sendCampaignMessage('+12025550123', template, 'send-id', 7, 2), { messageId: 'provider-list-id' });
  assert.equal(calls[0][0].description, 'Body\nSTOP');
  assert.equal(calls[0][0].sections[0].rows[0].rowId, 'one');
  assert.equal(calls[0][1], 7);
  assert.equal(typeof calls[0][2], 'function');
  assert.equal(calls[0][3], 'STOP');
  assert.equal(calls[0][4], 2);
  const result = applyCumulativeMistakes({ list: { body: 'hello world\nSTOP', sections: [{ rows: [{ id: 'one', title: 'One' }] }] } }, 1, { characters: 0, deferred: 0 }, () => 0, 'STOP');
  assert.ok(result.message.list.body.endsWith('STOP'));
  assert.equal(result.message.list.sections[0].rows[0].id, 'one');
  assert.equal(result.message.list.sections[0].rows[0].title, 'One');
});
