import { AutomationSafetySettings } from '@api/dto/settings.dto';
import { PrismaRepository } from '@api/repository/repository.service';
import { classifyOutreachRecipient } from '@utils/outreach-classification';
import { createHash } from 'crypto';

import { campaignNumberReady, numberCapWithWarmup } from '../../utils/outreach-warmup';

export const DEFAULT_AUTOMATION_SAFETY: Required<AutomationSafetySettings> = {
  typing: {
    enabled: false,
    minMs: 0,
    maxMs: 0,
    charactersPerSecond: 18,
    jitterPercent: 10,
    presence: 'composing',
    applyToMediaCaptions: true,
  },
  rateLimit: {
    instancePerMinute: 60,
    instancePerHour: undefined as number | undefined,
    instancePerDay: 5000,
    recipientPerMinute: 10,
    recipientPerDay: 250,
    minimumIntervalMs: 0,
    maxConcurrentSends: 1,
  },
  outreach: { enabled: true, newOrDormantRecipientsPerDay: 50, dormantAfterDays: 180 },
  quietHours: { enabled: false, start: '22:00', end: '08:00', timeZone: 'UTC' },
  duplicate: { enabled: true, windowSeconds: 30, similarityThresholdPercent: 100 },
  suppression: { recipients: [], allowlistEnabled: false, allowedRecipients: [] },
  failurePause: { enabled: true, threshold: 5, pauseSeconds: 300 },
  audit: { retentionDays: 90 },
};

export type NormalizedAutomationSafety = typeof DEFAULT_AUTOMATION_SAFETY;

/** Internal capability issued only by the checked campaign manual-reply adapter. Never a DTO field. */
export const CHECKED_MANUAL_CAMPAIGN_REPLY = Symbol('checked-manual-campaign-reply');

/** Internal capability only, issued after exact current inbound parent proof.
 * It cannot be supplied by a message DTO or generic provider payload. */
export const CHECKED_STORED_LOCATION_REQUEST = Symbol('checked-stored-location-request');
export type StoredLocationRequestAdmission = {
  readonly marker: typeof CHECKED_STORED_LOCATION_REQUEST;
  readonly inboundTimestamp: number;
};

const STORED_LOCATION_REQUEST_TYPE = 'request_location';
// A non-UTF-8 prefix gives this semantic type a different preimage domain
// from ordinary visible outbound text, even when the parent message changes.
const STORED_LOCATION_REQUEST_HASH = createHash('sha256')
  .update(Buffer.from([0xff, 0x00]))
  .update('evolution:outbound:stored-location-request:v1')
  .digest('hex');

type NumberSafetySettings = {
  automationSafety?: AutomationSafetySettings;
  campaigns?: { dailyCap?: number; warmup?: unknown };
};

function exactStoredLocationAdmission(admission: StoredLocationRequestAdmission | undefined, recipient: string) {
  return (
    admission?.marker === CHECKED_STORED_LOCATION_REQUEST &&
    /^[1-9][0-9]{1,14}@s\.whatsapp\.net$/.test(recipient) &&
    Number.isSafeInteger(admission.inboundTimestamp) &&
    admission.inboundTimestamp > 0 &&
    Number.isSafeInteger(admission.inboundTimestamp * 1000)
  );
}

/** Exact bounded provider identifier for the checked location receipt. */
export function isStoredLocationNativeMessageId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 100 &&
    !/\s/.test(value) &&
    Buffer.from(value, 'utf8').toString('utf8') === value &&
    [...value].every((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && (code < 127 || code > 159);
    })
  );
}

function exactStoredLocationContent(message: unknown) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
  const descriptor = Object.getOwnPropertyDescriptor(message, 'requestLocation');
  return (
    Reflect.ownKeys(message).length === 1 &&
    descriptor?.enumerable === true &&
    'value' in descriptor &&
    descriptor.value === true
  );
}

function storedLocationEngagementDeadline(
  admission: StoredLocationRequestAdmission,
  lastInboundAt: unknown,
  policy: NormalizedAutomationSafety,
  now: Date,
): number | undefined {
  const parentAt = admission.inboundTimestamp * 1000;
  const observedAt = lastInboundAt instanceof Date ? lastInboundAt.getTime() : Number.NaN;
  const nowMs = now.getTime();
  const deadline = parentAt + policy.outreach.dormantAfterDays * 86_400_000;
  if (
    !Number.isSafeInteger(parentAt) ||
    parentAt <= 0 ||
    parentAt > nowMs ||
    !Number.isFinite(observedAt) ||
    observedAt > nowMs ||
    observedAt < parentAt ||
    !Number.isSafeInteger(deadline) ||
    deadline < nowMs ||
    classifyOutreachRecipient(true, lastInboundAt as Date, now, policy.outreach.dormantAfterDays) !== 'ENGAGED'
  )
    return undefined;
  return deadline;
}

export type OutboundSafetyDecision =
  | {
      allowed: true;
      auditId: string;
      delayMs: number;
      presence: 'composing' | 'recording';
      storedLocationEngagementDeadline?: number;
      /** Internal media-only proof of the actual admitted safety policy. */
      mediaPolicyFingerprint?: string;
    }
  | { allowed: false; code: string; retryAfterSeconds?: number };

/** Private server-side binding to the already reserved campaign media send. */
export interface CampaignMediaAdmissionIdentity {
  readonly sendId: string;
  readonly mediaReferenceId: string;
  readonly mediaSha256: string;
}

function validCampaignMediaAdmissionIdentity(value: unknown): value is CampaignMediaAdmissionIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const identity = value as CampaignMediaAdmissionIdentity;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  return (
    typeof identity.sendId === 'string' &&
    uuid.test(identity.sendId) &&
    typeof identity.mediaReferenceId === 'string' &&
    uuid.test(identity.mediaReferenceId) &&
    typeof identity.mediaSha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(identity.mediaSha256)
  );
}

type OutboundRateCounts = {
  instanceMinute: number;
  instanceDay: number;
  recipientMinute: number;
  recipientDay: number;
};

function canonicalSafetyPolicy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalSafetyPolicy);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonicalSafetyPolicy((value as Record<string, unknown>)[key])]),
  );
}

/** Internal semantic snapshot; never log or expose the underlying recipient policy. */
export function campaignMediaPolicyFingerprint(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalSafetyPolicy(value) ?? null))
    .digest('hex');
}

function admittedMediaPolicyFingerprint(
  scoped: AutomationSafetySettings | null | undefined,
  number: NumberSafetySettings,
  effective: AutomationSafetySettings | null | undefined,
  numberCap: number | undefined,
  campaignCap: number,
  campaignHourlyCap?: number,
): string {
  return campaignMediaPolicyFingerprint({
    scoped: normalizeAutomationSafety(scoped ?? number?.automationSafety),
    hard: normalizeAutomationSafety(number?.automationSafety),
    effective: normalizeAutomationSafety(effective),
    numberCampaigns: number?.campaigns,
    numberCap,
    campaignCap,
    campaignHourlyCap,
  });
}

const inFlightByInstance = new Map<string, number>();
const lastCleanupByInstance = new Map<string, number>();
const beginLocksByInstance = new Map<string, Promise<void>>();

export function normalizeAutomationSafety(value?: AutomationSafetySettings | null): NormalizedAutomationSafety {
  const typing = { ...DEFAULT_AUTOMATION_SAFETY.typing, ...(value?.typing ?? {}) };
  typing.enabled = typing.minMs > 0 || typing.maxMs > 0;
  typing.maxMs = Math.max(typing.minMs, typing.maxMs);
  return {
    typing,
    rateLimit: { ...DEFAULT_AUTOMATION_SAFETY.rateLimit, ...(value?.rateLimit ?? {}), maxConcurrentSends: 1 },
    outreach: { ...DEFAULT_AUTOMATION_SAFETY.outreach, ...(value?.outreach ?? {}) },
    quietHours: { ...DEFAULT_AUTOMATION_SAFETY.quietHours, ...(value?.quietHours ?? {}) },
    duplicate: { ...DEFAULT_AUTOMATION_SAFETY.duplicate, ...(value?.duplicate ?? {}) },
    suppression: {
      recipients: [...new Set((value?.suppression?.recipients ?? []).map(normalizeRecipient).filter(Boolean))],
      allowlistEnabled: value?.suppression?.allowlistEnabled ?? false,
      allowedRecipients: [
        ...new Set((value?.suppression?.allowedRecipients ?? []).map(normalizeRecipient).filter(Boolean)),
      ],
    },
    failurePause: { ...DEFAULT_AUTOMATION_SAFETY.failurePause, ...(value?.failurePause ?? {}) },
    audit: { ...DEFAULT_AUTOMATION_SAFETY.audit, ...(value?.audit ?? {}) },
  };
}

/** Prepare legacy settings for the independent-controls policy without weakening any controls. */
export function migrateLegacyAutomationSafety(value?: AutomationSafetySettings | null) {
  const explicitTyping = value?.typing;
  const minMs = explicitTyping?.minMs ?? 0;
  const maxMs = explicitTyping?.maxMs ?? minMs;
  return normalizeAutomationSafety({
    ...value,
    typing: { ...explicitTyping, minMs, maxMs, enabled: minMs > 0 || maxMs > 0 },
  });
}

/** Number-level outreach limits cannot be weakened by request or campaign settings. */
export function applyNumberOutreachLimit(
  scoped: AutomationSafetySettings | null | undefined,
  numberSafety: AutomationSafetySettings | null | undefined,
  privateCap: unknown,
  campaignCap?: number,
  campaignHourlyCap?: number,
): AutomationSafetySettings | null | undefined {
  // The retired master flag must not disable independent number limits.
  // Migrate both inputs before combining them so scoped values can only tighten
  // the number policy, including when either legacy flag was false.
  const hard = migrateLegacyAutomationSafety(numberSafety ?? scoped);
  const selected = migrateLegacyAutomationSafety(scoped ?? numberSafety);
  if (
    privateCap !== undefined &&
    (typeof privateCap !== 'number' || !Number.isSafeInteger(privateCap) || privateCap < 0)
  )
    throw new Error('Invalid number outreach cap');
  if (campaignCap !== undefined && (!Number.isSafeInteger(campaignCap) || campaignCap < 0))
    throw new Error('Invalid campaign outreach cap');
  if (
    campaignHourlyCap !== undefined &&
    (!Number.isSafeInteger(campaignHourlyCap) || campaignHourlyCap < 1 || campaignHourlyCap > 1000000)
  )
    throw new Error('Invalid campaign hourly cap');
  const hasHard = hard.outreach.enabled;
  const base = selected;
  const limits = [
    privateCap as number | undefined,
    campaignCap,
    hasHard ? hard.outreach.newOrDormantRecipientsPerDay : undefined,
    selected.outreach.enabled ? selected.outreach.newOrDormantRecipientsPerDay : undefined,
  ].filter((value): value is number => value !== undefined);
  const days = [
    hasHard ? hard.outreach.dormantAfterDays : undefined,
    selected.outreach.enabled ? selected.outreach.dormantAfterDays : undefined,
  ].filter((value): value is number => value !== undefined);
  if (!days.length) days.push(hard.outreach.dormantAfterDays);
  if (
    !limits.every((value) => Number.isSafeInteger(value) && value >= 0) ||
    !days.every((value) => Number.isSafeInteger(value) && value >= 0)
  )
    throw new Error('Invalid outreach policy');
  const limit = (
    field: 'instancePerMinute' | 'instancePerDay' | 'recipientPerMinute' | 'recipientPerDay' | 'maxConcurrentSends',
  ) => Math.min(hard.rateLimit[field], selected.rateLimit[field]);
  return {
    ...base,
    typing: scoped?.typing
      ? {
          ...base.typing,
          enabled: hard.typing.enabled || base.typing.enabled,
          minMs: Math.max(hard.typing.minMs, base.typing.minMs),
          maxMs: Math.max(hard.typing.maxMs, base.typing.maxMs),
        }
      : hard.typing,
    rateLimit: {
      instancePerMinute: limit('instancePerMinute'),
      instancePerHour: [hard.rateLimit.instancePerHour, selected.rateLimit.instancePerHour, campaignHourlyCap]
        .filter((value): value is number => value !== undefined)
        .reduce<number | undefined>((min, value) => (min === undefined ? value : Math.min(min, value)), undefined),
      instancePerDay: limit('instancePerDay'),
      recipientPerMinute: limit('recipientPerMinute'),
      recipientPerDay: limit('recipientPerDay'),
      maxConcurrentSends: limit('maxConcurrentSends'),
      minimumIntervalMs: Math.max(hard.rateLimit.minimumIntervalMs, selected.rateLimit.minimumIntervalMs),
    },
    duplicate: {
      enabled: hard.duplicate.enabled || selected.duplicate.enabled,
      windowSeconds:
        hard.duplicate.enabled && selected.duplicate.enabled
          ? Math.max(hard.duplicate.windowSeconds, selected.duplicate.windowSeconds)
          : hard.duplicate.enabled
            ? hard.duplicate.windowSeconds
            : selected.duplicate.windowSeconds,
      similarityThresholdPercent:
        hard.duplicate.enabled && selected.duplicate.enabled
          ? Math.min(hard.duplicate.similarityThresholdPercent, selected.duplicate.similarityThresholdPercent)
          : hard.duplicate.enabled
            ? hard.duplicate.similarityThresholdPercent
            : selected.duplicate.similarityThresholdPercent,
    },
    failurePause: {
      enabled: hard.failurePause.enabled || selected.failurePause.enabled,
      threshold:
        hard.failurePause.enabled && selected.failurePause.enabled
          ? Math.min(hard.failurePause.threshold, selected.failurePause.threshold)
          : hard.failurePause.enabled
            ? hard.failurePause.threshold
            : selected.failurePause.threshold,
      pauseSeconds:
        hard.failurePause.enabled && selected.failurePause.enabled
          ? Math.max(hard.failurePause.pauseSeconds, selected.failurePause.pauseSeconds)
          : hard.failurePause.enabled
            ? hard.failurePause.pauseSeconds
            : selected.failurePause.pauseSeconds,
    },
    outreach: {
      ...base.outreach,
      enabled: limits.length > 0,
      newOrDormantRecipientsPerDay: limits.length ? Math.min(...limits) : base.outreach.newOrDormantRecipientsPerDay,
      dormantAfterDays: Math.min(...days),
    },
  };
}

function normalizeRecipient(value: string): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s()+-]/g, '');
}

function isDirectRecipient(recipient: string): boolean {
  return /@(s\.whatsapp\.net|lid)$/.test(recipient);
}

function messageHasMedia(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  for (const [key, child] of Object.entries(value)) {
    if (/^(image|video|audio|document|sticker|ptv)(message)?$/i.test(key)) return true;
    if (messageHasMedia(child)) return true;
  }
  return false;
}

export function extractOutboundText(message: unknown, includeMediaCaptions = true): string {
  const fragments: string[] = [];
  const hasMedia = messageHasMedia(message);

  const visit = (value: unknown, key = '') => {
    if (typeof value === 'string' && /^(conversation|text|caption|description|title|body|footer(Text)?)$/i.test(key)) {
      if (includeMediaCaptions || !hasMedia || !/caption/i.test(key)) fragments.push(value);
      return;
    }
    if (!value || typeof value !== 'object' || Buffer.isBuffer(value)) return;
    if (Array.isArray(value)) {
      value.forEach((child) => visit(child, key));
      return;
    }
    Object.entries(value).forEach(([childKey, child]) => visit(child, childKey));
  };

  visit(message);
  return fragments.join('\n').trim();
}

export function normalizeDuplicateText(text: string): string {
  return text.normalize('NFKC').toLocaleLowerCase('und').replace(/\s+/gu, ' ').trim();
}

/**
 * Creates a privacy-preserving 64-bit SimHash from normalized character trigrams.
 * The original message cannot be reconstructed from this fingerprint.
 */
export function createSimilarityFingerprint(text: string): string | null {
  const normalized = normalizeDuplicateText(text);
  if (!normalized) return null;
  const padded = `  ${normalized}  `;
  const features = new Map<string, number>();
  for (let index = 0; index <= padded.length - 3; index += 1) {
    const feature = padded.slice(index, index + 3);
    features.set(feature, (features.get(feature) ?? 0) + 1);
  }
  const weights = Array.from({ length: 64 }, () => 0);
  for (const [feature, weight] of features) {
    const digest = createHash('sha256').update(feature).digest();
    for (let bit = 0; bit < 64; bit += 1) {
      const set = (digest[Math.floor(bit / 8)] & (1 << (7 - (bit % 8)))) !== 0;
      weights[bit] += set ? weight : -weight;
    }
  }
  let fingerprint = 0n;
  weights.forEach((weight, bit) => {
    if (weight >= 0) fingerprint |= 1n << BigInt(63 - bit);
  });
  return fingerprint.toString(16).padStart(16, '0');
}

export function fingerprintSimilarityPercent(left: string, right: string): number {
  if (!/^[0-9a-f]{16}$/i.test(left) || !/^[0-9a-f]{16}$/i.test(right)) return 0;
  let difference = BigInt(`0x${left}`) ^ BigInt(`0x${right}`);
  let differentBits = 0;
  while (difference) {
    difference &= difference - 1n;
    differentBits += 1;
  }
  return ((64 - differentBits) / 64) * 100;
}

export function calculateTypingDelay(
  textLength: number,
  policy: NormalizedAutomationSafety,
  random: () => number = Math.random,
): number {
  if (!policy.typing.enabled || textLength <= 0) return 0;
  const base = (textLength / policy.typing.charactersPerSecond) * 1000;
  const jitter = (random() * 2 - 1) * (policy.typing.jitterPercent / 100);
  return Math.round(Math.min(policy.typing.maxMs, Math.max(policy.typing.minMs, base * (1 + jitter))));
}

export function isQuietHours(policy: NormalizedAutomationSafety, now = new Date()): boolean {
  if (!policy.quietHours.enabled || policy.quietHours.start === policy.quietHours.end) return false;
  let hour: number;
  let minute: number;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: policy.quietHours.timeZone,
    }).formatToParts(now);
    hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 0);
    minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 0);
  } catch {
    hour = now.getUTCHours();
    minute = now.getUTCMinutes();
  }
  const current = hour * 60 + minute;
  const [startHour, startMinute] = policy.quietHours.start.split(':').map(Number);
  const [endHour, endMinute] = policy.quietHours.end.split(':').map(Number);
  const start = startHour * 60 + startMinute;
  const end = endHour * 60 + endMinute;
  return start < end ? current >= start && current < end : current >= start || current < end;
}

export class OutboundSafetyService {
  constructor(
    private readonly repository: PrismaRepository,
    private readonly senderProtection?: (
      instanceId: string,
      repository?: PrismaRepository,
    ) => Promise<'allowed' | 'hold' | 'paused'>,
  ) {}

  public preflightBlockCode(
    recipient: string,
    rawPolicy?: AutomationSafetySettings | null,
  ): 'recipient_suppressed' | 'recipient_not_allowed' | 'quiet_hours' | null {
    const policy = normalizeAutomationSafety(rawPolicy);
    const normalizedRecipient = normalizeRecipient(recipient);
    const recipientMatches = (candidate: string) =>
      candidate === normalizedRecipient || candidate === normalizedRecipient.split('@')[0];
    if (policy.suppression.recipients.some(recipientMatches)) return 'recipient_suppressed';
    if (policy.suppression.allowlistEnabled && !policy.suppression.allowedRecipients.some(recipientMatches)) {
      return 'recipient_not_allowed';
    }
    if (isQuietHours(policy)) return 'quiet_hours';
    return null;
  }

  private async readNumberSettings(instanceId: string): Promise<NumberSafetySettings | null | undefined> {
    const binding =
      typeof this.repository.settingsTemplateBinding?.findUnique === 'function'
        ? await this.repository.settingsTemplateBinding.findUnique({
            where: { instanceId_scope_target: { instanceId, scope: 'instance', target: '' } },
            include: { Template: true },
          })
        : undefined;
    return binding?.Template?.settings as NumberSafetySettings | null | undefined;
  }

  /** Recheck this sensitive request's current effective hard/scoped dormant
   * policy and actual tracker immediately after pacing. The earlier admitted
   * provider timestamp deadline may only be tightened, never extended. */
  public async verifyStoredLocationRequestEngagement(
    instanceId: string,
    recipient: string,
    admission: StoredLocationRequestAdmission,
    initialDeadline: number,
    rawPolicy?: AutomationSafetySettings | null,
  ): Promise<number | undefined> {
    if (
      !exactStoredLocationAdmission(admission, recipient) ||
      !Number.isSafeInteger(initialDeadline) ||
      (process.env.DATABASE_PROVIDER ?? 'postgresql') !== 'postgresql' ||
      typeof this.repository.$transaction !== 'function'
    )
      return undefined;
    const numberSettings = await this.readNumberSettings(instanceId);
    const effective = normalizeAutomationSafety(
      applyNumberOutreachLimit(
        rawPolicy,
        numberSettings?.automationSafety,
        numberCapWithWarmup(numberSettings?.campaigns?.dailyCap, numberSettings?.campaigns?.warmup, new Date()),
      ),
    );
    const engagement = await this.repository.recipientEngagement.findUnique({
      where: { instanceId_recipient: { instanceId, recipient } },
    });
    const now = new Date();
    const currentDeadline = storedLocationEngagementDeadline(admission, engagement?.lastInboundAt, effective, now);
    if (currentDeadline === undefined || initialDeadline < now.getTime()) return undefined;
    return Math.min(initialDeadline, currentDeadline);
  }

  /** The campaign engine is PostgreSQL-only. A missing pre-migration table
   * cannot affect ordinary legacy admission; media itself fails closed. */
  private async campaignMediaProvenanceAvailable(): Promise<boolean> {
    if (
      (process.env.DATABASE_PROVIDER ?? 'postgresql') !== 'postgresql' ||
      typeof this.repository.$queryRawUnsafe !== 'function'
    )
      return false;
    const [row] = await this.repository.$queryRawUnsafe<{ available: boolean }[]>(
      "SELECT to_regclass('campaigns.media_audit_provenance') IS NOT NULL AS available",
    );
    return row?.available === true;
  }

  /** One statement/snapshot for all four hard rolling totals. A pending
   * audit settling as unknown is never split between separate base + extra
   * queries or counted twice. Legacy request-time rows keep their semantics. */
  private async campaignMediaRateCounts(
    instanceId: string,
    recipient: string,
    minuteAgo: Date,
    dayAgo: Date,
    admittedAuditId?: string,
  ): Promise<OutboundRateCounts | undefined> {
    if (!(await this.campaignMediaProvenanceAvailable())) {
      if (admittedAuditId !== undefined) throw new Error('Campaign media rate provenance unavailable');
      return undefined;
    }
    const [counts] = await this.repository.$queryRawUnsafe<OutboundRateCounts[]>(
      `WITH windows AS (
         SELECT a.recipient,
           ((a.status IN ('PENDING','SENT') AND a."requestedAt">=$3) OR
            (($5::text IS NOT NULL OR (p.audit_id IS NOT NULL AND a."messageType"='media')) AND
             (a.status='PENDING' OR (a.status='SENT' AND (a."sentAt" IS NULL OR a."sentAt">=$3)) OR
              (a.status='FAILED' AND a.reason='delivery_unknown')))) AS minute_counted,
           ((a.status IN ('PENDING','SENT') AND a."requestedAt">=$4) OR
            (($5::text IS NOT NULL OR (p.audit_id IS NOT NULL AND a."messageType"='media')) AND
             (a.status='PENDING' OR (a.status='SENT' AND (a."sentAt" IS NULL OR a."sentAt">=$4)) OR
              (a.status='FAILED' AND a.reason='delivery_unknown')))) AS day_counted
         FROM "OutboundMessageAudit" a
         LEFT JOIN campaigns.media_audit_provenance p ON p.audit_id=a.id AND p.instance_id=a."instanceId"
         WHERE a."instanceId"=$1 AND a.id IS DISTINCT FROM $5::text
       )
       SELECT (count(*) FILTER (WHERE minute_counted))::integer AS "instanceMinute",
         (count(*) FILTER (WHERE day_counted))::integer AS "instanceDay",
         (count(*) FILTER (WHERE minute_counted AND recipient=$2))::integer AS "recipientMinute",
         (count(*) FILTER (WHERE day_counted AND recipient=$2))::integer AS "recipientDay"
       FROM windows`,
      instanceId,
      recipient,
      minuteAgo,
      dayAgo,
      admittedAuditId ?? null,
    );
    if (
      !counts ||
      ![counts.instanceMinute, counts.instanceDay, counts.recipientMinute, counts.recipientDay].every(
        (count) => Number.isSafeInteger(count) && count >= 0,
      )
    )
      throw new Error('Campaign media rate provenance unavailable');
    return counts;
  }

  /** Called only inside the existing per-number PostgreSQL admission transaction. */
  private async verifiedCampaignMediaReservation(
    instanceId: string,
    recipient: string,
    identity: CampaignMediaAdmissionIdentity,
  ): Promise<boolean> {
    if (!validCampaignMediaAdmissionIdentity(identity) || !/^[1-9][0-9]{1,14}@s\.whatsapp\.net$/.test(recipient))
      return false;
    const phone = '+' + recipient.split('@')[0];
    const rows = await this.repository.$queryRawUnsafe<{ id: string }[]>(
      `SELECT id FROM campaigns.sends
       WHERE id=$1 AND phone=$2 AND payload->>'id'=id AND payload->>'campaignId'=campaign_id
         AND payload->>'phone'=phone AND payload->>'instanceId'=$3
         AND payload->>'state'='dispatching' AND payload->>'source' IS DISTINCT FROM 'retro-matched'
         AND payload->>'mediaReferenceId'=$4 AND payload->>'mediaSha256'=$5
       FOR SHARE`,
      identity.sendId,
      phone,
      instanceId,
      identity.mediaReferenceId,
      identity.mediaSha256,
    );
    return rows.length === 1 && rows[0].id === identity.sendId;
  }

  private async recordCampaignMediaProvenance(
    instanceId: string,
    recipient: string,
    auditId: string,
    identity: CampaignMediaAdmissionIdentity,
  ): Promise<void> {
    const phone = '+' + recipient.split('@')[0];
    const recorded = await this.repository.$executeRawUnsafe(
      `INSERT INTO campaigns.media_audit_provenance(send_id,audit_id,instance_id,media_reference_id,media_sha256)
       SELECT s.id,a.id,$3,$6,$7
       FROM campaigns.sends s JOIN "OutboundMessageAudit" a ON a.id=$2
       WHERE s.id=$1 AND s.phone=$4 AND s.payload->>'id'=s.id
         AND s.payload->>'campaignId'=s.campaign_id AND s.payload->>'phone'=s.phone
         AND s.payload->>'instanceId'=$3 AND s.payload->>'state'='dispatching'
         AND s.payload->>'source' IS DISTINCT FROM 'retro-matched'
         AND s.payload->>'mediaReferenceId'=$6 AND s.payload->>'mediaSha256'=$7
         AND a."instanceId"=$3 AND a.recipient=$5 AND a.status='PENDING' AND a."messageType"='media'`,
      identity.sendId,
      auditId,
      instanceId,
      phone,
      recipient,
      identity.mediaReferenceId,
      identity.mediaSha256,
    );
    // In the same admission transaction: a conflict or missing binding rolls
    // back the original audit and outreach claim, not a second reservation.
    if (recorded !== 1) throw new Error('Campaign media admission provenance could not be recorded');
  }

  private async verifiedCampaignMediaProvenance(
    instanceId: string,
    auditId: string,
    identity: CampaignMediaAdmissionIdentity,
  ): Promise<boolean> {
    const rows = await this.repository.$queryRawUnsafe<{ auditId: string }[]>(
      `SELECT audit_id AS "auditId" FROM campaigns.media_audit_provenance
       WHERE send_id=$1 AND audit_id=$2 AND instance_id=$3 AND media_reference_id=$4 AND media_sha256=$5
       FOR SHARE`,
      identity.sendId,
      auditId,
      instanceId,
      identity.mediaReferenceId,
      identity.mediaSha256,
    );
    return rows.length === 1 && rows[0].auditId === auditId;
  }

  public async begin(
    instanceId: string,
    recipient: string,
    message: unknown,
    rawPolicy?: AutomationSafetySettings | null,
    campaignCap?: number,
    campaignHourlyCap?: number,
    manualCampaignReply?: typeof CHECKED_MANUAL_CAMPAIGN_REPLY,
    storedLocationRequest?: StoredLocationRequestAdmission,
    campaignMediaAdmission?: CampaignMediaAdmissionIdentity,
  ): Promise<OutboundSafetyDecision> {
    if (
      storedLocationRequest !== undefined &&
      (!exactStoredLocationAdmission(storedLocationRequest, recipient) ||
        !exactStoredLocationContent(message) ||
        campaignCap !== undefined ||
        campaignHourlyCap !== undefined ||
        manualCampaignReply !== undefined ||
        (process.env.DATABASE_PROVIDER ?? 'postgresql') !== 'postgresql' ||
        typeof this.repository.$transaction !== 'function')
    )
      return { allowed: false, code: 'stored_location_request_unavailable' };
    if (
      campaignMediaAdmission !== undefined &&
      (!validCampaignMediaAdmissionIdentity(campaignMediaAdmission) ||
        !/^[1-9][0-9]{1,14}@s\.whatsapp\.net$/.test(recipient) ||
        campaignCap === undefined ||
        manualCampaignReply !== undefined ||
        !messageHasMedia(message) ||
        (process.env.DATABASE_PROVIDER ?? 'postgresql') !== 'postgresql' ||
        typeof this.repository.$transaction !== 'function' ||
        !this.senderProtection)
    )
      return { allowed: false, code: 'campaign_safety_disabled' };
    if (campaignMediaAdmission) campaignMediaAdmission = Object.freeze({ ...campaignMediaAdmission });
    // This exception belongs to a verified direct/manual reply, not to an ordinary
    // send, a campaign dispatch or any queued delivery. It changes only the
    // campaign sender-protection gate; all number/recipient policies and audit locks remain.
    const enforceSenderProtection =
      manualCampaignReply !== CHECKED_MANUAL_CAMPAIGN_REPLY ||
      campaignCap !== undefined ||
      campaignHourlyCap !== undefined;
    const previous = beginLocksByInstance.get(instanceId) ?? Promise.resolve();
    let unlock: () => void;
    const lock = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const queued = previous.then(() => lock);
    beginLocksByInstance.set(instanceId, queued);
    await previous;
    try {
      const numberSettings = await this.readNumberSettings(instanceId);
      // Campaign accounting depends on the number-level tracker being active.
      // Do not let a campaign cap bypass explicitly disabled outreach tracking.
      if (campaignCap !== undefined) {
        const numberPolicy = normalizeAutomationSafety(numberSettings?.automationSafety);
        const scopedPolicy = rawPolicy == null ? numberPolicy : normalizeAutomationSafety(rawPolicy);
        if (!numberPolicy.outreach.enabled || !scopedPolicy.outreach.enabled)
          return { allowed: false, code: 'campaign_safety_disabled' };
        if (!campaignNumberReady(numberSettings)) return { allowed: false, code: 'campaign_number_not_ready' };
      }
      const numberCap = numberCapWithWarmup(
        numberSettings?.campaigns?.dailyCap,
        numberSettings?.campaigns?.warmup,
        new Date(),
      );
      const effectivePolicy = applyNumberOutreachLimit(
        rawPolicy,
        numberSettings?.automationSafety,
        numberCap,
        campaignCap,
        campaignHourlyCap,
      );
      const mediaPolicyFingerprint =
        campaignMediaAdmission && campaignCap !== undefined
          ? admittedMediaPolicyFingerprint(
              rawPolicy,
              numberSettings,
              effectivePolicy,
              numberCap,
              campaignCap,
              campaignHourlyCap,
            )
          : undefined;
      if (
        (process.env.DATABASE_PROVIDER ?? 'postgresql') !== 'postgresql' ||
        typeof this.repository.$transaction !== 'function'
      ) {
        if (storedLocationRequest) return { allowed: false, code: 'stored_location_request_unavailable' };
        if (enforceSenderProtection && this.senderProtection && (await this.senderProtection(instanceId)) !== 'allowed')
          return { allowed: false, code: 'sender_protection_hold' };
        return await this.evaluate(instanceId, recipient, message, effectivePolicy, numberSettings?.automationSafety);
      }
      let pendingAudit = false;
      try {
        return await this.repository.$transaction(
          async (tx) => {
            // The new sensitive lane never relies on a process-local admission
            // when the existing cross-process transaction lock is unavailable.
            if (storedLocationRequest && typeof tx.$queryRawUnsafe !== 'function')
              return { allowed: false as const, code: 'stored_location_request_unavailable' };
            // Serialize core and campaign admissions for this instance across processes.
            await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 1689002))::text', instanceId);
            const owner = new OutboundSafetyService(tx as unknown as PrismaRepository);
            if (campaignMediaAdmission) {
              // An existing provenance row may be pending, accepted or unknown.
              // Never allocate another audit or turn its possible delivery into
              // a replayable known-not-sent decision for the same reservation.
              if (!(await owner.campaignMediaProvenanceAvailable()))
                return { allowed: false as const, code: 'campaign_media_reservation_unavailable' };
              const previous = await tx.$queryRawUnsafe<{ auditId: string }[]>(
                'SELECT audit_id AS "auditId" FROM campaigns.media_audit_provenance WHERE send_id=$1',
                campaignMediaAdmission.sendId,
              );
              if (previous.length) throw new Error('Campaign media admission requires reconciliation');
              if (!(await owner.verifiedCampaignMediaReservation(instanceId, recipient, campaignMediaAdmission)))
                return { allowed: false as const, code: 'campaign_media_reservation_unavailable' };
            }
            if (
              enforceSenderProtection &&
              this.senderProtection &&
              (await this.senderProtection(instanceId, tx as unknown as PrismaRepository)) !== 'allowed'
            )
              return { allowed: false as const, code: 'sender_protection_hold' };
            const decision = await owner.evaluate(
              instanceId,
              recipient,
              message,
              effectivePolicy,
              numberSettings?.automationSafety,
              undefined,
              campaignMediaAdmission,
              storedLocationRequest,
            );
            pendingAudit = decision.allowed && Boolean(decision.auditId);
            return decision.allowed && mediaPolicyFingerprint ? { ...decision, mediaPolicyFingerprint } : decision;
          },
          { timeout: 15000 },
        );
      } catch (error) {
        if (pendingAudit) this.release(instanceId);
        throw error;
      }
    } finally {
      unlock();
      if (beginLocksByInstance.get(instanceId) === queued) beginLocksByInstance.delete(instanceId);
    }
  }

  /**
   * Final direct-media check on the SAME pending admission, under the same per-number
   * advisory lock as begin/known failure. No second audit, cleanup, claim, delay or send.
   * Any policy/ramp change holds the attempted media, even when a change might loosen it.
   */
  public async revalidateCampaignMediaAdmission(input: {
    instanceId: string;
    recipient: string;
    admissionMessage: unknown;
    auditId: string;
    admittedPolicyFingerprint: string;
    campaignMediaAdmission: CampaignMediaAdmissionIdentity;
    campaignCap: number;
    campaignHourlyCap?: number;
    resolveCurrentPolicy: (repository: PrismaRepository) => Promise<AutomationSafetySettings | null | undefined>;
    signal: AbortSignal;
    timeoutMs: number;
  }): Promise<boolean> {
    const {
      instanceId,
      recipient,
      auditId,
      admittedPolicyFingerprint,
      campaignMediaAdmission,
      campaignCap,
      campaignHourlyCap,
      signal,
      timeoutMs,
    } = input;
    if (
      (process.env.DATABASE_PROVIDER ?? 'postgresql') !== 'postgresql' ||
      typeof this.repository.$transaction !== 'function' ||
      !this.senderProtection ||
      !auditId ||
      !validCampaignMediaAdmissionIdentity(campaignMediaAdmission) ||
      !/^[0-9a-f]{64}$/.test(admittedPolicyFingerprint) ||
      !/^[1-9][0-9]{1,14}@s\.whatsapp\.net$/.test(recipient) ||
      !messageHasMedia(input.admissionMessage) ||
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      signal.aborted
    )
      return false;
    const deadline = Date.now() + timeoutMs;
    const assertActive = () => {
      if (signal.aborted || Date.now() >= deadline) throw new Error('Campaign media safety deadline expired');
    };
    try {
      return await this.repository.$transaction(
        async (tx) => {
          assertActive();
          await tx.$queryRawUnsafe(
            "SELECT set_config('statement_timeout', $1, true)",
            `${Math.max(1, deadline - Date.now() - 50)}ms`,
          );
          await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 1689002))::text', instanceId);
          assertActive();
          const repository = tx as unknown as PrismaRepository;
          const owner = new OutboundSafetyService(repository);
          if (
            !(await owner.campaignMediaProvenanceAvailable()) ||
            !(await owner.verifiedCampaignMediaReservation(instanceId, recipient, campaignMediaAdmission)) ||
            !(await owner.verifiedCampaignMediaProvenance(instanceId, auditId, campaignMediaAdmission))
          )
            return false;
          const readCurrentPolicy = async () => {
            assertActive();
            const rawPolicy = await input.resolveCurrentPolicy(repository);
            const numberSettings = await owner.readNumberSettings(instanceId);
            const numberPolicy = normalizeAutomationSafety(numberSettings?.automationSafety);
            const scopedPolicy = rawPolicy == null ? numberPolicy : normalizeAutomationSafety(rawPolicy);
            if (
              !scopedPolicy.outreach.enabled ||
              !numberPolicy.outreach.enabled ||
              !campaignNumberReady(numberSettings)
            )
              return undefined;
            const numberCap = numberCapWithWarmup(
              numberSettings?.campaigns?.dailyCap,
              numberSettings?.campaigns?.warmup,
              new Date(),
            );
            const effectivePolicy = applyNumberOutreachLimit(
              rawPolicy,
              numberSettings?.automationSafety,
              numberCap,
              campaignCap,
              campaignHourlyCap,
            );
            if (
              admittedMediaPolicyFingerprint(
                rawPolicy,
                numberSettings,
                effectivePolicy,
                numberCap,
                campaignCap,
                campaignHourlyCap,
              ) !== admittedPolicyFingerprint
            )
              return undefined;
            assertActive();
            return { effectivePolicy, hardPolicy: numberSettings?.automationSafety };
          };
          const current = await readCurrentPolicy();
          if (!current || (await this.senderProtection!(instanceId, repository)) !== 'allowed') return false;
          const decision = await owner.evaluate(
            instanceId,
            recipient,
            input.admissionMessage,
            current.effectivePolicy,
            current.hardPolicy,
            auditId,
            campaignMediaAdmission,
          );
          if (!decision.allowed || decision.auditId !== auditId) return false;
          // Counts and scope reads can take time. Re-read the same exact scope
          // and warm-up policy after them, then check quiet hours at actual now.
          const latest = await readCurrentPolicy();
          return Boolean(
            latest &&
              !owner.preflightBlockCode(recipient, latest.effectivePolicy) &&
              !owner.preflightBlockCode(recipient, latest.hardPolicy),
          );
        },
        { maxWait: timeoutMs, timeout: timeoutMs },
      );
    } catch {
      return false;
    }
  }

  /** Records relationship activity independently of optional message-archive persistence. */
  public async recordActivity(
    instanceId: string,
    recipient: string,
    fromMe: boolean,
    occurredAt: Date = new Date(),
  ): Promise<void> {
    const normalizedRecipient = normalizeRecipient(recipient);
    if (!isDirectRecipient(normalizedRecipient)) return;
    const firstField = fromMe ? 'firstOutboundAt' : 'firstInboundAt';
    const lastField = fromMe ? 'lastOutboundAt' : 'lastInboundAt';
    await this.repository.recipientEngagement.upsert({
      where: { instanceId_recipient: { instanceId, recipient: normalizedRecipient } },
      create: {
        instanceId,
        recipient: normalizedRecipient,
        [firstField]: occurredAt,
        [lastField]: occurredAt,
      },
      update: {},
    });
    // Older history replay must not erase a newer reply.
    await this.repository.recipientEngagement.updateMany({
      where: {
        instanceId,
        recipient: normalizedRecipient,
        OR: [{ [lastField]: null }, { [lastField]: { lt: occurredAt } }],
      },
      data: { [lastField]: occurredAt },
    });
  }

  private async evaluate(
    instanceId: string,
    recipient: string,
    message: unknown,
    rawPolicy?: AutomationSafetySettings | null,
    numberPolicy?: AutomationSafetySettings | null,
    admittedAuditId?: string,
    campaignMediaAdmission?: CampaignMediaAdmissionIdentity,
    storedLocationRequest?: StoredLocationRequestAdmission,
  ): Promise<OutboundSafetyDecision> {
    const policy = normalizeAutomationSafety(rawPolicy);
    const normalizedRecipient = normalizeRecipient(recipient);
    const text = extractOutboundText(message, policy.typing.applyToMediaCaptions);
    const messageHash = storedLocationRequest
      ? STORED_LOCATION_REQUEST_HASH
      : text
        ? createHash('sha256').update(text).digest('hex')
        : null;
    const messageFingerprint = storedLocationRequest ? null : text ? createSimilarityFingerprint(text) : null;
    const messageType = storedLocationRequest
      ? STORED_LOCATION_REQUEST_TYPE
      : messageHasMedia(message)
        ? 'media'
        : text
          ? 'text'
          : 'other';

    const recheck = admittedAuditId !== undefined;
    const deny = (...args: Parameters<OutboundSafetyService['block']>): Promise<OutboundSafetyDecision> =>
      recheck ? Promise.resolve({ allowed: false, code: args[4], retryAfterSeconds: args[5] }) : this.block(...args);
    const otherAudit = recheck ? { id: { not: admittedAuditId } } : {};
    if (recheck) {
      // The exact original PENDING media audit is the one already consuming a
      // slot. Exclude only it from the fresh count, never another recipient's hold.
      const audit = await this.repository.outboundMessageAudit.findUnique({ where: { id: admittedAuditId } });
      if (
        !audit ||
        !campaignMediaAdmission ||
        audit.id !== admittedAuditId ||
        audit.instanceId !== instanceId ||
        audit.recipient !== normalizedRecipient ||
        audit.status !== 'PENDING' ||
        audit.messageType !== 'media' ||
        messageType !== 'media' ||
        audit.messageHash !== messageHash ||
        audit.messageFingerprint !== messageFingerprint
      )
        return { allowed: false, code: 'campaign_media_admission_unavailable' };
      if (await this.repository.outboundMessageAudit.count({ where: { instanceId, status: 'PENDING', ...otherAudit } }))
        return { allowed: false, code: 'concurrency_limit' };
    } else await this.cleanup(instanceId, policy);

    const preflightBlockCode =
      this.preflightBlockCode(normalizedRecipient, policy) ??
      this.preflightBlockCode(normalizedRecipient, numberPolicy);
    if (preflightBlockCode) {
      return deny(instanceId, normalizedRecipient, messageHash, messageType, preflightBlockCode);
    }

    // Keep an earlier unresolved request reserved, irrespective of optional
    // ordinary duplicate settings or which inbound message was selected.
    const semanticWhere = storedLocationRequest
      ? { instanceId, recipient: normalizedRecipient, messageType, messageHash }
      : undefined;
    if (semanticWhere) {
      const unresolved = await this.repository.outboundMessageAudit.findFirst({
        where: {
          ...semanticWhere,
          OR: [
            { status: { notIn: ['SENT', 'BLOCKED', 'FAILED'] } },
            { status: 'FAILED', OR: [{ reason: null }, { reason: { not: 'send_failed' } }] },
            { status: 'SENT', sentAt: null },
          ],
        },
        select: { id: true },
      });
      if (unresolved)
        return this.block(
          instanceId,
          normalizedRecipient,
          messageHash,
          messageType,
          'stored_location_request_reconciliation_required',
        );
    }

    const active = inFlightByInstance.get(instanceId) ?? 0;
    if (recheck ? active !== 1 : active >= policy.rateLimit.maxConcurrentSends) {
      return deny(instanceId, normalizedRecipient, messageHash, messageType, 'concurrency_limit', 1);
    }

    const now = new Date();
    const minuteAgo = new Date(now.getTime() - 60_000);
    const dayAgo = new Date(now.getTime() - 86_400_000);
    const hourAgo = new Date(now.getTime() - 3_600_000);
    if (
      policy.rateLimit.instancePerHour !== undefined &&
      (!Number.isSafeInteger(policy.rateLimit.instancePerHour) || policy.rateLimit.instancePerHour < 1)
    )
      throw new Error('Invalid hourly message limit');
    const countable = { in: ['PENDING', 'SENT'] };
    const engagement = isDirectRecipient(normalizedRecipient)
      ? await this.repository.recipientEngagement.findUnique({
          where: { instanceId_recipient: { instanceId, recipient: normalizedRecipient } },
        })
      : null;
    const recipientCategory = classifyOutreachRecipient(
      isDirectRecipient(normalizedRecipient),
      engagement?.lastInboundAt,
      now,
      policy.outreach.dormantAfterDays,
    );

    let locationDeadline: number | undefined;
    if (storedLocationRequest) {
      locationDeadline = storedLocationEngagementDeadline(
        storedLocationRequest,
        engagement?.lastInboundAt,
        policy,
        now,
      );
      if (recipientCategory !== 'ENGAGED' || locationDeadline === undefined)
        return this.block(
          instanceId,
          normalizedRecipient,
          messageHash,
          messageType,
          'stored_location_request_engagement_unproven',
          undefined,
          recipientCategory,
        );

      // This sensitive request keeps at least the existing complete safe
      // duplicate default, even if ordinary duplicate settings are disabled.
      if (
        !Number.isSafeInteger(policy.duplicate.windowSeconds) ||
        policy.duplicate.windowSeconds < 1 ||
        policy.duplicate.windowSeconds > 86_400
      )
        return this.block(
          instanceId,
          normalizedRecipient,
          messageHash,
          messageType,
          'stored_location_request_unavailable',
        );
      const windowSeconds = Math.max(DEFAULT_AUTOMATION_SAFETY.duplicate.windowSeconds, policy.duplicate.windowSeconds);
      const duplicate = await this.repository.outboundMessageAudit.findFirst({
        where: {
          ...semanticWhere,
          status: 'SENT',
          sentAt: { gte: new Date(now.getTime() - windowSeconds * 1000) },
        },
        select: { id: true },
      });
      if (duplicate)
        return this.block(
          instanceId,
          normalizedRecipient,
          messageHash,
          messageType,
          'duplicate_message',
          windowSeconds,
          recipientCategory,
        );
    }

    const rateCounts = async (): Promise<OutboundRateCounts> => {
      const current = await this.campaignMediaRateCounts(
        instanceId,
        normalizedRecipient,
        minuteAgo,
        dayAgo,
        admittedAuditId,
      );
      if (current) return current;
      // Exact original legacy queries when the private PostgreSQL table is
      // absent (including pre-migration installations and other providers).
      const [instanceMinute, instanceDay, recipientMinute, recipientDay] = await Promise.all([
        this.repository.outboundMessageAudit.count({
          where: { instanceId, requestedAt: { gte: minuteAgo }, status: countable },
        }),
        this.repository.outboundMessageAudit.count({
          where: { instanceId, requestedAt: { gte: dayAgo }, status: countable },
        }),
        this.repository.outboundMessageAudit.count({
          where: { instanceId, recipient: normalizedRecipient, requestedAt: { gte: minuteAgo }, status: countable },
        }),
        this.repository.outboundMessageAudit.count({
          where: { instanceId, recipient: normalizedRecipient, requestedAt: { gte: dayAgo }, status: countable },
        }),
      ]);
      return { instanceMinute, instanceDay, recipientMinute, recipientDay };
    };
    const [
      { instanceMinute, instanceDay, recipientMinute, recipientDay },
      lastSent,
      duplicateCandidates,
      recentFailures,
    ] = await Promise.all([
      rateCounts(),
      this.repository.outboundMessageAudit.findFirst({
        where: { instanceId, recipient: normalizedRecipient, status: 'SENT' },
        orderBy: { sentAt: 'desc' },
      }),
      !storedLocationRequest && messageHash && policy.duplicate.enabled
        ? this.repository.outboundMessageAudit.findMany({
            where: {
              instanceId,
              recipient: normalizedRecipient,
              status: 'SENT',
              sentAt: { gte: new Date(now.getTime() - policy.duplicate.windowSeconds * 1000) },
            },
            select: { messageHash: true, messageFingerprint: true },
          })
        : Promise.resolve([]),
      policy.failurePause.enabled
        ? this.repository.outboundMessageAudit.findMany({
            where: { instanceId, status: { in: ['SENT', 'FAILED'] } },
            orderBy: { requestedAt: 'desc' },
            take: policy.failurePause.threshold,
          })
        : Promise.resolve([]),
    ]);

    if (
      recentFailures.length === policy.failurePause.threshold &&
      recentFailures.every((entry) => entry.status === 'FAILED')
    ) {
      const resumeAt = recentFailures[0].requestedAt.getTime() + policy.failurePause.pauseSeconds * 1000;
      if (resumeAt > now.getTime()) {
        return deny(
          instanceId,
          normalizedRecipient,
          messageHash,
          messageType,
          'failure_circuit_open',
          Math.ceil((resumeAt - now.getTime()) / 1000),
          recipientCategory,
        );
      }
    }
    if (instanceMinute >= policy.rateLimit.instancePerMinute) {
      const oldest = await this.repository.outboundMessageAudit.findFirst({
        where: { instanceId, requestedAt: { gte: minuteAgo }, status: countable },
        orderBy: { requestedAt: 'asc' },
        select: { requestedAt: true },
      });
      return deny(
        instanceId,
        normalizedRecipient,
        messageHash,
        messageType,
        'instance_rate_limit',
        this.retryAfterWindow(oldest?.requestedAt, 60_000, now),
        recipientCategory,
      );
    }
    if (policy.rateLimit.instancePerHour !== undefined) {
      // Pending and delivery-unknown sends might still reach the provider. Keep them
      // reserved until reconciled rather than risk exceeding the configured limit.
      const hourly = await this.repository.outboundMessageAudit.count({
        where: {
          instanceId,
          ...otherAudit,
          OR: [
            { status: 'PENDING' },
            { status: 'SENT', sentAt: { gte: hourAgo } },
            { status: 'FAILED', reason: 'delivery_unknown' },
          ],
        },
      });
      if (hourly >= policy.rateLimit.instancePerHour) {
        const oldest = await this.repository.outboundMessageAudit.findFirst({
          where: { instanceId, status: 'SENT', sentAt: { gte: hourAgo } },
          orderBy: { sentAt: 'asc' },
          select: { sentAt: true },
        });
        return deny(
          instanceId,
          normalizedRecipient,
          messageHash,
          messageType,
          'instance_hourly_limit',
          oldest?.sentAt ? this.retryAfterWindow(oldest.sentAt, 3_600_000, now) : 60,
          recipientCategory,
        );
      }
    }
    if (instanceDay >= policy.rateLimit.instancePerDay) {
      const oldest = await this.repository.outboundMessageAudit.findFirst({
        where: { instanceId, requestedAt: { gte: dayAgo }, status: countable },
        orderBy: { requestedAt: 'asc' },
        select: { requestedAt: true },
      });
      return deny(
        instanceId,
        normalizedRecipient,
        messageHash,
        messageType,
        'instance_daily_limit',
        this.retryAfterWindow(oldest?.requestedAt, 86_400_000, now),
        recipientCategory,
      );
    }
    if (recipientMinute >= policy.rateLimit.recipientPerMinute) {
      const oldest = await this.repository.outboundMessageAudit.findFirst({
        where: {
          instanceId,
          recipient: normalizedRecipient,
          requestedAt: { gte: minuteAgo },
          status: countable,
        },
        orderBy: { requestedAt: 'asc' },
        select: { requestedAt: true },
      });
      return deny(
        instanceId,
        normalizedRecipient,
        messageHash,
        messageType,
        'recipient_rate_limit',
        this.retryAfterWindow(oldest?.requestedAt, 60_000, now),
        recipientCategory,
      );
    }
    if (recipientDay >= policy.rateLimit.recipientPerDay) {
      const oldest = await this.repository.outboundMessageAudit.findFirst({
        where: {
          instanceId,
          recipient: normalizedRecipient,
          requestedAt: { gte: dayAgo },
          status: countable,
        },
        orderBy: { requestedAt: 'asc' },
        select: { requestedAt: true },
      });
      return deny(
        instanceId,
        normalizedRecipient,
        messageHash,
        messageType,
        'recipient_daily_limit',
        this.retryAfterWindow(oldest?.requestedAt, 86_400_000, now),
        recipientCategory,
      );
    }
    if (lastSent?.sentAt && policy.rateLimit.minimumIntervalMs > 0) {
      const remaining = policy.rateLimit.minimumIntervalMs - (now.getTime() - lastSent.sentAt.getTime());
      if (remaining > 0) {
        return deny(
          instanceId,
          normalizedRecipient,
          messageHash,
          messageType,
          'minimum_interval',
          Math.ceil(remaining / 1000),
          recipientCategory,
        );
      }
    }
    const duplicate = duplicateCandidates.some(
      (candidate) =>
        candidate.messageHash === messageHash ||
        (policy.duplicate.similarityThresholdPercent < 100 &&
          messageFingerprint &&
          candidate.messageFingerprint &&
          fingerprintSimilarityPercent(messageFingerprint, candidate.messageFingerprint) >=
            policy.duplicate.similarityThresholdPercent),
    );
    if (duplicate) {
      return deny(
        instanceId,
        normalizedRecipient,
        messageHash,
        messageType,
        'duplicate_message',
        policy.duplicate.windowSeconds,
        recipientCategory,
        messageFingerprint,
      );
    }

    let outreachClaim: { claimedAt: Date; previousAt: Date | null } | undefined;
    if (policy.outreach.enabled && (recipientCategory === 'NEW' || recipientCategory === 'DORMANT')) {
      const alreadyCounted = engagement?.lastOutreachAt && engagement.lastOutreachAt >= dayAgo;
      if (recheck) {
        // A new/dormant recipient needs an existing current claim. Revalidation
        // cannot add or move one after admission. The existing claim is already
        // included in this number's count, so exactly the cap remains allowed.
        const outreachCount = await this.repository.recipientEngagement.count({
          where: { instanceId, lastOutreachAt: { gte: dayAgo } },
        });
        if (!alreadyCounted || outreachCount > policy.outreach.newOrDormantRecipientsPerDay)
          return deny(instanceId, normalizedRecipient, messageHash, messageType, 'outreach_recipient_limit');
      } else if (!alreadyCounted) {
        const outreachCount = await this.repository.recipientEngagement.count({
          where: { instanceId, lastOutreachAt: { gte: dayAgo } },
        });
        if (outreachCount >= policy.outreach.newOrDormantRecipientsPerDay) {
          const oldest = await this.repository.recipientEngagement.findFirst({
            where: { instanceId, lastOutreachAt: { gte: dayAgo } },
            orderBy: { lastOutreachAt: 'asc' },
            select: { lastOutreachAt: true },
          });
          return deny(
            instanceId,
            normalizedRecipient,
            messageHash,
            messageType,
            'outreach_recipient_limit',
            this.retryAfterWindow(oldest?.lastOutreachAt, 86_400_000, now),
            recipientCategory,
          );
        }
        await this.repository.recipientEngagement.upsert({
          where: { instanceId_recipient: { instanceId, recipient: normalizedRecipient } },
          create: { instanceId, recipient: normalizedRecipient, lastOutreachAt: now },
          update: { lastOutreachAt: now },
        });
        outreachClaim = { claimedAt: now, previousAt: engagement?.lastOutreachAt ?? null };
      }
    }

    if (recheck) return { allowed: true, auditId: admittedAuditId, delayMs: 0, presence: policy.typing.presence };

    const delayMs = normalizedRecipient.includes('@broadcast')
      ? 0
      : calculateTypingDelay(Array.from(text).length, policy);
    const audit = await this.repository.outboundMessageAudit.create({
      data: {
        instanceId,
        recipient: normalizedRecipient,
        messageHash,
        messageFingerprint,
        messageType,
        status: 'PENDING',
        recipientCategory,
        delayMs,
      },
    });
    if (campaignMediaAdmission)
      await this.recordCampaignMediaProvenance(instanceId, normalizedRecipient, audit.id, campaignMediaAdmission);
    if (
      outreachClaim &&
      (process.env.DATABASE_PROVIDER ?? 'postgresql') === 'postgresql' &&
      typeof this.repository.$executeRawUnsafe === 'function'
    ) {
      await this.repository.$executeRawUnsafe(
        'INSERT INTO "OutboundOutreachClaim" ("auditId", "instanceId", "recipient", "claimedAt", "previousAt") VALUES ($1, $2, $3, $4, $5)',
        audit.id,
        instanceId,
        normalizedRecipient,
        outreachClaim.claimedAt,
        outreachClaim.previousAt,
      );
    }
    inFlightByInstance.set(instanceId, active + 1);
    return {
      allowed: true,
      auditId: audit.id,
      delayMs,
      presence: policy.typing.presence,
      ...(locationDeadline === undefined ? {} : { storedLocationEngagementDeadline: locationDeadline }),
    };
  }

  /** New location requests keep the cross-process reservation PENDING
   * until the current verified native acceptance and awaited local work
   * complete. A failed transaction leaves only unresolved evidence. */
  public async finalizeStoredLocationRequest(
    instanceId: string,
    recipient: string,
    auditId: string,
    providerMessageId: string,
    assertCurrent: () => void,
  ): Promise<void> {
    try {
      if (
        !auditId ||
        !/^[1-9][0-9]{1,14}@s\.whatsapp\.net$/.test(recipient) ||
        !isStoredLocationNativeMessageId(providerMessageId) ||
        (process.env.DATABASE_PROVIDER ?? 'postgresql') !== 'postgresql' ||
        typeof this.repository.$transaction !== 'function'
      )
        throw new Error('Stored location request finalization unavailable');
      assertCurrent();
      await this.repository.$transaction(
        async (tx) => {
          if (typeof tx.$queryRawUnsafe !== 'function')
            throw new Error('Stored location request transaction lock unavailable');
          await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 1689002))::text', instanceId);
          assertCurrent();
          const audit = await tx.outboundMessageAudit.findUnique({ where: { id: auditId } });
          assertCurrent();
          if (
            !audit ||
            audit.instanceId !== instanceId ||
            audit.recipient !== recipient ||
            audit.messageType !== STORED_LOCATION_REQUEST_TYPE ||
            audit.messageHash !== STORED_LOCATION_REQUEST_HASH ||
            audit.status !== 'PENDING'
          )
            throw new Error('Stored location request reservation unavailable');
          await tx.outboundMessageAudit.update({
            where: { id: auditId },
            data: { status: 'SENT', sentAt: new Date(), providerMessageId },
          });
          // A synchronous changed-scope failure before commit rolls back SENT
          // to the existing durable unresolved reservation.
          assertCurrent();
        },
        { timeout: 15000 },
      );
    } finally {
      if (auditId) this.release(instanceId);
    }
  }

  /** Settle only this exact mapped media audit and its existing first-outreach
   * claim. A repeated/already-counted recipient has no new claim to move. */
  private async settleCampaignMediaAudit(
    instanceId: string,
    auditId: string,
    identity: CampaignMediaAdmissionIdentity,
    outcome: 'sent' | 'unknown',
    providerMessageId?: string | null,
  ): Promise<void> {
    if (
      !validCampaignMediaAdmissionIdentity(identity) ||
      !auditId ||
      (process.env.DATABASE_PROVIDER ?? 'postgresql') !== 'postgresql' ||
      typeof this.repository.$transaction !== 'function'
    )
      throw new Error('Campaign media outcome requires reconciliation');
    const actualAt = new Date();
    const providerId =
      typeof providerMessageId === 'string' &&
      providerMessageId.trim() === providerMessageId &&
      providerMessageId.length > 0 &&
      providerMessageId.length <= 100
        ? providerMessageId
        : null;
    await this.repository.$transaction(
      async (tx) => {
        await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 1689002))::text', instanceId);
        const owner = new OutboundSafetyService(tx as unknown as PrismaRepository);
        if (
          !(await owner.campaignMediaProvenanceAvailable()) ||
          !(await owner.verifiedCampaignMediaProvenance(instanceId, auditId, identity))
        )
          throw new Error('Campaign media outcome provenance unavailable');
        const audit = await tx.outboundMessageAudit.findUnique({ where: { id: auditId } });
        if (!audit || audit.instanceId !== instanceId || audit.messageType !== 'media')
          throw new Error('Campaign media audit owner mismatch');
        if (audit.status !== 'PENDING') {
          if (
            (outcome === 'sent' && audit.status === 'SENT' && (audit.providerMessageId ?? null) === providerId) ||
            (outcome === 'unknown' && audit.status === 'FAILED' && audit.reason === 'delivery_unknown')
          )
            return;
          throw new Error('Campaign media outcome requires reconciliation');
        }
        const [claim] = await tx.$queryRawUnsafe<{ recipient: string; claimedAt: Date }[]>(
          'SELECT "recipient", "claimedAt" FROM "OutboundOutreachClaim" WHERE "auditId"=$1 AND "instanceId"=$2 FOR UPDATE',
          auditId,
          instanceId,
        );
        if (claim) {
          if (claim.recipient !== audit.recipient || !Number.isFinite(claim.claimedAt.getTime()))
            throw new Error('Campaign media outreach claim owner mismatch');
          const settledAt = new Date(Math.max(actualAt.getTime(), claim.claimedAt.getTime()));
          const moved = await tx.recipientEngagement.updateMany({
            where: { instanceId, recipient: claim.recipient, lastOutreachAt: claim.claimedAt },
            data: { lastOutreachAt: settledAt },
          });
          if (moved.count === 1) {
            const changed = await tx.$executeRawUnsafe(
              'UPDATE "OutboundOutreachClaim" SET "claimedAt"=$1 WHERE "auditId"=$2 AND "instanceId"=$3 AND "recipient"=$4 AND "claimedAt"=$5',
              settledAt,
              auditId,
              instanceId,
              claim.recipient,
              claim.claimedAt,
            );
            if (changed !== 1) throw new Error('Campaign media outreach claim update lost');
          } else {
            // A newer existing claim already covers this same recipient. Never
            // overwrite it or manufacture another distinct outreach opening.
            const current = await tx.recipientEngagement.findUnique({
              where: { instanceId_recipient: { instanceId, recipient: claim.recipient } },
              select: { lastOutreachAt: true },
            });
            if (!current?.lastOutreachAt || current.lastOutreachAt <= claim.claimedAt)
              throw new Error('Campaign media outreach claim requires reconciliation');
          }
        }
        const changed = await tx.outboundMessageAudit.updateMany({
          where: { id: auditId, instanceId, recipient: audit.recipient, status: 'PENDING', messageType: 'media' },
          data:
            outcome === 'sent'
              ? { status: 'SENT', sentAt: actualAt, ...(providerId ? { providerMessageId: providerId } : {}) }
              : { status: 'FAILED', reason: 'delivery_unknown' },
        });
        if (changed.count !== 1) throw new Error('Campaign media outcome update lost');
      },
      { timeout: 15000 },
    );
  }

  public async sent(
    instanceId: string,
    auditId: string,
    providerMessageId?: string | null,
    campaignMediaAdmission?: CampaignMediaAdmissionIdentity,
  ): Promise<void> {
    try {
      if (auditId && campaignMediaAdmission) {
        const acknowledged =
          typeof providerMessageId === 'string' &&
          providerMessageId.trim() === providerMessageId &&
          providerMessageId.length > 0 &&
          providerMessageId.length <= 100;
        await this.settleCampaignMediaAudit(
          instanceId,
          auditId,
          campaignMediaAdmission,
          acknowledged ? 'sent' : 'unknown',
          providerMessageId,
        );
      } else if (auditId) {
        await this.repository.outboundMessageAudit.update({
          where: { id: auditId },
          data: {
            status: 'SENT',
            sentAt: new Date(),
            ...(typeof providerMessageId === 'string' && providerMessageId.length > 0 && providerMessageId.length <= 100
              ? { providerMessageId }
              : {}),
          },
        });
      }
    } finally {
      if (auditId) this.release(instanceId);
    }
  }

  public async failed(instanceId: string, auditId: string, reason?: string, knownNotSent = false): Promise<void> {
    void reason;
    try {
      if (!auditId) return;
      if (!knownNotSent) {
        await this.repository.outboundMessageAudit.update({
          where: { id: auditId },
          data: { status: 'FAILED', reason: 'delivery_unknown' },
        });
        return;
      }
      if (
        (process.env.DATABASE_PROVIDER ?? 'postgresql') !== 'postgresql' ||
        typeof this.repository.$transaction !== 'function'
      ) {
        await this.repository.outboundMessageAudit.update({
          where: { id: auditId },
          data: { status: 'FAILED', reason: 'send_failed' },
        });
        return;
      }
      await this.repository.$transaction(
        async (tx) => {
          await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 1689002))::text', instanceId);
          const audit = await tx.outboundMessageAudit.findUnique({ where: { id: auditId } });
          if (!audit || audit.instanceId !== instanceId || audit.status !== 'PENDING') return;
          await tx.outboundMessageAudit.update({
            where: { id: auditId },
            data: { status: 'FAILED', reason: 'send_failed' },
          });
          const [claim] = await tx.$queryRawUnsafe<
            Array<{ recipient: string; claimedAt: Date; previousAt: Date | null }>
          >(
            'SELECT "recipient", "claimedAt", "previousAt" FROM "OutboundOutreachClaim" WHERE "auditId"=$1 AND "instanceId"=$2',
            auditId,
            instanceId,
          );
          if (!claim) return;
          const other = await tx.outboundMessageAudit.findFirst({
            where: {
              instanceId,
              recipient: claim.recipient,
              id: { not: auditId },
              OR: [
                { status: 'PENDING' },
                { status: 'SENT', requestedAt: { gte: audit.requestedAt } },
                { status: 'FAILED', reason: 'delivery_unknown', requestedAt: { gte: audit.requestedAt } },
              ],
            },
            orderBy: { requestedAt: 'asc' },
          });
          if (other?.status === 'PENDING') {
            const existing = await tx.$queryRawUnsafe<Array<{ auditId: string }>>(
              'SELECT "auditId" FROM "OutboundOutreachClaim" WHERE "auditId"=$1',
              other.id,
            );
            if (!existing.length) {
              await tx.$executeRawUnsafe(
                'UPDATE "OutboundOutreachClaim" SET "auditId"=$1 WHERE "auditId"=$2',
                other.id,
                auditId,
              );
              return;
            }
          }
          if (!other) {
            await tx.recipientEngagement.updateMany({
              where: { instanceId, recipient: claim.recipient, lastOutreachAt: claim.claimedAt },
              data: { lastOutreachAt: claim.previousAt },
            });
          }
          await tx.$executeRawUnsafe('DELETE FROM "OutboundOutreachClaim" WHERE "auditId"=$1', auditId);
        },
        { timeout: 15000 },
      );
    } finally {
      if (auditId) this.release(instanceId);
    }
  }

  public async uncertain(
    instanceId: string,
    auditId: string,
    campaignMediaAdmission?: CampaignMediaAdmissionIdentity,
  ): Promise<void> {
    try {
      if (auditId && campaignMediaAdmission)
        await this.settleCampaignMediaAudit(instanceId, auditId, campaignMediaAdmission, 'unknown');
      else if (auditId)
        await this.repository.outboundMessageAudit.update({
          where: { id: auditId },
          data: { status: 'FAILED', reason: 'delivery_unknown' },
        });
    } finally {
      if (auditId) this.release(instanceId);
    }
  }

  private release(instanceId: string) {
    const active = inFlightByInstance.get(instanceId) ?? 0;
    if (active <= 1) inFlightByInstance.delete(instanceId);
    else inFlightByInstance.set(instanceId, active - 1);
  }

  private retryAfterWindow(oldest: Date | null | undefined, windowMs: number, now: Date): number {
    if (!oldest) return Math.ceil(windowMs / 1000);
    const remaining = Math.ceil((oldest.getTime() + windowMs - now.getTime()) / 1000);
    return Math.max(1, Math.min(Math.ceil(windowMs / 1000), remaining));
  }

  private async block(
    instanceId: string,
    recipient: string,
    messageHash: string | null,
    messageType: string,
    reason: string,
    retryAfterSeconds?: number,
    recipientCategory?: string,
    messageFingerprint: string | null = null,
  ): Promise<OutboundSafetyDecision> {
    await this.repository.outboundMessageAudit.create({
      data: {
        instanceId,
        recipient,
        messageHash,
        messageFingerprint,
        messageType,
        status: 'BLOCKED',
        reason,
        recipientCategory,
      },
    });
    return { allowed: false, code: reason, retryAfterSeconds };
  }

  private async cleanup(instanceId: string, policy: NormalizedAutomationSafety): Promise<void> {
    const now = Date.now();
    if (now - (lastCleanupByInstance.get(instanceId) ?? 0) < 3_600_000) return;
    lastCleanupByInstance.set(instanceId, now);
    const cutoff = new Date(now - policy.audit.retentionDays * 86_400_000);
    // The existing settings schema permits duplicate windows up to one day.
    const locationSentCutoff = new Date(Math.min(cutoff.getTime(), now - 86_400_000));
    if (!(await this.campaignMediaProvenanceAvailable())) {
      await this.repository.outboundMessageAudit.deleteMany({
        where: {
          instanceId,
          requestedAt: { lt: cutoff },
          // Only the new semantic request retains an unresolved reservation
          // until reconciliation. Keep actual accepted sends through the same
          // retention interval from sentAt, not merely requestedAt.
          OR: [
            { messageType: { not: STORED_LOCATION_REQUEST_TYPE } },
            { messageType: STORED_LOCATION_REQUEST_TYPE, status: 'BLOCKED' },
            { messageType: STORED_LOCATION_REQUEST_TYPE, status: 'FAILED', reason: 'send_failed' },
            { messageType: STORED_LOCATION_REQUEST_TYPE, status: 'SENT', sentAt: { lt: locationSentCutoff } },
          ],
        },
      });
      return;
    }
    // Preserve exact marked uncertain/pending evidence and confirmed media
    // through its actual-time retention (at least a full hard day). Ordinary
    // rows retain the existing request-time retention with no backfill.
    const mediaCutoff = new Date(now - Math.max(86_400_000, policy.audit.retentionDays * 86_400_000));
    await this.repository.$executeRawUnsafe(
      `DELETE FROM "OutboundMessageAudit" a
       WHERE a."instanceId"=$1 AND a."requestedAt"<$2
         AND (a."messageType" IS DISTINCT FROM $4 OR a.status='BLOCKED'
           OR (a.status='FAILED' AND a.reason='send_failed')
           OR (a.status='SENT' AND a."sentAt"<$5))
         AND NOT EXISTS (
           SELECT 1 FROM campaigns.media_audit_provenance p
           WHERE p.audit_id=a.id AND p.instance_id=a."instanceId" AND a."messageType"='media'
             AND (a.status='PENDING' OR (a.status='FAILED' AND a.reason='delivery_unknown') OR
               (a.status='SENT' AND (a."sentAt" IS NULL OR a."sentAt">=$3)))
         )`,
      instanceId,
      cutoff,
      mediaCutoff,
      STORED_LOCATION_REQUEST_TYPE,
      locationSentCutoff,
    );
  }
}
