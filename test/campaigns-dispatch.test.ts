import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CampaignDispatcher, DispatchPolicy, withinSendingWindow } from '../src/campaigns/dispatch';
import { SenderSnapshot } from '../src/campaigns/distribution';
import { calculateTypingDelay, normalizeAutomationSafety } from '../src/api/services/outbound-safety.service';
import { productionCampaignPolicy, createCoreCampaignTransport } from '../src/campaigns/production-dispatch';
import { CampaignCommand, CampaignState, nextCampaignState } from '../src/campaigns/lifecycle';
import { CampaignDefinition, CampaignRecipient } from '../src/campaigns/model';
import { queuedCampaignOptOut, suppressInboundOptOut } from '../src/campaigns/opt-out';
import { reconcileCampaignQueue } from '../src/campaigns/queue-reconciliation';
import { queuedCampaignWindowBlocked, queuedCampaignWindowDecision, queuedCampaignLimit } from '../src/campaigns/queue-window';
import { MemoryCampaignStorage } from '../src/campaigns/storage';

const policy: DispatchPolicy = {
  startHour: 9, endHour: 17, minimumIntervalMs: 1000, jitterMs: 1000,
  failureThreshold: 2, breakerPauseMs: 60000, isShabbat: () => false,
};
const campaign: CampaignDefinition = {
  id: 'c', name: 'Synthetic', audience: { sources: ['imported'], combine: 'OR' },
  templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en',
  participatingInstances: 'all', defaultDailyCap: 10, routingRules: [],
  cooldownDays: 2, optOutKeywords: { en: ['STOP'] },
};
const a: SenderSnapshot = {
  id: 'a', connected: true, campaignsAllowed: true, region: '+1', languages: ['en'], usedToday: 0,
};
const b: SenderSnapshot = { ...a, id: 'b' };
const recipient = (n: number): CampaignRecipient => ({
  campaignId: 'c', phone: '+120255501' + String(n).padStart(2, '0'),
  sources: ['imported'], variables: {}, timezone: 'UTC',
});
const noon = Date.parse('2026-01-05T12:00:00Z');

test('sender protection holds admission and a later guard releases the reservation before transport', async () => {
  const { CampaignQueueWindowError } = await import('../src/campaigns/pre-transport-error');
  const store = new MemoryCampaignStorage() as MemoryCampaignStorage & { senderProtection: () => Promise<'allowed'|'paused'> };
  await store.saveCampaign(campaign);
  await store.upsertRecipient(recipient(1));
  await store.transitionLifecycle(campaign.id, 'draft', 'start');
  let blocked = true;
  store.senderProtection = async () => blocked ? 'paused' : 'allowed';
  let calls = 0;
  const dispatcher = new CampaignDispatcher(store, { send: async () => { calls++; throw new CampaignQueueWindowError({ kind: 'hold' }); } },
    policy, () => new Date(noon));
  assert.equal(await dispatcher.dispatch(campaign, recipient(1), { region: '+1' }, [a]), 'no_eligible_sender');
  assert.equal(calls, 0);
  blocked = false;
  assert.equal(await dispatcher.dispatch(campaign, recipient(1), { region: '+1' }, [a]), 'sender_protection_hold');
  assert.equal(calls, 1);
  assert.equal((await store.listSends(campaign.id))[0].state, 'released');
});

test('a paused sender does not stop a different eligible sender', async () => {
  const store = new MemoryCampaignStorage() as MemoryCampaignStorage & { senderProtection: (id: string) => Promise<'allowed'|'paused'> };
  await store.saveCampaign(campaign);
  await store.upsertRecipient(recipient(1));
  await store.transitionLifecycle(campaign.id, 'draft', 'start');
  store.senderProtection = async id => id === 'a' ? 'paused' : 'allowed';
  const dispatcher = new CampaignDispatcher(store, { send: async id => {
    assert.equal(id, 'b'); return { messageId: 'message' };
  } }, policy, () => new Date(noon));
  assert.equal(await dispatcher.dispatch(campaign, recipient(1), { region: '+1' }, [a, b]), 'sent');
});

test('local sending windows, midnight crossing and fail-closed calendar', () => {
  const now = new Date(noon);
  assert.equal(withinSendingWindow(now, 'UTC', policy), true);
  assert.equal(withinSendingWindow(now, 'America/Los_Angeles', policy), false);
  assert.equal(withinSendingWindow(now, undefined, policy), false);
  assert.equal(withinSendingWindow(now, 'invalid', policy), false);
  assert.equal(withinSendingWindow(now, 'UTC', { ...policy, isShabbat: () => true }), false);
  assert.equal(withinSendingWindow(now, 'UTC', { ...policy, isShabbat: () => { throw Error('calendar'); } }), false);
  assert.equal(withinSendingWindow(new Date('2026-01-05T23:00:00Z'), 'UTC', { ...policy, startHour: 22, endHour: 5 }), true);
  assert.equal(withinSendingWindow(new Date('2026-01-05T17:00:00Z'), 'UTC', policy), false);
});

test('campaign dates and hours use recipient local time and retain Shabbat blocking', async () => {
  const store = new MemoryCampaignStorage();
  const scheduled = { ...campaign, startDate: '2026-01-05', endDate: '2026-01-06', sendingWindow: { startHour: 9, endHour: 22 } };
  await store.saveCampaign(scheduled); await store.upsertRecipient(recipient(1));
  await store.transitionLifecycle(scheduled.id, 'draft', 'start');
  let time = Date.parse('2026-01-05T06:00:00Z'); let calls = 0;
  const transport = { send: async () => { calls++; return { messageId: 'synthetic' }; } };
  const run = (isShabbat = false) => new CampaignDispatcher(store, transport, { ...policy, isShabbat: () => isShabbat }, () => new Date(time)).dispatch(scheduled, { ...recipient(1), timezone: 'Europe/Athens' }, { region: '+1' }, [a]);
  assert.equal(await run(), 'outside_window');
  time = Date.parse('2026-01-05T08:00:00Z');
  assert.equal(await run(true), 'outside_window');
  time = Date.parse('2026-01-06T22:30:00Z');
  assert.equal(await run(), 'outside_window');
  const queuedStore = { findQueuedSend: async () => ({ campaignId: scheduled.id, phone: recipient(1).phone }), getLifecycle: async () => 'running', listRecipients: async () => [{ ...recipient(1), timezone: 'Europe/Athens' }], getCampaign: async () => scheduled };
  assert.equal(await queuedCampaignWindowBlocked(queuedStore as any, 'a', 'synthetic-queue', new Date(time), true), true);
  time = Date.parse('2026-01-06T19:00:00Z');
  assert.equal(await run(), 'sent'); assert.equal(calls, 1);
});

test('pacing includes deterministic jitter and successful send is not repeated', async () => {
  let time = noon;
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  for (const n of [1, 2, 3]) await store.upsertRecipient(recipient(n));
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const calls: string[] = [];
  const dispatcher = new CampaignDispatcher(store, {
    send: async (_, phone) => { calls.push(phone); return { messageId: phone }; },
  }, policy, () => new Date(time), () => 0.5);
  const run = (n: number) => dispatcher.dispatch(campaign, recipient(n), { region: '+1' }, [a]);
  assert.equal(await run(1), 'sent');
  time += 1499;
  assert.equal(await run(2), 'paced');
  time++;
  assert.equal(await run(2), 'sent');
  time += 1500;
  assert.equal(await run(1), 'not_reserved');
  assert.deepEqual(calls, [recipient(1).phone, recipient(2).phone]);
});

test('breaker redistributes pending work but never retries uncertain delivery', async () => {
  let time = noon;
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const calls: string[] = [];
  const dispatcher = new CampaignDispatcher(store, {
    send: async (id, phone) => {
      calls.push(id + ':' + phone);
      if (id === 'a') throw Error('unknown outcome');
      return { messageId: phone };
    },
  }, policy, () => new Date(time), () => 0);
  const run = (n: number, previousInstanceId?: string) =>
    dispatcher.dispatch(campaign, recipient(n), { region: '+1', previousInstanceId }, [a, b]);
  assert.equal(await run(1), 'uncertain');
  time += 1000;
  assert.equal(await run(2), 'uncertain');
  time += 1000;
  assert.equal(await run(3), 'sent');
  time += 1000;
  assert.equal(await run(1), 'not_reserved');
  assert.equal(await run(4, 'a'), 'sticky_sender_unavailable');
  assert.deepEqual(calls, ['a:' + recipient(1).phone, 'a:' + recipient(2).phone, 'b:' + recipient(3).phone]);
  assert.equal((await store.listSends('c')).filter((row) => row.state === 'uncertain').length, 2);
});

test('opt-out and outside-window checks prevent transport calls', async () => {
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  await store.optOut({ phone: recipient(1).phone, sourceCampaignId: 'other', optedOutAt: new Date(noon).toISOString() });
  const dispatcher = new CampaignDispatcher(store, {
    send: async () => { assert.fail('transport must not run'); },
  }, policy, () => new Date(noon));
  assert.equal(await dispatcher.dispatch(campaign, recipient(1), { region: '+1' }, [a]), 'opted_out');
  assert.equal(await dispatcher.dispatch(campaign, { ...recipient(2), timezone: undefined }, { region: '+1' }, [a]), 'outside_window');
});

test('paused and cancelled campaigns never reach transport, including pause during reservation', async () => {
  let state: 'running' | 'paused' | 'cancelled' = 'paused';
  const store = Object.assign(new MemoryCampaignStorage(), {
    getLifecycle: async () => state,
  });
  const dispatcher = new CampaignDispatcher(store, {
    send: async () => { assert.fail('inactive campaign must not send'); },
  }, policy, () => new Date(noon));
  const run = () => dispatcher.dispatch(campaign, recipient(1), { region: '+1' }, [a]);
  assert.equal(await run(), 'campaign_inactive');
  state = 'cancelled';
  assert.equal(await run(), 'campaign_inactive');
  assert.deepEqual(await store.listSends(campaign.id), []);
  state = 'running';
  const reserve = store.reserve.bind(store);
  store.reserve = async (value) => {
    const result = await reserve(value);
    state = 'paused';
    return result;
  };
  assert.equal(await run(), 'campaign_inactive');
  assert.equal((await store.listSends(campaign.id))[0].state, 'released');
});

test('pause after entering dispatching releases an unsent recipient for resumption', async () => {
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const transition = store.transition.bind(store);
  let pauseOnce = true;
  store.transition = async (id, expected, next, at, messageId) => {
    const changed = await transition(id, expected, next, at, messageId);
    if (changed && next === 'dispatching' && pauseOnce) {
      pauseOnce = false;
      assert.equal(await store.transitionLifecycle(campaign.id, 'running', 'pause'), true);
    }
    return changed;
  };
  const calls: string[] = [];
  const dispatcher = new CampaignDispatcher(store, {
    send: async (_, phone) => {
      calls.push(phone);
      return { messageId: phone };
    },
  }, policy, () => new Date(noon), () => 0);
  const run = () => dispatcher.dispatch(campaign, recipient(1), { region: '+1' }, [a]);
  assert.equal(await run(), 'campaign_inactive');
  assert.deepEqual(calls, []);
  assert.deepEqual((await store.listSends(campaign.id)).map((row) => row.state), ['released']);
  assert.equal(await store.transitionLifecycle(campaign.id, 'paused', 'resume'), true);
  assert.equal(await run(), 'sent');
  assert.deepEqual(calls, [recipient(1).phone]);
  assert.deepEqual((await store.listSends(campaign.id)).map((row) => row.state), ['released', 'sent']);
});

test('terminal campaign states and invalid lifecycle transitions fail closed', async () => {
  for (const state of ['cancelled', 'completed'] as const) {
    const store = Object.assign(new MemoryCampaignStorage(), {
      getLifecycle: async (): Promise<CampaignState> => state,
    });
    const dispatcher = new CampaignDispatcher(store, {
      send: async () => { assert.fail('terminal campaign must not invoke transport'); },
    }, policy, () => new Date(noon));
    for (const command of ['start', 'pause', 'resume', 'cancel'] as const) {
      assert.equal(nextCampaignState(state, command), undefined);
    }
    assert.equal(await dispatcher.dispatch(campaign, recipient(1), { region: '+1' }, [a]), 'campaign_inactive');
    assert.deepEqual(await store.listSends(campaign.id), []);
  }
  assert.equal(nextCampaignState('draft', 'pause'), undefined);
  assert.equal(nextCampaignState('draft', 'resume'), undefined);
  assert.equal(nextCampaignState('running', 'start'), undefined);
  assert.equal(nextCampaignState('running', 'resume'), undefined);
  assert.equal(nextCampaignState('paused', 'start'), undefined);
  assert.equal(nextCampaignState('paused', 'pause'), undefined);
  assert.equal(nextCampaignState('unknown' as CampaignState, 'start'), undefined);
  assert.equal(nextCampaignState('running', 'toString' as CampaignCommand), undefined);
  assert.equal(nextCampaignState('constructor' as CampaignState, 'start'), undefined);
});

test('pause preserves recorded recipient progress and resume sends only pending recipients', async () => {
  let time = noon;
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  for (const n of [1, 2, 3]) await store.upsertRecipient(recipient(n));
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'pause'), false);
  assert.equal(await store.transitionLifecycle(campaign.id, 'draft', 'start'), true);
  const calls: string[] = [];
  const dispatcher = new CampaignDispatcher(store, {
    send: async (_, phone) => {
      calls.push(phone);
      return { messageId: phone };
    },
  }, policy, () => new Date(time), () => 0);
  const run = (n: number) => dispatcher.dispatch(campaign, recipient(n), { region: '+1' }, [a]);
  assert.equal(await run(1), 'sent');
  const progress = await store.listSends(campaign.id);
  assert.equal(await store.transitionLifecycle(campaign.id, 'running', 'pause'), true);
  assert.equal(await store.transitionLifecycle(campaign.id, 'paused', 'start'), false);
  time += 1000;
  assert.equal(await run(2), 'campaign_inactive');
  assert.deepEqual(await store.listSends(campaign.id), progress);
  assert.equal(await store.transitionLifecycle(campaign.id, 'paused', 'resume'), true);
  assert.equal(await run(1), 'not_reserved');
  assert.equal(await run(2), 'sent');
  assert.deepEqual(calls, [recipient(1).phone, recipient(2).phone]);
  assert.equal(await store.transitionLifecycle(campaign.id, 'running', 'cancel'), true);
  for (const command of ['start', 'pause', 'resume', 'cancel'] as const) {
    assert.equal(await store.transitionLifecycle(campaign.id, 'cancelled', command), false);
  }
  assert.equal(await run(3), 'campaign_inactive');
  const final = await store.listSends(campaign.id);
  assert.equal(final.length, 2);
  assert.deepEqual(final[0], progress[0]);
  assert.deepEqual(final.map((row) => row.state), ['sent', 'sent']);
});

test('editable multilingual opt-out phrases suppress future sends across campaigns without changing caps', async () => {
  const store = new MemoryCampaignStorage();
  await store.saveOptOutSentences({ en: ['stop'], el: ['μην στέλνετε'] });
  const person = recipient(1);
  const event = (text: string, fromMe = false) => ({
    key: { remoteJid: person.phone.slice(1) + '@s.whatsapp.net', fromMe },
    message: { conversation: text },
  });
  const at = new Date(noon).toISOString();
  await suppressInboundOptOut(store, 'messages.upsert', event('unstoppable'), at);
  await suppressInboundOptOut(store, 'messages.upsert', event('stop', true), at);
  assert.equal(await store.getOptOut(person.phone), undefined);
  await suppressInboundOptOut(store, 'messages.upsert', event('Παρακαλώ, ΜΗΝ ΣΤΈΛΝΕΤΕ άλλο!'), at);
  assert.equal((await store.getOptOut(person.phone))?.optedOutAt, at);
  await store.saveOptOutSentences({ en: ['unsubscribe me'] });
  assert.equal((await store.getOptOut(person.phone))?.optedOutAt, at);
  const other = { ...campaign, id: 'other' };
  await store.saveCampaign(other);
  await store.transitionLifecycle(other.id, 'draft', 'start');
  const dispatcher = new CampaignDispatcher(store, {
    send: async () => { throw Error('unexpected send'); },
  }, policy, () => new Date(noon));
  assert.equal(await dispatcher.dispatch(other, { ...person, campaignId: other.id }, { region: '+1' }, [a]), 'opted_out');
  assert.equal(await dispatcher.dispatch(other, { ...recipient(2), campaignId: other.id }, { region: '+1' },
    [{ ...a, privateDailyCap: 1, usedToday: 1 }]), 'no_eligible_sender');
  assert.equal((await store.listSends(other.id)).length, 0);
});

test('default opt-out phrases work across languages and saved edits replace defaults', async () => {
  const store = new MemoryCampaignStorage();
  const defaults = await store.getOptOutSentences();
  assert.deepEqual(defaults, { en: ['STOP'], he: ['הסר'], el: ['παύση'] });
  defaults.en.push('MUTATED');
  assert.deepEqual((await store.getOptOutSentences()).en, ['STOP']);
  const at = new Date(noon).toISOString();
  const inbound = (phone: string, text: string, fromMe = false) => ({
    key: { remoteJid: phone.slice(1) + '@s.whatsapp.net', fromMe }, message: { conversation: text },
  });
  const phones = ['+12025550131', '+12025550132', '+12025550133', '+12025550134'];
  for (const [index, text] of ['Please stop now', 'בבקשה הסר אותי', 'Παρακαλώ ΠΑΎΣΗ τώρα'].entries()) {
    await suppressInboundOptOut(store, 'messages.upsert', inbound(phones[index], text), at);
    assert.equal((await store.getOptOut(phones[index]))?.optedOutAt, at);
  }
  await suppressInboundOptOut(store, 'messages.upsert', inbound(phones[3], 'unstoppable'), at);
  await suppressInboundOptOut(store, 'messages.upsert', inbound(phones[3], 'STOP', true), at);
  assert.equal(await store.getOptOut(phones[3]), undefined);
  await store.saveOptOutSentences({ en: ['unsubscribe'] });
  await suppressInboundOptOut(store, 'messages.upsert', inbound(phones[3], 'STOP'), at);
  assert.equal(await store.getOptOut(phones[3]), undefined);
  await suppressInboundOptOut(store, 'messages.upsert', inbound(phones[3], 'please unsubscribe'), at);
  assert.equal((await store.getOptOut(phones[3]))?.optedOutAt, at);
  await store.saveOptOutSentences({});
  assert.deepEqual(await store.getOptOutSentences(), {});
});

test('dispatch persists configured variable defaults before transport and preserves explicit values', async () => {
  const store = new MemoryCampaignStorage();
  const definition = { ...campaign, templates: { en: { text: '{{name}} {{custom}}' } },
    variableDefaults: { name: 'Default', custom: 'Fallback' } };
  await store.saveCampaign(definition);
  await store.startIdempotent(definition.id, 'start');
  const person = { ...recipient(1), variables: { name: ' ', custom: 'Explicit' } };
  await store.upsertRecipient(person);
  const calls: string[] = [];
  const dispatcher = new CampaignDispatcher(store, {
    send: async (_, __, template) => {
      assert.deepEqual((await store.listRecipients(definition.id))[0].variables, { name: 'Default', custom: 'Explicit' });
      calls.push(template.text);
      return { messageId: 'message' };
    },
  }, policy, () => new Date(noon));
  assert.equal(await dispatcher.dispatch(definition, person, { region: '+1' }, [a]), 'sent');
  assert.deepEqual(calls, ['Default Explicit\nTo opt out, reply STOP.']);
  const persisted = await store.resolveRecipientDefaults({ ...person, variables: { name: 'Changed', custom: 'Changed' } });
  assert.deepEqual(persisted.variables, { name: 'Default', custom: 'Explicit' });
});

test('persisting defaults does not complete an imported campaign while a stored recipient is pending', async () => {
  const store = new MemoryCampaignStorage();
  const definition = { ...campaign, templates: { en: { text: '{{name}}' } }, variableDefaults: { name: 'Default' } };
  await store.saveCampaign(definition);
  for (const n of [1, 2]) await store.upsertRecipient(recipient(n));
  await store.startIdempotent(definition.id, 'start');
  let time = noon;
  const calls: string[] = [];
  const dispatcher = new CampaignDispatcher(store, {
    send: async (_, phone, template) => {
      assert.equal(template.text, 'Default\nTo opt out, reply STOP.');
      calls.push(phone);
      return { messageId: phone };
    },
  }, policy, () => new Date(time), () => 0);
  assert.equal(await dispatcher.dispatch(definition, recipient(1), { region: '+1' }, [a]), 'sent');
  assert.equal(await store.getLifecycle(definition.id), 'running');
  assert.equal((await store.listRecipients(definition.id)).find(row => row.phone === recipient(2).phone)?.variables.name, undefined);
  time += 1000;
  assert.equal(await dispatcher.dispatch(definition, recipient(2), { region: '+1' }, [a]), 'sent');
  assert.equal(await store.getLifecycle(definition.id), 'completed');
  assert.deepEqual(calls, [recipient(1).phone, recipient(2).phone]);
});

test('existing outbound queue admission is not a campaign delivery acknowledgement', async () => {
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  await store.upsertRecipient(recipient(1));
  await store.startIdempotent(campaign.id, 'start');
  let calls = 0;
  let time = noon;
  const dispatcher = new CampaignDispatcher(store, {
    send: async (_instance, _phone, _template, id) => { calls++; assert.equal(await store.recordQueueAdmission(id, 'core-queue-id', new Date(time).toISOString()), true); return { queued: true, queueId: 'core-queue-id', correlated: true }; },
  }, policy, () => new Date(time), () => 0);
  assert.equal(await dispatcher.dispatch(campaign, recipient(1), { region: '+1' }, [a]), 'queued');
  assert.equal((await store.listSends(campaign.id))[0].state, 'uncertain');
  assert.equal((await store.listSends(campaign.id))[0].messageId, undefined);
  assert.equal((await store.listSends(campaign.id))[0].queueId, 'core-queue-id');
  assert.equal(await store.getLifecycle(campaign.id), 'running');
  time += 2000;
  assert.equal(await dispatcher.dispatch(campaign, recipient(1), { region: '+1' }, [a]), 'not_reserved');
  assert.equal(calls, 1);
});

test('queue delivery rechecks multilingual opt-out after campaign queue admission', async () => {
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  await store.upsertRecipient(recipient(1));
  await store.startIdempotent(campaign.id, 'start');
  const dispatcher = new CampaignDispatcher(store, {
    send: async (_instance, _phone, _template, id) => { assert.equal(await store.recordQueueAdmission(id, 'core-queue-id', new Date(noon).toISOString()), true); return { queued: true, queueId: 'core-queue-id', correlated: true }; },
  }, policy, () => new Date(noon));
  assert.equal(await dispatcher.dispatch(campaign, recipient(1), { region: '+1' }, [a]), 'queued');
  assert.equal(await queuedCampaignOptOut(store, a.id, 'core-queue-id'), false);
  await store.saveOptOutSentences({ el: ['μην στέλνετε'] });
  await suppressInboundOptOut(store, 'messages.upsert', {
    key: { id: 'opt-out-message', remoteJid: recipient(1).phone.slice(1) + '@s.whatsapp.net', fromMe: false },
    messageTimestamp: (noon + 1000) / 1000,
    message: { conversation: 'Παρακαλώ, μην στέλνετε άλλο!' },
  }, new Date(noon + 1000).toISOString(), a.id);
  assert.equal((await store.getOptOut(recipient(1).phone))?.instanceId, a.id);
  assert.equal((await store.getOptOut(recipient(1).phone))?.messageId, 'opt-out-message');
  const evidence = await store.listOptOutEvidence(a.id);
  assert.deepEqual(evidence.map(row => [row.instanceId, row.messageId, row.phone]), [[a.id, 'opt-out-message', recipient(1).phone]]);
  assert.deepEqual(await store.listOptOutEvidence(b.id), []);
  const otherEvent = { key: { id: 'other-message', remoteJid: recipient(1).phone.slice(1) + '@s.whatsapp.net', fromMe: false },
    messageTimestamp: (noon + 1000) / 1000, message: { conversation: 'Παρακαλώ, μην στέλνετε άλλο!' } };
  await suppressInboundOptOut(store, 'messages.upsert', otherEvent, new Date(noon + 1000).toISOString(), b.id);
  await suppressInboundOptOut(store, 'messages.upsert', otherEvent, new Date(noon + 1000).toISOString(), b.id);
  assert.equal((await store.listOptOutEvidence(b.id)).length, 1);
  assert.equal((await store.listOptOutEvidence(a.id)).length, 1);
  assert.equal(await queuedCampaignOptOut(store, a.id, 'core-queue-id'), true);
  assert.equal(await queuedCampaignOptOut(store, b.id, 'core-queue-id'), false);
  assert.equal(await queuedCampaignOptOut(store, a.id, 'unrelated-queue'), false);
});

test('queue reconciliation requires a confirmed outcome and never replays an acknowledgement', async () => {
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  for (const n of [1, 2]) await store.upsertRecipient(recipient(n));
  await store.startIdempotent(campaign.id, 'start');
  let time = noon;
  const dispatcher = new CampaignDispatcher(store, {
    send: async (_, phone, _template, id) => { assert.equal(await store.recordQueueAdmission(id, phone, new Date(time).toISOString()), true); return { queued: true, queueId: phone, correlated: true }; },
  }, policy, () => new Date(time), () => 0);
  assert.equal(await dispatcher.dispatch(campaign, recipient(1), { region: '+1' }, [a]), 'queued');
  time += 2000;
  assert.equal(await dispatcher.dispatch(campaign, recipient(2), { region: '+1' }, [a]), 'queued');
  const at = new Date(time).toISOString();
  const first = recipient(1).phone;
  const second = recipient(2).phone;
  assert.equal(await reconcileCampaignQueue(store, b.id, first, { kind: 'sent', messageId: 'ack' }, at), false);
  assert.equal(await reconcileCampaignQueue(store, a.id, first, { kind: 'unknown' }, at), false);
  assert.equal(await reconcileCampaignQueue(store, a.id, first, { kind: 'sent', messageId: 'ack' }, at), true);
  assert.equal(await reconcileCampaignQueue(store, a.id, first, { kind: 'sent', messageId: 'other' }, at), false);
  assert.equal(await reconcileCampaignQueue(store, a.id, second, { kind: 'rejected' }, at), true);
  assert.equal(await reconcileCampaignQueue(store, a.id, second, { kind: 'rejected' }, at), false);
  assert.deepEqual((await store.listSends(campaign.id)).map(row => [row.state, row.messageId]), [
    ['sent', 'ack'], ['failed', undefined],
  ]);
});

test('queue completion before the admission receipt does not overwrite the confirmed outcome', async () => {
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(campaign);
  await store.upsertRecipient(recipient(1));
  await store.startIdempotent(campaign.id, 'start');
  const at = new Date(noon).toISOString();
  const dispatcher = new CampaignDispatcher(store, {
    send: async (instance, _phone, _template, id) => {
      assert.equal(await store.recordQueueAdmission(id, 'early-queue', at), true);
      assert.equal(await reconcileCampaignQueue(store, instance, 'early-queue', { kind: 'sent', messageId: 'ack' }, at), true);
      return { queued: true, queueId: 'early-queue', correlated: true };
    },
  }, policy, () => new Date(noon));
  assert.equal(await dispatcher.dispatch(campaign, recipient(1), { region: '+1' }, [a]), 'queued');
  const [send] = await store.listSends(campaign.id);
  assert.equal(send.state, 'sent');
  assert.equal(send.messageId, 'ack');
  assert.equal(send.queueId, 'early-queue');
});

test('sender-scoped DB variables resolve between custom values and defaults before persistence', async () => {
  const store = new MemoryCampaignStorage();
  const definition = { ...campaign, templates: { en: { text: '{{contact.pushName}} {{custom}} {{missing}}' } },
    variableDefaults: { 'contact.pushName': 'Friend', custom: 'Default', missing: 'Fallback' } };
  await store.saveCampaign(definition); await store.startIdempotent(definition.id, 'start');
  const person = { ...recipient(1), variables: { custom: 'Personal' }, variableOrigins: { custom: 'custom' as const } };
  let rendered = '';
  const dispatcher = new CampaignDispatcher(store, { send: async (id, _phone, template) => {
    assert.equal(id, 'a'); rendered = template.text; return { messageId: 'synthetic' };
  } }, policy, () => new Date('2026-01-05T12:00:00Z'), () => 0,
  async (phone, id) => { assert.equal(phone, person.phone); assert.equal(id, 'a'); return { 'contact.pushName': 'Database', custom: 'Other' }; });
  assert.equal(await dispatcher.dispatch(definition, person, { region: '+1' }, [a]), 'sent');
  assert.equal(rendered, 'Database Personal Fallback\nTo opt out, reply STOP.');
  assert.deepEqual((await store.listRecipients(definition.id))[0].variables,
    { 'contact.pushName': 'Database', custom: 'Personal', missing: 'Fallback' });
  assert.deepEqual((await store.listRecipients(definition.id))[0].variableOrigins,
    { 'contact.pushName': 'database', custom: 'custom', missing: 'default' });
});


test('synthetic campaign transport combines calculated typing delay and dispatcher pacing', async () => {
  const store = new MemoryCampaignStorage();
  const text = 'x'.repeat(40);
  const definition = { ...campaign, templates: { en: { text } } };
  await store.saveCampaign(definition);
  for (const n of [1, 2]) await store.upsertRecipient(recipient(n));
  await store.transitionLifecycle(definition.id, 'draft', 'start');
  let time = noon; const observed: number[] = [];
  const safety = normalizeAutomationSafety({ enabled: true, typing: { enabled: true, charactersPerSecond: 8, minMs: 500, maxMs: 10000, jitterPercent: 20, presence: 'composing' } });
  const transport = createCoreCampaignTransport(async () => ({ connected: true, sendCampaignMessage: async (_phone, template) => {
    const delay = calculateTypingDelay(Array.from(template.text).length, safety, () => 0.5);
    observed.push(delay); time += delay; return { messageId: 'synthetic-' + observed.length };
  } }));
  const dispatcher = new CampaignDispatcher(store, transport, { ...productionCampaignPolicy({}), jitterMs: 0, isShabbat: () => false }, () => new Date(time), () => 0.5);
  const run = (n: number) => dispatcher.dispatch(definition, recipient(n), { region: '+1' }, [a]);
  assert.equal(await run(1), 'sent'); assert.deepEqual(observed, [8000]); assert.equal(time, noon + 8000);
  time += 2999; assert.equal(await run(2), 'paced'); assert.deepEqual(observed, [8000]);
  time += 1; assert.equal(await run(2), 'sent'); assert.deepEqual(observed, [8000, 8000]); assert.equal(time, noon + 19000);
});

test('dispatch uses catalog values instead of stored imported built-in impersonations', async () => {
  const store = new MemoryCampaignStorage();
  const definition: CampaignDefinition = { ...campaign, templates: { en: { text: '{{recipient.firstName}} | {{recipient.lastWroteToUs}}' } } };
  const person: CampaignRecipient = { ...recipient(1), variables: {
    'recipient.firstName': 'Forged', 'recipient.lastWroteToUs': '2026-01-05T00:00:00.000Z',
  }, variableOrigins: { 'recipient.firstName': 'custom', 'recipient.lastWroteToUs': 'custom' } };
  await store.saveCampaign(definition);
  await store.upsertRecipient(person);
  assert.equal(await store.transitionLifecycle(definition.id, 'draft', 'start'), true);
  const sent: string[] = [];
  const dispatcher = new CampaignDispatcher(store, {
    send: async (_, __, template) => { sent.push(template.text); return { messageId: 'synthetic' }; },
  }, policy, () => new Date(noon), () => 0, async () => ({
    'contact.pushName': '123 Miriam Cohen', 'recipient.lastWroteToUs': 'Jan 5, 2026',
  }));
  assert.equal(await dispatcher.dispatch(definition, person, { region: '+1' }, [a]), 'sent');
  assert.deepEqual(sent, ['Miriam | Jan 5, 2026\nTo opt out, reply STOP.']);
});


test('follow-up stops for a reply and rechecks before queue transport', async () => {
  const followUp = { ...campaign, followUpOfCampaignId: 'parent' };
  const store = new MemoryCampaignStorage() as MemoryCampaignStorage & { followUpDecision: () => Promise<'eligible' | 'replied' | 'unavailable'> };
  let response: 'eligible' | 'replied' | 'unavailable' = 'replied';
  store.followUpDecision = async () => response;
  await store.saveCampaign(followUp); await store.upsertRecipient(recipient(1));
  await store.transitionLifecycle(followUp.id, 'draft', 'start');
  let sends = 0;
  const dispatcher = new CampaignDispatcher(store, { send: async () => { sends++; return { messageId: 'fake' }; } }, policy, () => new Date(noon));
  assert.equal(await dispatcher.dispatch(followUp, recipient(1), { region: '+1' }, [a]), 'follow_up_replied');
  response = 'unavailable';
  assert.equal(await dispatcher.dispatch(followUp, recipient(1), { region: '+1' }, [a]), 'follow_up_evidence_unavailable');
  assert.equal(sends, 0);
  const queued = { findQueuedSend: async () => ({ campaignId: followUp.id, phone: recipient(1).phone } as any),
    getLifecycle: async () => 'running' as const, listRecipients: async () => [recipient(1)],
    getCampaign: async () => followUp, followUpDecision: async () => 'replied' as const };
  assert.deepEqual(await queuedCampaignWindowDecision(queued, 'a', 'q', new Date(noon), true),
    { kind: 'terminal', reason: 'follow_up_replied' });
});


test('unresolved direct opt-outs create a sender hold without inventing a phone', async () => {
  const storage = new MemoryCampaignStorage() as MemoryCampaignStorage & { markUnattributedOptOut: (id: string) => Promise<void> };
  const holds: string[] = [];
  storage.markUnattributedOptOut = async id => { holds.push(id); };
  const event = { key: { id: 'm', fromMe: false, remoteJid: '12345@lid' }, messageTimestamp: noon / 1000, message: { conversation: 'STOP' } };
  assert.equal(await suppressInboundOptOut(storage, 'messages.upsert', event, new Date(noon).toISOString(), 'sender-a'), true);
  await suppressInboundOptOut(storage, 'messages.upsert', event, new Date(noon).toISOString());
  assert.deepEqual(holds, ['sender-a', '']);
});

test('advertised opt-out lines remain detectable in every supported language even after global edits', async () => {
  const { renderCampaignTemplate } = await import('../src/campaigns/distribution');
  const { optOutLine } = await import('../src/campaigns/opt-out-lines');
  const store = new MemoryCampaignStorage();
  const definition: CampaignDefinition = { ...campaign, templates: { en:{text:'Hello'}, he:{text:'שלום'}, el:{text:'Γεια'} },
    optOutLines:{ en:'To opt out, reply LEAVE.' }, optOutKeywords:{ en:['LEAVE'] } };
  await store.saveCampaign(definition); await store.saveOptOutSentences({});
  const cases = [['en','LEAVE'],['he','הסר'],['el','ΠΑΥΣΗ']] as const;
  for (const [index,[language,word]] of cases.entries()) {
    const person = recipient(index+80);
    const line = optOutLine(definition, language);
    const rendered = renderCampaignTemplate({ ...definition, templates:{...definition.templates,[language]:{text:definition.templates[language].text+'\n'+line}} }, person, language);
    assert.equal(rendered.text.split(line).length-1, 1);
    assert.ok(rendered.text.endsWith(line));
    await suppressInboundOptOut(store,'messages.upsert',{key:{remoteJid:person.phone.slice(1)+'@s.whatsapp.net',fromMe:false},message:{conversation:word}},new Date(noon).toISOString());
    assert.ok(await store.getOptOut(person.phone));
  }
});

test('opt-out configuration rejects lines with no detectable response and supports variables', async () => {
  const { validDefinition } = await import('../src/campaigns/router');
  const { renderCampaignTemplate } = await import('../src/campaigns/distribution');
  const definition: CampaignDefinition = { ...campaign, optOutLines: { en: 'Reply LEAVE, {{name}}.' }, optOutKeywords: { en: ['LEAVE'] }, variableDefaults: { name: 'friend' } };
  assert.equal(validDefinition(definition), true);
  assert.equal(validDefinition({ ...definition, optOutLines: { en: 'No response word' } }), false);
  // The actual advertised word must remain separate after variable expansion.
  // Removing a placeholder for validation must not turn AliceLEAVE into LEAVE.
  for (const line of ['Reply {{name}}LEAVE.', 'Reply LEAVE{{name}}.', 'Reply {{name}}LEAVE{{name}}.']) {
    assert.equal(validDefinition({ ...definition, optOutLines: { en: line } }), false);
  }
  assert.equal(validDefinition({ ...definition, optOutLines: { en: 'Reply {{name}}, LEAVE.' } }), true);
  // An old draft that passed the former validator is not silently rewritten or
  // stopped at dispatch: safe expansion is retained, unsafe expansion uses the advertised default.
  const legacy = { ...definition, optOutLines: { en: 'Reply {{name}}LEAVE.' }, templates: {
    en: { text: 'Test\nReply {{name}}LEAVE.' },
  } };
  const oldAssignment = (await import('../src/campaigns/distribution')).assignRecipient(legacy, recipient(1), { region: '+1' }, [a], new Date(noon));
  assert.ok('template' in oldAssignment);
  if ('template' in oldAssignment) assert.deepEqual(oldAssignment.template, {
    text: 'Test\nTo opt out, reply STOP.', optOutLine: 'To opt out, reply STOP.',
  });
  assert.equal(legacy.optOutLines.en, 'Reply {{name}}LEAVE.');
  const safeLegacy = renderCampaignTemplate({ ...legacy, variableDefaults: {} }, recipient(1), 'en');
  assert.equal(safeLegacy.text, 'Test\nReply LEAVE.');
  assert.equal(safeLegacy.optOutLine, 'Reply LEAVE.');
  assert.equal(validDefinition({ ...definition, optOutKeywords: { en: ['leave now'] },
    optOutLines: { en: 'Reply LEAVE {{name}} NOW.' } }), false);
  assert.equal(validDefinition({ ...definition, optOutKeywords: { en: ['leave now'] },
    optOutLines: { en: 'Reply LEAVE NOW, {{name}}.' } }), true);
  const { optOutLine } = await import('../src/campaigns/opt-out-lines');
  assert.equal(optOutLine({ ...definition, fallbackLanguage: 'he' }, 'fr'), 'להסרה, השיבו הסר.');
  assert.equal(optOutLine(definition, 'fr'), 'Reply LEAVE, {{name}}.');
  assert.ok((await import('../src/campaigns/opt-out-lines')).optOutKeywords(definition, 'fr').includes('LEAVE'));
  const { assignRecipient } = await import('../src/campaigns/distribution');
  assert.deepEqual(assignRecipient({ ...definition, optOutLines: { en: 'No response word' } }, recipient(1), { region: '+1' }, [a], new Date(noon)), { excluded: 'invalid_opt_out_line' });
  assert.equal(validDefinition({ ...definition, optOutLines: { en: 'Reply {{recipient.fake}} LEAVE' } }), false);
  const { advertisedOptOutKeywords } = await import('../src/campaigns/opt-out-lines');
  assert.ok(advertisedOptOutKeywords({ ...definition, inboundTrigger: { delayMinutes: 5, existing: true, newRecipients: false,
    templates: { el: { text: 'Γεια' } } } }).includes('παύση'));
  assert.equal(renderCampaignTemplate(definition, recipient(1), 'en').text, 'Test\nReply LEAVE, friend.');
  for (const separator of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
    const duplicateLineDefinition = { ...definition, templates: { en: {
      text: ['Test', 'Reply LEAVE, {{name}}.', 'Reply LEAVE, {{name}}.'].join(separator),
    } } };
    const rendered = renderCampaignTemplate(duplicateLineDefinition, recipient(1), 'en');
    assert.equal(rendered.text, 'Test\nReply LEAVE, friend.');
    assert.equal(rendered.optOutLine, 'Reply LEAVE, friend.');
  }
  const multiline = { ...recipient(1), variables: { name: 'first\nsecond' } };
  assert.equal(renderCampaignTemplate(definition, multiline, 'en').text, 'Test\nReply LEAVE, first second.');
});


test('campaign ramp and hourly limit reach dispatch and queued rechecks without raising admitted limits', async () => {
  const at = new Date(noon);
  const definition = { ...campaign, hourlyCap: 3, warmup: { startedAt: at.toISOString(), dailyCaps: [4, 8] } };
  const store = new MemoryCampaignStorage();
  await store.saveCampaign(definition);
  await store.upsertRecipient(recipient(1));
  await store.transitionLifecycle(definition.id, 'draft', 'start');
  let received: unknown[] = [];
  const dispatcher = new CampaignDispatcher(store, { send: async (...args) => { received = args; return { messageId: 'm' }; } }, policy, () => at);
  assert.equal(await dispatcher.dispatch(definition, recipient(1), { region: '+1' }, [a]), 'sent');
  assert.equal(received[4], 4);
  assert.equal(received[5], 3);
  const fake = { findQueuedSend: async () => ({ campaignId: 'c' }), getCampaign: async () => ({ ...definition, hourlyCap: 2 }) } as any;
  assert.deepEqual(await queuedCampaignLimit(fake, 'a', 'q', 2, 3), { kind: 'campaign', cap: 2, hourlyCap: 2 });
  fake.getCampaign = async () => ({ ...definition, warmup: { startedAt: 'bad', dailyCaps: [1] } });
  assert.deepEqual(await queuedCampaignLimit(fake, 'a', 'q', 2, 3), { kind: 'hold' });
});
