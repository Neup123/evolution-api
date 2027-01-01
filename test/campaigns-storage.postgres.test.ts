import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Pool } from 'pg';

import { PrismaClient } from '@prisma/client';

import { WebhookController } from '../src/api/integrations/event/webhook/webhook.controller';
import { CampaignDefinition, CampaignSendRecord } from '../src/campaigns/model';
import { suppressInboundOptOut } from '../src/campaigns/opt-out';
import { PostgresCampaignStorage } from '../src/campaigns/postgres-storage';
import { OutboundSafetyService } from '../src/api/services/outbound-safety.service';
import { CampaignDispatchWorker, runCampaignTickWithLock } from '../src/campaigns/production-dispatch';
import { reconcileCampaignQueue } from '../src/campaigns/queue-reconciliation';
import { withCampaignEligibilityDeadline } from '../src/campaigns/queue-eligibility-postgres';
import { queuedCampaignWindowDecision } from '../src/campaigns/queue-window';
import { captureCampaignReceipts } from '../src/campaigns/receipt-correlation';
import { CampaignWebhookWorker } from '../src/campaigns/webhook-worker';

test('PostgreSQL correlates early and out-of-order receipts without crossing instance boundaries', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url, 'CAMPAIGNS_TEST_DATABASE_URL is required');
  const db = new PrismaClient({ datasourceUrl: url });
  const second = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const restarted = new PostgresCampaignStorage(second);
  const suffix = randomUUID();
  const instance = 'receipt-a-' + suffix;
  const otherInstance = 'receipt-b-' + suffix;
  const phone = '+12025550992';
  const id = 'receipt-campaign-' + suffix;
  const otherId = 'receipt-other-' + suffix;
  const sendId = 'receipt-send-' + suffix;
  const otherSendId = 'receipt-other-send-' + suffix;
  const at = '2026-01-05T12:00:00.000Z';
  const readAt = '2026-01-05T12:02:00.000Z';
  const deliveredAt = '2026-01-05T12:01:00.000Z';
  const definition: CampaignDefinition = { id, name: 'Receipt test', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {},
    webhook: { targetUrl: 'https://example.invalid/hooks', signingSecret: 'synthetic-only' } };
  try {
    await store.saveCampaign(definition);
    await store.saveCampaign({ ...definition, id: otherId, webhook: undefined });
    for (const [campaignId, send, sender] of [[id, sendId, instance], [otherId, otherSendId, otherInstance]]) {
      await store.upsertRecipient({ campaignId, phone, sources: ['imported'], variables: {} });
      assert.equal(await store.reserve({ id: send, campaignId, phone, instanceId: sender, language: 'en',
        state: 'reserved', createdAt: at, updatedAt: at }), true);
      assert.equal(await store.transition(send, 'reserved', 'dispatching', at), true);
    }
    assert.equal(await store.recordQueueAdmission(sendId, 'queue-' + suffix, at), true);
    assert.equal(await store.transition(otherSendId, 'dispatching', 'sent', at, 'same-message'), true);
    const update = { keyId: 'same-message', remoteJid: phone.slice(1) + '@s.whatsapp.net', fromMe: true,
      instanceId: instance, status: 'READ' };
    await captureCampaignReceipts(store, instance, 'messages.update', update, readAt);
    await captureCampaignReceipts(restarted, instance, 'messages.update', update, readAt);
    let pending = await store.listPendingCampaignReceipts(100);
    assert.equal(pending.filter(row => row.instanceId === instance).length, 1);
    const read = pending.find(row => row.instanceId === instance)!;
    assert.equal(await restarted.applyCampaignReceipt(read.id, phone), false);
    assert.equal(await reconcileCampaignQueue(store, instance, 'queue-' + suffix,
      { kind: 'sent', messageId: 'same-message' }, at), true);
    const applied = await Promise.all([store.applyCampaignReceipt(read.id, phone), restarted.applyCampaignReceipt(read.id, phone)]);
    assert.equal(applied.filter(Boolean).length, 1);
    assert.equal((await store.listSends(id))[0].state, 'read');
    assert.equal((await store.listSends(otherId))[0].state, 'sent');
    await captureCampaignReceipts(store, instance, 'messages.update', { ...update, status: 'DELIVERY_ACK' }, deliveredAt);
    pending = await store.listPendingCampaignReceipts(100);
    const delivery = pending.find(row => row.instanceId === instance && row.kind === 'delivered')!;
    assert.equal(await store.applyCampaignReceipt(delivery.id, phone), true);
    const [updated] = await restarted.listSends(id);
    assert.equal(updated.state, 'read');
    assert.equal(updated.readAt, readAt);
    assert.equal(updated.deliveredAt, deliveredAt);
    const events = await restarted.listWebhookEvents(id);
    assert.equal(events.filter(event => event.event === 'recipient.read').length, 1);
    assert.equal(events.filter(event => event.event === 'recipient.delivered').length, 1);
    assert.equal((await restarted.listSends(otherId))[0].readAt, undefined);
    assert.equal(await store.applyCampaignReceipt(delivery.id, phone), false);
    await captureCampaignReceipts(store, instance, 'message-receipt.update', [{
      key: { id: 'same-message', remoteJid: '55512345@lid', fromMe: true },
      receipt: { readTimestamp: Date.parse(readAt) / 1000 },
    }], readAt);
    const alias = (await store.listPendingCampaignReceipts(100)).find(row => row.instanceId === instance && row.jid.endsWith('@lid'))!;
    assert.ok(alias);
    assert.equal(await store.applyCampaignReceipt(alias.id, '+12025550993'), false);
    assert.equal(await restarted.applyCampaignReceipt(alias.id, phone), true);
    assert.equal((await store.listWebhookEvents(id)).filter(event => event.event === 'recipient.read').length, 1);
  } finally {
    for (const campaignId of [id, otherId]) {
      await db.$executeRaw`DELETE FROM campaigns.webhook_events WHERE campaign_id=${campaignId}`;
      await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${campaignId}`;
      await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${campaignId}`;
      await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${campaignId}`;
    }
    await db.$executeRaw`DELETE FROM campaigns.receipt_inbox WHERE instance_id=${instance}`;
    await Promise.all([db.$disconnect(), second.$disconnect()]);
  }
});

test('sender receipt inbox survives early arrival and requires a unique sender audit', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url, 'CAMPAIGNS_TEST_DATABASE_URL is required');
  const db = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const instance = await db.instance.create({ data: { name: 'sender-receipt-' + randomUUID() } });
  const campaignId = 'sender-protection-' + randomUUID();
  const template = await db.settingsTemplate.create({ data: { name: 'sender-policy-' + randomUUID(),
    settings: { campaigns: { allowed: true, region: '', languages: [], optOutPausePercent: 75, warmup: { startedAt: '2025-01-01T00:00:00Z', dailyCaps: [100000] } }, automationSafety: { enabled: true, outreach: { enabled: true } } } } });
  await db.settingsTemplateBinding.create({ data: { instanceId: instance.id, templateId: template.id, scope: 'instance', target: '' } });
  const recipient = '12025550992@s.whatsapp.net';
  try {
    const audit = await db.outboundMessageAudit.create({ data: {
      instanceId: instance.id, recipient, messageType: 'text', status: 'PENDING',
    } });
    const receipt = { instanceId: instance.id, jid: recipient, messageId: 'receipt-id', kind: 'read' as const,
      occurredAt: new Date().toISOString() };
    await store.recordSenderReceipt(receipt);
    await store.recordSenderReceipt(receipt);
    const pending = (await store.listPendingSenderReceipts(100)).filter(row => row.instanceId === instance.id);
    assert.equal(pending.length, 1);
    assert.equal(await store.applySenderReceipt(pending[0].id, '+12025550992'), false);
    await db.outboundMessageAudit.update({ where: { id: audit.id }, data: {
      status: 'SENT', providerMessageId: 'receipt-id', sentAt: audit.requestedAt,
    } });
    assert.equal(await store.applySenderReceipt(pending[0].id, '+12025550993'), false);
    assert.equal(await store.applySenderReceipt(pending[0].id, '+12025550992'), true);
    assert.equal(await store.applySenderReceipt(pending[0].id, '+12025550992'), false);
    const rows = await db.$queryRawUnsafe<{ audit_id: string; kind: string }[]>(
      'SELECT audit_id,kind FROM campaigns.sender_receipts WHERE audit_id=$1', audit.id,
    );
    assert.deepEqual(rows, [{ audit_id: audit.id, kind: 'read' }]);
    const snapshot = await store.listSenderAuditReceipts(instance.id);
    assert.equal(snapshot.length, 1);
    assert.equal(snapshot[0].providerMessageId, 'receipt-id');
    assert.equal(snapshot[0].recipient, recipient);
    assert.equal(snapshot[0].readAt, receipt.occurredAt);
    assert.equal(snapshot[0].deliveredAt, null);
    assert.deepEqual(await store.listSenderAuditReceipts('unrelated-instance'), []);
    const delivery = { ...receipt, kind: 'delivered' as const };
    await store.recordSenderReceipt(delivery);
    const deliveryRow = (await store.listPendingSenderReceipts(100)).find(
      row => row.instanceId === instance.id && row.kind === 'delivered',
    );
    assert.ok(deliveryRow);
    assert.equal(await store.applySenderReceipt(deliveryRow.id, '+12025550992'), true);
    await db.$executeRawUnsafe(
      `INSERT INTO campaigns.opt_out_evidence(instance_id,message_id,phone,opted_out_at)
       VALUES ($1,'synthetic-opt-out',$2,$3::timestamptz)`,
      instance.id, '+12025550992', new Date(Date.parse(receipt.occurredAt) + 1000).toISOString(),
    );
    assert.deepEqual(await store.evaluateSenderOptOutRate(instance.id, 100),
      { kind: 'evaluated', numerator: 1, denominator: 1, percentage: 100, pause: true });
    await store.saveCampaign({ id: campaignId, name: 'Protection', audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all',
      defaultDailyCap: 10, optOutPausePercent: 50, routingRules: [], cooldownDays: 0, optOutKeywords: {} });
    // Admit the queued send before the opt-out evidence crosses the threshold.
    await db.$executeRawUnsafe('DELETE FROM campaigns.opt_out_evidence WHERE instance_id=$1', instance.id);
    await store.upsertRecipient({ campaignId, phone: '+12025550993', sources: ['imported'], variables: {},
      timezone: 'Europe/Athens', location: { latitude: 37.9838, longitude: 23.7275 } });
    await store.transitionLifecycle(campaignId, 'draft', 'start', [instance.id]);
    const queueId = randomUUID(), now = '2026-01-05T12:00:00.000Z';
    const { CampaignDispatcher } = await import('../src/campaigns/dispatch');
    const activeCampaign = (await store.getCampaign(campaignId))!;
    const queuedRecipient = (await store.listRecipients(campaignId))[0];
    const sender = { id: instance.id, connected: true, campaignsAllowed: true, region: '+30', languages: ['en'], usedToday: 0 };
    let queueCalls = 0;
    const dispatcher = new CampaignDispatcher(store, { send: async (_sender, _phone, _template, id) => {
      queueCalls++;
      assert.equal(await store.recordQueueAdmission(id, queueId, now), true);
      return { queued: true as const, queueId, correlated: true as const };
    } }, { startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0, failureThreshold: 1,
      breakerPauseMs: 1000, isShabbat: () => false }, () => new Date(now));
    assert.equal(await dispatcher.dispatch(activeCampaign, queuedRecipient, { region: '+30' }, [sender]), 'queued');
    assert.equal(queueCalls, 1);
    const inboundAt = new Date(Date.parse(receipt.occurredAt) + 3000).toISOString();
    assert.equal(await suppressInboundOptOut(store, 'messages.upsert', {
      key: { id: 'synthetic-inbound-stop', fromMe: false, remoteJid: recipient },
      messageTimestamp: Math.floor((Date.parse(receipt.occurredAt) + 2000) / 1000),
      message: { conversation: 'STOP' },
    }, inboundAt, instance.id), true);
    const earlier = new Date(Date.parse(receipt.occurredAt) - 2000);
    const secondAudit = await db.outboundMessageAudit.create({ data: { instanceId: instance.id,
      recipient: '12025550993@s.whatsapp.net', messageType: 'text', status: 'SENT', providerMessageId: 'earlier',
      requestedAt: earlier, sentAt: earlier } });
    await db.$executeRawUnsafe(
      `INSERT INTO campaigns.sender_receipts(audit_id,kind,occurred_at) VALUES ($1,'delivered',$2),($1,'read',$2)`,
      secondAudit.id, new Date(Date.parse(receipt.occurredAt) - 1000),
    );
    await store.optOut({ phone: '+12025550993', optedOutAt: receipt.occurredAt });
    // The independently proven measured crossing outranks the unrelated unmatched
    // assessment. Inspect read-only first so the next fixture steps can isolate missing rate
    // evidence without already having a durable pause.
    const predicted = (await store.listSenderProtection(campaignId)).numbers.find(row => row.instanceId === instance.id)!;
    assert.equal(predicted.decision, 'paused');
    assert.equal(predicted.reason, 'threshold_crossed');
    assert.ok(predicted.advisoryReasons?.includes('unmatched_suppression'));
    assert.equal(predicted.unmatchedSuppressions, 1);
    assert.equal(predicted.pause, undefined);
    await db.$executeRawUnsafe('DELETE FROM campaigns.suppressions WHERE phone=$1', '+12025550993');
    await db.$executeRawUnsafe("DELETE FROM campaigns.sender_receipts WHERE audit_id=$1 AND kind='delivered'", audit.id);
    assert.equal(await store.senderProtection(instance.id, campaignId), 'allowed');
    const incomplete = (await store.listSenderProtection(campaignId)).numbers.find(row => row.instanceId === instance.id)!;
    assert.equal(incomplete.reason, 'insufficient_evidence');
    assert.equal(incomplete.optOutEvidenceCount, 1);
    assert.equal(incomplete.pause, undefined);
    assert.equal((await store.getOptOut('+12025550992'))?.phone, '+12025550992');
    await db.$executeRawUnsafe("INSERT INTO campaigns.sender_receipts(audit_id,kind,occurred_at) VALUES ($1,'delivered',$2)",
      audit.id, new Date(receipt.occurredAt));
    const unknown = await db.outboundMessageAudit.create({ data: { instanceId: instance.id,
      recipient: '12025550994@s.whatsapp.net', messageType: 'text', status: 'PENDING', requestedAt: earlier } });
    assert.equal(await store.senderProtection(instance.id, campaignId), 'allowed');
    const uncertain = (await store.listSenderProtection(campaignId)).numbers.find(row => row.instanceId === instance.id)!;
    assert.equal(uncertain.reason, 'uncertain_delivery');
    assert.equal(uncertain.pause, undefined);
    // Keep an actual untracked recipient-identity hold separate from insufficient rate proof.
    await store.markUnattributedOptOut(instance.id);
    assert.equal(await store.senderProtection(instance.id, campaignId), 'hold');
    const identity = (await store.listSenderProtection(campaignId)).numbers.find(row => row.instanceId === instance.id)!;
    assert.equal(identity.reason, 'unattributed_identity_unresolved');
    assert.equal(identity.hold?.active, true);
    await db.$executeRawUnsafe('DELETE FROM campaigns.unattributed_optout_holds WHERE instance_id=$1', instance.id);
    await db.outboundMessageAudit.delete({ where: { id: unknown.id } });
    assert.equal(await store.senderProtection(instance.id, campaignId), 'paused');
    const [pause] = await db.$queryRawUnsafe<any[]>(
      'SELECT threshold_percent::float8 AS threshold, numerator, denominator FROM campaigns.sender_pauses WHERE instance_id=$1', instance.id,
    );
    assert.deepEqual(pause, { threshold: 50, numerator: 1, denominator: 2 });
    const blockedRecipient = { ...queuedRecipient, phone: '+12025550995' };
    await store.upsertRecipient(blockedRecipient);
    assert.equal(await dispatcher.dispatch(activeCampaign, blockedRecipient, { region: '+30' }, [sender]), 'no_eligible_sender');
    assert.equal(queueCalls, 1);
    const directId = randomUUID();
    await store.upsertRecipient({ campaignId, phone: "+12025550995", sources: ["imported"], variables: {} });
    assert.equal(await store.reserve({ id: directId, campaignId, phone: '+12025550995', instanceId: instance.id,
      language: 'en', state: 'reserved', createdAt: now, updatedAt: now }), true);
    assert.equal(await store.transition(directId, 'reserved', 'dispatching', now), true);
    assert.equal(await store.directSendProtection(instance.id, directId), 'paused');
    // Control all other queue gates while leaving the persisted sender pause intact.
    const control = new Proxy(store, { get(target, property) {
      if (property === 'senderProtection') return async () => 'allowed';
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    assert.deepEqual(await queuedCampaignWindowDecision(control, instance.id, queueId, new Date(now), true), { kind: 'allowed' });
    assert.deepEqual(await queuedCampaignWindowDecision(store, instance.id, queueId, new Date(now), true), { kind: 'hold' });
    const detail = (await store.listSenderProtection()).numbers.find(row => row.instanceId === instance.id)!;
    assert.ok(detail.pause);
    const request = { instanceId: instance.id, target: 'pause' as const, generation: detail.pause.generation,
      operator: 'Synthetic operator', evidence: 'Reviewed synthetic evidence in test' };
    assert.equal((await store.resolveSenderProtection({ ...request, action: 'keep' })).outcome, 'kept');
    assert.equal((await store.resolveSenderProtection({ ...request, action: 'release' })).outcome, 'blocked');
    assert.equal(await new PostgresCampaignStorage(db).senderProtection(instance.id, campaignId), 'paused');
    await store.markUnattributedOptOut(instance.id);
    const held = (await store.listSenderProtection()).numbers.find(row => row.instanceId === instance.id)!.hold!;
    const holdRequest = { ...request, target: 'unattributed' as const, generation: held.generation, action: 'release' as const };
    assert.equal((await store.resolveSenderProtection(holdRequest)).outcome, 'blocked');
    await store.markUnattributedOptOut(instance.id);
    assert.equal((await store.resolveSenderProtection({ ...holdRequest, verifiedFalsePositive: true })).outcome, 'stale');
    const currentHold = (await store.listSenderProtection()).numbers.find(row => row.instanceId === instance.id)!.hold!;
    assert.equal((await store.resolveSenderProtection({ ...holdRequest, generation: currentHold.generation, verifiedFalsePositive: true })).reason, 'legacy_evidence_required');
    assert.equal((await store.attachUnattributedEvidence({ instanceId: instance.id, generation: currentHold.generation,
      reference: 'case:legacy-fixture', operator: 'Synthetic operator', evidence: 'Verified all historical observations' })).outcome, 'attached');
    const supportedHold = (await store.listSenderProtection()).numbers.find(row => row.instanceId === instance.id)!.hold!;
    assert.equal((await store.resolveSenderProtection({ ...holdRequest, generation: supportedHold.generation, verifiedFalsePositive: true })).reason, 'legacy_conflicting_opt_out_evidence');
    await db.$executeRawUnsafe('DELETE FROM campaigns.unattributed_optout_holds WHERE instance_id=$1', instance.id); // Fixture cleanup; the conflict kept the hold.
    const third = await db.outboundMessageAudit.create({ data: { instanceId: instance.id,
      recipient: '12025550996@s.whatsapp.net', messageType: 'text', status: 'SENT', providerMessageId: 'third',
      requestedAt: earlier, sentAt: earlier } });
    await db.$executeRawUnsafe(
      `INSERT INTO campaigns.sender_receipts(audit_id,kind,occurred_at) VALUES ($1,'delivered',$2),($1,'read',$2)`,
      third.id, new Date(Date.parse(receipt.occurredAt) - 1000),
    );
    assert.equal((await store.resolveSenderProtection({ ...request, action: 'release' })).outcome, 'released');
    assert.equal(await store.senderProtection(instance.id, campaignId), 'allowed');
    assert.ok((await store.listSenderProtectionActions(instance.id)).length >= 5);
  } finally {
    await db.$executeRawUnsafe('DELETE FROM campaigns.opt_out_evidence WHERE instance_id=$1', instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.suppressions WHERE phone IN ($1,$2)', '+12025550993', '+12025550992');
    await db.$executeRawUnsafe('DELETE FROM campaigns.sender_receipt_inbox WHERE instance_id=$1', instance.id);
    await db.outboundMessageAudit.deleteMany({ where: { instanceId: instance.id } });
    await db.$executeRawUnsafe('DELETE FROM campaigns.sender_operator_actions WHERE instance_id=$1', instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.sender_pauses WHERE instance_id=$1', instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.unattributed_optout_holds WHERE instance_id=$1', instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.sends WHERE campaign_id=$1', campaignId);
    await db.$executeRawUnsafe('DELETE FROM campaigns.recipients WHERE campaign_id=$1', campaignId);
    await db.$executeRawUnsafe('DELETE FROM campaigns.definitions WHERE id=$1', campaignId);
    await db.instance.delete({ where: { id: instance.id } });
    await db.settingsTemplate.delete({ where: { id: template.id } });
    await db.$disconnect();
  }
});


test('sender opt-out threshold uses default 5 percent, explicit ceiling and cold invalid policy with durable release recheck', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const suffix = randomUUID();
  const instanceIds: string[] = [], templateIds: string[] = [], campaignIds: string[] = [], suppressed: string[] = [];
  const baseAt = new Date('2026-01-05T12:00:00.000Z');
  const receivedAt = new Date('2026-01-05T12:00:01.000Z');
  const optOutAt = '2026-01-05T12:00:02.000Z';
  const baseSettings = { allowed: true, region: '', languages: [], warmup: { startedAt: '2025-01-01T00:00:00Z', dailyCaps: [100000] } };
  const settings = (value?: unknown, configured = false) => ({
    campaigns: { ...baseSettings, ...(configured ? { optOutPausePercent: value } : {}) },
    automationSafety: { outreach: { enabled: true } },
  });
  async function instance(name: string, value?: unknown, configured = false, bound = true) {
    const row = await db.instance.create({ data: { name: name + '-' + suffix } });
    instanceIds.push(row.id);
    if (!bound) return { id: row.id, templateId: undefined };
    const template = await db.settingsTemplate.create({ data: { name: name + '-template-' + suffix, settings: settings(value, configured) as any } });
    templateIds.push(template.id);
    await db.settingsTemplateBinding.create({ data: { instanceId: row.id, templateId: template.id, scope: 'instance', target: '' } });
    return { id: row.id, templateId: template.id };
  }
  async function campaign(name: string, threshold: unknown, participatingInstances: 'all' | string[] = 'all') {
    const definition: CampaignDefinition = { id: name + '-' + suffix, name, audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en', participatingInstances,
      defaultDailyCap: 10, optOutPausePercent: threshold as number, routingRules: [], cooldownDays: 0, optOutKeywords: {} };
    campaignIds.push(definition.id);
    // Direct storage save also models malformed historical persisted definitions; the HTTP validator
    // remains stricter and tested separately. No production config is touched.
    await store.saveCampaign(definition);
    return definition;
  }
  async function seedSeen(instanceId: string, count: number, group: number) {
    const phones = Array.from({ length: count }, (_, n) => '+1202555' + String(group * 100 + n).padStart(4, '0'));
    await db.outboundMessageAudit.createMany({ data: phones.map((phone, n) => ({
      instanceId, recipient: phone.slice(1) + '@s.whatsapp.net', messageType: 'text', status: 'SENT',
      providerMessageId: suffix + '-' + group + '-' + n, requestedAt: baseAt, sentAt: baseAt,
    })) });
    // Equal confirmed delivery/read times preserve the complete cutoff denominator, including the
    // last opt-out recipient, using real sender-scoped audit and receipt rows.
    await db.$executeRawUnsafe(
      'INSERT INTO campaigns.sender_receipts(audit_id,kind,occurred_at) SELECT a.id,k.kind,$2::timestamptz FROM "OutboundMessageAudit" a CROSS JOIN (VALUES (\'delivered\'),(\'read\')) k(kind) WHERE a."instanceId"=$1',
      instanceId, receivedAt,
    );
    suppressed.push(phones[0]);
    await store.optOut({ phone: phones[0], optedOutAt: optOutAt, instanceId, messageId: suffix + '-optout-' + group, evidenceAt: optOutAt });
  }
  const detail = async (id: string, campaignId?: string) => {
    const list = await store.listSenderProtection(campaignId);
    assert.equal(list.campaignId, campaignId);
    const number = list.numbers.find(row => row.instanceId === id);
    assert.ok(number);
    return number;
  };
  const pauseRows = (id: string) => db.$queryRawUnsafe<Array<{ threshold: number; numerator: number; denominator: number }>>(
    'SELECT threshold_percent::float8 AS threshold,numerator,denominator FROM campaigns.sender_pauses WHERE instance_id=$1', id);
  const policy = (row: Awaited<ReturnType<typeof detail>>) =>
    [row.numberThreshold, row.numberThresholdSource, row.threshold, row.thresholdSource];

  try {
    const missing = await instance('threshold-missing');
    const unbound = await instance('threshold-no-binding', undefined, false, false);
    const explicit = await instance('threshold-explicit', 4, true);
    const invalid = await instance('threshold-invalid', '5', true);
    const lower = await campaign('threshold-lower', 2);
    const higher = await campaign('threshold-higher', 25);
    for (const id of [missing.id, unbound.id]) {
      assert.equal(await store.senderProtection(id), 'allowed');
      const cold = await detail(id);
      assert.equal(cold.reason, 'no_opt_outs');
      assert.deepEqual(policy(cold), [5, 'default', 5, 'default']);
      assert.deepEqual(await pauseRows(id), []);
    }
    await seedSeen(missing.id, 21, 71);
    await seedSeen(unbound.id, 20, 72);
    await seedSeen(explicit.id, 21, 73);

    assert.equal(await store.senderProtection(missing.id), 'allowed');
    const below = await detail(missing.id);
    assert.equal(below.reason, 'below_threshold');
    assert.deepEqual(policy(below), [5, 'default', 5, 'default']);
    assert.deepEqual([below.numerator, below.denominator], [1, 21]);
    assert.equal(await store.senderProtection(missing.id, higher.id), 'allowed');
    assert.deepEqual(policy(await detail(missing.id, higher.id)), [5, 'default', 5, 'default']);
    assert.deepEqual(await pauseRows(missing.id), []);

    const predicted = await detail(missing.id, lower.id);
    assert.equal(predicted.decision, 'paused');
    assert.deepEqual(policy(predicted), [5, 'default', 2, 'campaign']);
    assert.deepEqual([predicted.numerator, predicted.denominator], [1, 21]);
    assert.equal(predicted.pause, undefined);
    assert.deepEqual(await pauseRows(missing.id), [], 'GET prediction must not create a durable pause');
    assert.equal(await store.senderProtection(missing.id, lower.id), 'paused');
    assert.deepEqual(await pauseRows(missing.id), [{ threshold: 2, numerator: 1, denominator: 21 }]);
    const old = await detail(missing.id);
    assert.equal(old.decision, 'paused');
    assert.equal(old.pause?.threshold, 2);
    assert.deepEqual(policy(old), [5, 'default', 5, 'default']);
    assert.equal(old.numerator, undefined, 'historical pause counts belong to the separate pause record');
    const release = { instanceId: missing.id, target: 'pause' as const, generation: old.pause!.generation, action: 'release' as const,
      operator: 'Synthetic reviewer', evidence: 'Reviewed actual sender-scoped evidence in the fixture' };
    assert.deepEqual(await store.resolveSenderProtection(release), { outcome: 'blocked', reason: 'threshold_crossed' });
    // A draft's explicit override is removed using the existing immutable draft CAS. The
    // still-durable historical crossing does not disappear until the audited recheck passes.
    const previous = (await store.getCampaign(lower.id))!;
    const inherited = { ...previous };
    delete inherited.optOutPausePercent;
    assert.equal(await store.updateDraft(inherited, previous), true);
    const stillPaused = await detail(missing.id, lower.id);
    assert.deepEqual(policy(stillPaused), [5, 'default', 5, 'default']);
    assert.equal(stillPaused.pause?.threshold, 2);
    assert.equal((await store.resolveSenderProtection(release)).outcome, 'released');
    assert.equal(await store.senderProtection(missing.id), 'allowed');
    assert.deepEqual(await pauseRows(missing.id), []);

    // Exactly twenty seen recipients with one opt-out reaches 5%, even with NO binding.
    assert.equal(await store.senderProtection(unbound.id), 'paused');
    assert.deepEqual(await pauseRows(unbound.id), [{ threshold: 5, numerator: 1, denominator: 20 }]);
    assert.deepEqual(policy(await detail(unbound.id)), [5, 'default', 5, 'default']);
    assert.equal((await db.settingsTemplateBinding.findMany({ where: { instanceId: unbound.id } })).length, 0);
    // Explicit 4% remains the number ceiling even if the campaign requested 25%.
    const explicitPreview = await detail(explicit.id, higher.id);
    assert.deepEqual(policy(explicitPreview), [4, 'number', 4, 'number']);
    assert.equal(explicitPreview.decision, 'paused');
    assert.equal(await store.senderProtection(explicit.id, higher.id), 'paused');
    assert.deepEqual(await pauseRows(explicit.id), [{ threshold: 4, numerator: 1, denominator: 21 }]);
    const explicitPause = (await detail(explicit.id)).pause!;
    // An invalid edit must not erase the existing pause or let operator release skip the
    // cold-config validation, even though its historical crossing remains separately visible.
    await db.settingsTemplate.update({ where: { id: explicit.templateId! }, data: { settings: settings(0, true) as any } });
    const invalidPaused = await detail(explicit.id, higher.id);
    assert.equal(invalidPaused.reason, 'invalid_threshold');
    assert.deepEqual(policy(invalidPaused), [null, null, null, null]);
    assert.deepEqual(invalidPaused.pause, explicitPause);
    assert.deepEqual(await store.resolveSenderProtection({ ...release, instanceId: explicit.id, generation: explicitPause.generation }),
      { outcome: 'blocked', reason: 'invalid_threshold' });
    assert.deepEqual(await pauseRows(explicit.id), [{ threshold: 4, numerator: 1, denominator: 21 }]);
    await db.settingsTemplate.update({ where: { id: explicit.templateId! }, data: { settings: settings(4, true) as any } });

    for (const value of ['5', null, false, 0, -1, 101, {}, []]) {
      await db.settingsTemplate.update({ where: { id: invalid.templateId! }, data: { settings: settings(value, true) as any } });
      assert.equal(await store.senderProtection(invalid.id), 'hold', 'invalid persisted explicit value must hold a cold sender');
      const row = await detail(invalid.id, higher.id);
      assert.equal(row.reason, 'invalid_threshold');
      assert.deepEqual(policy(row), [null, null, null, null]);
      assert.deepEqual(await pauseRows(invalid.id), []);
    }
    await db.settingsTemplate.update({ where: { id: invalid.templateId! }, data: { settings: settings() as any } });
    const malformedCampaign = await campaign('threshold-bad-legacy', 'invalid', [invalid.id]);
    assert.equal(await store.senderProtection(invalid.id, malformedCampaign.id), 'hold');
    const malformed = await detail(invalid.id, malformedCampaign.id);
    assert.equal(malformed.reason, 'invalid_threshold');
    assert.deepEqual(policy(malformed), [5, 'default', null, null]);

    const unchangedTemplate = await db.settingsTemplate.findUniqueOrThrow({ where: { id: missing.templateId! } });
    assert.equal(Object.prototype.hasOwnProperty.call((unchangedTemplate.settings as any).campaigns, 'optOutPausePercent'), false);
    assert.equal((await store.getCampaign(lower.id))?.optOutPausePercent, undefined);
  } finally {
    for (const id of instanceIds) {
      await db.$executeRawUnsafe('DELETE FROM campaigns.opt_out_evidence WHERE instance_id=$1', id);
      await db.$executeRawUnsafe('DELETE FROM campaigns.sender_operator_actions WHERE instance_id=$1', id);
      await db.$executeRawUnsafe('DELETE FROM campaigns.sender_pauses WHERE instance_id=$1', id);
    }
    for (const phone of suppressed) await db.$executeRawUnsafe('DELETE FROM campaigns.suppressions WHERE phone=$1', phone);
    for (const id of campaignIds) await db.$executeRawUnsafe('DELETE FROM campaigns.definitions WHERE id=$1', id);
    await db.instance.deleteMany({ where: { id: { in: instanceIds } } });
    await db.settingsTemplate.deleteMany({ where: { id: { in: templateIds } } });
    await db.$disconnect();
  }
});

test('unmatched suppression requires exact canonical phone JID on the same sender and never uses unrelated LID audits', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const suffix = randomUUID(), instanceIds: string[] = [], campaignId = 'exact-unmatched-' + suffix;
  const phone = '+12025557991', digits = phone.slice(1), exactJid = digits + '@s.whatsapp.net';
  const malformedPhone = 'x12025557992', malformedJid = '12025557992@s.whatsapp.net';
  const at = '2026-01-05T12:00:00.000Z';
  async function instance(name: string) {
    const row = await db.instance.create({ data: { name: name + '-' + suffix } });instanceIds.push(row.id);return row.id;
  }
  async function audit(instanceId: string, recipient: string) {
    return db.outboundMessageAudit.create({ data: { instanceId, recipient, messageType: 'text', status: 'SENT',
      providerMessageId: randomUUID(), requestedAt: new Date(at), sentAt: new Date(at) } });
  }
  const detail = async (id: string) => {
    const row = (await store.listSenderProtection()).numbers.find(value => value.instanceId === id);
    assert.ok(row);return row;
  };
  try {
    const unrelated = await instance('unmatched-unrelated'), matched = await instance('unmatched-exact'), never = await instance('unmatched-never');
    await store.saveCampaign({ id: campaignId, name: 'Exact synthetic suppression', audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Synthetic only' } }, variableDefaults: {}, fallbackLanguage: 'en',
      participatingInstances: 'all', defaultDailyCap: 1, routingRules: [], cooldownDays: 0, optOutKeywords: {} });
    await store.optOut({ phone, optedOutAt: at });
    await store.optOut({ phone: malformedPhone, optedOutAt: at }); // historical malformed key, no canonical identity proof
    for (const recipient of [
      digits + '@lid', '987654321@lid', '1' + exactJid, digits + '0@s.whatsapp.net',
      digits + ':1@s.whatsapp.net', malformedJid,
    ]) await audit(unrelated, recipient);
    assert.deepEqual(await store.listOptOutEvidence(unrelated), []);
    assert.equal(await store.senderProtection(unrelated), 'allowed');
    assert.equal((await detail(unrelated)).reason, 'no_opt_outs');
    assert.equal(await store.senderProtection(never), 'allowed');
    assert.equal((await store.getOptOut(phone))?.phone, phone);
    // Other recipients may be eligible, but the suppressed recipient itself never admits a new reservation.
    assert.equal(await store.reserve({ id: randomUUID(), campaignId, phone, instanceId: unrelated, language: 'en',
      state: 'reserved', createdAt: at, updatedAt: at }), false);

    await audit(matched, exactJid);
    await audit(matched, exactJid);
    assert.equal(await store.senderProtection(matched), 'allowed');
    const assessment = await detail(matched);
    assert.equal(assessment.decision, 'allowed');
    assert.equal(assessment.reason, 'unmatched_suppression');
    assert.deepEqual(assessment.advisoryReasons, ['unmatched_suppression']);
    assert.equal(assessment.optOutEvidenceCount, 0);
    assert.equal(assessment.unmatchedSuppressions, 1, 'count suppression rows, not repeated SENT audits');
    assert.equal(assessment.pause, undefined);
    assert.equal((await detail(unrelated)).decision, 'allowed');
    assert.equal((await detail(never)).decision, 'allowed');
    const review = { instanceId: matched, target: 'assessment' as const, generation: 'unmatched_suppression',
      operator: 'Synthetic reviewer', evidence: 'Reviewed the exact match without changing recipient suppression' };
    assert.equal((await store.resolveSenderProtection({ ...review, action: 'keep' })).outcome, 'kept');
    assert.deepEqual(await store.resolveSenderProtection({ ...review, action: 'release', verifiedFalsePositive: true }),
      { outcome: 'blocked', reason: 'evidence_must_be_resolved' });
    assert.equal(await store.senderProtection(matched), 'allowed');
    assert.equal((await store.getOptOut(phone))?.phone, phone);
    assert.ok((await store.listSenderProtectionActions(matched)).some(action => action.action === 'keep' && action.outcome === 'kept'));
    // A newly established exact match now creates an assessment, never a sender pause.
    // The unrelated sender remains allowed, and its own exact count is visible.
    await audit(unrelated, exactJid);
    assert.equal(await store.senderProtection(unrelated), 'allowed');
    const newlyMatched = await detail(unrelated);
    assert.equal(newlyMatched.reason, 'unmatched_suppression');
    assert.equal(newlyMatched.unmatchedSuppressions, 1);
    assert.equal(await store.senderProtection(never), 'allowed');

    // A genuine captured unattributed sender observation remains its independent hard hold.
    await store.markUnattributedOptOut(never, { messageId: suffix + '-unattributed', jid: '55512345@lid',
      messageText: 'STOP', occurredAt: at, observedAt: at });
    assert.equal(await store.senderProtection(never), 'hold');
    const unresolved = await detail(never);
    assert.equal(unresolved.reason, 'unattributed_identity_unresolved');
    assert.equal(unresolved.hold?.active, true);
    assert.equal(unresolved.unresolvedIdentityObservations, 1);
    assert.equal((await store.getOptOut(phone))?.phone, phone);
  } finally {
    for (const id of instanceIds) {
      await db.$executeRawUnsafe('DELETE FROM campaigns.sender_operator_actions WHERE instance_id=$1', id);
      await db.$executeRawUnsafe('DELETE FROM campaigns.sender_pauses WHERE instance_id=$1', id);
      await db.$executeRawUnsafe('DELETE FROM campaigns.unattributed_optout_observations WHERE hold_instance_id=$1', id);
      await db.$executeRawUnsafe('DELETE FROM campaigns.unattributed_optout_holds WHERE instance_id=$1', id);
    }
    for (const p of [phone, malformedPhone]) await db.$executeRawUnsafe('DELETE FROM campaigns.suppressions WHERE phone=$1', p);
    await db.$executeRawUnsafe('DELETE FROM campaigns.sends WHERE campaign_id=$1', campaignId);
    await db.$executeRawUnsafe('DELETE FROM campaigns.definitions WHERE id=$1', campaignId);
    await db.instance.deleteMany({ where: { id: { in: instanceIds } } });
    await db.$disconnect();
  }
});


test('sender opt-out evidence advisories preserve recipient suppression and real measured threshold pause', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const suffix = randomUUID();
  const instanceIds: string[] = [], templateIds: string[] = [], campaignIds: string[] = [];
  const suppressedPhones = new Set<string>();
  const missingPhone = '+12025557351', unmatchedPhone = '+12025557352', pendingPhone = '+12025557353',
    measuredPhone = '+12025557354', measuredUnmatchedPhone = '+12025557355', globalPhone = '+12025557356',
    safePhone = '+12025557357';
  const at = '2026-01-05T12:00:00.000Z', receivedAt = '2026-01-05T12:00:01.000Z',
    inboundAt = '2026-01-05T12:00:03.000Z', laterInboundAt = '2026-01-05T12:00:04.000Z';
  let globalCreated = false;
  const jid = (phone: string) => phone.slice(1) + '@s.whatsapp.net';
  async function instance(name: string) {
    const row = await db.instance.create({ data: { name: name + '-' + suffix } });
    instanceIds.push(row.id);
    const template = await db.settingsTemplate.create({ data: { name: name + '-template-' + suffix,
      settings: { campaigns: { allowed: true, region: '+30', languages: ['en'],
        warmup: { startedAt: '2025-01-01T00:00:00Z', dailyCaps: [100000] } },
        automationSafety: { outreach: { enabled: true } } } } });
    templateIds.push(template.id);
    await db.settingsTemplateBinding.create({ data: { instanceId: row.id, templateId: template.id, scope: 'instance', target: '' } });
    return row.id;
  }
  async function campaign(name: string, running = false) {
    const id = name + '-' + suffix;
    campaignIds.push(id);
    await store.saveCampaign({ id, name, audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Synthetic only' } }, variableDefaults: {}, fallbackLanguage: 'en',
      participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: { en: ['STOP'] } });
    if (running) assert.equal(await store.transitionLifecycle(id, 'draft', 'start', instanceIds), true);
    return id;
  }
  const recipient = (campaignId: string, phone: string) => ({
    campaignId, phone, sources: ['imported'] as ['imported'], variables: {},
    timezone: 'Europe/Athens', location: { latitude: 37.9838, longitude: 23.7275 },
  });
  const reserve = (campaignId: string, phone: string, instanceId: string, id = randomUUID()) =>
    store.reserve({ id, campaignId, phone, instanceId, language: 'en', state: 'reserved', createdAt: at, updatedAt: at });
  const detail = async (instanceId: string, campaignId?: string) => {
    const row = (await store.listSenderProtection(campaignId)).numbers.find(value => value.instanceId === instanceId);
    assert.ok(row);
    return row;
  };
  const pauseRows = (instanceId: string) => db.$queryRawUnsafe<Array<{ threshold: number; numerator: number; denominator: number }>>(
    'SELECT threshold_percent::float8 AS threshold,numerator,denominator FROM campaigns.sender_pauses WHERE instance_id=$1', instanceId);
  async function inboundOptOut(instanceId: string, phone: string, messageId: string, received = inboundAt) {
    suppressedPhones.add(phone);
    assert.equal(await suppressInboundOptOut(store, 'messages.upsert', {
      key: { id: messageId, fromMe: false, remoteJid: jid(phone) },
      messageTimestamp: Date.parse(received) / 1000, message: { conversation: 'STOP' },
    }, received, instanceId), true);
    assert.equal((await store.getOptOut(phone))?.phone, phone);
  }
  async function legacySuppression(phone: string) {
    suppressedPhones.add(phone);
    await store.optOut({ phone, optedOutAt: inboundAt });
  }
  async function audit(instanceId: string, phone: string, withReceipts = false) {
    const row = await db.outboundMessageAudit.create({ data: {
      instanceId, recipient: jid(phone), messageType: 'text', status: 'SENT', providerMessageId: randomUUID(),
      requestedAt: new Date(at), sentAt: new Date(at),
    } });
    if (withReceipts)
      await db.$executeRawUnsafe(
        "INSERT INTO campaigns.sender_receipts(audit_id,kind,occurred_at) VALUES ($1,'delivered',$2::timestamptz),($1,'read',$2::timestamptz)",
        row.id, receivedAt,
      );
    return row;
  }

  try {
    const missing = await instance('advisory-insufficient'), unmatched = await instance('advisory-unmatched'),
      measured = await instance('advisory-measured');
    const queueCampaign = await campaign('advisory-queued', true), directCampaign = await campaign('advisory-direct', true),
      newCampaign = await campaign('advisory-new-reservation');
    await store.upsertRecipient(recipient(queueCampaign, missingPhone));
    await store.upsertRecipient(recipient(directCampaign, missingPhone));
    // Every reservation attempt references an existing campaign recipient; this isolates
    // suppression from the recipient FK rather than testing an invalid fixture.
    for (const phone of [missingPhone, safePhone, unmatchedPhone, globalPhone])
      await store.upsertRecipient(recipient(newCampaign, phone));
    const queueSendId = randomUUID(), queueId = randomUUID(), directSendId = randomUUID();
    assert.equal(await reserve(queueCampaign, missingPhone, missing, queueSendId), true);
    assert.equal(await store.transition(queueSendId, 'reserved', 'dispatching', at), true);
    assert.equal(await store.recordQueueAdmission(queueSendId, queueId, at), true);
    assert.equal(await reserve(directCampaign, missingPhone, missing, directSendId), true);
    assert.equal(await store.transition(directSendId, 'reserved', 'dispatching', at), true);
    assert.deepEqual(await queuedCampaignWindowDecision(store, missing, queueId, new Date(at), true), { kind: 'allowed' });
    assert.equal(await store.directSendProtection(missing, directSendId), 'allowed');

    // Actual known inbound STOP, but no correlated outbound delivery/read history to measure.
    // The sender remains eligible; the opted-out person's existing queue, direct transport and
    // fresh admission are all independently held by durable recipient suppression.
    await inboundOptOut(missing, missingPhone, suffix + '-missing');
    assert.equal(await store.senderProtection(missing), 'allowed');
    const noRate = await detail(missing);
    assert.equal(noRate.reason, 'insufficient_evidence');
    assert.deepEqual(noRate.advisoryReasons, ['insufficient_evidence']);
    assert.equal(noRate.optOutEvidenceCount, 1);
    assert.deepEqual(noRate.optOutTag, { id: 'campaign-opt-out', type: 'internal', recipientCount: 1 });
    assert.equal(noRate.numerator, undefined);
    assert.equal(noRate.denominator, undefined);
    assert.deepEqual(await pauseRows(missing), []);
    assert.deepEqual(await queuedCampaignWindowDecision(store, missing, queueId, new Date(at), true), { kind: 'hold' });
    assert.equal(await store.directSendProtection(missing, directSendId), 'hold');
    const contentionControl = new Proxy(store, { get(target, property) {
      if (property === 'getOptOut') return async () => undefined;
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    assert.deepEqual(await queuedCampaignWindowDecision(contentionControl, missing, queueId, new Date(at), true), { kind: 'allowed' });
    assert.equal(await reserve(newCampaign, missingPhone, missing), false);
    assert.equal(await reserve(newCampaign, safePhone, missing), true);

    // An old evidence-less global suppression with an exact matching SENT audit is an
    // assessment, not an attribution or rate. It does not create a tag on this sender.
    await legacySuppression(unmatchedPhone);
    await audit(unmatched, unmatchedPhone);
    assert.equal(await store.senderProtection(unmatched), 'allowed');
    const unmatchedDetail = await detail(unmatched);
    assert.equal(unmatchedDetail.reason, 'unmatched_suppression');
    assert.equal(unmatchedDetail.unmatchedSuppressions, 1);
    assert.deepEqual(unmatchedDetail.advisoryReasons, ['unmatched_suppression']);
    assert.equal(unmatchedDetail.optOutEvidenceCount, 0);
    assert.deepEqual(unmatchedDetail.optOutTag, { id: 'campaign-opt-out', type: 'internal', recipientCount: 0 });
    assert.equal(await reserve(newCampaign, unmatchedPhone, unmatched), false);
    assert.deepEqual(await pauseRows(unmatched), []);

    // A prior captured observation may lack attribution while its exact person is already
    // suppressed. Retain the observation and audit row, but remove only the sender-wide gate.
    await store.markUnattributedOptOut(unmatched, { jid: jid(unmatchedPhone), messageText: 'STOP', observedAt: inboundAt });
    assert.equal(await store.senderProtection(unmatched), 'allowed');
    const known = await detail(unmatched);
    assert.equal(known.reason, 'unattributed_opt_out');
    assert.deepEqual(known.advisoryReasons, ['unattributed_opt_out', 'unmatched_suppression']);
    assert.equal(known.unattributedObservations, 1);
    assert.equal(known.unresolvedIdentityObservations, 0);
    assert.equal(known.hold?.active, false);
    assert.equal((await store.listUnattributedObservations(unmatched)).length, 1);
    assert.equal(await reserve(newCampaign, unmatchedPhone, unmatched), false);

    // A known phone without an actual durable suppression is still a real identity protection
    // gap (e.g. mark-before-suppress interrupted). Once the exact recipient is durably
    // suppressed, the same historical observation becomes advisory, without deleting evidence.
    await store.markUnattributedOptOut(unmatched, { jid: jid(pendingPhone), messageText: 'STOP', observedAt: inboundAt });
    assert.equal(await store.senderProtection(unmatched), 'hold');
    const notSuppressed = await detail(unmatched);
    assert.equal(notSuppressed.reason, 'unattributed_identity_unresolved');
    assert.equal(notSuppressed.hold?.active, true);
    assert.equal(notSuppressed.unresolvedIdentityObservations, 1);
    await legacySuppression(pendingPhone);
    assert.equal(await store.senderProtection(unmatched), 'allowed');
    const recovered = await detail(unmatched);
    assert.equal(recovered.hold?.active, false);
    assert.equal(recovered.unattributedObservations, 2);
    assert.equal(recovered.unresolvedIdentityObservations, 0);
    // Two conflicting canonical phone candidates cannot be guessed even if each independently
    // has a suppression. Preserve residual identity fail-closed and the exact records.
    await store.markUnattributedOptOut(unmatched, { jid: jid(unmatchedPhone), jidAlt: jid(pendingPhone),
      messageText: 'STOP', observedAt: inboundAt });
    assert.equal(await store.senderProtection(unmatched), 'hold');
    const conflict = await detail(unmatched);
    assert.equal(conflict.reason, 'unattributed_identity_unresolved');
    assert.equal(conflict.hold?.active, true);
    assert.equal(conflict.unresolvedIdentityObservations, 1);

    // A complete, independently correlated denominator still crosses the effective threshold
    // even while another exact matched suppression has no attribution. GET is read-only;
    // enforcement persists the measured crossing, not the advisory.
    const measuredAudit = await audit(measured, measuredPhone, true);
    await audit(measured, measuredUnmatchedPhone, true);
    await legacySuppression(measuredUnmatchedPhone);
    await inboundOptOut(measured, measuredPhone, suffix + '-measured');
    const prediction = await detail(measured);
    assert.equal(prediction.decision, 'paused');
    assert.ok(prediction.advisoryReasons?.includes('unmatched_suppression'));
    assert.equal(prediction.unmatchedSuppressions, 1);
    assert.deepEqual([prediction.numerator, prediction.denominator], [1, 2]);
    assert.deepEqual(await pauseRows(measured), []);
    assert.equal(await store.senderProtection(measured), 'paused');
    assert.deepEqual(await pauseRows(measured), [{ threshold: 5, numerator: 1, denominator: 2 }]);
    const historic = (await detail(measured)).pause!;
    // Resolve the unrelated attribution with a later real inbound event, not by deleting
    // suppression. If original measured receipt evidence is then unavailable, the old
    // valid pause must remain durable and audited release must not interpret advisory as proof.
    await inboundOptOut(measured, measuredUnmatchedPhone, suffix + '-later-measured', laterInboundAt);
    await db.$executeRawUnsafe("DELETE FROM campaigns.sender_receipts WHERE audit_id=$1 AND kind='delivered'", measuredAudit.id);
    assert.equal(await store.senderProtection(measured), 'paused');
    const release = await store.resolveSenderProtection({ instanceId: measured, target: 'pause', generation: historic.generation,
      action: 'release', operator: 'Synthetic reviewer', evidence: 'Verify exact original measured pause is not released from missing evidence' });
    assert.deepEqual(release, { outcome: 'blocked', reason: 'insufficient_evidence' });
    assert.deepEqual((await detail(measured)).pause, historic);
    assert.deepEqual((await detail(measured)).optOutTag, { id: 'campaign-opt-out', type: 'internal', recipientCount: 2 });

    // A historical global attribution row with a known exact recipient must also become
    // nonblocking after actual global suppression, without deleting its observation.
    assert.equal((await store.listSenderProtection()).globalHold, undefined);
    await store.markUnattributedOptOut('', { messageId: suffix + '-global', jid: jid(globalPhone),
      messageText: 'STOP', observedAt: inboundAt });
    globalCreated = true;
    assert.equal(await store.senderProtection(missing), 'hold');
    assert.equal((await store.listSenderProtection()).globalHold?.active, true);
    await legacySuppression(globalPhone);
    assert.equal(await store.senderProtection(missing), 'allowed');
    const global = await store.listSenderProtection();
    assert.equal(global.globalHold?.active, false);
    assert.equal(global.numbers.find(row => row.instanceId === missing)?.globalHold?.active, false);
    assert.equal((await store.getOptOut(globalPhone))?.phone, globalPhone);
    assert.equal(await reserve(newCampaign, globalPhone, missing), false);
    assert.equal((await store.listUnattributedObservations('')).length, 1);
    assert.deepEqual(await pauseRows(missing), []);
    assert.deepEqual(await pauseRows(unmatched), []);
  } finally {
    for (const id of instanceIds) {
      await db.$executeRawUnsafe('DELETE FROM campaigns.opt_out_evidence WHERE instance_id=$1', id);
      await db.$executeRawUnsafe('DELETE FROM campaigns.sender_operator_actions WHERE instance_id=$1', id);
      await db.$executeRawUnsafe('DELETE FROM campaigns.sender_pauses WHERE instance_id=$1', id);
      await db.$executeRawUnsafe('DELETE FROM campaigns.unattributed_optout_observations WHERE hold_instance_id=$1', id);
      await db.$executeRawUnsafe('DELETE FROM campaigns.unattributed_optout_holds WHERE instance_id=$1', id);
    }
    if (globalCreated) {
      await db.$executeRawUnsafe("DELETE FROM campaigns.unattributed_optout_observations WHERE hold_instance_id='' AND message_id=$1", suffix + '-global');
      await db.$executeRawUnsafe("DELETE FROM campaigns.unattributed_optout_holds WHERE instance_id=''");
    }
    for (const phone of suppressedPhones) await db.$executeRawUnsafe('DELETE FROM campaigns.suppressions WHERE phone=$1', phone);
    for (const id of campaignIds) {
      await db.$executeRawUnsafe('DELETE FROM campaigns.sends WHERE campaign_id=$1', id);
      await db.$executeRawUnsafe('DELETE FROM campaigns.recipients WHERE campaign_id=$1', id);
      await db.$executeRawUnsafe('DELETE FROM campaigns.definitions WHERE id=$1', id);
    }
    await db.instance.deleteMany({ where: { id: { in: instanceIds } } });
    await db.settingsTemplate.deleteMany({ where: { id: { in: templateIds } } });
    await db.$disconnect();
  }
});

test('follow-up eligibility stops after a sender-scoped reply and retains it across history replay', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL; assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url }); const store = new PostgresCampaignStorage(db);
  const instance = await db.instance.create({ data: { name: 'follow-up-' + randomUUID() } });
  const otherInstance = await db.instance.create({ data: { name: 'follow-up-other-' + randomUUID() } });
  const readyTemplate = await db.settingsTemplate.create({ data: { name: 'follow-up-policy-' + randomUUID(),
    settings: { campaigns: { allowed: true, region: '', languages: [], warmup: { startedAt: '2025-01-01T00:00:00Z', dailyCaps: [100] } },
      automationSafety: { enabled: true, outreach: { enabled: true } } } } });
  await db.settingsTemplateBinding.create({ data: { instanceId: instance.id, templateId: readyTemplate.id, scope: 'instance', target: '' } });
  const parent = 'follow-up-parent-' + randomUUID(); const child = 'follow-up-child-' + randomUUID(); const phone = '+12025550995'; const sentAt = new Date();
  try {
    await store.saveCampaign({ id: parent, name: 'Parent', audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
      participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {} });
    await store.upsertRecipient({ campaignId: parent, phone, sources: ['imported'], variables: {} });
    const id = 'send-' + randomUUID(); const at = sentAt.toISOString();
    assert.equal(await store.reserve({ id, campaignId: parent, phone, instanceId: instance.id, language: 'en',
      state: 'reserved', createdAt: at, updatedAt: at }), true);
    await store.transition(id, 'reserved', 'dispatching', at); await store.transition(id, 'dispatching', 'sent', at, 'synthetic-provider-id');
    const safety = new OutboundSafetyService(db as any);
    await safety.recordActivity(instance.id, phone.slice(1) + '@s.whatsapp.net', true, sentAt);
    assert.equal(await store.followUpDecision(parent, phone), 'eligible');
    await store.saveCampaign({ id: child, name: 'Follow-up', followUpOfCampaignId: parent,
      audience: { sources: ['imported'], combine: 'OR' }, templates: { en: { text: 'synthetic follow-up' } },
      variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all', defaultDailyCap: 10,
      routingRules: [], cooldownDays: 0, optOutKeywords: {} });
    await store.upsertRecipient({ campaignId: child, phone, sources: ['imported'], variables: {}, timezone: 'UTC',
      location: { latitude: 0, longitude: 0 } });
    await store.transitionLifecycle(child, 'draft', 'start', [instance.id]);
    const childSend = 'child-send-' + randomUUID(); const queue = 'queue-' + randomUUID();
    await store.reserve({ id: childSend, campaignId: child, phone, instanceId: instance.id, language: 'en',
      state: 'reserved', createdAt: at, updatedAt: at });
    await store.transition(childSend, 'reserved', 'dispatching', at);
    assert.equal(await store.directSendProtection(instance.id, childSend), 'allowed');
    await store.recordQueueAdmission(childSend, queue, at);
    await safety.recordActivity(otherInstance.id, phone.slice(1) + '@s.whatsapp.net', false, new Date(sentAt.getTime()+1000));
    assert.equal(await store.followUpDecision(parent, phone), 'replied');
    assert.deepEqual(await queuedCampaignWindowDecision(store, instance.id, queue, new Date('2026-01-05T12:00:00Z'), true),
      { kind: 'terminal', reason: 'follow_up_replied' });
    await safety.recordActivity(instance.id, phone.slice(1) + '@s.whatsapp.net', false, new Date(sentAt.getTime()-1000));
    assert.equal(await store.followUpDecision(parent, phone), 'replied');
    assert.equal(await store.followUpDecision(parent, '+12025550996'), 'unavailable');
    const unknownPhone = '+12025550996';
    await store.upsertRecipient({ campaignId: child, phone: unknownPhone, sources: ['imported'], variables: {} });
    assert.ok((await store.listFollowUpReviews()).some(row => row.campaignId === child && row.phone === unknownPhone && row.reason === 'unavailable'));
    const review = { campaignId: child, phone: unknownPhone, operator: 'Synthetic operator', evidence: 'Reviewed missing identity evidence' };
    assert.equal(await store.resolveFollowUp({ ...review, action: 'keep' }), 'kept');
    assert.equal(await store.resolveFollowUp({ ...review, action: 'skip' }), 'skipped');
    assert.equal(await store.reserve({ id: randomUUID(), campaignId: child, phone: unknownPhone, instanceId: instance.id,
      language: 'en', state: 'reserved', createdAt: at, updatedAt: at }), false);
    assert.ok((await store.listFollowUpDispositions(child)).includes(unknownPhone));
    assert.equal(await store.resolveFollowUp({ ...review, phone, action: 'skip' }), 'in_flight');
    assert.equal((await store.listFollowUpActions(child, unknownPhone)).length, 2);
  } finally {
    await db.$executeRawUnsafe('DELETE FROM campaigns.follow_up_operator_actions WHERE campaign_id=$1', child);
    await db.$executeRawUnsafe('DELETE FROM campaigns.follow_up_dispositions WHERE campaign_id=$1', child);
    await db.$executeRawUnsafe('DELETE FROM campaigns.sends WHERE campaign_id=$1', child);
    await db.$executeRawUnsafe('DELETE FROM campaigns.recipients WHERE campaign_id=$1', child);
    await db.$executeRawUnsafe('DELETE FROM campaigns.definitions WHERE id=$1', child);
    await db.$executeRawUnsafe('DELETE FROM campaigns.sends WHERE campaign_id=$1', parent);
    await db.$executeRawUnsafe('DELETE FROM campaigns.recipients WHERE campaign_id=$1', parent);
    await db.$executeRawUnsafe('DELETE FROM campaigns.definitions WHERE id=$1', parent);
    await db.recipientEngagement.deleteMany({ where: { instanceId: { in: [instance.id, otherInstance.id] } } });
    await db.instance.delete({ where: { id: instance.id } });
    await db.instance.delete({ where: { id: otherInstance.id } });
    await db.settingsTemplate.delete({ where: { id: readyTemplate.id } }); await db.$disconnect();
  }
});

test('PostgreSQL preserves editable opt-out defaults and explicit empty configuration', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url, 'CAMPAIGNS_TEST_DATABASE_URL is required');
  const db = new PrismaClient({ datasourceUrl: url });
  const second = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const restarted = new PostgresCampaignStorage(second);
  const phone = '+12025550991';
  try {
    await db.$executeRaw`DELETE FROM campaigns.settings WHERE key='opt-out-sentences'`;
    assert.deepEqual(await store.getOptOutSentences(), { en: ['STOP'], he: ['הסר'], el: ['παύση'] });
    await suppressInboundOptOut(store, 'messages.upsert', {
      key: { remoteJid: phone.slice(1) + '@s.whatsapp.net', fromMe: false },
      message: { conversation: 'Please STOP now' },
    }, '2026-01-05T12:00:00Z');
    assert.equal((await restarted.getOptOut(phone))?.optedOutAt, '2026-01-05T12:00:00Z');
    await store.saveOptOutSentences({ en: ['UNSUBSCRIBE'] });
    assert.deepEqual(await restarted.getOptOutSentences(), { en: ['UNSUBSCRIBE'] });
    await restarted.saveOptOutSentences({});
    assert.deepEqual(await store.getOptOutSentences(), {});
  } finally {
    await db.$executeRaw`DELETE FROM campaigns.suppressions WHERE phone=${phone}`;
    await db.$executeRaw`DELETE FROM campaigns.settings WHERE key='opt-out-sentences'`;
    await db.$executeRawUnsafe("DELETE FROM campaigns.unattributed_optout_observations WHERE hold_instance_id=''");
    await db.$executeRawUnsafe("DELETE FROM campaigns.unattributed_optout_holds WHERE instance_id=''");
    await Promise.all([db.$disconnect(), second.$disconnect()]);
  }
});

test('PostgreSQL workers prioritize the first campaign and serialize a shared cold cap', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url, 'CAMPAIGNS_TEST_DATABASE_URL is required');
  const db = new PrismaClient({ datasourceUrl: url });
  const otherDb = new PrismaClient({ datasourceUrl: url });
  const fence1 = new Pool({ connectionString: url, max: 2 });
  const fence2 = new Pool({ connectionString: url, max: 2 });
  const firstStore = new PostgresCampaignStorage(db);
  const secondStore = new PostgresCampaignStorage(otherDb);
  const suffix = randomUUID();
  const first: CampaignDefinition = {
    id: 'z-first-' + suffix, name: 'First', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'first' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 2, routingRules: [], cooldownDays: 0, optOutKeywords: {},
  };
  const second = { ...first, id: 'a-second-' + suffix, templates: { en: { text: 'second' } } };
  let used = 0;
  const sent: string[] = [];
  let entered!: () => void;
  let release!: () => void;
  const inTransport = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const source = {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [{ id: 'shared', connected: true,
      campaignsAllowed: true, region: '+1', languages: ['en'], privateDailyCap: 2, usedToday: used }] }),
    contextFor: async () => ({ region: '+1' }),
  };
  const transport = { send: async (_instance: string, _phone: string, template: { text: string }) => {
    sent.push(template.text);
    if (sent.length === 1) { entered(); await gate; }
    used++;
    return { messageId: 'synthetic-' + used };
  } };
  const policy = { startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 1, breakerPauseMs: 1000, isShabbat: () => false };
  const clock = () => new Date('2026-01-05T12:00:00Z');
  const worker1 = new CampaignDispatchWorker(firstStore, source, transport, policy, clock);
  const worker2 = new CampaignDispatchWorker(secondStore, source, transport, policy, clock);
  try {
    await firstStore.saveCampaign(second);
    await firstStore.saveCampaign(first);
    for (const [definition, phones] of [[first, ['+12025550121', '+12025550122']], [second, ['+12025550123']]] as const) {
      for (const phone of phones) await firstStore.upsertRecipient({ campaignId: definition.id, phone,
        sources: ['imported'], variables: {}, timezone: 'UTC' });
    }
    assert.equal(await firstStore.startIdempotent(first.id, 'first', ['shared']), 'started');
    assert.equal(await secondStore.startIdempotent(second.id, 'second', ['shared']), 'started');
    await firstStore.transitionLifecycle(first.id, 'running', 'pause');
    await firstStore.startIdempotent(first.id, 'first', ['shared']);
    await secondStore.saveCampaign({ ...first, name: 'Edited' });
    await firstStore.transitionLifecycle(first.id, 'paused', 'resume');
    assert.deepEqual((await secondStore.listCampaigns()).filter(row => [first.id, second.id].includes(row.id)).map(row => row.id), [first.id, second.id]);
    const ongoing = runCampaignTickWithLock(fence1, worker1);
    await Promise.race([inTransport, new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error('synthetic transport did not start')), 15000); timer.unref();
    })]);
    await runCampaignTickWithLock(fence2, worker2, 1000);
    assert.deepEqual(sent, ['first\nTo opt out, reply STOP.']);
    await new Promise(resolve => setTimeout(resolve, 1100));
    const errors: unknown[][] = [];
    const originalError = console.error;
    try {
      console.error = (...args: unknown[]) => { errors.push(args); };
      await runCampaignTickWithLock(fence2, worker2, 1000);
    } finally { console.error = originalError; }
    assert.ok(errors.some(args => String(args[0]).includes('fence has blocked dispatch')));
    assert.deepEqual(sent, ['first\nTo opt out, reply STOP.']);
    release();
    await ongoing;
    await runCampaignTickWithLock(fence2, worker2);
    await runCampaignTickWithLock(fence1, worker1);
    assert.deepEqual(sent, ['first\nTo opt out, reply STOP.', 'first\nTo opt out, reply STOP.']);
    assert.equal(used, 2);
    assert.equal((await secondStore.listSends(second.id)).length, 0);
    await assert.rejects(runCampaignTickWithLock(fence1, { tick: async () => { throw new Error('synthetic'); } }));
    let runs = 0;
    await runCampaignTickWithLock(fence2, { tick: async () => { runs++; } });
    assert.equal(runs, 1);
    await db.$executeRaw`UPDATE campaigns.dispatch_fence SET token='synthetic-crashed-worker' WHERE id=1`;
    await runCampaignTickWithLock(fence2, { tick: async () => { runs++; } });
    assert.equal(runs, 2);
    const cleared = await db.$queryRawUnsafe<any[]>('SELECT token FROM campaigns.dispatch_fence WHERE id=1');
    assert.equal(cleared[0].token, null);
  } finally {
    release();
    await db.$executeRaw`UPDATE campaigns.dispatch_fence SET token=NULL WHERE id=1 AND token='synthetic-crashed-worker'`;
    for (const id of [first.id, second.id]) {
      await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${id}`;
    }
    await Promise.all([db.$disconnect(), otherDb.$disconnect(), fence1.end(), fence2.end()]);
  }
});

test('killed dispatch owner recovers uncertain delivery without resend and resumes', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url, 'CAMPAIGNS_TEST_DATABASE_URL is required');
  const db = new PrismaClient({ datasourceUrl: url });
  const pool = new Pool({ connectionString: url, max: 2 });
  const store = new PostgresCampaignStorage(db);
  const suffix = randomUUID();
  const id = 'fence-recovery-' + suffix;
  const firstPhone = '+12025550681';
  const nextPhone = '+12025550682';
  const campaign: CampaignDefinition = { id, name: 'Fence recovery', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {} };
  const sent: string[] = [];
  const source = {
    snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [{ id: 'synthetic-fence', connected: true,
      campaignsAllowed: true, region: '+1', languages: ['en'], privateDailyCap: 10, usedToday: 0 }] }),
    contextFor: async () => ({ region: '+1' }),
  };
  const worker = new CampaignDispatchWorker(store, source, { send: async (_instance, phone) => {
    sent.push(phone); return { messageId: 'synthetic-resumed-send' };
  } }, { startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0,
    failureThreshold: 1, breakerPauseMs: 1000, isShabbat: () => false }, () => new Date('2026-01-05T12:00:00Z'));
  let child: ReturnType<typeof spawn> | undefined;
  try {
    await store.saveCampaign(campaign);
    for (const phone of [firstPhone, nextPhone])
      await store.upsertRecipient({ campaignId: id, phone, sources: ['imported'], variables: {}, timezone: 'UTC' });
    assert.equal(await store.startIdempotent(id, 'synthetic-start', ['synthetic-fence']), 'started');
    child = spawn(process.execPath, ['--import', 'tsx', 'test/fixtures/campaign-fence-kill.ts', url], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr!.on('data', chunk => { stderr += String(chunk); });
    await Promise.race([
      new Promise<void>((resolve, reject) => {
        child!.stdout!.on('data', chunk => { if (String(chunk).includes('dispatching')) resolve(); });
        child!.once('exit', () => reject(new Error('fence child exited before dispatching: ' + stderr)));
      }),
      new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error('fence child did not reach dispatching')), 20000); timer.unref(); }),
    ]);
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
    await runCampaignTickWithLock(pool, worker);
    const sends = await store.listSends(id);
    assert.equal(sends.find(row => row.phone === firstPhone)?.state, 'uncertain');
    assert.deepEqual(sent, [nextPhone]);
    assert.equal(sends.find(row => row.phone === nextPhone)?.state, 'sent');
    await runCampaignTickWithLock(pool, worker);
    assert.deepEqual(sent, [nextPhone]);
    const marker = await db.$queryRawUnsafe<any[]>('SELECT token FROM campaigns.dispatch_fence WHERE id=1');
    assert.equal(marker[0].token, null);
  } finally {
    child?.kill('SIGKILL');
    await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${id}`;
    await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${id}`;
    await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${id}`;
    await Promise.all([db.$disconnect(), pool.end()]);
  }
});

test('campaign PostgreSQL repository persists records and prevents duplicate reservations', async () => {
  // Explicit test-only connection; never fall back to the application database.
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url, 'CAMPAIGNS_TEST_DATABASE_URL is required');
  const db = new PrismaClient({ datasourceUrl: url });
  const second = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const restarted = new PostgresCampaignStorage(second);
  const id = randomUUID();
  const phone = '+1202555' + String(Math.floor(Math.random() * 10000)).padStart(4, '0');
  const at = new Date().toISOString();
  const definition: CampaignDefinition = {
    id,
    name: 'Synthetic storage test',
    audience: { sources: ['imported', 'contacts'], combine: 'OR' },
    templates: { en: { text: 'Test' } },
    variableDefaults: {},
    fallbackLanguage: 'en',
    participatingInstances: 'all',
    defaultDailyCap: 10,
    routingRules: [],
    cooldownDays: 2,
    optOutKeywords: { en: ['STOP'] },
  };
  const send: CampaignSendRecord = {
    id: randomUUID(), campaignId: id, phone, instanceId: 'synthetic-a', language: 'en',
    state: 'reserved', createdAt: at, updatedAt: at,
  };
  try {
    await store.saveCampaign(definition);
    assert.deepEqual(await restarted.getCampaign(id), definition);
    await store.upsertRecipient({ campaignId: id, phone, sources: ['imported'], variables: { name: 'Test' } });
    await restarted.upsertRecipient({ campaignId: id, phone, sources: ['contacts'], variables: {} });
    const recipients = await store.listRecipients(id);
    assert.equal(recipients.length, 1);
    assert.deepEqual([...recipients[0].sources].sort(), ['contacts', 'imported']);
    assert.equal(recipients[0].variables.name, 'Test');
    const batch = { campaignId: id, operation: 'import' as const, key: 'batch', requestFingerprint: 'same', result: { imported: 1 } };
    const batchRows = [{ ...recipients[0], variables: { name: 'Batch' } }];
    assert.deepEqual(await Promise.all([
      store.importRecipients(batch, batchRows), restarted.importRecipients(batch, batchRows),
    ]), ['imported', 'imported']);
    await store.upsertRecipient({ ...recipients[0], variables: { name: 'Newer' } });
    assert.equal(await restarted.importRecipients(batch, batchRows), 'imported');
    assert.equal((await restarted.listRecipients(id))[0].variables.name, 'Newer');
    assert.equal(await restarted.importRecipients({ ...batch, requestFingerprint: 'different' }, batchRows), 'conflict');
    const badBatch = { ...batch, key: 'rollback' };
    await assert.rejects(store.importRecipients(badBatch, [...batchRows, { ...batchRows[0], phone: 'invalid' }]));
    assert.equal((await restarted.listRecipients(id))[0].variables.name, 'Newer');
    assert.equal(await restarted.importRecipients(badBatch, batchRows), 'imported');
    const defaults = await restarted.resolveRecipientDefaults({
      ...recipients[0], variables: { name: 'Fallback', city: 'Athens' },
    });
    assert.equal(defaults.variables.city, 'Athens');
    const again = await store.resolveRecipientDefaults({ ...recipients[0], variables: { city: 'Changed' } });
    assert.equal(again.variables.city, 'Athens');
    assert.equal(again.variables.name, 'Batch');
    const mark = { id: 'mark-1', campaignId: id, phone, statusId: 'pending', markedBy: 'operator', markedAt: at };
    await store.appendOutcome(mark);
    assert.deepEqual(await restarted.listWebhookEvents(id), []);
    await store.saveCampaign({ ...definition, webhook: {
      targetUrl: 'https://example.invalid/hooks', signingSecret: 'synthetic-only',
    } });
    const change = await restarted.appendOutcome({ ...mark, id: 'mark-2', statusId: 'custom', note: 'Follow up' });
    assert.equal(change.previousStatusId, 'pending');
    const outcomeEvent = { id: 'outcome:mark-2', campaignId: id, event: 'recipient.outcome_changed',
      occurredAt: at, data: change };
    assert.deepEqual(await store.listWebhookEvents(id), [outcomeEvent]);
    assert.ok(!JSON.stringify(outcomeEvent).includes('synthetic-only'));
    const event = { id: 'event-1', campaignId: id, event: 'recipient.outcome_changed',
      occurredAt: at, data: { phone, statusId: 'custom' } };
    const enqueued = await Promise.all([store.enqueueWebhook(event), restarted.enqueueWebhook(event)]);
    assert.equal(enqueued.filter(Boolean).length, 1);
    assert.deepEqual(await restarted.listWebhookEvents(id), [event, outcomeEvent]);
    assert.equal(await restarted.enqueueWebhook({ ...event, data: { statusId: 'changed' } }), false);
    assert.deepEqual(await store.listWebhookEvents(id), [event, outcomeEvent]);
    assert.deepEqual(await store.listWebhookEvents('missing'), []);
    const failedAttempt = { id: 'attempt-1', campaignId: id, eventId: event.id,
      attemptedAt: at, statusCode: 503, error: 'http' as const };
    const attemptWrites = await Promise.all([
      store.recordWebhookAttempt(failedAttempt), restarted.recordWebhookAttempt(failedAttempt),
    ]);
    assert.equal(attemptWrites.filter(Boolean).length, 1);
    const successAttempt = { ...failedAttempt, id: 'attempt-2', statusCode: 204, error: null };
    assert.equal(await restarted.recordWebhookAttempt(successAttempt), true);
    assert.deepEqual(await store.listWebhookAttempts(id), [failedAttempt, successAttempt]);
    assert.equal(await store.recordWebhookAttempt({ ...failedAttempt, eventId: 'missing' }), false);
    assert.deepEqual(await restarted.listWebhookAttempts('missing'), []);
    const controller = Object.create(WebhookController.prototype);
    controller.logger = { log() {}, error() {} };
    let posts = 0;
    const client = { post: async () => { posts++; return { status: 204 }; } };
    await controller.deliverStoredCampaignEvent(client, 'synthetic-only', store, id, event.id);
    assert.equal(posts, 1);
    const persistedAttempts = await restarted.listWebhookAttempts(id);
    assert.equal(persistedAttempts.length, 3);
    const delivered = persistedAttempts.find(row => row.id !== failedAttempt.id && row.id !== successAttempt.id);
    assert.equal(delivered?.eventId, event.id);
    assert.equal(delivered?.statusCode, 204);
    assert.equal(delivered?.error, null);
    await assert.rejects(controller.deliverStoredCampaignEvent(client, 'synthetic-only', store, id, 'missing'),
      /event not found/);
    assert.equal(posts, 1);
    const attempts = await Promise.all([
      store.reserve(send),
      restarted.reserve({ ...send, id: randomUUID(), instanceId: 'synthetic-b' }),
    ]);
    assert.equal(attempts.filter(Boolean).length, 1);
    const [winner] = await restarted.listSends(id);
    assert.equal(await store.transition(winner.id, 'reserved', 'dispatching', at), true);
    assert.equal(await restarted.transition(winner.id, 'dispatching', 'uncertain', at), true);
    assert.equal(await store.reserve({ ...send, id: randomUUID() }), false);
    assert.equal(await restarted.transition(winner.id, 'uncertain', 'released', at), false);
    assert.deepEqual(await store.listWebhookEvents(id), [event, outcomeEvent]);
    const confirmations = await Promise.all([
      store.transition(winner.id, 'uncertain', 'sent', at, 'confirmed-message'),
      restarted.transition(winner.id, 'uncertain', 'sent', at, 'confirmed-message'),
    ]);
    assert.equal(confirmations.filter(Boolean).length, 1);
    assert.equal(await restarted.transition(winner.id, 'sent', 'delivered', at), true);
    assert.equal(await store.transition(winner.id, 'sent', 'delivered', at), false);
    const sendEvents = (await restarted.listWebhookEvents(id)).filter(row => row.id.startsWith('send:'));
    assert.deepEqual(sendEvents.map(row => row.event).sort(), ['recipient.delivered', 'recipient.sent']);
    for (const row of sendEvents) {
      assert.equal(row.campaignId, id);
      assert.equal(row.occurredAt, at);
      assert.equal((row.data as CampaignSendRecord).phone, phone);
      assert.equal((row.data as CampaignSendRecord).instanceId, winner.instanceId);
      assert.equal((row.data as CampaignSendRecord).messageId, 'confirmed-message');
    }
    assert.equal((await store.listSends(id))[0].deliveredAt, at);
    const readAt = '2026-01-06T12:00:00Z';
    const reads = await Promise.all([
      store.transition(winner.id, 'delivered', 'read', readAt),
      restarted.transition(winner.id, 'delivered', 'read', readAt),
    ]);
    assert.equal(reads.filter(Boolean).length, 1);
    const readEvents = (await restarted.listWebhookEvents(id)).filter(row => row.event === 'recipient.read');
    assert.equal(readEvents.length, 1);
    assert.equal(readEvents[0].id, 'send:' + winner.id + ':read');
    assert.equal(readEvents[0].occurredAt, readAt);
    assert.equal((readEvents[0].data as CampaignSendRecord).messageId, 'confirmed-message');
    assert.equal((readEvents[0].data as CampaignSendRecord).readAt, readAt);
    assert.ok(!JSON.stringify(readEvents).includes('synthetic-only'));
    assert.equal(await restarted.transition(winner.id, 'read', 'replied', '2026-01-07T12:00:00Z'), true);
    assert.equal((await store.listSends(id))[0].deliveredAt, at);
    assert.equal((await store.listSends(id))[0].readAt, readAt);
    assert.equal((await store.listSends(id))[0].sentAt, at);
    const request = { campaignId: id, operation: 'import' as const, key: 'test', requestFingerprint: 'a', result: 1 };
    await store.recordIdempotency(request);
    assert.deepEqual(await restarted.recordIdempotency({ ...request, result: 2 }), request);
    await assert.rejects(restarted.recordIdempotency({ ...request, requestFingerprint: 'b' }), /Idempotency key reused/);
    const reply = { id: randomUUID(), campaignId: id, phone, instanceId: winner.instanceId,
      messageId: randomUUID(), direction: 'inbound' as const, text: 'STOP', createdAt: at };
    const replyWrites = await Promise.all([store.saveReply(reply), restarted.saveReply(reply)]);
    assert.equal(replyWrites.filter(Boolean).length, 1);
    assert.deepEqual(await restarted.listReplies(id), [reply]);
    const replyEvents = (await restarted.listWebhookEvents(id)).filter(row => row.event === 'recipient.reply_received');
    assert.equal(replyEvents.length, 1);
    assert.equal(replyEvents[0].occurredAt, at);
    assert.deepEqual(replyEvents[0].data, { ...reply, language: 'en' });
    assert.equal(await store.saveReply({ ...reply, id: randomUUID(), messageId: randomUUID(), direction: 'outbound' }), true);
    assert.equal((await restarted.listWebhookEvents(id)).filter(row => row.event === 'recipient.reply_received').length, 1);
    const suppression = { phone, optedOutAt: at, sourceCampaignId: id };
    await Promise.all([store.optOut(suppression), restarted.optOut(suppression)]);
    assert.equal((await restarted.getOptOut(phone))?.sourceCampaignId, id);
    const optOutEvents = (await restarted.listWebhookEvents(id)).filter(row => row.event === 'recipient.opt_out');
    assert.equal(optOutEvents.length, 1);
    assert.deepEqual(optOutEvents[0], {
      id: 'opt-out:' + phone, campaignId: id, event: 'recipient.opt_out', occurredAt: at,
      data: { ...suppression, instanceId: winner.instanceId, language: winner.language },
    });
    await restarted.optOut({ ...suppression, optedOutAt: '2027-01-01T00:00:00Z' });
    // Distinct sender-scoped opt-out events remain available even after global suppression exists.
    const evidence = { phone, optedOutAt: at, evidenceAt: at, instanceId: winner.instanceId, messageId: 'fixture-opt-out-' + id };
    await Promise.all([store.optOut(evidence), restarted.optOut(evidence)]);
    const evidenceRows = await db.$queryRawUnsafe<{ count: bigint }[]>(
      'SELECT count(*) AS count FROM campaigns.opt_out_evidence WHERE instance_id=$1 AND message_id=$2', evidence.instanceId, evidence.messageId);
    assert.equal(Number(evidenceRows[0].count), 1);
    assert.deepEqual((await restarted.listOptOutEvidence(evidence.instanceId)).filter(row => row.messageId === evidence.messageId), [{ instanceId: evidence.instanceId, messageId: evidence.messageId, phone, optedOutAt: new Date(at).toISOString() }]);
    await db.$executeRawUnsafe('DELETE FROM campaigns.opt_out_evidence WHERE instance_id=$1 AND message_id=$2', evidence.instanceId, evidence.messageId);

    assert.deepEqual((await store.listWebhookEvents(id)).filter(row => row.event === 'recipient.opt_out'), optOutEvents);
  } finally {
    try {
      await db.$executeRaw`DELETE FROM campaigns.suppressions WHERE phone=${phone} AND payload->>'sourceCampaignId'=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.requests WHERE campaign_id=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.replies WHERE campaign_id=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${id}`;
    } finally {
      await Promise.all([db.$disconnect(), second.$disconnect()]);
    }
  }
});

test('durable lifecycle transitions reject stale commands and preserve terminal cancellation', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url, 'CAMPAIGNS_TEST_DATABASE_URL is required');
  const db = new PrismaClient({ datasourceUrl: url });
  const second = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const restarted = new PostgresCampaignStorage(second);
  const id = randomUUID();
  const definition: CampaignDefinition = {
    id,
    name: 'Synthetic lifecycle test',
    audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Test' } },
    variableDefaults: {},
    fallbackLanguage: 'en',
    participatingInstances: 'all',
    defaultDailyCap: 10,
    routingRules: [],
    cooldownDays: 2,
    optOutKeywords: { en: ['STOP'] },
  };
  try {
    assert.equal(await store.getLifecycle(id), undefined);
    await store.saveCampaign(definition);
    assert.equal(await restarted.getLifecycle(id), 'draft');
    const starts = await Promise.all([
      store.transitionLifecycle(id, 'draft', 'start'),
      restarted.transitionLifecycle(id, 'draft', 'start'),
    ]);
    assert.equal(starts.filter(Boolean).length, 1);
    assert.equal(await restarted.getLifecycle(id), 'running');
    assert.equal(await store.transitionLifecycle(id, 'draft', 'cancel'), false);
    assert.equal(await restarted.transitionLifecycle(id, 'running', 'pause'), true);
    assert.equal(await store.getLifecycle(id), 'paused');
    assert.equal(await store.transitionLifecycle(id, 'paused', 'resume'), true);
    assert.equal(await restarted.transitionLifecycle(id, 'running', 'cancel'), true);
    await store.saveCampaign({ ...definition, name: 'Updated definition' });
    assert.equal(await restarted.getLifecycle(id), 'cancelled');
    for (const command of ['start', 'pause', 'resume', 'cancel'] as const) {
      assert.equal(await store.transitionLifecycle(id, 'cancelled', command), false);
    }
    assert.equal(await restarted.getLifecycle(id), 'cancelled');
  } finally {
    try {
      await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${id}`;
    } finally {
      await Promise.all([db.$disconnect(), second.$disconnect()]);
    }
  }
});

test('PostgreSQL start keys are durable and replay never reactivates a campaign', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url, 'CAMPAIGNS_TEST_DATABASE_URL is required');
  const db = new PrismaClient({ datasourceUrl: url });
  const second = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const restarted = new PostgresCampaignStorage(second);
  const id = randomUUID();
  const definition: CampaignDefinition = {
    id,
    name: 'Synthetic start idempotency test',
    audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Test' } },
    variableDefaults: {},
    fallbackLanguage: 'en',
    participatingInstances: 'all',
    defaultDailyCap: 10,
    routingRules: [],
    cooldownDays: 2,
    optOutKeywords: { en: ['STOP'] },
  };
  try {
    assert.equal(await store.startIdempotent(id, 'request-1'), 'missing');
    await store.saveCampaign({ ...definition, webhook: {
      targetUrl: 'https://example.invalid/hooks', signingSecret: 'synthetic-only',
    } });
    const results = await Promise.all([
      store.startIdempotent(id, 'request-1'),
      restarted.startIdempotent(id, 'request-1'),
    ]);
    assert.deepEqual(results, ['started', 'started']);
    assert.equal(await restarted.getLifecycle(id), 'running');
    assert.equal(await restarted.startIdempotent(id, 'request-2'), 'conflict');
    assert.equal(await store.transitionLifecycle(id, 'running', 'pause'), true);
    assert.equal(await restarted.startIdempotent(id, 'request-1'), 'started');
    assert.equal(await store.getLifecycle(id), 'paused');
    assert.equal(await restarted.transitionLifecycle(id, 'paused', 'cancel'), true);
    await store.saveCampaign({ ...definition, name: 'Updated definition' });
    assert.equal(await restarted.startIdempotent(id, 'request-1'), 'started');
    assert.equal(await restarted.startIdempotent(id, 'request-2'), 'conflict');
    assert.equal(await store.getLifecycle(id), 'cancelled');
    const events = await restarted.listWebhookEvents(id);
    assert.deepEqual(events.map(event => event.event).sort(), ['campaign.paused', 'campaign.started']);
    assert.equal(new Set(events.map(event => event.id)).size, 2);
    assert.deepEqual(events.find(event => event.event === 'campaign.started')?.data,
      { previousState: 'draft', state: 'running' });
    assert.ok(!JSON.stringify(events).includes('synthetic-only'));
    assert.deepEqual(await restarted.listSends(id), []);
  } finally {
    try {
      await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${id}`;
    } finally {
      await Promise.all([db.$disconnect(), second.$disconnect()]);
    }
  }
});

test('webhook claim is exclusive, recoverable and fenced against stale workers', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url });
  const second = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const restarted = new PostgresCampaignStorage(second);
  const id = randomUUID();
  const event = { id: 'claim-test', campaignId: id, event: 'campaign.started',
    occurredAt: '2026-01-01T00:00:00Z', data: {} };
  try {
    await store.saveCampaign({
      id, name: 'Claim test', audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en',
      participatingInstances: 'all', defaultDailyCap: 1, routingRules: [], cooldownDays: 2,
      optOutKeywords: {}, webhook: { targetUrl: 'https://example.invalid/hooks', signingSecret: 'synthetic-only' },
    });
    await store.enqueueWebhook(event);
    const claims = await Promise.all([store.claimWebhook(60000), restarted.claimWebhook(60000)]);
    assert.equal(claims.filter(Boolean).length, 1);
    const first = claims.find(Boolean)!;
    assert.deepEqual(first.event, event);
    assert.equal(await store.renewWebhook(first, 120000), true);
    assert.equal(await restarted.claimWebhook(60000), undefined);
    await db.$executeRaw`UPDATE campaigns.webhook_events SET lease_until=now()-interval '1 second' WHERE campaign_id=${id}`;
    const recovered = await restarted.claimWebhook(60000);
    assert.ok(recovered);
    assert.notEqual(recovered.token, first.token);
    assert.equal(await store.renewWebhook(first, 60000), false);
    assert.equal(await restarted.renewWebhook(recovered, 60000), true);
    assert.equal(await store.finishWebhook(first, 'failed'), false);
    assert.equal(await restarted.finishWebhook(recovered, 'failed'), true);
    assert.equal(await store.claimWebhook(60000), undefined);
    const queued = await db.$queryRaw<{delivery_failures:number; delay:number}[]>`SELECT delivery_failures, extract(epoch from (next_attempt_at-now()))::int AS delay FROM campaigns.webhook_events WHERE campaign_id=${id}`;
    assert.equal(queued[0].delivery_failures, 1); assert.ok(queued[0].delay > 0 && queued[0].delay <= 30);
    await db.$executeRaw`UPDATE campaigns.webhook_events SET next_attempt_at=now()-interval '1 second' WHERE campaign_id=${id}`;
    const retry = await store.claimWebhook(60000); assert.ok(retry); assert.equal(retry.event.id, event.id);
    assert.equal(await store.finishWebhook(retry, 'delivered'), true);
    assert.equal(await store.claimWebhook(60000), undefined);
    const next = { ...event, id: 'receiver-dedupe' }; await store.enqueueWebhook(next);
    const seen = new Set<string>(); let applications = 0, requests = 0;
    const controller: any = Object.create(WebhookController.prototype); controller.logger = { log() {}, error() {} };
    controller.retryWebhookRequest = async (_client: unknown, body: string, _origin: unknown, _base: unknown, _server: unknown,
      _max: unknown, _delay: unknown, headers: any, observe: any) => {
      const message = JSON.parse(body); assert.equal(headers['Idempotency-Key'], message.id); requests++;
      if (!seen.has(message.id)) { seen.add(message.id); applications++; }
      if (requests === 1) { await observe(null, 'network'); throw Error('synthetic lost acknowledgement'); }
      await observe(204, null);
    };
    const worker = new CampaignWebhookWorker(store, controller, { leaseMs: 60000, pollMs: 1000, batchSize: 1 },
      () => assert.fail('lost worker claim'), async (storage, transport, campaignId, eventId) => {
        await transport.deliverStoredCampaignEvent({} as any, 'synthetic-only', storage, campaignId, eventId); return true;
      });
    assert.equal(await worker.drain(), 1); assert.equal(await worker.drain(), 0);
    await db.$executeRaw`UPDATE campaigns.webhook_events SET next_attempt_at=now()-interval '1 second' WHERE campaign_id=${id} AND id=${next.id}`;
    assert.equal(await worker.drain(), 1); assert.equal(requests, 2); assert.equal(applications, 1);
    assert.equal((await store.listWebhookAttempts(id)).filter(row => row.eventId === next.id).length, 2);
    const interrupted = { ...event, id: 'success-before-finish' }; await store.enqueueWebhook(interrupted);
    const interruptedClaim = await store.claimWebhook(60000); assert.ok(interruptedClaim);
    await store.recordWebhookAttempt({ id: randomUUID(), campaignId: id, eventId: interrupted.id,
      attemptedAt: new Date().toISOString(), statusCode: 204, error: null });
    await db.$executeRaw`UPDATE campaigns.webhook_events SET lease_until=now()-interval '1 second' WHERE campaign_id=${id} AND id=${interrupted.id}`;
    assert.equal(await restarted.claimWebhook(60000), undefined);
    const recoveredStatus = await db.$queryRaw<{delivery_result:string}[]>`SELECT delivery_result FROM campaigns.webhook_events WHERE campaign_id=${id} AND id=${interrupted.id}`;
    assert.equal(recoveredStatus[0].delivery_result, 'delivered');
    const exhausted = { ...event, id: 'exhausted' }; await store.enqueueWebhook(exhausted);
    for (let cycle = 1; cycle <= 5; cycle++) {
      const claim = await store.claimWebhook(60000); assert.ok(claim); assert.equal(claim.event.id, exhausted.id);
      assert.equal(await store.finishWebhook(claim, 'failed'), true);
      assert.equal(await store.claimWebhook(60000), undefined);
      if (cycle < 5) await db.$executeRaw`UPDATE campaigns.webhook_events SET next_attempt_at=now()-interval '1 second' WHERE campaign_id=${id} AND id=${exhausted.id}`;
    }
    const terminal = await db.$queryRaw<{delivery_result:string;delivery_failures:number}[]>`SELECT delivery_result,delivery_failures FROM campaigns.webhook_events WHERE campaign_id=${id} AND id=${exhausted.id}`;
    assert.equal(terminal[0].delivery_result, 'failed'); assert.equal(terminal[0].delivery_failures, 5);
  } finally {
    try {
      await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${id}`;
    } finally {
      await Promise.all([db.$disconnect(), second.$disconnect()]);
    }
  }
});

test('configured outcome success transitions emit the specified webhook atomically', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const id = randomUUID();
  const at = new Date().toISOString();
  try {
    await store.saveCampaign({
      id, name: 'Outcome test', audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en',
      participatingInstances: 'all', defaultDailyCap: 1, routingRules: [], cooldownDays: 2,
      optOutKeywords: {}, webhook: { targetUrl: 'https://example.invalid/hooks', signingSecret: 'synthetic-only' },
      outcomeStatuses: [
        { id: 'won', name: 'Won', color: '#000000', countsAsSuccess: true },
        { id: 'open', name: 'Open', color: '#ffffff', countsAsSuccess: false },
      ],
    });
    const mark = { campaignId: id, phone: '+12025550123', markedBy: 'operator', markedAt: at };
    for (const [id, statusId] of [['1', 'won'], ['2', 'won'], ['3', 'open']]) {
      await store.appendOutcome({ ...mark, id, statusId });
    }
    const events = await store.listWebhookEvents(id);
    assert.deepEqual(events.map(e => e.event), ['recipient.outcome_changed', 'recipient.outcome_changed', 'recipient.outcome_changed']);
    assert.deepEqual(events.map(e => e.data.previousStatusId), [null, 'won', 'won']);
  } finally {
    try {
      await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${id}`;
    } finally {
      await db.$disconnect();
    }
  }
});

test('retro-match persists a previously unknown recipient and never duplicates the historical send', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url });
  const second = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const restarted = new PostgresCampaignStorage(second);
  const id = randomUUID();
  const phone = '+12025550199';
  const at = new Date().toISOString();
  try {
    await store.saveCampaign({
      id, name: 'Retro test', audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en',
      participatingInstances: 'all', defaultDailyCap: 1, routingRules: [], cooldownDays: 2,
      optOutKeywords: {},
    });
    const send: CampaignSendRecord = {
      id: randomUUID(), campaignId: id, phone, instanceId: 'historical', language: 'en',
      state: 'sent', source: 'retro-matched', messageId: 'historical-message', createdAt: at, updatedAt: at,
    };
    const results = await Promise.all([
      store.recordRetroMatch(send), restarted.recordRetroMatch({ ...send, id: randomUUID() }),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal((await restarted.listSends(id)).length, 1);
    assert.equal((await restarted.listSends(id))[0].messageId, send.messageId);
    assert.deepEqual(await restarted.listRecipients(id), [
      { campaignId: id, phone, sources: ['imported'], variables: {} },
    ]);
    await store.upsertRecipient({ campaignId: id, phone, sources: ['contacts'], variables: { name: 'Existing' } });
    assert.equal(await restarted.recordRetroMatch({ ...send, id: randomUUID() }), false);
    assert.equal((await restarted.listRecipients(id))[0].variables.name, 'Existing');
  } finally {
    try {
      await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${id}`;
    } finally {
      await Promise.all([db.$disconnect(), second.$disconnect()]);
    }
  }
});

test('queue correlation survives restart and cannot be overwritten by a stale admission', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url });
  const second = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const restarted = new PostgresCampaignStorage(second);
  const id = randomUUID();
  const phone = '+12025550198';
  const at = new Date().toISOString();
  try {
    await store.saveCampaign({
      id, name: 'Queue correlation', audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en',
      participatingInstances: 'all', defaultDailyCap: 1, routingRules: [], cooldownDays: 2,
      optOutKeywords: {},
    });
    await store.upsertRecipient({ campaignId: id, phone, sources: ['imported'], variables: {} });
    const send: CampaignSendRecord = {
      id: randomUUID(), campaignId: id, phone, instanceId: 'synthetic', language: 'en',
      state: 'reserved', createdAt: at, updatedAt: at,
    };
    assert.equal(await store.reserve(send), true);
    assert.equal(await store.transition(send.id, 'reserved', 'dispatching', at), true);
    assert.equal(await store.recordQueueAdmission(send.id, 'core-queue-id', at), true);
    assert.equal(await restarted.recordQueueAdmission(send.id, 'other-id', at), false);
    const persisted = (await restarted.listSends(id))[0];
    assert.equal(persisted.queueId, 'core-queue-id');
    assert.equal(persisted.state, 'uncertain');
    assert.equal(persisted.messageId, undefined);
    await assert.rejects(db.$transaction(async (tx) => {
      assert.equal(await reconcileCampaignQueue(new PostgresCampaignStorage(tx), 'synthetic', 'core-queue-id', { kind: 'sent', messageId: 'ack' }, at), true);
      throw new Error('forced rollback');
    }), /forced rollback/);
    assert.equal((await restarted.listSends(id))[0].state, 'uncertain');
    assert.equal(await db.$transaction(tx => reconcileCampaignQueue(new PostgresCampaignStorage(tx), 'synthetic', 'core-queue-id', { kind: 'sent', messageId: 'ack' }, at)), true);
    assert.equal((await restarted.listSends(id))[0].messageId, 'ack');
  } finally {
    try {
      await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${id}`;
    } finally {
      await Promise.all([db.$disconnect(), second.$disconnect()]);
    }
  }
});

test('inbound trigger is durable, deduplicated and retains original sender and due time', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url });
  const otherDb = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const other = new PostgresCampaignStorage(otherDb);
  const id = 'inbound-' + randomUUID();
  const def: CampaignDefinition = { id, name: 'Inbound test', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 1, routingRules: [], cooldownDays: 0, optOutKeywords: {},
    inboundTrigger: { delayMinutes: 5, existing: true, newRecipients: true } };
  const event = { phone: '+12025550991', instanceId: 'original', messageId: 'synthetic', receivedAt: '2026-01-05T12:00:00.000Z' };
  try {
    await store.saveCampaign(def);
    await store.scheduleInboundTrigger(event);
    assert.equal((await store.pendingInboundTriggers(id)).length, 0);
    await store.startIdempotent(id, 'synthetic-start');
    await Promise.all([store.scheduleInboundTrigger(event), other.scheduleInboundTrigger({ ...event, instanceId: 'different' })]);
    const pending = await other.pendingInboundTriggers(id);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].dueAt, '2026-01-05T12:05:00.000Z');
    assert.ok(['original', 'different'].includes(pending[0].instanceId));
    await other.finishInboundTrigger(id, event.phone);
    await store.scheduleInboundTrigger(event);
    assert.equal((await store.pendingInboundTriggers(id)).length, 0);
  } finally {
    await db.$executeRaw`DELETE FROM campaigns.inbound_triggers WHERE campaign_id=${id}`;
    await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${id}`;
    await db.$disconnect();
    await otherDb.$disconnect();
  }
});

test('cumulative mistake streams persist, serialize and fence ambiguous delivery', async () => {
  const { CumulativeMistakesService } = await import('../src/api/services/cumulative-mistakes.service');
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url });
  const secondDb = new PrismaClient({ datasourceUrl: url });
  const first = new CumulativeMistakesService(db as any);
  const restarted = new CumulativeMistakesService(secondDb as any);
  const instance = 'mistake-' + randomUUID();
  const recipient = '12025550991@s.whatsapp.net';
  try {
    const one = await first.prepare(instance, recipient, { text: 'a'.repeat(75) }, 100);
    assert.equal(one.message.text, 'a'.repeat(75));
    await assert.rejects(restarted.prepare(instance, recipient, { text: 'a' }, 100), /reconciliation/);
    await first.finish(instance, recipient, one.token, true);
    const two = await restarted.prepare(instance, recipient, { text: 'a'.repeat(25) }, 100);
    assert.equal([...two.message.text].filter(value => value !== 'a').length, 1);
    await restarted.finish(instance, recipient, two.token, false); // known pre-transport failure
    const retry = await first.prepare(instance, recipient, { text: 'a'.repeat(25) }, 100);
    assert.equal([...retry.message.text].filter(value => value !== 'a').length, 1);
    await first.finish(instance, recipient, retry.token, true);
    const results = await Promise.allSettled([
      first.prepare(instance, recipient, { text: 'abc' }, 100),
      restarted.prepare(instance, recipient, { text: 'abc' }, 100),
    ]);
    assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
    assert.equal(results.filter(row => row.status === 'rejected').length, 1);
    const winner = results.find(row => row.status === 'fulfilled') as PromiseFulfilledResult<{ token: string }>;
    await assert.rejects(first.finish(instance, recipient, 'wrong-token', true), /completion failed/);
    await first.finish(instance, recipient, winner.value.token, true);
    await assert.rejects(first.prepare(instance, recipient, { text: 'abc' }, 200), /interval cannot change/);
    const protectedRecipient = '12025550992@s.whatsapp.net';
    const link = 'https://example.com';
    const onlyLink = await first.prepare(instance, protectedRecipient, { text: link }, link.length);
    assert.equal(onlyLink.message.text, link);
    await first.finish(instance, protectedRecipient, onlyLink.token, true);
    const deferred = await restarted.prepare(instance, protectedRecipient, { text: 'abc' }, link.length);
    assert.notEqual(deferred.message.text, 'abc');
    await restarted.finish(instance, protectedRecipient, deferred.token, true);
    const isolated = await restarted.prepare(instance + '-other', recipient, { text: 'a'.repeat(25) }, 100);
    assert.equal(isolated.message.text, 'a'.repeat(25));
    await restarted.finish(instance + '-other', recipient, isolated.token, true);
    const rows = await db.$queryRawUnsafe<{ characters: string }[]>(
      'SELECT characters::text FROM campaigns.mistake_streams WHERE instance_id=$1 AND recipient=$2', instance, recipient,
    );
    assert.equal(rows[0].characters, '103');
  } finally {
    await db.$executeRawUnsafe('DELETE FROM campaigns.mistake_streams WHERE instance_id IN ($1,$2)', instance, instance + '-other');
    await db.$disconnect();
    await secondDb.$disconnect();
  }
});

test('parallel workers fence claims while a synthetic receiver deduplicates expired leases and results reconcile', async () => {
  const { default: express } = await import('express');
  const { once } = await import('node:events');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL; assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url }), other = new PrismaClient({ datasourceUrl: url });
  const first = new PostgresCampaignStorage(db), second = new PostgresCampaignStorage(other);
  const id = randomUUID(), resultId = randomUUID(), at = '2026-01-05T12:00:00Z';
  const phones = ['+12025550131', '+12025550132', '+12025550133'];
  let release!: () => void, entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const seen = new Set<string>(); let requests = 0, applied = 0, lost = 0;
  const receiver = async (storage: any, _transport: any, campaignId: string, eventId: string) => {
    requests++; if (!seen.has(eventId)) { seen.add(eventId); applied++; }
    if (requests === 1) { entered(); await blocked; }
    await storage.recordWebhookAttempt({ id: randomUUID(), campaignId, eventId, attemptedAt: new Date().toISOString(), statusCode: 204, error: null });
    return true;
  };
  const options = { leaseMs: 60000, pollMs: 1000, batchSize: 1 };
  const workerA = new CampaignWebhookWorker(first, {} as any, options, () => { lost++; }, receiver);
  const workerB = new CampaignWebhookWorker(second, {} as any, options, () => { lost++; }, receiver);
  let server: import('node:http').Server | undefined;
  try {
    await first.saveCampaign({ id, name: 'Synthetic contention', audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all',
      defaultDailyCap: 1, routingRules: [], cooldownDays: 0, optOutKeywords: {},
      webhook: { targetUrl: 'https://example.invalid/hooks', signingSecret: 'synthetic-only' },
      outcomeStatuses: [{ id: 'won', name: 'Won', color: '#000000', countsAsSuccess: true }, { id: 'lost', name: 'Lost', color: '#ffffff', countsAsSuccess: false }] });
    const event = { id: 'contended', campaignId: id, event: 'campaign.started', occurredAt: at, data: {} };
    await first.enqueueWebhook(event);
    const running = workerA.drain(); await started;
    assert.equal(await workerB.drain(), 0); assert.equal(requests, 1);
    await first.saveCampaign({ id: resultId, name: 'Synthetic results', audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all',
      defaultDailyCap: 1, routingRules: [], cooldownDays: 0, optOutKeywords: {},
      outcomeStatuses: [{ id: 'won', name: 'Won', color: '#000000', countsAsSuccess: true }, { id: 'lost', name: 'Lost', color: '#ffffff', countsAsSuccess: false }] });
    for (const phone of phones) await first.upsertRecipient({ campaignId: resultId, phone, sources: ['imported'], variables: {} });
    await first.appendOutcome({ id: randomUUID(), campaignId: resultId, phone: phones[0], statusId: 'won', markedBy: 'test', markedAt: at });
    await second.appendOutcome({ id: randomUUID(), campaignId: resultId, phone: phones[1], statusId: 'lost', markedBy: 'test', markedAt: at });
    const app = express(); app.use('/campaigns', createCampaignRouter(first,
      { snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [] }) }, (_req, _res, next) => next()));
    server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/campaigns/${resultId}`;
    const json = await (await fetch(base + '/results')).json(); const csv = await (await fetch(base + '/results?format=csv')).text();
    const stats = await (await fetch(base + '/stats')).json();
    assert.equal(json.rows.length, 3); assert.equal(stats.totals.recipients, 3); assert.equal(stats.totals.successes, 1);
    assert.deepEqual(json.rows.map((row: any) => row.outcomeStatusId), ['won', 'lost', null]);
    const [header, ...lines] = csv.split('\r\n'), columns = header.split(',');
    const rows = lines.map((line: string) => line.split(',').map((cell: string) => cell.slice(1, -1)));
    assert.deepEqual(rows.map((row: string[]) => [row[columns.indexOf('phone')].replace(/^'/, ''), row[columns.indexOf('outcomeStatusId')]]),
      json.rows.map((row: any) => [row.phone, row.outcomeStatusId ?? '']));
    await db.$executeRaw`UPDATE campaigns.webhook_events SET lease_until=now()-interval '1 second' WHERE campaign_id=${id} AND id=${event.id}`;
    assert.equal(await workerB.drain(), 1); release(); await running;
    assert.equal(requests, 2); assert.equal(applied, 1); assert.equal(lost, 1);
    assert.equal(await first.claimWebhook(60000), undefined);
    // Recorded success with an interrupted finish is settled rather than delivered again.
    const recovered = { ...event, id: 'recorded-success' }; await first.enqueueWebhook(recovered);
    const claim = await first.claimWebhook(60000); assert.ok(claim);
    await first.recordWebhookAttempt({ id: randomUUID(), campaignId: id, eventId: recovered.id, attemptedAt: at, statusCode: 204, error: null });
    await db.$executeRaw`UPDATE campaigns.webhook_events SET lease_until=now()-interval '1 second' WHERE campaign_id=${id} AND id=${recovered.id}`;
    assert.equal(await second.claimWebhook(60000), undefined); assert.equal(requests, 2);

  } finally {
    release(); if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${resultId}`;
    await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id IN (${id}, ${resultId})`;
    await Promise.all([db.$disconnect(), other.$disconnect()]);
  }
});

test('PostgreSQL preview then add sender and recipient, start and send once', async () => {
  const { default: express } = await import('express');
  const { once } = await import('node:events');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL; assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const id = randomUUID(), sourceCampaignId = randomUUID(), fallbackCampaignId = randomUUID(), phone = '+12025550987';
  const { createCoreCampaignPlanningSource } = await import('../src/campaigns/core-planning-source');
  const senderId = 'sender-' + id, otherSenderId = 'other-' + id, archiveId = randomUUID(), otherArchiveId = randomUUID();
  const monitor: { waInstances: Record<string, { connectionStatus: { state: string }; isSendReady: () => boolean }> } = { waInstances: {} };
  const source = createCoreCampaignPlanningSource(db as any, monitor);
  let releaseLabel!: () => void, labelEntered!: () => void;
  const labelGate = new Promise<void>(resolve => { releaseLabel = resolve; });
  const labelStarted = new Promise<void>(resolve => { labelEntered = resolve; });
  const labelCalls: string[] = [];
  const app = express(); app.use(express.json()); app.use('/campaigns', createCampaignRouter(store, source, (req, res, next) => {
    if (req.path.includes('/outcome-label-claim') && req.get('apikey') !== 'synthetic-operator') { res.sendStatus(401); return; }
    next();
  }, undefined, async (instanceId, recipient, labelId, action) => {
      assert.equal(instanceId, senderId); assert.equal(recipient, phone);
      assert.ok(await new PostgresCampaignStorage(db).getOutcomeLabelClaim(id, phone), 'claim must be committed before external label');
      labelCalls.push(action + ':' + labelId);
      if (action === 'add') await db.$executeRaw`UPDATE "Chat" SET labels=COALESCE(labels, '[]'::jsonb) || to_jsonb(${labelId}::text) WHERE "instanceId"=${senderId}`;
      else await db.$executeRaw`UPDATE "Chat" SET labels=labels - ${labelId}::text WHERE "instanceId"=${senderId}`;
      if (labelId === 'ambiguous-label' && action === 'add') throw new Error('simulated timeout after external success');
      if (labelId === 'synthetic-label' && action === 'add') { labelEntered(); await labelGate; }
    }));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    await store.saveCampaign({ id, name: 'Synthetic journey', audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all',
      defaultDailyCap: 10, routingRules: [], cooldownDays: 14, optOutKeywords: {},
      outcomeStatuses: [{ id: 'successful', name: 'Successful', color: '#000000', countsAsSuccess: true, labelId: 'synthetic-label' },
        { id: 'ambiguous', name: 'Ambiguous', color: '#111111', countsAsSuccess: false, labelId: 'ambiguous-label' },
        { id: 'third', name: 'Third', color: '#222222', countsAsSuccess: false, labelId: 'third-label' }] });
    const sourceDefinition = await store.getCampaign(id); assert.ok(sourceDefinition);
    await store.saveCampaign({ ...sourceDefinition, id: sourceCampaignId, name: 'Synthetic opt-out source' });
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/campaigns/${id}`;
    const initial = await fetch(base + '/preview'); assert.equal(initial.status, 200);
    assert.equal((await initial.json()).assignments.length, 0);
    await db.instance.create({ data: { id: senderId, name: senderId } });
    await db.instance.create({ data: { id: otherSenderId, name: otherSenderId } });
    const syntheticLid = '987654321@lid', phoneJid = phone.slice(1) + '@s.whatsapp.net';
    await db.archiveAccount.create({ data: { id: archiveId, instanceName: senderId } });
    await db.archiveAccount.create({ data: { id: otherArchiveId, instanceName: otherSenderId } });
    const storedHistory = await db.message.create({ data: { instanceId: senderId, remoteJid: syntheticLid,
      key: { id: 'synthetic-history', fromMe: false, remoteJid: syntheticLid },
      message: { conversation: 'synthetic' }, messageType: 'conversation', source: 'web', messageTimestamp: 1700000000 } });
    const historicalMessage = await db.message.findUniqueOrThrow({ where: { id: storedHistory.id } });
    assert.equal(historicalMessage.remoteJid, syntheticLid); assert.equal(historicalMessage.remoteJidAlt, null);
    assert.equal((await source.contextFor(phone)).previousInstanceId, undefined);
    await db.archiveIdentityMapping.create({ data: { id: randomUUID(), accountId: otherArchiveId, pnJid: phoneJid,
      lidJid: syntheticLid, sourceEvent: 'synthetic-other-account', validFrom: new Date('2020-01-01T00:00:00Z') } });
    assert.equal((await source.contextFor(phone)).previousInstanceId, undefined);
    const { ArchiveService } = await import('../src/api/services/archive.service');
    const eventInput = { instanceName: senderId, event: 'lid-mapping.update', data: { pn: phoneJid, lid: syntheticLid } };
    const disabledConfig = { get: (name: string) => name === 'ARCHIVE' ? { ENABLED: false } : name === 'DATABASE' ? { PROVIDER: 'postgresql' } : {} };
    await new ArchiveService(db as any, disabledConfig as any).capture(eventInput);
    assert.equal(await db.archiveIdentityMapping.count({ where: { accountId: archiveId } }), 0);
    assert.equal(await db.archiveEvent.count({ where: { accountId: archiveId } }), 0);
    assert.equal((await source.contextFor(phone)).previousInstanceId, undefined);
    const excludedConfig = { get: (name: string) => name === 'ARCHIVE'
      ? { ENABLED: true, MASTER_KEY: Buffer.alloc(32, 7).toString('base64'), DEFAULT_POLICY: { capture: { events: false } } }
      : name === 'DATABASE' ? { PROVIDER: 'postgresql' } : {} };
    await new ArchiveService(db as any, excludedConfig as any).capture(eventInput);
    assert.equal(await db.archiveIdentityMapping.count({ where: { accountId: archiveId } }), 0);
    const excludedEvents = await db.archiveEvent.findMany({ where: { accountId: archiveId } });
    assert.equal(excludedEvents.length, 1); assert.equal(excludedEvents[0].excluded, true);
    assert.equal((await source.contextFor(phone)).previousInstanceId, undefined);
    const archiveConfig = { get: (name: string) => name === 'ARCHIVE'
      ? { ENABLED: true, MASTER_KEY: Buffer.alloc(32, 7).toString('base64'), DEFAULT_POLICY: {} }
      : name === 'DATABASE' ? { PROVIDER: 'postgresql' } : {} };
    const archive = new ArchiveService(db as any, archiveConfig as any);
    await archive.capture(eventInput);
    const mappings = await db.archiveIdentityMapping.findMany({ where: { accountId: archiveId, lidJid: syntheticLid } });
    assert.equal(mappings.length, 1); const identityMapping = mappings[0]; assert.equal(identityMapping.pnJid, phoneJid);
    assert.equal((await db.archiveEvent.findUniqueOrThrow({ where: { id: identityMapping.sourceEvent } })).eventType, 'lid-mapping.update');
    assert.equal((await source.contextFor(phone)).previousInstanceId, undefined);
    await db.message.update({ where: { id: storedHistory.id }, data: { messageTimestamp: Math.floor(identityMapping.validFrom.getTime() / 1000) + 1 } });
    assert.equal((await source.contextFor(phone)).previousInstanceId, senderId);
    await db.archiveIdentityMapping.create({ data: { id: randomUUID(), accountId: archiveId, pnJid: '12025550000@s.whatsapp.net',
      lidJid: syntheticLid, sourceEvent: 'synthetic-conflict', validFrom: new Date('2020-01-01T00:00:00Z') } });
    assert.equal((await source.contextFor(phone)).previousInstanceId, undefined);
    await db.archiveIdentityMapping.deleteMany({ where: { accountId: archiveId, sourceEvent: 'synthetic-conflict' } });
    await db.archiveIdentityMapping.update({ where: { id: identityMapping.id }, data: { validTo: new Date(identityMapping.validFrom.getTime() + 1) } });
    assert.equal((await source.contextFor(phone)).previousInstanceId, undefined);
    await db.archiveIdentityMapping.update({ where: { id: identityMapping.id }, data: { validTo: null } });
    await db.chat.create({ data: { instanceId: senderId, remoteJid: phone.slice(1) + '@s.whatsapp.net', labels: [] } });
    await db.settingsTemplate.create({ data: { id: senderId, name: senderId, settings: { campaigns: { allowed: true, region: '+1', languages: ['en'], dailyCap: 10, warmup: { startedAt: '2025-01-01T00:00:00Z', dailyCaps: [100000] } }, automationSafety: { enabled: true, typing: { enabled: false }, rateLimit: { minimumIntervalMs: 0 }, duplicate: { enabled: false }, outreach: { enabled: true, newOrDormantRecipientsPerDay: 10, dormantAfterDays: 180 } } } } });
    await db.settingsTemplateBinding.create({ data: { instanceId: senderId, templateId: senderId, scope: 'instance', target: '' } });
    await db.settingsTemplateBinding.create({ data: { instanceId: otherSenderId, templateId: senderId, scope: 'instance', target: '' } });
    await db.contact.create({ data: { instanceId: senderId, remoteJid: '306944444444@s.whatsapp.net' } });
    const contactDefinition = { ...sourceDefinition, audience: { sources: ['contacts' as const], combine: 'OR' as const } };
    const contactSnapshot = await source.snapshot(contactDefinition);
    const greekContact = contactSnapshot.recipients.find((row) => row.phone === '+306944444444');
    assert.equal(greekContact?.country, 'GR'); assert.equal(greekContact?.timezone, 'Europe/Athens'); assert.equal(greekContact?.timezoneSource, 'phone-prefix'); assert.equal(greekContact?.location, null);
    const americanContact = contactSnapshot.recipients.find((row) => row.phone === phone);
    assert.equal(americanContact?.timezoneSource, 'unknown'); assert.equal(americanContact?.location, null);
    const { selectAudience } = await import('../src/campaigns/distribution');
    const mergedContact = selectAudience(contactDefinition, [{ ...greekContact!, timezone: 'UTC', timezoneSource: 'provided', location: { latitude: 38, longitude: 23 } }, greekContact!])[0];
    assert.equal(mergedContact.timezone, 'UTC'); assert.equal(mergedContact.timezoneSource, 'provided'); assert.deepEqual(mergedContact.location, { latitude: 38, longitude: 23 });

    // Synthetic current sender has observed offline catch-up in this fixture.
    monitor.waInstances[otherSenderId] = { connectionStatus: { state: 'open' }, isSendReady: () => true };
    await db.archiveIdentityMapping.update({ where: { id: identityMapping.id }, data: { validTo: new Date(identityMapping.validFrom.getTime() + 1) } });
    assert.equal((await source.contextFor(phone)).previousInstanceId, undefined);
    await store.saveCampaign({ ...sourceDefinition, id: fallbackCampaignId, name: 'Synthetic unmapped fallback', cooldownDays: 0 });
    await store.upsertRecipient({ campaignId: fallbackCampaignId, phone, sources: ['imported'], variables: {}, timezone: 'UTC' });
    const fallbackBase = `http://127.0.0.1:${address.port}/campaigns/${fallbackCampaignId}`;
    const fallbackPreview = await fetch(fallbackBase + '/preview'); assert.equal(fallbackPreview.status, 200);
    const fallbackAssignments = (await fallbackPreview.json()).assignments;
    assert.equal(fallbackAssignments.length, 1); assert.equal(fallbackAssignments[0].instanceId, otherSenderId);
    assert.equal((await fetch(fallbackBase + '/start', { method: 'POST', headers: { 'Idempotency-Key': 'fallback-start' } })).status, 200);
    const fallbackCalls: string[] = [];
    const fallbackWorker = new CampaignDispatchWorker(store, source, { send: async (instanceId, number) => {
      fallbackCalls.push(instanceId + ':' + number); return { messageId: 'synthetic-fallback-ack' };
    } }, { startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0, failureThreshold: 1, breakerPauseMs: 1000, isShabbat: () => false },
    () => new Date('2025-01-06T12:00:00Z'));
    await fallbackWorker.tick(); await fallbackWorker.tick();
    assert.deepEqual(fallbackCalls, [otherSenderId + ':' + phone]);
    const fallbackSends = await new PostgresCampaignStorage(db).listSends(fallbackCampaignId);
    assert.equal(fallbackSends.length, 1); assert.equal(fallbackSends[0].instanceId, otherSenderId); assert.equal(fallbackSends[0].state, 'sent');
    assert.equal((await db.archiveIdentityMapping.findMany({ where: { accountId: otherArchiveId, lidJid: syntheticLid } })).length, 1);
    assert.equal((await db.message.findUniqueOrThrow({ where: { id: storedHistory.id } })).instanceId, senderId);
    await db.archiveIdentityMapping.update({ where: { id: identityMapping.id }, data: { validTo: null } });
    const importRequest = { method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'synthetic-import' },
      body: JSON.stringify({ recipients: [{ phone, timezone: 'UTC', location: { latitude: 38, longitude: 23 } }, { phone }] }) };
    const imported = await fetch(base + '/recipients/import', importRequest); assert.equal(imported.status, 200);
    const importedAgain = await fetch(base + '/recipients/import', importRequest); assert.equal(importedAgain.status, 200);
    assert.deepEqual(await importedAgain.json(), await imported.json());
    const conflictingImport = await fetch(base + '/recipients/import', { ...importRequest,
      body: JSON.stringify({ recipients: [{ phone, timezone: 'Europe/Athens' }] }) });
    assert.equal(conflictingImport.status, 409);
    const persistedRecipients = await store.listRecipients(id); assert.equal(persistedRecipients.length, 1);
    assert.equal(persistedRecipients[0].timezone, 'UTC');
    assert.deepEqual(persistedRecipients[0].location, { latitude: 38, longitude: 23 });
    const reimport = await fetch(base + '/recipients/import', { method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'metadata-reimport' }, body: JSON.stringify({ recipients: [{ phone }] }) });
    assert.equal(reimport.status, 200);
    const afterReimport = (await new PostgresCampaignStorage(db).listRecipients(id))[0];
    assert.equal(afterReimport.timezone, 'UTC'); assert.equal(afterReimport.timezoneSource, 'provided'); assert.deepEqual(afterReimport.location, { latitude: 38, longitude: 23 });
    const invalidZone = await fetch(base + '/recipients/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipients: [{ phone, timezone: 'Invalid/Zone' }] }) });
    assert.equal(invalidZone.status, 400);
    const importRows = await db.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM campaigns.requests WHERE campaign_id=${id} AND operation='import'`;
    assert.equal(Number(importRows[0].count), 2); assert.equal((await store.listRecipients(id)).length, 1);
    monitor.waInstances[senderId] = { connectionStatus: { state: 'close' }, isSendReady: () => false };
    const closed = await fetch(base + '/preview'); assert.equal(closed.status, 200);
    assert.equal((await closed.json()).assignedCount, 0);
    monitor.waInstances[senderId].connectionStatus.state = 'open';
    // This existing ready phase models a completed catch-up, not merely open.
    monitor.waInstances[senderId].isSendReady = () => true;
    const preview = await fetch(base + '/preview'); assert.equal(preview.status, 200);
    const assignments = (await preview.json()).assignments; assert.equal(assignments.length, 1);
    assert.equal(assignments[0].phone, phone); assert.equal(assignments[0].instanceId, senderId);
    const start = await fetch(base + '/start', { method: 'POST', headers: { 'Idempotency-Key': 'synthetic-start' } }); assert.ok(start.ok);
    const startReplay = await fetch(base + '/start', { method: 'POST', headers: { 'Idempotency-Key': 'synthetic-start' } }); assert.equal(startReplay.status, 200);
    assert.deepEqual(await startReplay.json(), await start.json()); assert.equal(await store.getLifecycle(id), 'running');
    const attempts: string[] = []; let workerNow = '2026-01-05T12:00:00Z';
    const worker = new CampaignDispatchWorker(store, source, { send: async (_id, number) => { attempts.push(number); return { messageId: 'synthetic-ack' }; } },
      { startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0, failureThreshold: 1, breakerPauseMs: 1000, isShabbat: () => false },
      () => new Date(workerNow));
    await db.$executeRaw`UPDATE "SettingsTemplate" SET settings=jsonb_set(settings, '{automationSafety,enabled}', 'false'::jsonb) WHERE id=${senderId}`;
    assert.notEqual((await source.snapshot(sourceDefinition)).senders.find((entry) => entry.id === senderId)?.safetyDisabled, true);
    const legacyPreview = await (await fetch(base + '/preview')).json();
    assert.equal(legacyPreview.assignments[0].instanceId, senderId);
    await db.$executeRaw`UPDATE "SettingsTemplate" SET settings=jsonb_set(settings, '{automationSafety,enabled}', 'true'::jsonb) WHERE id=${senderId}`;
    await db.$executeRaw`UPDATE "SettingsTemplate" SET settings=jsonb_set(settings, '{automationSafety,outreach,enabled}', 'false'::jsonb) WHERE id=${senderId}`;
    assert.equal((await source.snapshot(sourceDefinition)).senders.find((entry) => entry.id === senderId)?.safetyDisabled, true);
    const safetyPreview = await (await fetch(base + '/preview')).json();
    assert.ok(safetyPreview.assignments[0].blockers.some((blocker: { reason: string }) => blocker.reason === 'safety_tracking_disabled'));
    await worker.tick(); assert.deepEqual(attempts, []); assert.equal((await store.listSends(id)).length, 0);
    await db.$executeRaw`UPDATE "SettingsTemplate" SET settings=jsonb_set(settings, '{automationSafety,outreach,enabled}', 'true'::jsonb) WHERE id=${senderId}`;
    // Fill the persisted rolling private-outreach budget and exercise the real worker.
    // Use the reader's clock because outreach is a rolling 24-hour counter.
    const capRecipients = Array.from({ length: 50 }, (_, index) => `1999000${String(index).padStart(4, '0')}@s.whatsapp.net`);
    await db.recipientEngagement.createMany({ data: capRecipients.slice(0, 6).map((recipient) => ({
      instanceId: senderId, recipient, lastOutreachAt: new Date(),
    })) });
    await db.$executeRaw`UPDATE "SettingsTemplate" SET settings=jsonb_set(jsonb_set(settings, '{campaigns,dailyCap}', '50'::jsonb), '{automationSafety,outreach,newOrDormantRecipientsPerDay}', '50'::jsonb) WHERE id=${senderId}`;
    await store.saveCampaign({ ...(await store.getCampaign(id))!, defaultDailyCap: 45 });
    const quotaPreview = await (await fetch(base + '/preview')).json();
    const quota = quotaPreview.numbers.find((entry: { instanceId: string }) => entry.instanceId === senderId);
    assert.equal(quota.privateDailyCap, 50); assert.equal(quota.campaignDailyCap, 45); assert.equal(quota.coldOpeningsUsed, 6); assert.equal(quota.effectiveCap, 45); assert.equal(quota.remaining, 39);
    await db.recipientEngagement.createMany({ data: capRecipients.slice(6).map((recipient) => ({ instanceId: senderId, recipient, lastOutreachAt: new Date() })) });
    const cappedSender = (await source.snapshot(sourceDefinition)).senders.find((entry) => entry.id === senderId);
    assert.equal(cappedSender?.privateDailyCap, 50); assert.equal(cappedSender?.usedToday, 50);
    await worker.tick(); assert.deepEqual(attempts, []); assert.equal((await store.listSends(id)).length, 0);
    assert.equal(await db.recipientEngagement.count({ where: { instanceId: senderId, recipient: { in: capRecipients } } }), 50);
    await db.recipientEngagement.deleteMany({ where: { instanceId: senderId, recipient: { in: capRecipients } } });
    await store.saveCampaign({ ...(await store.getCampaign(id))!, defaultDailyCap: sourceDefinition.defaultDailyCap });
    await db.$executeRaw`UPDATE "SettingsTemplate" SET settings=jsonb_set(jsonb_set(settings, '{campaigns,dailyCap}', '10'::jsonb), '{automationSafety,outreach,newOrDormantRecipientsPerDay}', '10'::jsonb) WHERE id=${senderId}`;
    await db.$executeRaw`UPDATE "SettingsTemplate" SET settings=jsonb_set(settings, '{campaigns,allowed}', 'false'::jsonb) WHERE id=${senderId}`;
    const vetoed = await fetch(base + '/preview'); assert.equal(vetoed.status, 200);
    assert.equal((await vetoed.json()).assignedCount, 0);
    await worker.tick(); assert.deepEqual(attempts, []); assert.equal((await store.listSends(id)).length, 0);
    await db.$executeRaw`UPDATE "SettingsTemplate" SET settings=jsonb_set(settings, '{campaigns,allowed}', 'true'::jsonb) WHERE id=${senderId}`;
    await store.optOut({ phone, optedOutAt: '2026-01-05T11:00:00Z', sourceCampaignId });
    const restartedSuppression = await new PostgresCampaignStorage(db).getOptOut(phone);
    assert.equal(restartedSuppression?.phone, phone); assert.equal(restartedSuppression?.sourceCampaignId, sourceCampaignId); assert.notEqual(sourceCampaignId, id);
    await worker.tick(); assert.deepEqual(attempts, []); assert.equal((await store.listSends(id)).length, 0);
    await db.$executeRaw`DELETE FROM campaigns.suppressions WHERE phone=${phone}`;
    await store.saveOptOutSentences({ en: ['STOP'] });
    const inbound = { key: { remoteJid: phone.slice(1) + '@s.whatsapp.net', fromMe: false },
      message: { conversation: 'Please STOP now' } };
    await suppressInboundOptOut(store, 'messages.upsert', inbound, '2026-01-05T11:30:00Z');
    await suppressInboundOptOut(store, 'messages.upsert', inbound, '2026-01-05T11:31:00Z');
    const inboundSuppression = await new PostgresCampaignStorage(db).getOptOut(phone);
    assert.equal(inboundSuppression?.phone, phone); assert.equal(inboundSuppression?.optedOutAt, '2026-01-05T11:30:00Z');
    await worker.tick(); assert.deepEqual(attempts, []); assert.equal((await store.listSends(id)).length, 0);
    await db.$executeRaw`DELETE FROM campaigns.suppressions WHERE phone=${phone}`;
    await db.$executeRaw`DELETE FROM campaigns.settings WHERE key='opt-out-sentences'`;
    await db.$executeRawUnsafe("DELETE FROM campaigns.unattributed_optout_observations WHERE hold_instance_id=''");
    await db.$executeRawUnsafe("DELETE FROM campaigns.unattributed_optout_holds WHERE instance_id=''");
    const priorId = randomUUID(), priorAt = '2026-01-04T12:00:00.000Z';
    await store.upsertRecipient({ campaignId: sourceCampaignId, phone, sources: ['imported'], variables: {} });
    assert.equal(await store.reserve({ id: priorId, campaignId: sourceCampaignId, phone, instanceId: senderId,
      language: 'en', state: 'reserved', createdAt: priorAt, updatedAt: priorAt }), true);
    assert.equal(await store.transition(priorId, 'reserved', 'dispatching', priorAt), true);
    assert.equal(await store.transition(priorId, 'dispatching', 'sent', priorAt, 'synthetic-prior-ack'), true);
    const priorSends = await new PostgresCampaignStorage(db).listSends(sourceCampaignId);
    assert.equal(priorSends.length, 1); assert.equal(priorSends[0].state, 'sent');
    await worker.tick(); assert.deepEqual(attempts, []); assert.equal((await store.listSends(id)).length, 0);
    workerNow = '2026-01-19T12:00:00Z';
    const retainedPrior = await new PostgresCampaignStorage(db).listSends(sourceCampaignId);
    assert.equal(retainedPrior.length, 1); assert.equal(retainedPrior[0].id, priorId); assert.equal(retainedPrior[0].state, 'sent');
    await worker.tick(); await worker.tick(); assert.deepEqual(attempts, [phone]);
    assert.equal((await new PostgresCampaignStorage(db).listSends(sourceCampaignId))[0].id, priorId);
    const sends = await store.listSends(id); assert.equal(sends.length, 1); assert.equal(sends[0].state, 'sent'); assert.equal(sends[0].phone, phone);
    assert.deepEqual(await store.listWebhookEvents(id), []); assert.deepEqual(await store.listWebhookAttempts(id), []);
    const sentCampaign = await store.getCampaign(id); assert.ok(sentCampaign);
    await store.saveCampaign({ ...sentCampaign, webhook: { targetUrl: 'https://example.invalid/hooks', signingSecret: 'synthetic-only' } });
    assert.deepEqual(await store.listWebhookEvents(id), []);
    const outcomeUrl = base + '/recipients/' + encodeURIComponent(phone) + '/outcome';
    const outcomeRequest = { method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'synthetic-outcome' },
      body: JSON.stringify({ statusId: 'successful', markedBy: 'synthetic', note: 'confirmed' }) };
    const first = fetch(outcomeUrl, outcomeRequest);
    await Promise.race([labelStarted, new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error('synthetic label adapter did not start')), 10000); timer.unref();
    })]);
    const blocked = await fetch(outcomeUrl, outcomeRequest);
    assert.equal(blocked.status, 409); assert.match((await blocked.json()).message, /pending or requires reconciliation/);
    releaseLabel();
    const marked = await first; assert.equal(marked.status, 201);
    const mark = await marked.json();
    const replay = await fetch(outcomeUrl, outcomeRequest); assert.equal(replay.status, 201);
    assert.deepEqual(await replay.json(), mark);
    const chat = await db.chat.findFirstOrThrow({ where: { instanceId: senderId } });
    assert.deepEqual(chat.labels, ['synthetic-label']);
    const conflict = await fetch(outcomeUrl, { ...outcomeRequest, body: JSON.stringify({ statusId: 'successful', markedBy: 'synthetic', note: 'different' }) });
    assert.equal(conflict.status, 409);
    const events = (await store.listWebhookEvents(id)).filter(row => row.event === 'recipient.outcome_changed');
    assert.equal(events.length, 1); const event = events[0]; assert.ok(event);
    assert.equal(event.data.id, mark.id); assert.equal(event.data.phone, sends[0].phone);
    const controller: any = Object.create(WebhookController.prototype); controller.logger = { log() {}, error() {} };
    const received = new Set<string>(); let deliveries = 0, applications = 0;
    controller.retryWebhookRequest = async (_client: unknown, body: string, _origin: unknown, _base: unknown, _server: unknown,
      _max: unknown, _delay: unknown, headers: any, observe: any) => {
      const message = JSON.parse(body); assert.equal(headers['Idempotency-Key'], event.id);
      assert.equal(message.id, event.id); assert.equal(message.data.id, mark.id); deliveries++;
      if (!received.has(message.id)) { received.add(message.id); applications++; }
      await observe(204, null);
    };
    await controller.deliverStoredCampaignEvent({} as any, 'synthetic-only', store, id, event.id);
    await controller.deliverStoredCampaignEvent({} as any, 'synthetic-only', store, id, event.id);
    assert.equal(deliveries, 2); assert.equal(applications, 1);
    assert.equal((await store.listWebhookAttempts(id)).filter(row => row.eventId === event.id).length, 2);
    const history = await store.listOutcomes(id, phone); assert.equal(history.length, 1); assert.equal(history[0].id, mark.id);
    const exported = await fetch(base + '/results'); assert.equal(exported.status, 200);
    const rows = (await exported.json()).rows; assert.equal(rows.length, 1);
    assert.equal(rows[0].phone, sends[0].phone); assert.equal(rows[0].instanceId, sends[0].instanceId);
    assert.equal(rows[0].sendStatus, 'sent'); assert.equal(rows[0].outcomeStatusId, mark.statusId); assert.equal(rows[0].note, 'confirmed');
    const csvResponse = await fetch(base + '/results?format=csv'); assert.equal(csvResponse.status, 200);
    const csv = await csvResponse.text(); assert.equal(csv.split('\r\n').length, 2);
    assert.ok(csv.includes('"successful"') && csv.includes('"confirmed"'));
    await worker.tick(); assert.equal((await store.listSends(id)).length, 1); assert.deepEqual(attempts, [phone]);

    const ambiguousRequest = { ...outcomeRequest, headers: { ...outcomeRequest.headers, 'Idempotency-Key': 'ambiguous-outcome' },
      body: JSON.stringify({ statusId: 'ambiguous', markedBy: 'synthetic', note: 'uncertain' }) };
    const failed = await fetch(outcomeUrl, ambiguousRequest); assert.equal(failed.status, 503);
    assert.match((await failed.json()).message, /requires reconciliation/);
    const restartedStore = new PostgresCampaignStorage(db);
    const claim = await restartedStore.getOutcomeLabelClaim(id, phone); assert.equal(claim?.change.statusId, 'ambiguous');
    assert.equal(claim?.addLabelId, 'ambiguous-label'); assert.equal(claim?.removeLabelId, 'synthetic-label');
    const retried = await fetch(outcomeUrl, ambiguousRequest); assert.equal(retried.status, 409);
    assert.match((await retried.json()).message, /requires reconciliation/);
    assert.deepEqual((await db.chat.findFirstOrThrow({ where: { instanceId: senderId } })).labels, ['synthetic-label', 'ambiguous-label']);
    assert.equal((await store.listOutcomes(id, phone)).length, 1);
    assert.equal((await store.listWebhookEvents(id)).filter(row => row.event === 'recipient.outcome_changed').length, 1);
    assert.equal((await store.listSends(id)).length, 1); assert.deepEqual(attempts, [phone]);
    const claimUrl = outcomeUrl.replace(/\/outcome$/, '/outcome-label-claim');
    const operatorHeaders = { apikey: 'synthetic-operator', 'content-type': 'application/json' };
    assert.equal((await fetch(claimUrl)).status, 401);
    const inspected = await fetch(claimUrl, { headers: operatorHeaders }); assert.equal(inspected.status, 200);
    const partial = await inspected.json(); assert.equal(partial.claimId, claim?.claimId);
    const resolve = (body: object) => fetch(claimUrl + '/resolve', { method: 'POST', headers: operatorHeaders, body: JSON.stringify(body) });
    const appliedBody = { claimId: partial.claimId, outcomeId: partial.change.id, resolution: 'applied', operator: 'synthetic operator',
      evidence: 'verified provider labels and completed the missing removal', callersStopped: true, verifiedAdd: true, verifiedRemove: true };
    assert.equal((await resolve({ ...appliedBody, callersStopped: false })).status, 400);
    assert.equal((await resolve({ ...appliedBody, claimId: randomUUID() })).status, 409);
    assert.equal((await resolve({ ...appliedBody, verifiedRemove: false })).status, 400);
    await db.$executeRaw`UPDATE "Chat" SET labels=labels - 'synthetic-label'::text WHERE "instanceId"=${senderId}`;
    const applied = await resolve(appliedBody); assert.equal(applied.status, 200);
    assert.equal((await applied.json()).change.statusId, 'ambiguous');
    assert.deepEqual((await db.chat.findFirstOrThrow({ where: { instanceId: senderId } })).labels, ['ambiguous-label']);
    assert.equal((await store.listOutcomes(id, phone)).length, 2);
    assert.equal((await store.listWebhookEvents(id)).filter(row => row.event === 'recipient.outcome_changed').length, 2);
    assert.equal((await resolve(appliedBody)).status, 409);
    assert.equal((await fetch(outcomeUrl, ambiguousRequest)).status, 201);
    assert.deepEqual(labelCalls, ['add:synthetic-label', 'add:ambiguous-label']);

    const stuckKey = 'stuck-before-call';
    const stuckOutcome = 'key:' + createHash('sha256').update(JSON.stringify([id, phone, stuckKey])).digest('hex');
    const stuckId = randomUUID();
    const stuck = { claimId: stuckId, change: { id: stuckOutcome, campaignId: id, phone, statusId: 'third', markedBy: 'synthetic', markedAt: new Date().toISOString() },
      instanceId: senderId, addLabelId: 'third-label', removeLabelId: 'ambiguous-label' };
    assert.equal(await store.claimOutcomeLabel(stuck), true);
    const retryBody = { claimId: stuckId, outcomeId: stuckOutcome, resolution: 'retryable', operator: 'synthetic operator',
      evidence: 'verified neither label action occurred', callersStopped: true, verifiedNoActionsApplied: true };
    assert.equal((await resolve({ ...retryBody, verifiedNoActionsApplied: false })).status, 400);
    assert.equal((await resolve(retryBody)).status, 200);
    const newerClaim = { ...stuck, claimId: randomUUID() };
    assert.equal(await store.claimOutcomeLabel(newerClaim), true);
    assert.equal(await store.releaseOutcomeLabel(id, phone, stuckOutcome, stuckId), false);
    assert.equal((await resolve({ ...retryBody, claimId: newerClaim.claimId })).status, 200);
    const resumed = await fetch(outcomeUrl, { method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': stuckKey },
      body: JSON.stringify({ statusId: 'third', markedBy: 'synthetic' }) });
    assert.equal(resumed.status, 201); assert.equal((await resumed.json()).statusId, 'third');
    assert.deepEqual((await db.chat.findFirstOrThrow({ where: { instanceId: senderId } })).labels, ['third-label']);
    assert.deepEqual(labelCalls, ['add:synthetic-label', 'add:ambiguous-label', 'add:third-label', 'remove:ambiguous-label']);
    assert.equal((await store.listOutcomes(id, phone)).length, 3);
    assert.equal((await store.listWebhookEvents(id)).filter(row => row.event === 'recipient.outcome_changed').length, 3);
    const audits = await db.$queryRaw<{ entries: any[] }[]>`SELECT payload->'outcomeLabelResolutions' AS entries FROM campaigns.definitions WHERE id=${id}`;
    assert.deepEqual(audits[0].entries.map(row => row.resolution), ['applied', 'retryable', 'retryable']);
    assert.ok(audits[0].entries.every(row => row.operator === 'synthetic operator' && row.evidence));
    const publicCampaign = await (await fetch(base)).json(); assert.equal(publicCampaign.outcomeLabelClaims, undefined);
    assert.equal(publicCampaign.outcomeLabelResolutions, undefined);

    await archive.capture({ instanceName: senderId, event: 'LID_MAPPING_UPDATE', data: { pnJid: phoneJid, lidJid: syntheticLid } });
    const replayMappings = await db.archiveIdentityMapping.findMany({ where: { accountId: archiveId, lidJid: syntheticLid } });
    assert.equal(replayMappings.length, 2);
    const alternateMapping = replayMappings.find(row => row.id !== identityMapping.id); assert.ok(alternateMapping);
    assert.equal(alternateMapping.pnJid, phoneJid);
    const alternateEvent = await db.archiveEvent.findUniqueOrThrow({ where: { id: alternateMapping.sourceEvent } });
    assert.equal(alternateEvent.accountId, archiveId); assert.equal(alternateEvent.eventType, 'LID_MAPPING_UPDATE');
    const mappingValidTime = Math.floor(Math.max(identityMapping.validFrom.getTime(), alternateMapping.validFrom.getTime()) / 1000) + 1;
    await db.message.update({ where: { id: storedHistory.id }, data: { messageTimestamp: mappingValidTime } });
    assert.equal((await source.contextFor(phone)).previousInstanceId, senderId);
    const persistedSends = await new PostgresCampaignStorage(db).listSends(id);
    assert.equal(persistedSends.length, 1); assert.equal(persistedSends[0].instanceId, senderId); assert.equal(persistedSends[0].state, 'sent');
    const newerHistory = await db.message.create({ data: { instanceId: otherSenderId, remoteJid: phoneJid, remoteJidAlt: syntheticLid,
      key: { id: 'synthetic-phone-primary', fromMe: false, remoteJid: phoneJid, remoteJidAlt: syntheticLid },
      message: { conversation: 'synthetic newer history' }, messageType: 'conversation', source: 'web', messageTimestamp: mappingValidTime + 1 } });
    const storedNewer = await db.message.findUniqueOrThrow({ where: { id: newerHistory.id } });
    assert.equal(storedNewer.remoteJid, phoneJid); assert.equal(storedNewer.remoteJidAlt, syntheticLid);
    assert.equal(storedNewer.instanceId, otherSenderId); assert.equal((await source.contextFor(phone)).previousInstanceId, otherSenderId);
    assert.equal((await new PostgresCampaignStorage(db).listSends(id))[0].instanceId, senderId);
    assert.deepEqual(attempts, [phone]);

  } finally {
    releaseLabel();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await db.$executeRaw`DELETE FROM campaigns.webhook_attempts WHERE campaign_id=${id}`;
    await db.$executeRaw`DELETE FROM campaigns.webhook_events WHERE campaign_id=${id}`;
    await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${id}`;
    await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${sourceCampaignId}`;
    await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${fallbackCampaignId}`;
    await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${id}`;
    await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${sourceCampaignId}`;
    await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${fallbackCampaignId}`;
    await db.$executeRaw`DELETE FROM campaigns.requests WHERE campaign_id=${id}`;
    await db.$executeRaw`DELETE FROM campaigns.suppressions WHERE phone=${phone}`;
    await db.$executeRaw`DELETE FROM campaigns.settings WHERE key='opt-out-sentences'`;
    await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${id}`;
    await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${sourceCampaignId}`;
    await db.$executeRaw`DELETE FROM campaigns.requests WHERE campaign_id=${fallbackCampaignId}`;
    await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${fallbackCampaignId}`;
    await db.archiveIdentityMapping.deleteMany({ where: { accountId: { in: [archiveId, otherArchiveId] } } });
    await db.archiveEvent.deleteMany({ where: { accountId: { in: [archiveId, otherArchiveId] } } });
    await db.archiveAccount.deleteMany({ where: { id: { in: [archiveId, otherArchiveId] } } });
    await db.instance.deleteMany({ where: { id: { in: [senderId, otherSenderId] } } });
    await db.settingsTemplate.deleteMany({ where: { id: senderId } });
    await db.$disconnect();
  }
});

test('queued campaign terminal decisions and post-typing window use persisted state', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const restarted = new PostgresCampaignStorage(db);
  const instance = await db.instance.create({ data: { name: 'queue-window-' + randomUUID() } });
  const template = await db.settingsTemplate.create({ data: { name: 'queue-policy-' + randomUUID(),
    settings: { campaigns: { allowed: true, region: '', languages: [], optOutPausePercent: 50, warmup: { startedAt: '2025-01-01T00:00:00Z', dailyCaps: [100000] } }, automationSafety: { enabled: true, outreach: { enabled: true } } } } });
  await db.settingsTemplateBinding.create({ data: { instanceId: instance.id, templateId: template.id, scope: 'instance', target: '' } });
  const ids: string[] = [];
  const at = '2026-01-05T19:59:59.000Z';
  try {
    for (const kind of ['expired', 'expiredPaused', 'cancelled', 'disabled', 'window'] as const) {
      const id = randomUUID();
      ids.push(id);
      const phone = '+306900000001';
      const queueId = randomUUID();
      await store.saveCampaign({
        id, name: 'Synthetic queue', audience: { sources: ['imported'], combine: 'OR' },
        templates: { en: { text: 'Test' } }, variableDefaults: {}, fallbackLanguage: 'en',
        participatingInstances: 'all', defaultDailyCap: 45, routingRules: [], cooldownDays: 2,
        optOutKeywords: {}, endDate: kind === 'expired' || kind === 'expiredPaused' ? '2026-01-04' : '2026-01-06',
      });
      await store.upsertRecipient({
        campaignId: id, phone, sources: ['imported'], variables: {}, timezone: 'Europe/Athens',
        location: { latitude: 37.9838, longitude: 23.7275 },
      });
      assert.equal(await store.transitionLifecycle(id, 'draft', 'start', [instance.id]), true);
      const send: CampaignSendRecord = {
        id: randomUUID(), campaignId: id, phone, instanceId: instance.id, language: 'en',
        state: 'reserved', createdAt: at, updatedAt: at,
      };
      assert.equal(await store.reserve(send), true);
      assert.equal(await store.transition(send.id, 'reserved', 'dispatching', at), true);
      assert.equal(await store.recordQueueAdmission(send.id, queueId, at), true);
      if (kind === 'expiredPaused') assert.equal(await store.transitionLifecycle(id, 'running', 'pause'), true);
      if (kind === 'cancelled') assert.equal(await store.transitionLifecycle(id, 'running', 'cancel'), true);
      const decision = await queuedCampaignWindowDecision(restarted, instance.id, queueId, new Date(at), kind !== 'disabled');
      if (kind === 'window') {
        assert.equal(decision.kind, 'allowed');
        const afterTyping = await queuedCampaignWindowDecision(
          restarted, instance.id, queueId, new Date('2026-01-05T20:00:00.000Z'), true,
        );
        assert.equal(afterTyping.kind, 'hold');
        assert.equal((await restarted.listSends(id))[0].state, 'uncertain');
      } else {
        assert.deepEqual(decision, {
          kind: 'terminal',
          reason: kind === 'expired' || kind === 'expiredPaused' ? 'campaign_expired' : kind === 'cancelled' ? 'campaign_cancelled' : 'dispatch_disabled',
        });
        assert.equal(await db.$transaction(tx =>
          reconcileCampaignQueue(new PostgresCampaignStorage(tx), instance.id, queueId, { kind: 'rejected' }, at)
        ), true);
        assert.equal((await restarted.listSends(id))[0].state, 'failed');
      }
    }
  } finally {
    for (const id of ids) {
      await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${id}`;
      await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${id}`;
    }
    await db.instance.delete({ where: { id: instance.id } });
    await db.settingsTemplate.delete({ where: { id: template.id } });
    await db.$disconnect();
  }
});

test('eligibility timeout cancels an executing PostgreSQL read on the server', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url });
  const observer = new PrismaClient({ datasourceUrl: url });
  const marker = 'synthetic-eligibility-' + randomUUID();
  let backendPid = 0;
  try {
    await assert.rejects(withCampaignEligibilityDeadline(db, 500, new AbortController().signal, async (tx) => {
      const rows = await tx.$queryRawUnsafe<{ pid: number }[]>('SELECT pg_backend_pid() AS pid');
      backendPid = rows[0].pid;
      await tx.$queryRawUnsafe(`SELECT pg_sleep(10) /* ${marker} */`);
    }), /57014|statement timeout/i);
    assert.ok(backendPid > 0);
    const active = await observer.$queryRawUnsafe<{ active: boolean }[]>(
      "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND state = 'active' AND query LIKE $2) AS active",
      backendPid, '%' + marker + '%',
    );
    assert.equal(active[0].active, false);
  } finally {
    await Promise.all([db.$disconnect(), observer.$disconnect()]);
  }
});

test('genuine unattributed opt-outs require matching archived evidence and reject stale reviews', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL; assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url }); const store = new PostgresCampaignStorage(db);
  const instance = await db.instance.create({ data: { name: 'reconcile-' + randomUUID() } });
  const phone = '+1202' + String(Math.floor(Math.random() * 10000000)).padStart(7, '0');
  const lid = '123456789@lid', pn = phone.slice(1) + '@s.whatsapp.net', id = randomUUID();
  const timestamp = Math.floor(Date.now() / 1000), at = new Date(timestamp * 1000).toISOString();
  try {
    await suppressInboundOptOut(store, 'messages.upsert', { key: { id, fromMe: false, remoteJid: lid },
      messageTimestamp: timestamp, message: { conversation: 'STOP' } }, at, instance.id);
    let overview = await store.listSenderProtection();
    const generation = overview.numbers.find(n => n.instanceId === instance.id)!.hold!.generation;
    const observations = await store.listUnattributedObservations(instance.id); assert.equal(observations.length, 1);
    const archived = await db.message.create({ data: { instanceId: instance.id, remoteJid: lid, remoteJidAlt: pn,
      waMessageId: id, key: { id, fromMe: false, remoteJid: lid, remoteJidAlt: pn },
      message: { conversation: 'STOP' }, messageType: 'conversation', source: 'web', messageTimestamp: timestamp } });
    const review = { instanceId: instance.id, generation, observationId: observations[0].id,
      archiveRecordId: archived.id, operator: 'Synthetic reviewer', evidence: 'Matched original inbound event and archive' };
    assert.equal((await store.reconcileUnattributedOptOut({ ...review, archiveRecordId: 'incorrect' })).outcome, 'blocked');
    assert.ok((await store.listSenderProtection()).numbers.find(n => n.instanceId === instance.id)!.hold);
    assert.equal((await store.reconcileUnattributedOptOut({ ...review, generation: 'stale' })).outcome, 'stale');
    assert.equal((await store.reconcileUnattributedOptOut(review)).outcome, 'reconciled');
    assert.equal((await store.getOptOut(phone))?.instanceId, instance.id);
    assert.equal((await store.listOptOutEvidence(instance.id))[0].messageId, id);
    overview = await store.listSenderProtection();
    assert.equal(overview.numbers.find(n => n.instanceId === instance.id)!.hold, undefined);
    assert.equal((await store.reconcileUnattributedOptOut(review)).outcome, 'stale');
    assert.ok((await store.listSenderProtectionActions(instance.id)).some(a => a.action.includes(archived.id)));
  } finally {
    await db.$executeRawUnsafe('DELETE FROM campaigns.sender_operator_actions WHERE instance_id=$1', instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.unattributed_optout_observations WHERE hold_instance_id=$1', instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.unattributed_optout_holds WHERE instance_id=$1', instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.opt_out_evidence WHERE instance_id=$1', instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.suppressions WHERE phone=$1', phone);
    await db.instance.delete({ where: { id: instance.id } }); await db.$disconnect();
  }
});

test('individual false positives are audited, conflict checked and never clear other protection', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL; assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url }); const store = new PostgresCampaignStorage(db);
  const instance = await db.instance.create({ data: { name: 'false-positive-' + randomUUID() } });
  const lid = '123456789@lid', phone = '+12025550987', pn = phone.slice(1) + '@s.whatsapp.net';
  const timestamp = Math.floor(Date.now() / 1000), at = new Date(timestamp * 1000).toISOString();
  async function capture() {
    const messageId = randomUUID();
    const archived = await db.message.create({ data: { instanceId: instance.id, remoteJid: lid, remoteJidAlt: pn,
      waMessageId: messageId, key: { id: messageId, fromMe: false, remoteJid: lid, remoteJidAlt: pn },
      message: { conversation: 'STOP' }, messageType: 'conversation', source: 'web', messageTimestamp: timestamp } });
    await store.markUnattributedOptOut(instance.id, { messageId, jid: lid, messageText: 'STOP', occurredAt: at, observedAt: at });
    const observation = (await store.listUnattributedObservations(instance.id)).find(o => o.messageId === messageId)!;
    return { archived, observation, messageId };
  }
  async function generation() { return (await store.listSenderProtection()).numbers.find(n => n.instanceId === instance.id)!.hold!.generation; }
  try {
    const first = await capture(), second = await capture();
    const initial = await generation();
    await db.$executeRawUnsafe('INSERT INTO campaigns.sender_pauses(instance_id,threshold_percent,numerator,denominator) VALUES ($1,25,1,4)', instance.id);
    const review = { instanceId: instance.id, generation: initial, observationId: first.observation.id,
      archiveRecordId: first.archived.id, operator: 'Reviewer', evidence: 'Reviewed the original context independently',
      resolution: 'false_positive' as const, verifiedFalsePositive: true };
    assert.equal((await store.reconcileUnattributedOptOut({ ...review, verifiedFalsePositive: false })).reason, 'verification_required');
    assert.equal((await store.reconcileUnattributedOptOut({ ...review, generation: 'stale' })).outcome, 'stale');
    await db.$executeRawUnsafe('INSERT INTO campaigns.opt_out_evidence(instance_id,message_id,phone,opted_out_at) VALUES ($1,$2,$3,$4::timestamptz)', instance.id, first.messageId, phone, at);
    assert.equal((await store.reconcileUnattributedOptOut(review)).reason, 'conflicting_opt_out_evidence');
    await db.$executeRawUnsafe('DELETE FROM campaigns.opt_out_evidence WHERE instance_id=$1', instance.id);
    await store.optOut({ phone, optedOutAt: at });
    assert.equal((await store.reconcileUnattributedOptOut(review)).reason, 'conflicting_opt_out_evidence');
    await db.$executeRawUnsafe('DELETE FROM campaigns.suppressions WHERE phone=$1', phone);
    assert.equal((await store.reconcileUnattributedOptOut(review)).outcome, 'reconciled');
    assert.equal((await store.listUnattributedObservations(instance.id)).length, 1);
    assert.equal(await store.senderProtection(instance.id, 'unused'), 'paused');
    const secondReview = { ...review, observationId: second.observation.id, archiveRecordId: second.archived.id };
    assert.equal((await store.reconcileUnattributedOptOut(secondReview)).outcome, 'stale');
    assert.equal((await store.reconcileUnattributedOptOut({ ...secondReview, generation: await generation() })).outcome, 'reconciled');
    assert.equal((await store.listSenderProtection()).numbers.find(n => n.instanceId === instance.id)!.hold, undefined);
    assert.equal(await store.senderProtection(instance.id, 'unused'), 'paused');
    assert.equal(await store.getOptOut(phone), undefined);
    const resolved = await db.$queryRawUnsafe<Array<{ resolution_kind: string; resolved_phone: string | null }>>(
      'SELECT resolution_kind,resolved_phone FROM campaigns.unattributed_optout_observations WHERE hold_instance_id=$1', instance.id);
    assert.ok(resolved.every(row => row.resolution_kind === 'false_positive' && row.resolved_phone === null));
    assert.ok((await store.listSenderProtectionActions(instance.id)).some(row => row.action.startsWith('false_positive:') && row.outcome === 'reconciled'));
    await store.markUnattributedOptOut(instance.id); // Pre-existing aggregate without observation evidence.
    const third = await capture();
    assert.equal((await store.reconcileUnattributedOptOut({ ...review, generation: await generation(), observationId: third.observation.id, archiveRecordId: third.archived.id })).outcome, 'reconciled');
    assert.ok((await store.listSenderProtection()).numbers.find(n => n.instanceId === instance.id)!.hold);
    const legacyGeneration = await generation();
    const legacyRelease = { instanceId: instance.id, target: 'unattributed' as const, generation: legacyGeneration,
      action: 'release' as const, operator: 'Reviewer', evidence: 'Reviewed all legacy observations', verifiedFalsePositive: true };
    assert.equal((await store.resolveSenderProtection(legacyRelease)).reason, 'legacy_evidence_required');
    assert.equal((await store.attachUnattributedEvidence({instanceId:instance.id,generation:legacyGeneration,
      reference:'case:legacy-reviewed',operator:'Reviewer',evidence:'Verified all legacy observations independently'})).outcome, 'attached');
    assert.equal((await store.resolveSenderProtection({...legacyRelease,generation:await generation()})).outcome, 'released');
    assert.equal(await store.senderProtection(instance.id, 'unused'), 'paused');
  } finally {
    await db.$executeRawUnsafe('DELETE FROM campaigns.sender_operator_actions WHERE instance_id=$1', instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.unattributed_optout_observations WHERE hold_instance_id=$1', instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.unattributed_optout_holds WHERE instance_id=$1', instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.opt_out_evidence WHERE instance_id=$1', instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.sender_pauses WHERE instance_id=$1', instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.suppressions WHERE phone=$1', phone);
    await db.instance.delete({ where: { id: instance.id } }); await db.$disconnect();
  }
});

test('missing message IDs remain held despite similar archived records and evidence attachments', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL; assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url }); const store = new PostgresCampaignStorage(db);
  const instance = await db.instance.create({ data: { name: 'missing-evidence-' + randomUUID() } });
  const lid='88776655@lid', phone='+12025550763', pn=phone.slice(1)+'@s.whatsapp.net';
  const timestamp=Math.floor(Date.now()/1000), at=new Date(timestamp*1000).toISOString();
  async function archive() { const id=randomUUID(); return db.message.create({ data: { instanceId:instance.id, remoteJid:lid,remoteJidAlt:pn,
    waMessageId:id,key:{id,fromMe:false,remoteJid:lid,remoteJidAlt:pn},message:{conversation:'STOP'},messageType:'conversation',source:'web',messageTimestamp:timestamp } }); }
  async function hold() { return (await store.listSenderProtection()).numbers.find(n=>n.instanceId===instance.id)!.hold!; }
  try {
    await store.markUnattributedOptOut(instance.id,{jid:lid, messageText:'STOP',occurredAt:at,observedAt:at});
    const first=await archive(), duplicate=await archive();
    const observation=(await store.listUnattributedObservations(instance.id))[0]; assert.equal(observation.candidates.length,0);
    const before=(await hold()).generation;
    assert.equal((await store.attachUnattributedEvidence({instanceId:instance.id,generation:before,observationId:observation.id,
      reference:'',operator:'Reviewer',evidence:'Keep pending independent evidence',action:'keep'})).outcome,'kept');
    const attachment={instanceId:instance.id,generation:(await hold()).generation,observationId:observation.id,reference:'case:synthetic-42',operator:'Reviewer',evidence:'Independently reviewed original records'};
    assert.equal((await store.attachUnattributedEvidence(attachment)).outcome,'attached');
    assert.ok(await hold());
    assert.equal((await store.attachUnattributedEvidence(attachment)).outcome,'stale');
    const review={instanceId:instance.id,generation:await hold().then(h=>h.generation),observationId:observation.id,
      archiveRecordId:first.id,operator:'Reviewer',evidence:'Matched source event to archived message'};
    assert.equal((await store.reconcileUnattributedOptOut(review)).reason,'message_id_missing');
    await db.message.delete({where:{id:duplicate.id}});
    assert.equal((await store.listUnattributedObservations(instance.id))[0].candidates.length,0);
    assert.equal((await store.reconcileUnattributedOptOut(review)).reason,'message_id_missing');
    assert.deepEqual(await store.listOptOutEvidence(instance.id),[]);
    assert.ok(await hold());
    await store.markUnattributedOptOut(instance.id);
    const legacy=await hold(); assert.equal(legacy.legacyUntracked,true);
    assert.equal((await store.attachUnattributedEvidence({...attachment,generation:legacy.generation,observationId:undefined})).outcome,'attached');
    assert.ok((await hold()).legacyUntracked);
    const actions=await store.listSenderProtectionActions(instance.id);
    assert.ok(actions.some(a=>a.action==='keep_observation:'+observation.id && a.outcome==='kept'));
    assert.ok(actions.some(a=>a.action==='attach_evidence:legacy' && a.evidence.includes('case:synthetic-42')));
    assert.ok(actions.some(a=>a.action==='attach_evidence:'+observation.id && a.outcome==='attached'));
  } finally {
    await db.$executeRawUnsafe('DELETE FROM campaigns.sender_operator_actions WHERE instance_id=$1',instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.unattributed_optout_observations WHERE hold_instance_id=$1',instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.unattributed_optout_holds WHERE instance_id=$1',instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.opt_out_evidence WHERE instance_id=$1',instance.id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.suppressions WHERE phone=$1',phone);
    await db.instance.delete({where:{id:instance.id}});await db.$disconnect();
  }
});

test('sender enrollment survives start replays and only explicit approval adds a later number', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL; assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url }); const store = new PostgresCampaignStorage(db);
  const id = 'sender-enrollment-' + randomUUID();
  try {
    await store.saveCampaign({ id, name: 'Enrollment', audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
      participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {} });
    assert.equal(await store.startIdempotent(id, 'start', ['first']), 'started');
    assert.equal(await store.startIdempotent(id, 'start', ['later']), 'started');
    assert.deepEqual((await store.getCampaign(id))?.enrolledInstanceIds, ['first']);
    assert.deepEqual(await Promise.all([store.enrollSender(id, 'later'), store.enrollSender(id, 'later')]), [true, true]);
    assert.deepEqual((await store.getCampaign(id))?.enrolledInstanceIds, ['first','later']);
    await db.$executeRawUnsafe("UPDATE campaigns.definitions SET payload=payload-'enrolledInstanceIds' WHERE id=$1", id);
    assert.equal(await store.enrollSender(id, 'reviewed'), true);
    assert.deepEqual((await store.getCampaign(id))?.enrolledInstanceIds, ['reviewed']);
  } finally {
    await db.$executeRawUnsafe('DELETE FROM campaigns.definitions WHERE id=$1', id); await db.$disconnect();
  }
});

test('concurrent neutral reads preserve raw history and one explicit operator label claim', async () => {
  const { default: express } = await import('express');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL; assert.ok(url);
  const db = new PrismaClient({ datasourceUrl: url });
  const other = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db), second = new PostgresCampaignStorage(other);
  const id = randomUUID(), phone = '+12025550981', markedPhone = '+12025550982', legacyPhone = '+12025550983', sender = 'synthetic-' + id;
  const at = new Date().toISOString();
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let labels = 0;
  const source = { snapshot: async () => { throw new Error('unexpected planning'); } };
  const app = express(); app.use(express.json());
  const label = async (_instance: string, recipient: string) => {
    assert.equal(recipient, phone); labels++;
    assert.ok(await second.getOutcomeLabelClaim(id, phone));
    entered(); await gate;
  };
  app.use('/a', createCampaignRouter(store, source, (_req, _res, next) => next(), undefined, label));
  app.use('/b', createCampaignRouter(second, source, (_req, _res, next) => next(), undefined, label));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    await store.saveCampaign({ id, name: 'Concurrent defaults', audience: { sources: ['imported'], combine: 'OR' },
      templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
      participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {},
      webhook: { targetUrl: 'https://example.invalid/hooks', signingSecret: 'synthetic-only' },
      outcomeStatuses: [{ id: 'needs-follow-up', name: 'Needs follow-up', color: '#000000', countsAsSuccess: false, labelId: 'follow-up' },
        { id: 'done', name: 'Done', color: '#111111', countsAsSuccess: true }] });
    for (const recipient of [phone, markedPhone, legacyPhone]) {
      await store.upsertRecipient({ campaignId: id, phone: recipient, sources: ['imported'], variables: {} });
      const send = randomUUID();
      assert.equal(await store.reserve({ id: send, campaignId: id, phone: recipient, instanceId: sender, language: 'en', state: 'reserved', createdAt: at, updatedAt: at }), true);
      assert.equal(await store.transition(send, 'reserved', 'dispatching', at), true);
      assert.equal(await store.transition(send, 'dispatching', 'sent', at, randomUUID()), true);
    }
    await store.appendOutcome({ id: randomUUID(), campaignId: id, phone: markedPhone, statusId: 'done', markedBy: 'operator', markedAt: at });
    const legacy = await store.appendOutcome({ id: randomUUID(), campaignId: id, phone: legacyPhone,
      statusId: 'needs-follow-up', markedBy: 'system', markedAt: at });
    const eventCount = (await second.listWebhookEvents(id)).length;
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const initialize = (prefix: string) => fetch(`${base}/${prefix}/${id}/replies/initialize-outcomes`, { method: 'POST' });
    const read = async (recipient: string) => {
      const response = await fetch(`${base}/b/${id}/recipients/${recipient}/outcome`);
      assert.equal(response.status, 200); return response.json();
    };
    assert.deepEqual((await Promise.all([initialize('a'), initialize('b')])).map(response => response.status), [204, 204]);
    assert.equal(labels, 0);
    assert.deepEqual((await read(phone)).history, []);
    const old = await read(legacyPhone);
    assert.equal(old.current, null); assert.equal(old.outcomeStatusSource, 'legacy-automatic');
    assert.equal(old.history[0].id, legacy.id);
    assert.equal((await read(markedPhone)).current.statusId, 'done');
    assert.equal((await second.listWebhookEvents(id)).length, eventCount);

    const mark = (prefix: string) => fetch(`${base}/${prefix}/${id}/recipients/${phone}/outcome`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'explicit-operator-mark' },
      body: JSON.stringify({ statusId: 'needs-follow-up', markedBy: 'operator' }),
    });
    const first = mark('a');
    await Promise.race([started, new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error('label not entered')), 10000); timer.unref(); })]);
    const concurrent = await mark('b'); assert.equal(concurrent.status, 409);
    assert.equal(labels, 1); assert.ok(await second.getOutcomeLabelClaim(id, phone));
    assert.equal((await read(phone)).current, null);
    assert.equal((await read(phone)).outcomeLabelPending, true);
    assert.equal((await initialize('b')).status, 204);
    release();
    const response = await first; assert.equal(response.status, 201);
    const saved = await response.json();
    assert.equal(saved.source, 'operator'); assert.equal(saved.statusId, 'needs-follow-up');
    const replay = await mark('b'); assert.equal(replay.status, 201); assert.deepEqual(await replay.json(), saved);
    const outcomes = await second.listOutcomes(id, phone);
    assert.equal(outcomes.length, 1); assert.equal(outcomes[0].statusId, 'needs-follow-up');
    assert.equal((await read(phone)).current.id, saved.id);
    assert.equal((await read(phone)).outcomeStatusSource, 'operator');
    assert.equal((await second.listOutcomes(id, markedPhone))[0].statusId, 'done');
    assert.equal((await second.listOutcomes(id, markedPhone)).length, 1);
    assert.equal((await second.listOutcomes(id, legacyPhone))[0].id, legacy.id);
    assert.equal(await second.getOutcomeLabelClaim(id, phone), undefined);
    assert.equal(labels, 1);
    assert.equal((await second.listWebhookEvents(id)).filter(event => event.event === 'recipient.outcome_changed' && event.data.phone === phone).length, 1);
  } finally {
    release(); await new Promise<void>(resolve => server.close(() => resolve()));
    await db.$executeRaw`DELETE FROM campaigns.webhook_events WHERE campaign_id=${id}`;
    await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${id}`;
    await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${id}`;
    await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${id}`;
    await Promise.all([db.$disconnect(), other.$disconnect()]);
  }
});


test('real inbound activity and quoted reply attribution drive campaign-scoped replies independently of operator outcomes without duplicate events', async () => {
  const { default: express } = await import('express');
  const { createCampaignRouter } = await import('../src/campaigns/router');
  const { createCampaignInboundHandler } = await import('../src/campaigns/inbound-events');
  const { CoreCampaignPlanningSource } = await import('../src/campaigns/planning-source');
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url);
  assert.equal(process.env.DATABASE_CONNECTION_URI, url);
  const db = new PrismaClient({ datasourceUrl: url });
  const reader = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db), reopened = new PostgresCampaignStorage(reader);
  const activity = new OutboundSafetyService(db as any);
  const source = new CoreCampaignPlanningSource(reader as any, () => false, async () => undefined,
    async () => { throw new Error('unexpected campaign planning'); });
  const id = randomUUID(), overlapId = randomUUID();
  const ids = [id, overlapId];
  const sendTime = Math.floor((Date.now() - 3600000) / 1000) * 1000;
  const at = new Date(sendTime).toISOString();
  const inboundAt = new Date(sendTime + 60000);
  const single = '+12025550951', shared = '+12025550952', wrong = '+12025550953';
  const outgoingOnly = '+12025550954', historic = '+12025550955', old = '+12025550956';
  const jid = (phone: string) => phone.slice(1) + '@s.whatsapp.net';
  const sender = await db.instance.create({ data: { name: 'replies-a-' + id } });
  const different = await db.instance.create({ data: { name: 'replies-b-' + id } });
  const warns: string[] = [];
  const capture = (storage: PostgresCampaignStorage) => createCampaignInboundHandler({
    storage,
    resolveInstanceId: async (name) => name === sender.name ? sender.id : name === different.name ? different.id : undefined,
    reconcileReceipts: async () => undefined,
    warn: message => warns.push(message),
  });
  const ingest = capture(store), ingestOther = capture(reopened);
  const definition: CampaignDefinition = {
    id, name: 'Reply evidence fixture', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Synthetic' } }, variableDefaults: {}, fallbackLanguage: 'en',
    participatingInstances: 'all', defaultDailyCap: 10, routingRules: [], cooldownDays: 0, optOutKeywords: {},
    outcomeStatuses: [{ id: 'custom-resolved', name: 'Resolved with operator', color: '#000000', countsAsSuccess: true }],
    webhook: { targetUrl: 'https://example.invalid/hooks', signingSecret: 'synthetic-only' },
  };
  const ops: string[] = [];
  const app = express(); app.use(express.json());
  app.use('/campaigns', createCampaignRouter(reopened, source, (_req, _res, next) => next(), {
    send: async (instanceId, phone, message) => {
      assert.equal(instanceId, sender.id); assert.equal(phone, single);
      ops.push(message); return { messageId: 'synthetic-operator-answer' };
    },
  }));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    await store.saveCampaign(definition);
    await store.saveCampaign({ ...definition, id: overlapId });
    const sendIds = new Map<string, string>();
    for (const [campaignId, phone] of [
      [id, single], [id, shared], [id, wrong], [id, outgoingOnly], [id, historic], [id, old], [overlapId, shared],
    ]) {
      const rowId = randomUUID(), providerId = randomUUID();
      sendIds.set(campaignId + phone, providerId);
      await store.upsertRecipient({ campaignId, phone, sources: ['imported'], variables: phone === single ? { full_name: 'Imported Example' } : {} });
      assert.equal(await store.reserve({ id: rowId, campaignId, phone, instanceId: sender.id,
        language: 'en', state: 'reserved', createdAt: at, updatedAt: at }), true);
      assert.equal(await store.transition(rowId, 'reserved', 'dispatching', at), true);
      assert.equal(await store.transition(rowId, 'dispatching', 'sent', at, providerId), true);
    }
    await db.contact.create({ data: { instanceId: sender.id, remoteJid: jid(single), pushName: 'Synthetic Ada', username: 'ada-demo' } });
    await db.chat.create({ data: { instanceId: sender.id, remoteJid: jid(single), name: 'Ada Saved' } });
    await db.contact.create({ data: { instanceId: different.id, remoteJid: jid(single), pushName: 'Wrong sender name' } });
    await store.appendOutcome({ id: randomUUID(), campaignId: id, phone: single, statusId: 'custom-resolved',
      markedBy: 'operator', markedAt: at });

    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/campaigns`;
    const list = async (campaignId: string) => {
      const response = await fetch(`${base}/${campaignId}/replies`);
      assert.equal(response.status, 200); return (await response.json()).conversations as any[];
    };
    const get = (rows: any[], phone: string) => rows.find(row => row.phone === phone);
    const replyEvents = async (campaignId: string) =>
      (await reopened.listWebhookEvents(campaignId)).filter(event => event.event === 'recipient.reply_received');
    const event = (phone: string, messageId: string, time: Date, options: { quoted?: string; fromMe?: boolean; instanceId?: string; lid?: string } = {}) => ({
      key: { remoteJid: options.lid ?? jid(phone), ...(options.lid ? { remoteJidAlt: jid(phone) } : {}),
        id: messageId, fromMe: options.fromMe ?? false },
      instanceId: options.instanceId ?? sender.id, messageTimestamp: time.getTime() / 1000,
      message: { conversation: 'Synthetic hello' },
      ...(options.quoted ? { contextInfo: { stanzaId: options.quoted } } : {}),
    });

    assert.equal(get(await list(id), shared).replied, false);
    assert.equal(get(await list(id), shared).outcomeStatusId, null);
    assert.equal((await reopened.listOutcomes(id, shared)).length, 0); // GET remains pure.
    // Conflicting explicit phone aliases, status publications, future timestamps and LID-only events
    // must not be attributed by guessing.
    const rejected = event(wrong, 'conflicting-pn', inboundAt);
    await ingest('messages.upsert', { ...rejected, key: { ...rejected.key, remoteJidAlt: jid(single) } }, '', sender.name);
    await ingest('messages.upsert', { ...event(wrong, 'status-publication', inboundAt), statusKind: 'group' }, '', sender.name);
    await ingest('messages.upsert', event(wrong, 'future-event', new Date(Math.floor(Date.now() / 1000) * 1000 + 30000)), '', sender.name);
    const lidOnly = event(wrong, 'unknown-lid', inboundAt, { lid: '123456789@lid' });
    await ingest('messages.upsert', { ...lidOnly, key: { ...lidOnly.key, remoteJidAlt: undefined } }, '', sender.name);
    await activity.recordActivity(sender.id, jid(single), false, inboundAt);
    const reply = event(single, 'real-inbound-single', inboundAt, { lid: '123456789@lid' });
    // The exact production campaign inbound callback receives duplicate provider events on independent connections.
    await Promise.all([ingest('messages.upsert', reply, '', sender.name), ingestOther('messages.upsert', reply, '', sender.name)]);
    await activity.recordActivity(sender.id, jid(shared), false, inboundAt);
    await ingest('messages.upsert', event(shared, 'overlap-unquoted', inboundAt), '', sender.name);
    await activity.recordActivity(different.id, jid(wrong), false, inboundAt);
    await ingest('messages.upsert', event(wrong, 'wrong-sender', inboundAt, { instanceId: different.id }), '', different.name);
    await activity.recordActivity(sender.id, jid(outgoingOnly), true, inboundAt);
    await ingest('messages.upsert', event(outgoingOnly, 'outbound-not-reply', inboundAt, { fromMe: true }), '', sender.name);
    await activity.recordActivity(sender.id, jid(old), false, new Date(sendTime - 10000));
    await ingest('messages.upsert', event(old, 'before-campaign', new Date(sendTime - 10000)), '', sender.name);
    // Historical core activity exists even if the campaign callback wasn't yet installed.
    await activity.recordActivity(sender.id, jid(historic), false, inboundAt);
    // Unmatched provider quote cannot manufacture campaign attribution.
    await ingest('messages.upsert', event(shared, 'unknown-quote', inboundAt, { quoted: 'noncampaign' }), '', sender.name);
    const ambiguous = await list(id);
    assert.equal(get(ambiguous, single).replyEvidence, 'attributed');
    assert.equal(get(ambiguous, single).replies.length, 1);
    assert.equal(get(ambiguous, single).outcomeStatusName, 'Resolved with operator');
    assert.deepEqual(get(ambiguous, single).searchNames, ['Synthetic Ada', 'Ada Saved', 'ada-demo', 'Imported Example']);
    assert.equal(get(ambiguous, shared).replyEvidence, 'activity');
    assert.equal(get(ambiguous, shared).replies.length, 0);
    assert.equal(get(await list(overlapId), shared).replyEvidence, 'activity');
    assert.equal(get(ambiguous, historic).replyEvidence, 'activity');
    for (const phone of [wrong, outgoingOnly, old]) {
      assert.equal(get(ambiguous, phone).replied, false);
      assert.equal(get(ambiguous, phone).replyEvidence, null);
    }
    assert.equal((await replyEvents(id)).length, 1);
    assert.equal((await replyEvents(overlapId)).length, 0);
    assert.equal((await reopened.listOutcomes(id, shared)).length, 0); // Ambiguous activity caused no write.

    const quote = event(shared, 'exact-quoted', inboundAt, { quoted: sendIds.get(overlapId + shared) });
    await Promise.all([ingest('messages.upsert', quote, '', sender.name), ingestOther('messages.upsert', quote, '', sender.name)]);
    assert.equal(get(await list(id), shared).replyEvidence, 'activity');
    assert.equal(get(await list(overlapId), shared).replyEvidence, 'attributed');
    assert.equal((await replyEvents(id)).length, 1);
    assert.equal((await replyEvents(overlapId)).length, 1);
    assert.equal((await replyEvents(overlapId))[0].data.messageId, 'exact-quoted');

    const statuses = await (await fetch(`${base}/${id}/outcome-statuses`)).json();
    assert.deepEqual(statuses.map((status: any) => status.id), ['custom-resolved', 'needs-follow-up']);
    assert.equal(statuses[1].countsAsSuccess, false); assert.equal(statuses[1].labelId, undefined);
    const initialize = () => fetch(`${base}/${id}/replies/initialize-outcomes`, { method: 'POST' });
    assert.deepEqual((await Promise.all([initialize(), initialize()])).map(response => response.status), [204, 204]);
    const initialized = await list(id);
    assert.equal(get(initialized, single).outcomeStatusId, 'custom-resolved');
    assert.equal(get(initialized, single).outcomeStatusName, 'Resolved with operator');
    assert.equal(get(initialized, shared).outcomeStatusId, null);
    assert.equal(get(initialized, shared).replied, true);
    assert.equal(get(initialized, historic).replied, true);
    assert.equal(get(initialized, wrong).replied, false);
    assert.equal(get(initialized, wrong).outcomeStatusId, null);
    assert.equal(get(initialized, shared).outcomeStatusName, null);
    assert.equal(get(initialized, single).outcomeStatusSource, 'operator');
    assert.equal((await reopened.listOutcomes(id, single)).length, 1);
    assert.equal((await reopened.listOutcomes(id, shared)).length, 0);
    assert.equal((await reopened.listOutcomes(id, wrong)).length, 0);
    assert.equal((await reopened.listWebhookEvents(id)).filter(event =>
      event.event === 'recipient.outcome_changed' && event.data.phone === shared).length, 0);
    const media = event(single, 'real-inbound-media', new Date(inboundAt.getTime() + 1000));
    await ingest('messages.upsert', { ...media, message: { imageMessage: { caption: 'Synthetic caption', mediaKey: 'not copied' } } }, '', sender.name);
    const recordedMedia = (await reopened.listReplies(id)).find(row => row.messageId === 'real-inbound-media');
    assert.equal(recordedMedia?.text, 'Synthetic caption');
    assert.equal((await replyEvents(id)).length, 2);
    const answered = await fetch(`${base}/${id}/replies`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: single, text: 'Synthetic answer' }),
    });
    assert.equal(answered.status, 201); assert.deepEqual(ops, ['Synthetic answer']);
    const after = get(await list(id), single);
    assert.equal(after.replied, true); assert.equal(after.replyEvidence, 'attributed');
    assert.deepEqual(after.replies.map((row: any) => row.direction), ['inbound', 'inbound', 'outbound']);
    assert.equal(after.outcomeStatusId, 'custom-resolved');
    assert.equal((await replyEvents(id)).length, 2); assert.deepEqual(warns, []);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const campaignId of ids) {
      await db.$executeRaw`DELETE FROM campaigns.webhook_events WHERE campaign_id=${campaignId}`;
      await db.$executeRaw`DELETE FROM campaigns.replies WHERE campaign_id=${campaignId}`;
      await db.$executeRaw`DELETE FROM campaigns.sends WHERE campaign_id=${campaignId}`;
      await db.$executeRaw`DELETE FROM campaigns.recipients WHERE campaign_id=${campaignId}`;
      await db.$executeRaw`DELETE FROM campaigns.definitions WHERE id=${campaignId}`;
    }
    await db.instance.deleteMany({ where: { id: { in: [sender.id, different.id] } } });
    await Promise.all([db.$disconnect(), reader.$disconnect()]);
  }
});


test('PostgreSQL active campaign content edit and admission serialize across connections', async () => {
  const url = process.env.CAMPAIGNS_TEST_DATABASE_URL;
  assert.ok(url, 'CAMPAIGNS_TEST_DATABASE_URL is required');
  const db = new PrismaClient({ datasourceUrl: url });
  const second = new PrismaClient({ datasourceUrl: url });
  const store = new PostgresCampaignStorage(db);
  const concurrent = new PostgresCampaignStorage(second);
  const suffix = randomUUID();
  const id = 'content-revision-' + suffix;
  const instance = 'content-sender-' + suffix;
  const at = '2026-01-05T12:00:00.000Z';
  const definition: CampaignDefinition = {
    id, name: 'Synthetic revision fence', audience: { sources: ['imported'], combine: 'OR' },
    templates: { en: { text: 'Original body', linkPreview: false } },
    variableDefaults: {}, fallbackLanguage: 'en', participatingInstances: 'all',
    defaultDailyCap: 7, hourlyCap: 2, routingRules: [], cooldownDays: 0,
    optOutKeywords: { en: ['STOP'] },
  };
  const makeSend = (phone: string, revision?: string): CampaignSendRecord => ({
    id: 'send-' + randomUUID(), campaignId: id, phone, instanceId: instance, language: 'en',
    ...(revision ? { contentRevision: revision } : {}), state: 'reserved', createdAt: at, updatedAt: at,
  });
  const phones = ['+12025550951', '+12025550952', '+12025550953', '+12025550954', '+12025550955'];
  try {
    await store.saveCampaign(definition);
    await store.startIdempotent(id, 'synthetic-start', [instance]);
    for (const phone of phones) await store.upsertRecipient({ campaignId: id, phone, sources: ['imported'], variables: {} });
    const admitted = makeSend(phones[0]);
    assert.equal(await store.reserve(admitted, null), true);
    assert.equal(await store.transition(admitted.id, 'reserved', 'dispatching', at), true);
    assert.equal(await store.recordQueueAdmission(admitted.id, 'queue-' + suffix, at), true);
    const [old] = await store.listSends(id);

    const replacement = await concurrent.updateContent(id, {
      expectedRevision: null, templates: { en: 'Replacement future body' },
      optOutLines: { en: 'For removal reply STOP.' },
    });
    assert.ok(replacement?.contentRevision);
    const firstRevision = replacement.contentRevision;
    assert.equal((await store.getCampaign(id))?.contentRevision, firstRevision);
    // A worker which planned on the obsolete original snapshot cannot insert.
    assert.equal(await store.reserve(makeSend(phones[1]), null), false);
    assert.deepEqual(await store.listSends(id), [old]);
    const newSend = makeSend(phones[1], firstRevision);
    assert.equal(await store.reserve(newSend, firstRevision), true);
    assert.equal(await store.transition(newSend.id, 'reserved', 'dispatching', at), true);
    assert.equal(await store.transition(newSend.id, 'dispatching', 'sent', at, 'new-message'), true);
    assert.equal((await store.listSends(id)).find((send) => send.id === newSend.id)?.contentRevision, firstRevision);

    // Independent edit and reserve race on the same row. Either the send was
    // admitted before the edit (old revision frozen) or it must be rejected.
    const racingSend = makeSend(phones[2], firstRevision);
    const [racedEdit, admittedBefore] = await Promise.all([
      store.updateContent(id, {
        expectedRevision: firstRevision, templates: { en: 'Third future body' },
      }),
      concurrent.reserve(racingSend, firstRevision),
    ]);
    assert.ok(racedEdit?.contentRevision && racedEdit.contentRevision !== firstRevision);
    const nextRevision = racedEdit.contentRevision;
    const records = await concurrent.listSends(id);
    assert.deepEqual(records.find((send) => send.id === admitted.id), old);
    assert.equal(records.find((send) => send.id === newSend.id)?.messageId, 'new-message');
    if (admittedBefore) assert.deepEqual(records.find((send) => send.id === racingSend.id), racingSend);
    else assert.equal(records.some((send) => send.id === racingSend.id), false);
    assert.equal(await concurrent.reserve(makeSend(phones[3], firstRevision), firstRevision), false);
    assert.equal(await concurrent.reserve(makeSend(phones[3], nextRevision), nextRevision), true);
    const persisted = await store.getCampaign(id);
    assert.equal(persisted?.defaultDailyCap, definition.defaultDailyCap);
    assert.equal(persisted?.hourlyCap, definition.hourlyCap);
    assert.deepEqual(persisted?.enrolledInstanceIds, [instance]);
    assert.deepEqual(persisted?.contentHistory?.map(({ replacedAt: _at, ...record }) => record), [
      { revision: null, templates: { en: 'Original body' },
        selectedOptOutLines: { en: 'To opt out, reply STOP.' } },
      { revision: firstRevision, templates: { en: 'Replacement future body' }, optOutLines: { en: 'For removal reply STOP.' },
        selectedOptOutLines: { en: 'For removal reply STOP.' } },
    ]);
    assert.deepEqual(persisted?.contentSelectedOptOutLines, { en: 'For removal reply STOP.' });
    // The old correlated queue and its cap/safety record still point to the
    // old revision, and historical actual message identifiers never change.
    assert.deepEqual(await concurrent.findQueuedSend(instance, 'queue-' + suffix), old);
    assert.equal(await store.transitionLifecycle(id, 'running', 'pause'), true);
    assert.equal(await concurrent.reserve(makeSend(phones[4], nextRevision), nextRevision), false);
    const paused = await concurrent.updateContent(id, {
      expectedRevision: nextRevision, templates: { en: 'Paused future body' },
    });
    assert.ok(paused?.contentRevision);
    assert.equal(await store.transitionLifecycle(id, 'paused', 'cancel'), true);
    assert.equal(await concurrent.updateContent(id, {
      expectedRevision: paused.contentRevision, templates: { en: 'Too late' },
    }), undefined);
  } finally {
    await db.$executeRawUnsafe('DELETE FROM campaigns.webhook_events WHERE campaign_id=$1', id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.sends WHERE campaign_id=$1', id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.recipients WHERE campaign_id=$1', id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.requests WHERE campaign_id=$1', id);
    await db.$executeRawUnsafe('DELETE FROM campaigns.definitions WHERE id=$1', id);
    await Promise.all([db.$disconnect(), second.$disconnect()]);
  }
});
