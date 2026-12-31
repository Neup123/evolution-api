import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { isJidNewsletter, jidNormalizedUser } from 'baileys';
import { canonicalGroupStatusTarget, validateStatusOptions } from '../src/utils/baileys-status';
import { canonicalMediaParent, hasLegacyImagePoll, hasLegacyLinkedMedia, isLinkedMedia, legacyImagePollContent, legacyLinkedMediaContent, normalizeLinkedMedia, validateLinkedMedia } from '../src/utils/linked-media';
import { canonicalNewsletterKey, newsletterMutationKey, validateNewsletterPublication } from '../src/utils/newsletter-send';
import { DELIVERY_UNKNOWN, DeliveryUnknownError, NativeSendGate, PreTransportTimeoutError } from '../src/utils/native-send-gate';
import { queuedCampaignOptOut } from '../src/campaigns/opt-out';
import { withCampaignEligibilityDeadline } from '../src/campaigns/queue-eligibility-postgres';
import { CampaignQueueWindowError, queuedCampaignLimit, queuedCampaignWindowDecision } from '../src/campaigns/queue-window';
import { buildLinkedQueuePayload, readLinkedQueuePayload } from '../src/utils/linked-publication-queue';
import { OutboundQueueCapacityError, OutboundQueueDuplicateError, OutboundQueueWaitTooLongError, QUEUEABLE_OUTBOUND_SAFETY_CODES } from '../src/api/services/outbound-message-queue.service';
import { claimLinkedMediaPart, linkedMediaParentPart, linkedMediaPart } from '../src/utils/linked-media-ledger';
import { linkedMediaLedger } from '../src/api/services/linked-media-ledger';
import { fixtureClass } from './helpers/production-method-fixture';
import { PendingLinkedParentAcks } from '../src/utils/pending-linked-parent-ack';

class QueueRefusal extends Error {
  status = 429;
  constructor(details: any) {
    super(details.message);
    Object.defineProperty(this, 'message', { value: [details] });
  }
}

function fixture() {
  const env = { EVOLUTION_NATIVE_STATUS: 'true', EVOLUTION_NATIVE_LINKED_MEDIA: 'true', EVOLUTION_NATIVE_NEWSLETTER: 'true', EVOLUTION_INSTANCE_MINIMUM_INTERVAL_MS: '0', DATABASE_PROVIDER: 'postgresql' };
  let eligibilityRechecks = 0;
  const Fixture = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts', 'BaileysStartupService', ['nativeSendGate','sendDeadlineMs','instanceMinimumGapMs','runNativeTransport','sendBaileysMessageAfterCheck','sendRawBaileysMessageWithSafety','sendLegacyLinkedPublication','mediaMessage','pollMessage','processOutboundQueue','parseOutboundSafetyError','serializeBaileysApiValue','deserializeBaileysApiValue'], {
    process: { env }, BAILEYS_VERSION: '7.3.1', TARGET_NATIVE_BAILEYS_VERSION: '7.3.1', BadRequestException: Error, TooManyRequestsException: QueueRefusal,
    PostgresCampaignStorage: class {
      async findQueuedSend() { return null; } // ordinary, non-campaign linked publication
      async senderProtection(instanceId: string) { assert.equal(instanceId, 'fixture'); eligibilityRechecks++; return 'allowed'; }
    }, queuedCampaignOptOut, queuedCampaignWindowDecision, queuedCampaignLimit, withCampaignEligibilityDeadline, CampaignQueueWindowError,
    canonicalGroupStatusTarget, validateStatusOptions, canonicalMediaParent, hasLegacyImagePoll, hasLegacyLinkedMedia, isLinkedMedia, legacyImagePollContent, legacyLinkedMediaContent, normalizeLinkedMedia, validateLinkedMedia, canonicalNewsletterKey,
    newsletterMutationKey, validateNewsletterPublication, isJidNewsletter, jidNormalizedUser,
    claimLinkedMediaPart, linkedMediaParentPart, linkedMediaPart, linkedMediaLedger,
    DELIVERY_UNKNOWN, DeliveryUnknownError, NativeSendGate, PreTransportTimeoutError, buildLinkedQueuePayload, readLinkedQueuePayload,
    OutboundQueueCapacityError, OutboundQueueDuplicateError, OutboundQueueWaitTooLongError, QUEUEABLE_OUTBOUND_SAFETY_CODES, delay: async () => {}, Events: { SEND_MESSAGE: 'SEND_MESSAGE' },
  });
  const calls: string[] = [];
  const claims: any[] = [];
  const sent: unknown[] = [];
  const result = { key: { id: 'accepted', remoteJid: '1@newsletter', fromMe: true } };
  const state = { archive: true, role: 'ADMIN', row: null as any, sendError: null as Error | null, webhookFailure: false, projectionFailure: false };
  const service = Object.assign(new Fixture(), {
    stateConnection: { state: 'open' },
    outboundMessageQueue: { assertLinkedNotQueued: async () => {} },
    campaignQueueFinalizer: () => undefined,
    startOutboundQueueWorker: () => {},
    scheduleNextOutboundQueueRun: () => {},
    instanceId: 'fixture', localSettings: {}, settingsTemplates: { resolve: async () => undefined },
    pendingLinkedParentAcks: new PendingLinkedParentAcks(), findSettings: async () => ({}),
    messageHandle: { 'messages.update': async () => { calls.push('ack'); } },
    client: {
      user: { id: '123@s.whatsapp.net' }, newsletterMetadata: async (_kind: string, id: string) => ({ id, viewer_metadata: { role: state.role } }),
      sendMessage: async (jid: string, msg: unknown, opts?: any) => { calls.push('send'); sent.push({ jid, msg }); if (state.sendError) throw state.sendError; return opts?.messageId ? { ...result, key: { ...result.key, id: opts.messageId, remoteJid: jid } } : result; },
    },
    configService: { get: () => ({ SAVE_DATA: { NEW_MESSAGE: state.archive } }) },
    prismaRepository: { $transaction: async (action: (tx: object) => Promise<unknown>) => action({}), message: { findUnique: async ({ where }: any) => {
      assert.equal(where.instanceId_waMessageId.instanceId, 'fixture');
      return state.row;
    } }, linkedMediaDispatch: {
      findFirst: async ({ where }: any) => claims.find(row => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null,
      createMany: async ({ data }: any) => {
        const row = data[0];
        if (claims.some(existing => existing.instanceId === row.instanceId && existing.parentHash === row.parentHash &&
          (existing.requestKey === row.requestKey || existing.slot === row.slot))) return { count: 0 };
        claims.push({ ...row, messageId: null });
        return { count: 1 };
      },
      updateMany: async ({ where, data }: any) => {
        const row = claims.find(row => Object.entries(where).every(([key, value]) => row[key] === value));
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    } },
    outboundSafety: {
      begin: async () => { calls.push('begin'); return { allowed: true, auditId: 'audit', delayMs: 0 }; },
      sent: async () => { calls.push('sent'); }, uncertain: async () => { calls.push('uncertain'); }, failed: async () => { calls.push('failed'); },
    },
    applyOutboundPresence: async () => {},
    prepareMessage: (value: unknown) => { if (state.projectionFailure) throw Error('fixture projection failure'); return value; },
    persistArchivedMessage: async () => { calls.push('archive'); },
    sendDataWebhook: async () => { calls.push('webhook'); if (state.webhookFailure) throw Error('fixture webhook failure'); },
    logger: { warn: () => {}, info: () => {}, error: () => {} },
  });
  return { service, env, state, calls, sent, result, claims, get eligibilityRechecks() { return eligibilityRechecks; } };
}

test('experimental native publication flags fail before the send path', async () => {
  const f = fixture();
  f.env.EVOLUTION_NATIVE_NEWSLETTER = 'false';
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@newsletter', { text: 'fixture' }), /disabled/);
  f.env.EVOLUTION_NATIVE_LINKED_MEDIA = 'false';
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@lid', { album: { expectedImageCount: 2 } }), /disabled/);
  assert.deepEqual(f.calls, []);
});

test('linked media accepts only confirmed canonical same-instance parent', async () => {
  const f = fixture();
  const key = { id: 'parent', fromMe: true, remoteJid: '1@lid' };
  const content = { image: Buffer.from('fixture'), association: { type: 'HD_IMAGE_DUAL_UPLOAD', parent: key } };
  f.state.row = { instanceId: 'other', key, message: { imageMessage: {} }, serverAcceptedAt: new Date() };
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@lid', content), /same-instance/);
  f.state.row.instanceId = 'fixture';
  f.state.row.serverAcceptedAt = null;
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@lid', content), /server ACK/);
  assert.deepEqual(f.calls, []);
  f.state.row.serverAcceptedAt = new Date();
  f.state.row.key = { ...key, participant: '123@lid' };
  await f.service.sendRawBaileysMessageWithSafety('1@lid', content);
  assert.deepEqual((f.sent[0] as any).msg.association.parent, f.state.row.key);
  assert.deepEqual(f.calls, ['begin', 'send', 'sent', 'archive', 'webhook']);
});

test('channel authority and canonical server ID are required before mutation', async () => {
  const f = fixture();
  const key = { id: 'post', fromMe: true, remoteJid: '1@newsletter' };
  f.state.role = 'SUBSCRIBER';
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@newsletter', { delete: key }), /authority/);
  f.state.role = 'ADMIN';
  f.state.row = { instanceId: 'fixture', key, serverAcceptedAt: new Date() };
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@newsletter', { delete: key }), /server_id/);
  assert.deepEqual(f.calls, []);
  f.state.row.key = { ...key, server_id: 'fixture-server-id' };
  await f.service.sendRawBaileysMessageWithSafety('1@newsletter', { delete: key });
  assert.deepEqual((f.sent[0] as any).msg.delete, f.state.row.key);
  assert.deepEqual(f.calls, ['begin', 'send', 'sent']);
});

test('provider uncertainty is recorded without reporting a confirmed send', async () => {
  const f = fixture();
  f.state.sendError = new DeliveryUnknownError();
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@newsletter', { text: 'fixture' }), DeliveryUnknownError);
  assert.deepEqual(f.calls, ['begin', 'send', 'uncertain']);
});

test('post-acceptance webhook or projection failure cannot turn into send failure', async () => {
  for (const failure of ['webhookFailure', 'projectionFailure'] as const) {
    const f = fixture();
    f.state[failure] = true;
    assert.equal(await f.service.sendRawBaileysMessageWithSafety('1@newsletter', { text: 'fixture' }), f.result);
    assert.equal(f.calls.filter(x => x === 'send').length, 1);
    assert.ok(f.calls.includes('sent'));
    assert.ok(!f.calls.includes('failed') && !f.calls.includes('uncertain'));
  }
});

test('native channel supported modes and subscriber option pass through safety without ordinary chat presence', async () => {
  for (const msg of [
    { text: 'fixture' }, { image: Buffer.from('fixture') }, { video: Buffer.from('fixture') },
    { audio: Buffer.from('fixture'), ptt: true }, { document: Buffer.from('fixture'), mimetype: 'application/pdf' },
    { sticker: Buffer.from('fixture') }, { poll: { name: 'Question', values: ['A', 'B'] } },
  ]) {
    const f = fixture();
    f.service.applyOutboundPresence = async () => { throw Error('ordinary chat presence is forbidden for channel'); };
    const options = { newsletterSubscriberOnly: true };
    let forwarded: unknown;
    const send = f.service.client.sendMessage;
    f.service.client.sendMessage = async (jid: string, value: unknown, opts: unknown) => {
      forwarded = opts;
      return send(jid, value);
    };
    await f.service.sendRawBaileysMessageWithSafety('1@newsletter', msg, options);
    assert.deepEqual(forwarded, { ...options, awaitServerAck: true });
    assert.deepEqual(f.calls, ['begin', 'send', 'sent', 'archive', 'webhook']);
    assert.deepEqual((f.sent[0] as any).msg, msg);
  }
});

test('channel edit transport failure remains uncertain and does not dispatch twice', async () => {
  const f = fixture();
  const key = { id: 'post', fromMe: true, remoteJid: '1@newsletter' };
  const msg = { text: 'updated', edit: key };
  f.state.row = { instanceId: 'other', key: { ...key, server_id: '42' }, serverAcceptedAt: new Date() };
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@newsletter', msg), /server_id/);
  f.state.row.instanceId = 'fixture';
  f.state.row.key.remoteJid = '2@newsletter';
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@newsletter', msg), /server_id/);
  assert.deepEqual(f.calls, []);
  f.state.row.key.remoteJid = '1@newsletter';
  f.state.sendError = Error('rejected mutation');
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@newsletter', msg), DeliveryUnknownError);
  assert.deepEqual(f.calls, ['begin', 'send', 'uncertain']);
  assert.deepEqual((f.sent[0] as any).msg.edit, f.state.row.key);
});

test('album and image poll children require original acknowledged parents; uncertain child does not resend parent', async () => {
  const image = Buffer.from('fixture');
  const digest = createHash('sha256').update(image).digest('base64');
  const optionHash = createHash('sha256').update(createHash('sha256').update('A').digest('hex') + digest).digest('hex');
  for (const [type, message, content] of [
    ['MEDIA_ALBUM', { albumMessage: { expectedVideoCount: 2 } }, { video: Buffer.from('fixture') }],
    ['MEDIA_POLL', { pollCreationMessageV3: { options: [{ optionName: 'A', optionHash }] } }, { image, caption: 'A' }],
  ] as const) {
    const f = fixture();
    const key = { id: 'parent', fromMe: true, remoteJid: '1@lid' };
    const msg = { ...content, association: { type, parent: key } };
    f.state.row = { instanceId: 'fixture', key, message, serverAcceptedAt: null };
    await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@lid', msg), /server ACK/);
    assert.deepEqual(f.calls, []);
    f.state.row.serverAcceptedAt = new Date();
    f.state.sendError = new DeliveryUnknownError();
    await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@lid', msg), DeliveryUnknownError);
    assert.deepEqual(f.calls, ['begin', 'send', 'uncertain']);
    assert.equal(f.sent.length, 1);
    assert.deepEqual((f.sent[0] as any).msg.association.parent, key);
  }
});

test('native channel acknowledgement timeout is uncertain and cannot be retried automatically', async () => {
  const f = fixture();
  f.state.sendError = Object.assign(new Error('ACK timeout'), { output: { statusCode: 408 } });
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@newsletter', { text: 'fixture' }), DeliveryUnknownError);
  assert.deepEqual(f.calls, ['begin', 'send', 'uncertain']);
});

test('durable child claim prevents redispatch after success or uncertain failure', async () => {
  for (const uncertain of [false, true]) {
    const f = fixture();
    const key = { id: 'parent', fromMe: true, remoteJid: '1@lid' };
    const content = { image: Buffer.from('fixture'), association: { type: 'HD_IMAGE_DUAL_UPLOAD', parent: key } };
    f.state.row = { instanceId: 'fixture', key, message: { imageMessage: {} }, serverAcceptedAt: new Date() };
    if (uncertain) {
      f.state.sendError = new DeliveryUnknownError();
      await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@lid', content), DeliveryUnknownError);
    } else await f.service.sendRawBaileysMessageWithSafety('1@lid', content);
    assert.equal(f.claims[0].state, uncertain ? 'UNCERTAIN' : 'DISPATCHED');
    f.state.sendError = null;
    await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@lid', content), /already dispatched|outcome unknown/);
    assert.equal(f.sent.length, 1);
  }
});

test('album and image poll parent require stable ID and never redispatch across chats or outcomes',async()=>{
  for(const uncertain of [false,true]){
    const f=fixture();
    const parent={album:{expectedImageCount:2}};
    await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@lid',parent),/stable messageId/);
    assert.deepEqual(f.calls,[]);
    const options={messageId:'stable-parent'};
    if(uncertain)f.state.sendError=new DeliveryUnknownError();
    if(uncertain)await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@lid',parent,options),DeliveryUnknownError);
    else await f.service.sendRawBaileysMessageWithSafety('1@lid',parent,options);
    f.state.sendError=null;
    await assert.rejects(f.service.sendRawBaileysMessageWithSafety('2@lid',parent,options),/already dispatched|outcome unknown/);
    assert.equal(f.sent.length,1);
  }
});

test('legacy image poll and album use the same durable native gate and request policy', async () => {
  const f = fixture();
  const template = { enabled: true };
  const resolved: any[] = [];
  f.service.settingsTemplates.resolve = async (...args: any[]) => { resolved.push(args); return { automationSafety: template }; };
  f.service.outboundSafety.begin = async (_id: string, _jid: string, _msg: any, policy: any) => {
    assert.equal(policy, template); f.calls.push('begin'); return {allowed:true,auditId:'fixture',delayMs:0};
  };
  await f.service.mediaMessage({ number:'1@lid', album:{expectedImageCount:2}, messageId:'album-a', settingsTemplateId:'template' });
  assert.deepEqual(resolved[0],['fixture','1@lid','template']);
  const digest = Buffer.alloc(32,7).toString('base64');
  await f.service.pollMessage({ number:'1@lid', name:'Poll', values:['A','B'], selectableCount:1,
    contentType:'IMAGE', optionImageHashes:[digest,digest], messageId:'poll-a', settingsTemplateId:'template' });
  assert.equal((f.sent[1] as any).msg.poll.optionImageHashes[0].length,32);
  assert.equal(f.claims.length,2);
  await assert.rejects(f.service.mediaMessage({number:'1@lid',album:{expectedImageCount:2},messageId:'album-a'}),/already dispatched/);
  assert.equal(f.sent.length,2);
});

test('native parent ACK arriving before archive is replayed only after archive write', async () => {
  const f = fixture();
  const key = { id: 'early-parent', remoteJid: '1@lid', fromMe: true };
  const send = f.service.client.sendMessage;
  f.service.client.sendMessage = async (jid: string, msg: unknown, opts: any) => {
    assert.equal(f.service.pendingLinkedParentAcks.defer(f.service.client, key, {status:2}), true);
    assert.equal(f.service.pendingLinkedParentAcks.defer({}, key, {status:2}), false);
    return send(jid, msg, opts);
  };
  await f.service.sendRawBaileysMessageWithSafety('1@lid', {album:{expectedImageCount:2}}, {messageId:key.id});
  assert.deepEqual(f.calls, ['begin','send','sent','archive','webhook','ack']);
  assert.equal(f.service.pendingLinkedParentAcks.defer(f.service.client,key,{status:2}),false);
});

test('native publication refuses replacement socket during channel authority lookup', async () => {
  const f = fixture();
  f.service.client.newsletterMetadata = async (_kind: string, id: string) => {
    f.service.client = { user: { id: '999@s.whatsapp.net' } };
    return { id, viewer_metadata: { role: 'ADMIN' } };
  };
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@newsletter', { text: 'fixture' }), /Socket changed/);
  assert.deepEqual(f.calls, []);
});

test('native publication refuses replacement socket during safety pacing', async () => {
  const f = fixture();
  f.service.applyOutboundPresence = async () => { f.service.client = {}; };
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@lid', {album:{expectedImageCount:2}}, {messageId:'paced'}), /Socket changed/);
  assert.deepEqual(f.calls, ['begin', 'failed']);
  assert.equal(f.claims.length, 0);
});

test('native publication fences a replacement during durable claim without reclaiming the slot', async () => {
  const f = fixture();
  const ledger = f.service.prismaRepository.linkedMediaDispatch;
  const insert = ledger.createMany;
  ledger.createMany = async (args: any) => {
    const result = await insert(args);
    f.service.client = {};
    return result;
  };
  const msg = {album:{expectedImageCount:2}};
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@lid', msg, {messageId:'claimed'}), DeliveryUnknownError);
  assert.deepEqual(f.calls, ['begin', 'uncertain']);
  assert.equal(f.claims[0].state, 'UNCERTAIN');
  await assert.rejects(f.service.sendRawBaileysMessageWithSafety('1@lid', msg, {messageId:'claimed'}), /outcome unknown/);
  assert.equal(f.sent.length, 0);
});


test('legacy linked queue stores only pre-dispatch refusals and replays through the native ledger', async () => {
  const f = fixture();
  const key = { id: 'parent', fromMe: true, remoteJid: '1@lid' };
  f.state.row = { instanceId: 'fixture', key, message: { imageMessage: {} }, serverAcceptedAt: new Date() };
  const bytes = Buffer.from('immutable fixture');
  const data = { number: '1@lid', mediatype: 'image', association: { type: 'HD_IMAGE_DUAL_UPLOAD', parent: key }, messageId: 'child-stable' };
  let queued: any;
  let completed = 0;
  let starts = 0;
  const failures: any[] = [];
  f.service.startOutboundQueueWorker = () => { starts++; };
  f.service.outboundMessageQueue = {
    assertLinkedNotQueued: async () => { if (queued) throw new OutboundQueueDuplicateError('linked-fixture'); },
    enqueueLinked: async (instance: string, payload: any, reason: string) => {
      assert.equal(instance, 'fixture');
      assert.equal(reason, 'minimum_interval');
      queued = { id: 'linked-fixture', recipient: data.number, payload, settingsTemplateId: null, attempts: 1 };
      return { queued: true, messageWasSent: false };
    },
    claimNext: async () => queued,
    complete: async () => { completed++; return true; },
    fail: async (...args: any[]) => { failures.push(args); return true; },
    rescheduleOrReject: async () => { throw new Error('unexpected retry'); },
    snapshot: async () => ({ nextSendAt: null }),
  };
  f.service.outboundSafety.begin = async () => ({ allowed: false, code: 'minimum_interval', retryAfterSeconds: 1 });
  assert.deepEqual(await f.service.mediaMessage(data, { buffer: bytes }), { queued: true, messageWasSent: false });
  assert.equal(starts, 1);
  assert.equal(f.claims.length, 0);
  assert.equal(f.sent.length, 0);
  assert.equal(queued.payload.owner, '123@s.whatsapp.net');
  assert.deepEqual(queued.payload.content.image, { $base64: bytes.toString('base64') });
  await assert.rejects(f.service.mediaMessage(data, { buffer: bytes }));
  f.service.outboundSafety.begin = async () => ({ allowed: true, auditId: 'audit', delayMs: 0 });
  f.service.client.user.id = '999@s.whatsapp.net';
  await f.service.processOutboundQueue();
  assert.equal(f.sent.length, 0);
  assert.equal(failures.length, 1);
  f.service.client.user.id = '123@s.whatsapp.net';
  // Recreate the pending fixture to exercise a matching owner.
  await f.service.processOutboundQueue();
  assert.equal(completed, 1);
  assert.equal(f.eligibilityRechecks, 1);
  assert.equal(f.sent.length, 1);
  assert.deepEqual((f.sent[0] as any).msg.image, bytes);
  assert.equal(f.claims[0].state, 'DISPATCHED');
});

test('queued linked send with unknown outcome is terminal and never requeued', async () => {
  const f = fixture();
  const payload = buildLinkedQueuePayload('1@lid', '123@s.whatsapp.net', { messageId: 'album-stable' }, { album: { expectedImageCount: 2 } }, value => f.service.serializeBaileysApiValue(value));
  let failure: any[];
  let retries = 0;
  f.state.sendError = new DeliveryUnknownError();
  f.service.outboundMessageQueue = {
    claimNext: async () => ({ id: 'linked-unknown', recipient: '1@lid', payload, settingsTemplateId: null, attempts: 1 }),
    complete: async () => { assert.fail('unknown delivery cannot complete'); },
    fail: async (...args: any[]) => { failure = args; return true; },
    rescheduleOrReject: async () => { retries++; return { rescheduled: true }; },
    snapshot: async () => ({ nextSendAt: null }),
  };
  await f.service.processOutboundQueue();
  assert.equal(failure[2], DELIVERY_UNKNOWN);
  assert.equal(f.eligibilityRechecks, 1);
  assert.equal(retries, 0);
  assert.equal(f.claims[0].state, 'UNCERTAIN');
  assert.equal(f.sent.length, 1);
});
