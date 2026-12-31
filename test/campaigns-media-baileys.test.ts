import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import Module from 'node:module';
import { test } from 'node:test';

import sharp from 'sharp';

import { OutboundSafetyService } from '../src/api/services/outbound-safety.service';
import { campaignMediaDispatchEnabled, verifyCampaignMediaAsset } from '../src/campaigns/media';
import type { CampaignMediaReference, CampaignTemplate } from '../src/campaigns/model';
import { appendOptOutLine } from '../src/campaigns/opt-out-lines';
import { CampaignQueueWindowError } from '../src/campaigns/pre-transport-error';
import { CampaignPreparedMediaCache } from '../src/campaigns/prepared-media';
import { NativeSendGate } from '../src/utils/native-send-gate';

const png = () => sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer();
const mp4Box = (kind: string, data: Buffer) => {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length + 8);
  return Buffer.concat([size, Buffer.from(kind), data]);
};
async function asset(kind: 'image' | 'video' | 'document', sequence: number) {
  // Synthetic native-only fixture. The MP4 has the validated readback
  // container boundary, not a real playable video. No provider or decode.
  const bytes =
    kind === 'image'
      ? await png()
      : kind === 'video'
        ? Buffer.concat([
            mp4Box('ftyp', Buffer.concat([Buffer.from('isom'), Buffer.alloc(4), Buffer.from('isommp42')])),
            mp4Box('moov', Buffer.from([1])),
            mp4Box('mdat', Buffer.from([2])),
          ])
        : Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\nstartxref\n0\n%%EOF\n');
  const reference: CampaignMediaReference = {
    id: '00000000-0000-4000-8000-' + String(sequence).padStart(12, '0'),
    type: kind,
    mimeType: kind === 'image' ? 'image/png' : kind === 'video' ? 'video/mp4' : 'application/pdf',
    fileName: kind === 'image' ? 'fixture.png' : kind === 'video' ? 'fixture.mp4' : 'fixture.pdf',
    sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  const result = { reference, bytes };
  assert.equal(verifyCampaignMediaAsset(result), true, 'real immutable asset read-integrity boundary');
  return result;
}

test('campaign media prepared cache is immutable, bounded and exact socket/account/reference scoped', async () => {
  const { reference } = await asset('image', 1);
  const scope = { socket: {}, instanceId: 'synthetic-instance', socketAccount: 'sender-a', instanceAccount: 'sender-a' };
  const cache = new CampaignPreparedMediaCache(2, 8);
  let uploads = 0;
  let finish: (bytes: Uint8Array) => void;
  const upload = () => {
    uploads++;
    return new Promise<Uint8Array>((resolve) => { finish = resolve; });
  };
  const first = cache.prepare(scope, reference, upload);
  const second = cache.prepare(scope, reference, upload);
  await Promise.resolve();
  assert.equal(uploads, 1, 'coalesced exact socket/reference preparation');
  finish(Uint8Array.from([1, 2, 3]));
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(a, b);
  a[0] = 9;
  assert.deepEqual(b, Uint8Array.from([1, 2, 3]));
  assert.deepEqual(await cache.prepare(scope, reference, async () => { throw new Error('must not re-upload'); }), b);
  await assert.rejects(cache.prepare({ ...scope, socketAccount: 'sender-b' }, reference, upload));
  assert.equal(uploads, 1, 'never reuse media metadata on a changed same-socket owner');
  const another = (await asset('document', 2)).reference;
  let rejectedUploads = 0;
  const reject = async () => { rejectedUploads++; throw new Error('synthetic provider prep failure'); };
  await assert.rejects(cache.prepare(scope, another, reject));
  await assert.rejects(cache.prepare(scope, another, reject));
  assert.equal(rejectedUploads, 1, 'unknown/failed preparation is held, not per-recipient re-uploaded');
  await assert.rejects(cache.prepare(scope, (await asset('video', 3)).reference, upload));
  assert.equal(uploads, 1, 'bounded cache holds rather than evicts/loops');
  const nextSocket = { ...scope, socket: {} };
  assert.deepEqual(await cache.prepare(nextSocket, reference, async () => {
    uploads++;
    return Uint8Array.from([8]);
  }), Uint8Array.from([8]));
  assert.equal(uploads, 2, 'new exact socket may perform one fresh preparation; not an eternal provider cache');
});

test('real Baileys campaign media uses one safety admission, exact guarded native forward and no media queue', async () => {
  const originalLoad = (Module as any)._load;
  const OriginalDate = Date;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const performanceDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const originalProvider = process.env.DATABASE_PROVIDER;
  const assets = [await asset('image', 11), await asset('video', 12), await asset('document', 13)];
  let assetReads = 0;
  const storage = {
    getCampaignMedia: async (id: string) => {
      assetReads++;
      const found = assets.find((candidate) => candidate.reference.id === id);
      return found && { reference: { ...found.reference }, bytes: Buffer.from(found.bytes) };
    },
  };
  let now = Date.parse('2026-01-05T12:00:00.000Z');
  const FakeDate = class extends OriginalDate {
    constructor(...args: any[]) { super(...(args.length ? args : [now]) as [any]); }
    static now() { return now; }
  };
  (Module as any)._load = function(request: string, ...args: any[]) {
    if (request === 'minio' || request.endsWith('/server.module')) return {};
    if (request.endsWith('/campaigns/postgres-storage'))
      return { PostgresCampaignStorage: class { constructor() { return storage; } } };
    const result = originalLoad.call(this, request, ...args);
    if (request === 'baileys') return { ...result, delay: async (ms: number) => { now += ms; } };
    return result;
  };
  let BaileysStartupService: any;
  try {
    ({ BaileysStartupService } = require('../src/api/integrations/channel/whatsapp/whatsapp.baileys.service'));
  } finally {
    (Module as any)._load = originalLoad;
  }

  process.env.DATABASE_PROVIDER = 'postgresql';
  (globalThis as any).Date = FakeDate;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => 1 } });
  // Synthetic native cooldown/timing only. No actual provider network or real wait.
  (globalThis as any).setTimeout = (fn: () => void, ms: number) => {
    if (ms < 10000) { now += ms; queueMicrotask(fn); }
    return {};
  };
  (globalThis as any).clearTimeout = () => {};
  try {
    const instanceId = 'synthetic-campaign-media-instance';
    const owner = '12025550999@s.whatsapp.net';
    const phone = '+12025550180';
    const expectedPn = phone.slice(1) + '@s.whatsapp.net';
    const footer = 'Reply STOP to opt out.';
    const template = (kind: 'image' | 'video' | 'document', body: string): CampaignTemplate => ({
      type: kind,
      media: assets.find((candidate) => candidate.reference.type === kind)!.reference,
      text: appendOptOutLine(body, footer),
      optOutLine: footer,
    });
    let protection: 'allowed' | 'hold' = 'allowed';
    let hardHourly = 10, hourlyCount = 0, protectionChecks = 0, lockCalls = 0;
    let roomAfterTyping = true, replaceSocket = false, alternate = false, unknown = false;
    let ordinaryPreparation = false, engaged = true, outreachCount = 0;
    let typed = false, preparationCalls = 0, enqueues = 0, workers = 0, guardCalls = 0;
    const nativeCalls: Array<{ recipient: string; caption: string; kind: string; mediaKey: number }> = [];
    const auditRows: any[] = [];
    const lookupInputs: string[][] = [], policyRecipients: string[] = [];
    const tx = {
      $queryRawUnsafe: async (sql: string) => {
        if (sql.includes('pg_advisory_xact_lock')) lockCalls++;
        return [];
      },
      settingsTemplateBinding: {
        findUnique: async () => ({ Template: { settings: {
          campaigns: { allowed: true, dailyCap: 10, warmup: { startedAt: '2026-01-05T00:00:00.000Z', dailyCaps: [5] } },
          automationSafety: { rateLimit: { instancePerHour: hardHourly, instancePerMinute: 60 } },
        } } }),
      },
      recipientEngagement: {
        findUnique: async () => engaged ? { lastInboundAt: new Date(now - 1000) } : null,
        count: async () => outreachCount,
        findFirst: async () => null,
      },
      outboundMessageAudit: {
        deleteMany: async () => ({ count: 0 }),
        count: async ({ where }: any) => where.OR ? hourlyCount : 0,
        findFirst: async () => null,
        findMany: async () => [],
        findUnique: async ({ where }: any) => auditRows.find(row => row.id === where.id),
        create: async ({ data }: any) => {
          const row = { ...data, id: 'media-audit-' + auditRows.length, requestedAt: new Date() };
          auditRows.push(row); return row;
        },
        update: async ({ where, data }: any) => {
          const row = auditRows.find(candidate => candidate.id === where.id);
          assert.ok(row); Object.assign(row, data); return row;
        },
      },
    };
    const repository: any = { ...tx, $transaction: async (action: any) => action(tx) };
    const safety = new OutboundSafetyService(repository, async () => { protectionChecks++; return protection; });
    const service: any = Object.create(BaileysStartupService.prototype);
    function makeSocket() {
      return {
        user: { id: owner },
        presenceSubscribe: async () => {},
        sendPresenceUpdate: async (value: string) => {
          if (value === 'paused') {
            typed = true;
            if (replaceSocket) service.client = makeSocket();
          }
        },
        sendMessage: async (recipient: string, content: any) => {
          // Real service's existing prepared media branch must be a forward,
          // not a campaign-only raw transport or fallback text.
          assert.equal(content.forward.key.fromMe, true);
          assert.equal(content.forward.key.remoteJid, owner);
          const outgoing = content.forward.message;
          const kind = ['imageMessage', 'videoMessage', 'documentMessage'].find(key => outgoing[key]);
          assert.ok(kind);
          const component = outgoing[kind];
          nativeCalls.push({ recipient, caption: component.caption, kind, mediaKey: component.mediaKey[0] });
          if (unknown) throw new Error('Synthetic native acknowledgement lost');
          // Deliberately mutate this recipient's decoded component. A future
          // cached prepared payload must remain untouched.
          component.mediaKey[0] = 99;
          return { key: { id: 'synthetic-media-ack-' + nativeCalls.length, remoteJid: recipient }, message: outgoing, messageTimestamp: 1 };
        },
      };
    }
    Object.assign(service, {
      instance: { id: instanceId, wuid: owner, name: 'synthetic-instance' },
      stateConnection: { state: 'open' }, nativeSendGate: new NativeSendGate(),
      campaignPreparedMedia: new CampaignPreparedMediaCache(),
      prismaRepository: repository, localSettings: {}, localWebhook: {}, localChatwoot: {},
      logger: { info: () => {}, verbose: () => {}, warn: () => {}, error: () => {} },
      configService: { get: (name: string) => name === 'DATABASE' ? { SAVE_DATA: { NEW_MESSAGE: false } } : { ENABLED: false } },
      settingsTemplates: { resolve: async (_id: string, recipient: string) => {
        policyRecipients.push(recipient);
        return { automationSafety: { typing: { minMs: 1000, maxMs: 1000, applyToMediaCaptions: true },
          rateLimit: { instancePerMinute: 60 } } };
      } },
      outboundSafety: safety,
      whatsappNumber: async ({ numbers }: { numbers: string[] }) => {
        lookupInputs.push([...numbers]);
        return [{ exists: true, jid: alternate ? '12025550181@s.whatsapp.net' :
          numbers[0].includes('@') ? numbers[0] : numbers[0] + '@s.whatsapp.net' }];
      },
      client: makeSocket(),
      prepareMediaMessage: async (data: { mediatype: string; media: string; mimetype: string; fileName: string; caption?: string }) => {
        preparationCalls++;
        // The actual admission is already pending before the existing
        // individual media preparation seam, not a pre-admission upload.
        if (ordinaryPreparation) assert.notEqual(auditRows.at(-1)?.status, 'PENDING');
        else assert.equal(auditRows.at(-1)?.status, 'PENDING');
        const fixture = assets.find(candidate => candidate.reference.type === data.mediatype)!;
        assert.equal(data.media, fixture.bytes.toString('base64'));
        assert.equal(data.mimetype, data.mediatype === 'image' ? 'image/jpeg' : fixture.reference.mimeType);
        assert.equal(data.fileName, data.mediatype === 'image' ? 'campaign-image.jpg' : fixture.reference.fileName);
        assert.equal(data.caption, undefined, 'provider prep has no recipient caption');
        const kind = data.mediatype + 'Message';
        return { message: { [kind]: { mediaKey: Uint8Array.from(Buffer.alloc(32, 1)),
          fileSha256: Uint8Array.from(Buffer.alloc(32, 2)), fileEncSha256: Uint8Array.from(Buffer.alloc(32, 3)),
          directPath: '/synthetic-no-network', mimetype: data.mimetype, fileName: data.fileName, fileLength: 3 } } };
      },
      outboundMessageQueue: { enqueueText: async () => { enqueues++; throw new Error('Media must not queue'); } },
      startOutboundQueueWorker: () => { workers++; },
      prepareMessage: (message: any) => message, sendDataWebhook: () => {},
    });
    const guard = async () => {
      guardCalls++;
      if (typed && !roomAfterTyping) throw new CampaignQueueWindowError({ kind: 'hold' });
    };
    const privateSend = async (target: string, value: CampaignTemplate, daily = 5, hourly = 2) => {
      typed = false;
      return service.sendCampaignMediaMessage(target, value, daily, guard, hourly);
    };

    // Normal production entry is explicitly disabled, including when a
    // valid draft asset and a worker-fence callback are supplied.
    assert.equal(campaignMediaDispatchEnabled(), false);
    await assert.rejects(service.sendCampaignMessage(phone, template('image', 'Blocked draft'), 'synthetic-send', 5, 2, guard),
      error => error instanceof CampaignQueueWindowError);
    assert.equal(preparationCalls, 0); assert.equal(guardCalls, 0); assert.equal(auditRows.length, 0);

    // Known protected sender/hard cap/alternate recipient refuse before
    // provider preparation. Campaign media has NO manual-reply exemption.
    protection = 'hold';
    await assert.rejects(privateSend(phone, template('image', 'Held sender')), error => error instanceof CampaignQueueWindowError);
    assert.equal(protectionChecks, 1); assert.equal(preparationCalls, 0); assert.equal(nativeCalls.length, 0);
    protection = 'allowed';
    hardHourly = 1; hourlyCount = 1;
    await assert.rejects(privateSend(phone, template('image', 'Hard hourly cap')), error => error instanceof CampaignQueueWindowError);
    assert.equal(auditRows.at(-1)?.status, 'BLOCKED');
    assert.equal(auditRows.at(-1)?.reason, 'instance_hourly_limit');
    assert.equal(preparationCalls, 0); assert.equal(nativeCalls.length, 0);
    hardHourly = 10; hourlyCount = 0;
    engaged = false; outreachCount = 5;
    await assert.rejects(privateSend(phone, template('image', 'Number warm-up cap'), 10, 2), error => error instanceof CampaignQueueWindowError);
    assert.equal(auditRows.at(-1)?.reason, 'outreach_recipient_limit', 'number ramp 5 tightens campaign cap 10');
    assert.equal(preparationCalls, 0); assert.equal(nativeCalls.length, 0);
    engaged = true; outreachCount = 0;
    alternate = true;
    const admissions = auditRows.length;
    await assert.rejects(privateSend(phone, template('image', 'Wrong recipient')), error => error instanceof CampaignQueueWindowError);
    assert.equal(auditRows.length, admissions); assert.equal(preparationCalls, 0); assert.equal(nativeCalls.length, 0);
    alternate = false;
    // A restriction disappears between preflight and admission: the shared
    // real safety owner allows one PENDING audit, but media must release it
    // known-not-sent and never perform a second admission/upload.
    const realPreflight = safety.preflightBlockCode.bind(safety);
    const beforeRace = auditRows.length;
    (safety as any).preflightBlockCode = () => 'quiet_hours';
    await assert.rejects(privateSend(phone, template('image', 'Changed preflight')), error => error instanceof CampaignQueueWindowError);
    (safety as any).preflightBlockCode = realPreflight;
    assert.equal(auditRows.length, beforeRace + 1);
    assert.equal(auditRows.at(-1)?.status, 'FAILED');
    assert.equal(auditRows.at(-1)?.reason, 'send_failed');
    assert.equal(preparationCalls, 0); assert.equal(nativeCalls.length, 0);

    const first = template('image', 'First recipient body'), second = template('image', 'Second recipient body');
    const exactMx = '+5215550000000', exactMxPn = exactMx.slice(1) + '@s.whatsapp.net';
    for (const invalid of [{ ...first, linkPreview: true }, { ...first, text: first.text + '\n' + footer }])
      await assert.rejects(privateSend(phone, invalid), error => error instanceof CampaignQueueWindowError);
    assert.equal(preparationCalls, 0); assert.equal(nativeCalls.length, 0);
    assert.deepEqual(await privateSend(phone, first), { messageId: 'synthetic-media-ack-1' });
    assert.deepEqual(await privateSend(exactMx, second), { messageId: 'synthetic-media-ack-2' });
    assert.equal(preparationCalls, 1); assert.equal(assetReads, 1);
    assert.equal(nativeCalls[0].recipient, expectedPn);
    assert.equal(nativeCalls[1].recipient, exactMxPn, 'no country-specific rewrite for a campaign media recipient');
    assert.equal(nativeCalls[0].caption, first.text); assert.equal(nativeCalls[1].caption, second.text);
    assert.equal(nativeCalls[0].mediaKey, 1); assert.equal(nativeCalls[1].mediaKey, 1, 'recipient mutation did not poison cache');
    assert.equal(auditRows.at(-1)?.status, 'SENT');
    assert.equal(auditRows.at(-1)?.messageType, 'media');
    assert.equal(auditRows.at(-1)?.providerMessageId, 'synthetic-media-ack-2');
    assert.equal(lookupInputs.at(-1)?.[0], exactMxPn);
    assert.equal(policyRecipients.at(-1), exactMxPn);

    for (const kind of ['video', 'document'] as const) {
      const value = template(kind, 'Synthetic ' + kind + ' caption');
      await privateSend(phone, value);
      assert.equal(nativeCalls.at(-1)?.kind, kind + 'Message');
      assert.equal(nativeCalls.at(-1)?.caption, value.text);
    }
    assert.equal(preparationCalls, 3); assert.equal(assetReads, 3);

    // The existing actual forward branch must run the final callback after
    // typing/native cooldown. A newly blocked recipient/window is not sent.
    roomAfterTyping = false;
    const admittedBeforeHold = auditRows.length, sendsBeforeHold = nativeCalls.length;
    await assert.rejects(privateSend(phone, template('image', 'Late window hold')), error => error instanceof CampaignQueueWindowError);
    assert.equal(typed, true); assert.equal(nativeCalls.length, sendsBeforeHold); assert.equal(preparationCalls, 3);
    assert.equal(auditRows.length, admittedBeforeHold + 1);
    assert.equal(auditRows.at(-1)?.status, 'FAILED'); assert.equal(auditRows.at(-1)?.reason, 'send_failed');
    roomAfterTyping = true;

    replaceSocket = true;
    await assert.rejects(privateSend(phone, template('image', 'Socket replacement hold')), error => error instanceof CampaignQueueWindowError);
    assert.equal(nativeCalls.length, sendsBeforeHold);
    assert.equal(auditRows.at(-1)?.reason, 'send_failed');
    replaceSocket = false;

    // New socket may prepare the exact ref once. A post-native unknown stays
    // ambiguous rather than returning a replayable known-not-sent hold.
    unknown = true;
    await assert.rejects(privateSend(phone, template('image', 'Unknown native result')),
      (error: any) => !(error instanceof CampaignQueueWindowError) && error?.message?.[0]?.code === 'delivery_unknown');
    assert.equal(nativeCalls.length, sendsBeforeHold + 1);
    assert.equal(preparationCalls, 4); assert.equal(assetReads, 4);
    assert.equal(auditRows.at(-1)?.reason, 'delivery_unknown');
    unknown = false;

    // Ordinary individual media still uses the original forward path with
    // no campaign guard or new queue behavior.
    const beforeOrdinary = guardCalls;
    ordinaryPreparation = true;
    const ordinary = await service.mediaMessage({ number: phone.slice(1), mediatype: 'image',
      media: assets[0].bytes.toString('base64'), mimetype: 'image/jpeg', fileName: 'campaign-image.jpg' });
    assert.ok(ordinary.key.id);
    assert.equal(guardCalls, beforeOrdinary);
    assert.equal(preparationCalls, 5);
    assert.equal(enqueues, 0); assert.equal(workers, 0);
    assert.ok(lockCalls >= 8, 'real common per-number PostgreSQL admission/failure locks');
  } finally {
    (globalThis as any).Date = OriginalDate;
    (globalThis as any).setTimeout = originalSetTimeout;
    (globalThis as any).clearTimeout = originalClearTimeout;
    if (performanceDescriptor) Object.defineProperty(globalThis, 'performance', performanceDescriptor);
    if (originalProvider === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = originalProvider;
  }
});
