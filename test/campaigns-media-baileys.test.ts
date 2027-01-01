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

const png = () =>
  sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 1, g: 2, b: 3 } } })
    .png()
    .toBuffer();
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
  const scope = {
    socket: {},
    instanceId: 'synthetic-instance',
    socketAccount: 'sender-a',
    instanceAccount: 'sender-a',
  };
  const cache = new CampaignPreparedMediaCache(2, 8);
  let uploads = 0;
  let finish: (bytes: Uint8Array) => void;
  const upload = () => {
    uploads++;
    return new Promise<Uint8Array>((resolve) => {
      finish = resolve;
    });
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
  assert.deepEqual(
    await cache.prepare(scope, reference, async () => {
      throw new Error('must not re-upload');
    }),
    b,
  );
  const another = (await asset('document', 2)).reference;
  let rejectedUploads = 0;
  const reject = async () => {
    rejectedUploads++;
    throw new Error('synthetic provider prep failure');
  };
  await assert.rejects(cache.prepare(scope, another, reject));
  await assert.rejects(cache.prepare(scope, another, reject));
  assert.equal(rejectedUploads, 1, 'unknown/failed preparation is held, not per-recipient re-uploaded');
  await assert.rejects(cache.prepare(scope, (await asset('video', 3)).reference, upload));
  assert.equal(uploads, 1, 'bounded cache holds rather than evicts/loops');
  await assert.rejects(cache.prepare({ ...scope, socketAccount: 'sender-b' }, reference, upload));
  await assert.rejects(cache.prepare(scope, reference, upload));
  assert.equal(uploads, 1, 'owner mismatch permanently retires the old exact socket/epoch');
  const nextSocket = { ...scope, socket: {} };
  assert.deepEqual(
    await cache.prepare(nextSocket, reference, async () => {
      uploads++;
      return Uint8Array.from([8]);
    }),
    Uint8Array.from([8]),
  );
  assert.equal(uploads, 2, 'new exact socket may perform one fresh preparation; not an eternal provider cache');
});

async function exerciseNativeMedia(mode: 'transport' | 'revalidation' | 'provenance') {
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
    constructor(...args: any[]) {
      super(...((args.length ? args : [now]) as [any]));
    }
    static now() {
      return now;
    }
  };
  (Module as any)._load = function (request: string, ...args: any[]) {
    if (request === 'minio' || request.endsWith('/server.module')) return {};
    if (request.endsWith('/campaigns/postgres-storage'))
      return {
        PostgresCampaignStorage: class {
          constructor() {
            return storage;
          }
        },
      };
    const result = originalLoad.call(this, request, ...args);
    if (request === 'baileys')
      return {
        ...result,
        delay: async (ms: number) => {
          now += ms;
        },
      };
    return result;
  };
  let BaileysStartupService: any;
  // Each named group must receive its own synthetic service/clock/storage
  // even when normal CI runs both groups in one process.
  const servicePath = require.resolve('../src/api/integrations/channel/whatsapp/whatsapp.baileys.service');
  const previousService = require.cache[servicePath];
  delete require.cache[servicePath];
  try {
    ({ BaileysStartupService } = require(servicePath));
  } finally {
    (Module as any)._load = originalLoad;
    if (previousService) require.cache[servicePath] = previousService;
    else delete require.cache[servicePath];
  }

  process.env.DATABASE_PROVIDER = 'postgresql';
  (globalThis as any).Date = FakeDate;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => 1 } });
  // Synthetic native cooldown/timing only. No actual provider network or real wait.
  (globalThis as any).setTimeout = (fn: () => void, ms: number) => {
    if (ms < 10000) {
      now += ms;
      queueMicrotask(fn);
    }
    return {};
  };
  (globalThis as any).clearTimeout = () => {};
  try {
    const instanceId = 'synthetic-campaign-media-' + mode;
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
    let hardHourly = 10,
      hardMinute = 60,
      hardDay = 5000,
      hardRecipientMinute = 10,
      hardRecipientDay = 250,
      retentionDays = 90,
      protectionChecks = 0,
      lockCalls = 0;
    let roomAfterTyping = true,
      replaceSocket = false,
      alternate = false,
      unknown = false;
    let invalidReceipt = false;
    let afterPrepare: (() => void) | undefined, afterTyping: (() => void) | undefined;
    let beforeNativeCallback: (() => void) | undefined,
      leaseClock = 1,
      provenanceAvailable = true;
    let quietStart: string | undefined,
      currentScopeReads = 0;
    let warmupCap = 5,
      duringRecheck: (() => void) | undefined;
    let ordinaryPreparation = false,
      engaged = true,
      outreachCount = 0;
    let typed = false,
      preparationCalls = 0,
      enqueues = 0,
      workers = 0,
      guardCalls = 0;
    const nativeCalls: Array<{ recipient: string; caption: string; kind: string; mediaKey: number }> = [];
    const auditRows: any[] = [];
    const reservations = new Map<
      string,
      { id: string; phone: string; instanceId: string; refId: string; sha: string; state: string }
    >();
    const provenance = new Map<
      string,
      { sendId: string; auditId: string; instanceId: string; refId: string; sha: string }
    >();
    const claims = new Map<
      string,
      { auditId: string; instanceId: string; recipient: string; claimedAt: Date; previousAt: Date | null }
    >();
    const engagementRows = new Map<string, { instanceId: string; recipient: string; lastOutreachAt?: Date | null }>();
    const engagementKey = (id: string, recipient: string) => JSON.stringify([id, recipient]);
    const exactDate = (left: Date | null | undefined, right: Date | null | undefined) =>
      left == null || right == null ? left === right : left.getTime() === right.getTime();
    const lookupInputs: string[][] = [],
      policyRecipients: string[] = [];
    const scopedSettings = () => ({
      automationSafety: {
        typing: { minMs: 1000, maxMs: 1000, applyToMediaCaptions: true },
        rateLimit: { instancePerMinute: 60 },
        ...(quietStart ? { quietHours: { enabled: true, start: quietStart, end: '23:59', timeZone: 'UTC' } } : {}),
      },
    });
    let outsideSequence = 0,
      auditSequence = 0,
      sendSequence = 0;
    const externalAudit = (fields: Record<string, unknown> = {}) => {
      const row = {
        id: 'outside-audit-' + ++outsideSequence,
        instanceId,
        recipient: '12025550183@s.whatsapp.net',
        status: 'SENT',
        messageType: 'text',
        requestedAt: new Date(),
        sentAt: new Date(),
        ...fields,
      };
      auditRows.push(row);
      return row;
    };
    const removeExternal = (row: any) => {
      auditRows.splice(auditRows.indexOf(row), 1);
    };
    // Match the actual Prisma count predicates, including the media-only
    // requestedAt/sentAt union, recipient, strict status and own-audit exclusion.
    const matchesAudit = (row: any, where: any): boolean =>
      Object.entries(where).every(([key, expected]: [string, any]) => {
        if (key === 'OR') return expected.some((part: any) => matchesAudit(row, part));
        const actual = row[key];
        if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
          return (
            (!('not' in expected) || actual !== expected.not) &&
            (!('in' in expected) || expected.in.includes(actual)) &&
            (!('gte' in expected) || (actual != null && actual >= expected.gte)) &&
            (!('lt' in expected) || (actual != null && actual < expected.lt))
          );
        }
        return actual === expected;
      });
    const mappedAudit = (row: any) =>
      [...provenance.values()].some((p) => p.auditId === row.id && p.instanceId === row.instanceId);
    const tx = {
      $queryRawUnsafe: async (sql: string, ...args: any[]) => {
        if (sql.includes('pg_advisory_xact_lock')) {
          lockCalls++;
          return [];
        }
        if (sql.includes('set_config')) return [];
        if (sql.includes("to_regclass('campaigns.media_audit_provenance')"))
          return [{ available: provenanceAvailable }];
        if (sql.includes('SELECT id FROM campaigns.sends')) {
          const [id, phone, owner, refId, sha] = args;
          const row = reservations.get(id);
          return row &&
            row.phone === phone &&
            row.instanceId === owner &&
            row.refId === refId &&
            row.sha === sha &&
            row.state === 'dispatching'
            ? [{ id }]
            : [];
        }
        if (sql.includes('SELECT audit_id AS "auditId" FROM campaigns.media_audit_provenance')) {
          const [sendId, auditId, owner, refId, sha] = args;
          const row = provenance.get(sendId);
          return row &&
            (args.length === 1 ||
              (row.auditId === auditId && row.instanceId === owner && row.refId === refId && row.sha === sha))
            ? [{ auditId: row.auditId }]
            : [];
        }
        if (sql.includes('WITH windows AS (')) {
          assert.ok(provenanceAvailable);
          assert.ok(sql.includes('LEFT JOIN campaigns.media_audit_provenance'));
          const [owner, recipient, minuteAgo, dayAgo, exclude] = args;
          const rows = auditRows.filter((row) => row.instanceId === owner && row.id !== exclude);
          const counted = (row: any, since: Date) =>
            (['PENDING', 'SENT'].includes(row.status) && row.requestedAt >= since) ||
            ((exclude != null || (mappedAudit(row) && row.messageType === 'media')) &&
              (row.status === 'PENDING' ||
                (row.status === 'SENT' && (row.sentAt == null || row.sentAt >= since)) ||
                (row.status === 'FAILED' && row.reason === 'delivery_unknown')));
          return [
            {
              instanceMinute: rows.filter((row) => counted(row, minuteAgo)).length,
              instanceDay: rows.filter((row) => counted(row, dayAgo)).length,
              recipientMinute: rows.filter((row) => row.recipient === recipient && counted(row, minuteAgo)).length,
              recipientDay: rows.filter((row) => row.recipient === recipient && counted(row, dayAgo)).length,
            },
          ];
        }
        if (sql.includes('FROM "OutboundOutreachClaim"')) {
          const row = claims.get(args[0]);
          return row && (args.length === 1 || row.instanceId === args[1]) ? [row] : [];
        }
        throw new Error('Unexpected synthetic raw query');
      },
      $executeRawUnsafe: async (sql: string, ...args: any[]) => {
        if (sql.includes('INSERT INTO campaigns.media_audit_provenance')) {
          const [sendId, auditId, owner, phone, recipient, refId, sha] = args;
          const reservation = reservations.get(sendId);
          const audit = auditRows.find((row) => row.id === auditId);
          assert.ok(
            reservation &&
              reservation.phone === phone &&
              reservation.instanceId === owner &&
              reservation.refId === refId &&
              reservation.sha === sha &&
              reservation.state === 'dispatching',
          );
          assert.ok(
            audit &&
              audit.instanceId === owner &&
              audit.recipient === recipient &&
              audit.status === 'PENDING' &&
              audit.messageType === 'media',
          );
          assert.equal(provenance.has(sendId), false);
          provenance.set(sendId, { sendId, auditId, instanceId: owner, refId, sha });
          return 1;
        }
        if (sql.includes('INSERT INTO "OutboundOutreachClaim"')) {
          const [auditId, owner, recipient, claimedAt, previousAt] = args;
          claims.set(auditId, { auditId, instanceId: owner, recipient, claimedAt, previousAt });
          return 1;
        }
        if (sql.includes('UPDATE "OutboundOutreachClaim" SET "claimedAt"')) {
          const [claimedAt, auditId, owner, recipient, previous] = args;
          const row = claims.get(auditId);
          if (!row || row.instanceId !== owner || row.recipient !== recipient || !exactDate(row.claimedAt, previous))
            return 0;
          row.claimedAt = claimedAt;
          return 1;
        }
        if (sql.includes('UPDATE "OutboundOutreachClaim" SET "auditId"')) {
          const [next, old] = args;
          const row = claims.get(old);
          if (!row) return 0;
          claims.delete(old);
          row.auditId = next;
          claims.set(next, row);
          return 1;
        }
        if (sql.includes('DELETE FROM "OutboundOutreachClaim"')) return claims.delete(args[0]) ? 1 : 0;
        if (sql.includes('DELETE FROM "OutboundMessageAudit"')) {
          const [owner, cutoff, mediaCutoff] = args;
          const removed = auditRows.filter(
            (row) =>
              row.instanceId === owner &&
              row.requestedAt < cutoff &&
              !(
                mappedAudit(row) &&
                row.messageType === 'media' &&
                (row.status === 'PENDING' ||
                  (row.status === 'FAILED' && row.reason === 'delivery_unknown') ||
                  (row.status === 'SENT' && (row.sentAt == null || row.sentAt >= mediaCutoff)))
              ),
          );
          for (const row of removed) {
            removeExternal(row);
            claims.delete(row.id);
            for (const [sendId, p] of provenance) if (p.auditId === row.id) provenance.delete(sendId);
          }
          return removed.length;
        }
        throw new Error('Unexpected synthetic raw execution');
      },
      settingsTemplateBinding: {
        findUnique: async ({ where }: any) => {
          const key = where.instanceId_scope_target;
          if (key.scope === 'contact') {
            currentScopeReads++;
            policyRecipients.push(key.target);
            return { Template: { settings: scopedSettings() } };
          }
          return {
            Template: {
              settings: {
                campaigns: {
                  allowed: true,
                  dailyCap: 10,
                  warmup: { startedAt: '2026-01-05T00:00:00.000Z', dailyCaps: [warmupCap] },
                },
                automationSafety: {
                  rateLimit: {
                    instancePerHour: hardHourly,
                    instancePerMinute: hardMinute,
                    instancePerDay: hardDay,
                    recipientPerMinute: hardRecipientMinute,
                    recipientPerDay: hardRecipientDay,
                  },
                  audit: { retentionDays },
                },
              },
            },
          };
        },
      },
      recipientEngagement: {
        findUnique: async ({ where }: any) => {
          const { instanceId: owner, recipient } = where.instanceId_recipient;
          const stored = engagementRows.get(engagementKey(owner, recipient));
          return engaged ? { ...stored, lastInboundAt: new Date(now - 1000) } : (stored ?? null);
        },
        count: async ({ where }: any) =>
          outreachCount +
          [...engagementRows.values()].filter(
            (row) =>
              row.instanceId === where.instanceId &&
              row.lastOutreachAt != null &&
              row.lastOutreachAt >= where.lastOutreachAt.gte,
          ).length,
        findFirst: async () => null,
        upsert: async ({ where, create, update }: any) => {
          const { instanceId: owner, recipient } = where.instanceId_recipient;
          const key = engagementKey(owner, recipient);
          const row = { ...(engagementRows.get(key) ?? create), ...update };
          engagementRows.set(key, row);
          return row;
        },
        updateMany: async ({ where, data }: any) => {
          const row = engagementRows.get(engagementKey(where.instanceId, where.recipient));
          if (!row || !exactDate(row.lastOutreachAt, where.lastOutreachAt)) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        },
      },
      outboundMessageAudit: {
        deleteMany: async () => ({ count: 0 }),
        count: async ({ where }: any) => {
          const count = auditRows.filter((row) => matchesAudit(row, where)).length;
          if (where.id?.not && duringRecheck) {
            const change = duringRecheck;
            duringRecheck = undefined;
            change();
          }
          return count;
        },
        findFirst: async () => null,
        findMany: async () => [],
        findUnique: async ({ where }: any) => auditRows.find((row) => row.id === where.id),
        create: async ({ data }: any) => {
          const row = { ...data, id: 'media-audit-' + ++auditSequence, requestedAt: new Date() };
          auditRows.push(row);
          return row;
        },
        update: async ({ where, data }: any) => {
          const row = auditRows.find((candidate) => candidate.id === where.id);
          assert.ok(row);
          Object.assign(row, data);
          return row;
        },
        updateMany: async ({ where, data }: any) => {
          const rows = auditRows.filter((row) => matchesAudit(row, where));
          for (const row of rows) Object.assign(row, data);
          return { count: rows.length };
        },
      },
    };
    const repository: any = { ...tx, $transaction: async (action: any) => action(tx) };
    const safety = new OutboundSafetyService(repository, async () => {
      protectionChecks++;
      return protection;
    });
    const service: any = Object.create(BaileysStartupService.prototype);
    function makeSocket() {
      let open = true;
      const connectionEnds: Array<() => void> = [],
        socketEnds: Array<() => void> = [];
      return {
        user: { id: owner },
        getStatus: () => (open ? 'open' : 'close'),
        ws: {
          get isOpen() {
            return open;
          },
        },
        registerConnectionEndHandler: (fn: () => void) => {
          connectionEnds.push(fn);
          return () => {};
        },
        registerSocketEndHandler: (fn: () => void) => {
          socketEnds.push(fn);
          return () => {};
        },
        reconnect: () => {
          open = false;
          connectionEnds.forEach((fn) => fn());
          open = true;
        },
        destroy: () => {
          open = false;
          connectionEnds.forEach((fn) => fn());
          socketEnds.forEach((fn) => fn());
        },
        connectionEnds,
        socketEnds,
        presenceSubscribe: async () => {},
        sendPresenceUpdate: async (value: string) => {
          if (value === 'paused') {
            typed = true;
            afterTyping?.();
            if (replaceSocket) service.client = makeSocket();
          }
        },
        sendMessage: async (recipient: string, content: any) => {
          // Real service's existing prepared media branch must be a forward,
          // not a campaign-only raw transport or fallback text.
          assert.equal(content.forward.key.fromMe, true);
          assert.equal(content.forward.key.remoteJid, owner);
          const outgoing = content.forward.message;
          const kind = ['imageMessage', 'videoMessage', 'documentMessage'].find((key) => outgoing[key]);
          assert.ok(kind);
          const component = outgoing[kind];
          nativeCalls.push({ recipient, caption: component.caption, kind, mediaKey: component.mediaKey[0] });
          if (unknown) throw new Error('Synthetic native acknowledgement lost');
          // Deliberately mutate this recipient's decoded component. A future
          // cached prepared payload must remain untouched.
          component.mediaKey[0] = 99;
          return {
            key: { id: invalidReceipt ? '   ' : 'synthetic-media-ack-' + nativeCalls.length, remoteJid: recipient },
            message: outgoing,
            messageTimestamp: 1,
          };
        },
      };
    }
    const nativeGate = new NativeSendGate();
    const actualRun = (nativeGate as any).run.bind(nativeGate);
    (nativeGate as any).run = (operation: () => Promise<unknown>, ...args: any[]) =>
      actualRun(
        () => {
          beforeNativeCallback?.();
          return operation();
        },
        ...args,
      );
    Object.assign(service, {
      instance: { id: instanceId, wuid: owner, name: 'synthetic-instance' },
      stateConnection: { state: 'open' },
      nativeSendGate: nativeGate,
      campaignPreparedMedia: new CampaignPreparedMediaCache(32, 1024 * 1024, 10 * 60 * 1000, () => leaseClock),
      campaignMediaConnections: new WeakMap(),
      prismaRepository: repository,
      localSettings: {},
      localWebhook: {},
      localChatwoot: {},
      logger: { info: () => {}, verbose: () => {}, warn: () => {}, error: () => {} },
      configService: {
        get: (name: string) => (name === 'DATABASE' ? { SAVE_DATA: { NEW_MESSAGE: false } } : { ENABLED: false }),
      },
      settingsTemplates: {
        resolve: async (_id: string, recipient: string) => {
          policyRecipients.push(recipient);
          return scopedSettings();
        },
      },
      outboundSafety: safety,
      whatsappNumber: async ({ numbers }: { numbers: string[] }) => {
        lookupInputs.push([...numbers]);
        return [
          {
            exists: true,
            jid: alternate
              ? '12025550181@s.whatsapp.net'
              : numbers[0].includes('@')
                ? numbers[0]
                : numbers[0] + '@s.whatsapp.net',
          },
        ];
      },
      client: makeSocket(),
      prepareMediaMessage: async (data: {
        mediatype: string;
        media: string;
        mimetype: string;
        fileName: string;
        caption?: string;
      }) => {
        preparationCalls++;
        // The actual admission is already pending before the existing
        // individual media preparation seam, not a pre-admission upload.
        if (ordinaryPreparation) assert.notEqual(auditRows.at(-1)?.status, 'PENDING');
        else assert.equal(auditRows.at(-1)?.status, 'PENDING');
        const fixture = assets.find((candidate) => candidate.reference.type === data.mediatype)!;
        assert.equal(data.media, fixture.bytes.toString('base64'));
        assert.equal(data.mimetype, data.mediatype === 'image' ? 'image/jpeg' : fixture.reference.mimeType);
        assert.equal(data.fileName, data.mediatype === 'image' ? 'campaign-image.jpg' : fixture.reference.fileName);
        assert.equal(data.caption, undefined, 'provider prep has no recipient caption');
        afterPrepare?.();
        const kind = data.mediatype + 'Message';
        return {
          message: {
            [kind]: {
              mediaKey: Uint8Array.from(Buffer.alloc(32, 1)),
              fileSha256: Uint8Array.from(Buffer.alloc(32, 2)),
              fileEncSha256: Uint8Array.from(Buffer.alloc(32, 3)),
              directPath: '/synthetic-no-network',
              mimetype: data.mimetype,
              fileName: data.fileName,
              fileLength: 3,
            },
          },
        };
      },
      outboundMessageQueue: {
        enqueueText: async () => {
          enqueues++;
          throw new Error('Media must not queue');
        },
      },
      startOutboundQueueWorker: () => {
        workers++;
      },
      prepareMessage: (message: any) => message,
      sendDataWebhook: () => {},
    });
    service.sendReadinessGeneration = 1;
    service.pendingNotificationsSocket = service.client;
    const guard = async () => {
      guardCalls++;
      if (typed && !roomAfterTyping) throw new CampaignQueueWindowError({ kind: 'hold' });
    };
    const reserve = (target: string, value: CampaignTemplate) => {
      assert.ok(value.media);
      const id = '00000000-0000-4000-9000-' + String(++sendSequence).padStart(12, '0');
      reservations.set(id, {
        id,
        phone: target,
        instanceId,
        refId: value.media.id,
        sha: value.media.sha256,
        state: 'dispatching',
      });
      return id;
    };
    const privateSend = async (
      target: string,
      value: CampaignTemplate,
      daily = 5,
      hourly = 10,
      id = reserve(target, value),
    ) => {
      typed = false;
      return service.sendCampaignMediaMessage(target, value, id, daily, guard, hourly);
    };

    if (mode === 'provenance') {
      const firstValue = template('image', 'Exact delayed cold media');
      provenanceAvailable = false;
      const beforeMissing = auditRows.length;
      await assert.rejects(privateSend(phone, firstValue), (error) => error instanceof CampaignQueueWindowError);
      assert.equal(auditRows.length, beforeMissing);
      assert.equal(preparationCalls, 0);
      const oldDatabase = await safety.begin('synthetic-pre-migration', expectedPn, {
        conversation: 'Ordinary without private table',
      });
      assert.equal(oldDatabase.allowed, true);
      if (oldDatabase.allowed) await safety.failed('synthetic-pre-migration', oldDatabase.auditId, undefined, true);
      provenanceAvailable = true;

      // A stable but different actual account cannot spend this instance's policy.
      service.client.user.id = '12025550998@s.whatsapp.net';
      const beforeMismatch = auditRows.length;
      await assert.rejects(privateSend(phone, firstValue), (error) => error instanceof CampaignQueueWindowError);
      assert.equal(auditRows.length, beforeMismatch);
      assert.equal(preparationCalls, 0);
      assert.equal(nativeCalls.length, 0);
      service.client = makeSocket();
      service.pendingNotificationsSocket = service.client;

      const wrongReservation = reserve(phone, firstValue);
      reservations.get(wrongReservation)!.sha = '0'.repeat(64);
      await assert.rejects(
        privateSend(phone, firstValue, 5, 10, wrongReservation),
        (error) => error instanceof CampaignQueueWindowError,
      );
      assert.equal(auditRows.length, beforeMismatch);
      assert.equal(preparationCalls, 0);

      // Actual first cold opening with an old request time and a delayed
      // provider acknowledgement: exact one audit, one durable origin and one
      // existing claim extended to actual outcome, not a second cold charge.
      engaged = false;
      hardMinute = 1;
      const firstId = reserve(phone, firstValue);
      afterPrepare = () => {
        now += 120000;
      };
      assert.deepEqual(await privateSend(phone, firstValue, 5, 10, firstId), { messageId: 'synthetic-media-ack-1' });
      afterPrepare = undefined;
      const firstAudit = auditRows.at(-1)!;
      const firstMapping = provenance.get(firstId)!;
      const firstClaim = claims.get(firstAudit.id)!;
      assert.equal(firstMapping.auditId, firstAudit.id);
      assert.equal(firstMapping.refId, firstValue.media!.id);
      assert.equal(firstMapping.sha, firstValue.media!.sha256);
      assert.equal(firstAudit.status, 'SENT');
      assert.ok(firstAudit.sentAt.getTime() - firstAudit.requestedAt.getTime() >= 120000);
      assert.equal(firstClaim.claimedAt.getTime(), firstAudit.sentAt.getTime());
      assert.equal(
        engagementRows.get(engagementKey(instanceId, expectedPn))?.lastOutreachAt?.getTime(),
        firstAudit.sentAt.getTime(),
      );
      assert.equal(preparationCalls, 1);
      assert.equal(nativeCalls.length, 1);

      // The exact actual-send time is visible to an ordinary route after the
      // original request fell outside the minute; recipient-specific cap too.
      const blocked = await safety.begin(instanceId, expectedPn, {
        conversation: 'Ordinary after actual campaign media',
      });
      assert.equal(blocked.allowed, false);
      if (!blocked.allowed) assert.equal(blocked.code, 'instance_rate_limit');
      hardMinute = 60;
      hardRecipientMinute = 1;
      const recipientBlocked = await safety.begin(instanceId, expectedPn, { conversation: 'Recipient actual cap' });
      assert.equal(recipientBlocked.allowed, false);
      if (!recipientBlocked.allowed) assert.equal(recipientBlocked.code, 'recipient_rate_limit');
      hardRecipientMinute = 10;

      // A repeated counted recipient creates no second outreach claim. The
      // current request+actual union must count that second audit only once.
      const beforeClaims = claims.size;
      await privateSend(phone, template('image', 'Already counted recipient'));
      assert.equal(claims.size, beforeClaims);
      assert.equal(firstClaim.claimedAt.getTime(), firstAudit.sentAt.getTime());
      hardMinute = 3;
      const exactRoom = await safety.begin(instanceId, expectedPn, { conversation: 'Third slot remains' });
      assert.equal(exactRoom.allowed, true, 'the same marked requested+actual audit is not double counted');
      if (exactRoom.allowed) await safety.failed(instanceId, exactRoom.auditId, undefined, true);
      hardMinute = 60;

      const beforeDuplicate = auditRows.length,
        nativeBeforeDuplicate = nativeCalls.length;
      await assert.rejects(
        privateSend(phone, firstValue, 5, 10, firstId),
        (error) => !(error instanceof CampaignQueueWindowError),
      );
      assert.equal(auditRows.length, beforeDuplicate);
      assert.equal(nativeCalls.length, nativeBeforeDuplicate);

      // Exact sync gate check, not only the async beforeTransport promise:
      // expire the application lease in the actual native operation callback.
      engaged = true;
      const beforeLease = nativeCalls.length,
        prepBeforeLease = preparationCalls;
      beforeNativeCallback = () => {
        beforeNativeCallback = undefined;
        leaseClock += 10 * 60 * 1000 + 1;
      };
      await assert.rejects(
        privateSend(phone, template('image', 'Expired immediately before native')),
        (error) => error instanceof CampaignQueueWindowError,
      );
      assert.equal(nativeCalls.length, beforeLease);
      assert.equal(preparationCalls, prepBeforeLease);
      assert.equal(auditRows.at(-1)?.reason, 'send_failed');
      await privateSend('+12025550182', template('image', 'New eligible recipient refresh'));
      assert.equal(preparationCalls, prepBeforeLease + 1);

      // Baileys 7.3.1 reconnect can reuse the same WASocket object. Its
      // physical connection end must retire the old epoch even if reopened
      // before the final synchronous operation callback sees it.
      const sameSocket = service.client;
      const beforeReconnect = nativeCalls.length,
        prepBeforeReconnect = preparationCalls;
      beforeNativeCallback = () => {
        beforeNativeCallback = undefined;
        sameSocket.reconnect();
      };
      await assert.rejects(
        privateSend(phone, template('image', 'Old physical epoch')),
        (error) => error instanceof CampaignQueueWindowError,
      );
      assert.equal(nativeCalls.length, beforeReconnect);
      assert.equal(preparationCalls, prepBeforeReconnect);
      assert.equal(auditRows.at(-1)?.reason, 'send_failed');
      await privateSend('+12025550184', template('image', 'New physical epoch'));
      assert.equal(service.client, sameSocket);
      assert.equal(sameSocket.connectionEnds.length, 1);
      assert.equal(sameSocket.socketEnds.length, 1);
      assert.equal(preparationCalls, prepBeforeReconnect + 1);

      // Invalid truthy native receipt is uncertain, not confirmed or replayed;
      // its exact first-outreach claim moves to the conservative outcome time.
      engaged = false;
      invalidReceipt = true;
      const unknownPhone = '+12025550185';
      const unknownValue = template('image', 'Ambiguous provider receipt');
      const unknownId = reserve(unknownPhone, unknownValue);
      afterTyping = () => {
        now += 120000;
      };
      await assert.rejects(
        privateSend(unknownPhone, unknownValue, 5, 10, unknownId),
        (error) => !(error instanceof CampaignQueueWindowError),
      );
      afterTyping = undefined;
      invalidReceipt = false;
      const uncertainAudit = auditRows.at(-1)!;
      const uncertainClaim = claims.get(uncertainAudit.id)!;
      assert.equal(provenance.get(unknownId)?.auditId, uncertainAudit.id);
      assert.equal(uncertainAudit.status, 'FAILED');
      assert.equal(uncertainAudit.reason, 'delivery_unknown');
      assert.ok(uncertainClaim.claimedAt.getTime() - uncertainAudit.requestedAt.getTime() >= 120000);
      assert.equal(
        engagementRows
          .get(engagementKey(instanceId, unknownPhone.slice(1) + '@s.whatsapp.net'))
          ?.lastOutreachAt?.getTime(),
        uncertainClaim.claimedAt.getTime(),
      );
      now += 120000;
      hardMinute = 1;
      const uncertainBlocked = await safety.begin(instanceId, expectedPn, {
        conversation: 'Mapped unknown still occupies capacity',
      });
      assert.equal(uncertainBlocked.allowed, false);
      if (!uncertainBlocked.allowed) assert.equal(uncertainBlocked.code, 'instance_rate_limit');

      // Unmarked legacy media rows must retain old request-time semantics.
      const legacy = 'synthetic-unmarked-legacy-media';
      externalAudit({ instanceId: legacy, status: 'SENT', messageType: 'media', requestedAt: new Date(now - 120000) });
      externalAudit({
        instanceId: legacy,
        status: 'FAILED',
        reason: 'delivery_unknown',
        messageType: 'media',
        requestedAt: new Date(now - 120000),
        sentAt: undefined,
      });
      engaged = true;
      const legacyAllowed = await safety.begin(legacy, expectedPn, { conversation: 'Legacy audit behavior unchanged' });
      assert.equal(legacyAllowed.allowed, true);
      if (legacyAllowed.allowed) await safety.failed(legacy, legacyAllowed.auditId, undefined, true);

      // Retention must not erase a late actual send before its rolling day,
      // and exact mapped uncertainty survives ordinary audit retention.
      retentionDays = 1;
      hardMinute = 60;
      hardDay = 1;
      now = firstAudit.requestedAt.getTime() + 86400000 + 1000;
      const retentionBlocked = await safety.begin(instanceId, expectedPn, {
        conversation: 'Actual day still occupied',
      });
      assert.equal(retentionBlocked.allowed, false);
      assert.ok(auditRows.includes(firstAudit), 'marked late SENT survives until actual retention cutoff');
      assert.ok(auditRows.includes(uncertainAudit));
      now = uncertainAudit.requestedAt.getTime() + 25 * 3600000;
      const retainedUnknown = await safety.begin(instanceId, expectedPn, { conversation: 'Unresolved audit retained' });
      assert.equal(retainedUnknown.allowed, false);
      assert.equal(
        auditRows.includes(firstAudit),
        false,
        'settled mapped SENT beyond actual retention is eligible for cleanup',
      );
      assert.ok(
        auditRows.includes(uncertainAudit),
        'unresolved mapped audit cannot disappear at legacy requestedAt retention',
      );
      assert.equal(enqueues, 0);
      assert.equal(workers, 0);
      return;
    }

    if (mode === 'revalidation') {
      // The exact same media admission, provider-preparation and native
      // callback as the prior transport journey; only new recheck cases here.
      const assertKnownHold = async (label: string, before: number, nativeBefore: number) => {
        await assert.rejects(
          privateSend(phone, template('image', label)),
          (error) => error instanceof CampaignQueueWindowError,
        );
        assert.equal(auditRows.length, before + 1, 'one original admitted audit, no second audit');
        assert.equal(auditRows[before]?.status, 'FAILED');
        assert.equal(auditRows[before]?.reason, 'send_failed');
        assert.equal(nativeCalls.length, nativeBefore, 'known pre-native hold, no provider send');
      };

      // Change the real number's hard cap during the existing provider prep.
      afterPrepare = () => {
        hardHourly = 1;
      };
      await assertKnownHold('Changed hard policy during prep', auditRows.length, nativeCalls.length);
      afterPrepare = undefined;
      assert.equal(preparationCalls, 1);
      assert.equal(nativeCalls.length, 0);

      // Slot one is the existing exact PENDING audit, not a second slot.
      // Same cached immutable asset, no second provider preparation.
      hardMinute = 1;
      const beforeExactSelf = auditRows.length;
      assert.deepEqual(await privateSend(phone, template('image', 'Own one slot')), {
        messageId: 'synthetic-media-ack-1',
      });
      assert.equal(auditRows.length, beforeExactSelf + 1);
      assert.equal(auditRows.at(-1)?.status, 'SENT');
      assert.equal(preparationCalls, 1);
      assert.equal(assetReads, 1);
      hardHourly = 10;
      hardMinute = 60;

      // Current exact contact scope and warm-up cannot change behind a prepared send.
      afterTyping = () => {
        quietStart = '00:00';
      };
      await assertKnownHold('Changed scoped policy', auditRows.length, nativeCalls.length);
      afterTyping = undefined;
      quietStart = undefined;
      afterTyping = () => {
        warmupCap = 4;
      };
      await assertKnownHold('Changed warm-up cap', auditRows.length, nativeCalls.length);
      afterTyping = undefined;
      warmupCap = 5;

      // Same settings, but actual quiet hours begin while pacing.
      quietStart = '12:01';
      now = Date.parse('2026-01-05T12:00:59.500Z');
      await assertKnownHold('Quiet hour crossing', auditRows.length, nativeCalls.length);
      quietStart = undefined;

      // A late new/dormant classification cannot acquire a second outreach
      // claim after the existing admission, even with room under the cap.
      afterTyping = () => {
        engaged = false;
      };
      await assertKnownHold('Recipient needs new claim', auditRows.length, nativeCalls.length);
      afterTyping = undefined;
      engaged = true;

      // A config edit during the read-only counts still fails the last exact
      // scope/number snapshot; no stale policy is used after that check.
      duringRecheck = () => {
        hardMinute = 59;
      };
      await assertKnownHold('Changed policy during final queries', auditRows.length, nativeCalls.length);
      assert.equal(duringRecheck, undefined);
      hardMinute = 60;

      // Actual late activity occupies the final minute slot after original
      // admission. Other caps, sender, scope and window remain allowed.
      now = Date.parse('2026-01-05T12:02:30.000Z');
      hardMinute = 1;
      const beforeLateCount = auditRows.length,
        nativeBeforeLate = nativeCalls.length;
      let lateSend: any;
      afterTyping = () => {
        lateSend = externalAudit({ messageType: 'media', requestedAt: new Date(now - 120000) });
      };
      await assert.rejects(
        privateSend(phone, template('image', 'New actual minute cap activity')),
        (error) => error instanceof CampaignQueueWindowError,
      );
      afterTyping = undefined;
      assert.ok(lateSend);
      assert.equal(
        auditRows.length,
        beforeLateCount + 2,
        'one admitted audit plus one independent send, not a second admission',
      );
      assert.equal(auditRows[beforeLateCount]?.reason, 'send_failed');
      assert.equal(lateSend.status, 'SENT');
      assert.equal(nativeCalls.length, nativeBeforeLate);
      removeExternal(lateSend);

      // No broad reinterpretation of existing ordinary-media history: legacy
      // request-time minute/day policy remains exactly as it was; only exact
      // private campaign-media provenance changes actual-time accounting.
      const separateInstance = 'synthetic-legacy-media-accounting';
      const oldRequest = externalAudit({
        instanceId: separateInstance,
        messageType: 'media',
        requestedAt: new Date(now - 120000),
      });
      const oldUnknown = externalAudit({
        instanceId: separateInstance,
        messageType: 'media',
        status: 'FAILED',
        reason: 'delivery_unknown',
        requestedAt: new Date(now - 120000),
        sentAt: undefined,
      });
      const ordinary = await safety.begin(separateInstance, expectedPn, {
        conversation: 'Ordinary after historical media',
      });
      assert.equal(ordinary.allowed, true);
      if (ordinary.allowed) await safety.failed(separateInstance, ordinary.auditId, undefined, true);
      removeExternal(oldRequest);
      removeExternal(oldUnknown);
      hardMinute = 60;
      assert.ok(currentScopeReads >= 8, 'actual transaction-scoped contact resolution re-read');
      assert.equal(preparationCalls, 1);
      assert.equal(assetReads, 1);
      assert.equal(enqueues, 0);
      assert.equal(workers, 0);
      assert.equal(nativeCalls.length, 1);
      return;
    }

    // The disabled draft cannot start media even with a valid worker fence.
    // On any reviewed later activation, a missing fence remains an absolute hold.
    const unavailable = template('image', 'Blocked draft');
    const unavailableId = reserve(phone, unavailable);
    await assert.rejects(
      service.sendCampaignMessage(phone, unavailable, unavailableId, 5, 2),
      (error) => error instanceof CampaignQueueWindowError,
    );
    if (!campaignMediaDispatchEnabled())
      await assert.rejects(
        service.sendCampaignMessage(phone, unavailable, unavailableId, 5, 2, guard),
        (error) => error instanceof CampaignQueueWindowError,
      );
    assert.equal(preparationCalls, 0);
    assert.equal(guardCalls, 0);
    assert.equal(auditRows.length, 0);

    // Known protected sender/hard cap/alternate recipient refuse before
    // provider preparation. Campaign media has NO manual-reply exemption.
    protection = 'hold';
    await assert.rejects(
      privateSend(phone, template('image', 'Held sender')),
      (error) => error instanceof CampaignQueueWindowError,
    );
    assert.equal(protectionChecks, 1);
    assert.equal(preparationCalls, 0);
    assert.equal(nativeCalls.length, 0);
    protection = 'allowed';
    hardHourly = 1;
    const occupied = externalAudit();
    await assert.rejects(
      privateSend(phone, template('image', 'Hard hourly cap')),
      (error) => error instanceof CampaignQueueWindowError,
    );
    assert.equal(auditRows.at(-1)?.status, 'BLOCKED');
    assert.equal(auditRows.at(-1)?.reason, 'instance_hourly_limit');
    assert.equal(preparationCalls, 0);
    assert.equal(nativeCalls.length, 0);
    removeExternal(occupied);
    hardHourly = 10;
    engaged = false;
    outreachCount = 5;
    await assert.rejects(
      privateSend(phone, template('image', 'Number warm-up cap'), 10, 2),
      (error) => error instanceof CampaignQueueWindowError,
    );
    assert.equal(auditRows.at(-1)?.reason, 'outreach_recipient_limit', 'number ramp 5 tightens campaign cap 10');
    assert.equal(preparationCalls, 0);
    assert.equal(nativeCalls.length, 0);
    engaged = true;
    outreachCount = 0;
    alternate = true;
    const admissions = auditRows.length;
    await assert.rejects(
      privateSend(phone, template('image', 'Wrong recipient')),
      (error) => error instanceof CampaignQueueWindowError,
    );
    assert.equal(auditRows.length, admissions);
    assert.equal(preparationCalls, 0);
    assert.equal(nativeCalls.length, 0);
    alternate = false;
    // A restriction disappears between preflight and admission: the shared
    // real safety owner allows one PENDING audit, but media must release it
    // known-not-sent and never perform a second admission/upload.
    const realPreflight = safety.preflightBlockCode.bind(safety);
    const beforeRace = auditRows.length;
    (safety as any).preflightBlockCode = () => 'quiet_hours';
    await assert.rejects(
      privateSend(phone, template('image', 'Changed preflight')),
      (error) => error instanceof CampaignQueueWindowError,
    );
    (safety as any).preflightBlockCode = realPreflight;
    assert.equal(auditRows.length, beforeRace + 1);
    assert.equal(auditRows.at(-1)?.status, 'FAILED');
    assert.equal(auditRows.at(-1)?.reason, 'send_failed');
    assert.equal(preparationCalls, 0);
    assert.equal(nativeCalls.length, 0);

    const first = template('image', 'First recipient body'),
      second = template('image', 'Second recipient body');
    const exactMx = '+5215550000000',
      exactMxPn = exactMx.slice(1) + '@s.whatsapp.net';
    for (const invalid of [
      { ...first, linkPreview: true },
      { ...first, text: first.text + '\n' + footer },
    ])
      await assert.rejects(privateSend(phone, invalid), (error) => error instanceof CampaignQueueWindowError);
    assert.equal(preparationCalls, 0);
    assert.equal(nativeCalls.length, 0);

    assert.deepEqual(await privateSend(phone, first), { messageId: 'synthetic-media-ack-1' });
    assert.deepEqual(await privateSend(exactMx, second), { messageId: 'synthetic-media-ack-2' });
    assert.equal(preparationCalls, 1);
    assert.equal(assetReads, 1);
    assert.equal(nativeCalls[0].recipient, expectedPn);
    assert.equal(nativeCalls[1].recipient, exactMxPn, 'no country-specific rewrite for a campaign media recipient');
    assert.equal(nativeCalls[0].caption, first.text);
    assert.equal(nativeCalls[1].caption, second.text);
    assert.equal(nativeCalls[0].mediaKey, 1);
    assert.equal(nativeCalls[1].mediaKey, 1, 'recipient mutation did not poison cache');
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
    assert.equal(preparationCalls, 3);
    assert.equal(assetReads, 3);

    // The existing actual forward branch must run the final callback after
    // typing/native cooldown. A newly blocked recipient/window is not sent.
    roomAfterTyping = false;
    const admittedBeforeHold = auditRows.length,
      sendsBeforeHold = nativeCalls.length;
    await assert.rejects(
      privateSend(phone, template('image', 'Late window hold')),
      (error) => error instanceof CampaignQueueWindowError,
    );
    assert.equal(typed, true);
    assert.equal(nativeCalls.length, sendsBeforeHold);
    assert.equal(preparationCalls, 3);
    assert.equal(auditRows.length, admittedBeforeHold + 1);
    assert.equal(auditRows.at(-1)?.status, 'FAILED');
    assert.equal(auditRows.at(-1)?.reason, 'send_failed');
    roomAfterTyping = true;

    replaceSocket = true;
    await assert.rejects(
      privateSend(phone, template('image', 'Socket replacement hold')),
      (error) => error instanceof CampaignQueueWindowError,
    );
    assert.equal(nativeCalls.length, sendsBeforeHold);
    assert.equal(auditRows.at(-1)?.reason, 'send_failed');
    replaceSocket = false;
    // Baileys 7.4 requires explicit catch-up on the replacement socket.
    assert.equal(service.isSendReady(), false);
    service.sendReadinessGeneration++;
    service.pendingNotificationsSocket = service.client;
    assert.equal(service.isSendReady(), true);

    // New socket may prepare the exact ref once. A post-native unknown stays
    // ambiguous rather than returning a replayable known-not-sent hold.
    unknown = true;
    await assert.rejects(
      privateSend(phone, template('image', 'Unknown native result')),
      (error: any) => !(error instanceof CampaignQueueWindowError) && error?.message?.[0]?.code === 'delivery_unknown',
    );
    assert.equal(nativeCalls.length, sendsBeforeHold + 1);
    assert.equal(preparationCalls, 4);
    assert.equal(assetReads, 4);
    assert.equal(auditRows.at(-1)?.reason, 'delivery_unknown');
    unknown = false;

    // Ordinary individual media still uses the original forward path with
    // no campaign guard or new queue behavior.
    const beforeOrdinary = guardCalls,
      beforeOrdinaryCurrentScope = currentScopeReads;
    ordinaryPreparation = true;
    const ordinary = await service.mediaMessage({
      number: phone.slice(1),
      mediatype: 'image',
      media: assets[0].bytes.toString('base64'),
      mimetype: 'image/jpeg',
      fileName: 'campaign-image.jpg',
    });
    assert.ok(ordinary.key.id);
    assert.equal(guardCalls, beforeOrdinary);
    assert.equal(
      currentScopeReads,
      beforeOrdinaryCurrentScope,
      'ordinary media does not run campaign-only final revalidation',
    );
    assert.equal(preparationCalls, 5);
    assert.equal(enqueues, 0);
    assert.equal(workers, 0);
    assert.ok(lockCalls >= 8, 'real common per-number PostgreSQL admission/failure locks');
  } finally {
    (globalThis as any).Date = OriginalDate;
    (globalThis as any).setTimeout = originalSetTimeout;
    (globalThis as any).clearTimeout = originalClearTimeout;
    if (performanceDescriptor) Object.defineProperty(globalThis, 'performance', performanceDescriptor);
    if (originalProvider === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = originalProvider;
  }
}

test('real Baileys campaign media uses one safety admission, exact guarded native forward and no media queue', () =>
  exerciseNativeMedia('transport'));
test('campaign media revalidates the same admission after preparation and pacing without legacy accounting changes', () =>
  exerciseNativeMedia('revalidation'));

test('campaign media audit provenance preserves hard actual-time limits across ordinary routes', () =>
  exerciseNativeMedia('provenance'));
