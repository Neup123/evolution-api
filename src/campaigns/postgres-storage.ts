import { parseOwnerResidence, type OwnerResidenceSetting } from './owner-residence-settings';
import { randomUUID } from 'node:crypto';

import { numberCapWithWarmup } from '../utils/outreach-warmup';
import { applyCampaignContentEdit, type CampaignContentEdit } from './content-edit';
import { campaignWindowAllowed } from './dispatch';
import type { InboundTrigger } from './inbound-trigger';
import { CampaignCommand, CampaignState, lifecycleWebhookEvents, nextCampaignState } from './lifecycle';
import {
  campaignHasMedia,
  CampaignMediaAssetUnavailableError,
  campaignMediaDispatchEnabled,
  campaignMediaReferenceForSend,
  campaignMediaReferencesReady,
  campaignMediaReferencesValid,
  campaignQueuedTextEligible,
  campaignSendRevisionKnown,
  campaignTemplateForSend,
  isValidatedCampaignMediaAsset,
  sameCampaignMediaReference,
  validCampaignMediaReference,
  verifyCampaignMediaAsset,
} from './media';
import {
  campaignMediaCapacityAllows,
  CampaignMediaCapacityError,
  type CampaignMediaStorageCapacity,
  campaignMediaStorageCapacity,
  type CampaignMediaStorageLimits,
  CampaignMediaStorageUnavailableError,
  resolveCampaignMediaStorageLimits,
  verifiedCampaignMediaStorageLimits,
} from './media-capacity';
import {
  CampaignDefinition,
  CampaignIdempotencyRecord,
  CampaignMediaAsset,
  CampaignMediaReference,
  CampaignOptOut,
  CampaignOptOutEvidence,
  CampaignOutcomeChange,
  CampaignRecipient,
  CampaignReply,
  CampaignSendRecord,
  CampaignWebhookAttempt,
  CampaignWebhookClaim,
  CampaignWebhookDeliveryResult,
  CampaignWebhookEvent,
  changedUsedOutcomeStatusIds,
  outcomeStatusConfigChanged,
  SendState,
  sendTransitions,
  sendWebhookEvents,
} from './model';
import {
  type EffectiveSenderOptOutThreshold,
  reconstructSenderOptOutRate,
  resolveSenderOptOutThreshold,
} from './opt-out-rate';
import { campaignOptOutTagSummary } from './opt-out-tag';
import { productionCampaignPolicy } from './production-dispatch';
import type { CampaignReceipt, PendingCampaignReceipt } from './receipt-correlation';
import {
  countUnattributedSuppressions,
  hasUnattributedSuppression,
  inspectUnattributedOptOutHolds,
  readCampaignNumberReady,
  readNumberOptOutThreshold,
} from './sender-protection-adapter';
import {
  CampaignOutcomeLabelClaim,
  CampaignOutcomeLabelResolution,
  CampaignStorage,
  defaultOptOutSentences,
  FollowUpResolution,
  FollowUpReview,
  mergeImportRows,
  SenderProtectionAdvisoryReason,
  SenderProtectionDetail,
  SenderProtectionResolution,
} from './storage';

/** Inject a PostgreSQL-backed Prisma client; no dependency on core models. */
export interface CampaignDatabase {
  $queryRawUnsafe<T>(sql: string, ...args: unknown[]): Promise<T>;
  $executeRawUnsafe(sql: string, ...args: unknown[]): Promise<number>;
  $transaction?<T>(
    action: (tx: CampaignDatabase) => Promise<T>,
    options?: { timeout?: number; maxWait?: number; isolationLevel?: 'ReadCommitted' },
  ): Promise<T>;
}

/** The same explicit media markers as campaignHasMedia, in a current locked JSON row.
 * Only constant SQL aliases are interpolated; every caller value remains a parameter. */
function campaignMediaPresentSql(payload: 'payload' | 'd.payload' | 'campaigns.definitions.payload') {
  const hasMedia = (templates: string) => `EXISTS (
    SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(${templates})='object'
      THEN ${templates} ELSE '{}'::jsonb END) AS media_template(language, template)
    WHERE jsonb_typeof(template)='object' AND
      (template ? 'media' OR (template ? 'type' AND template->>'type' IS DISTINCT FROM 'text'))
  )`;
  return `(${hasMedia(`${payload}->'templates'`)} OR ${hasMedia(`${payload}->'inboundTrigger'->'templates'`)})`;
}

const mediaColumns =
  'id, media_type AS type, mime_type AS "mimeType", file_name AS "fileName", size_bytes AS "sizeBytes", sha256';

async function readMediaCapacity(
  db: CampaignDatabase,
  limits: CampaignMediaStorageLimits | undefined,
): Promise<CampaignMediaStorageCapacity | undefined> {
  const [usage] = await db.$queryRawUnsafe<{ usedBytes: bigint; assetCount: bigint; valid: boolean }[]>(
    `SELECT COALESCE(SUM(octet_length(content)),0)::bigint AS "usedBytes", COUNT(*)::bigint AS "assetCount",
       COALESCE(bool_and(size_bytes=octet_length(content)),true) AS valid
       FROM campaigns.media_assets`,
  );
  if (
    !usage ||
    usage.valid !== true ||
    typeof usage.usedBytes !== 'bigint' ||
    usage.usedBytes < 0n ||
    usage.usedBytes > BigInt(Number.MAX_SAFE_INTEGER) ||
    typeof usage.assetCount !== 'bigint' ||
    usage.assetCount < 0n ||
    usage.assetCount > BigInt(Number.MAX_SAFE_INTEGER)
  )
    return undefined;
  return campaignMediaStorageCapacity(limits, Number(usage.usedBytes), Number(usage.assetCount));
}

export class PostgresCampaignStorage implements CampaignStorage {
  private readonly mediaStorageLimits: Readonly<CampaignMediaStorageLimits> | undefined;
  constructor(
    private readonly db: CampaignDatabase,
    mediaStorageLimits = resolveCampaignMediaStorageLimits(),
  ) {
    this.mediaStorageLimits = verifiedCampaignMediaStorageLimits(mediaStorageLimits);
  }

  async withOutcomeLock<T>(
    campaignId: string,
    phone: string,
    action: (storage: CampaignStorage) => Promise<T>,
  ): Promise<T> {
    if (!this.db.$transaction) throw new Error('Campaign outcome transaction unavailable');
    return this.db.$transaction(
      async (tx) => {
        await tx.$queryRawUnsafe(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 1689003))::text',
          JSON.stringify([campaignId, phone]),
        );
        // A draft status edit and an explicit mark must see one current definition.
        // Lock the same row that stores outcomes/claims before reading its mapping;
        // the existing updateDraft JSON CAS then protects the inverse ordering.
        await tx.$queryRawUnsafe('SELECT id FROM campaigns.definitions WHERE id=$1 FOR UPDATE', campaignId);
        return action(new PostgresCampaignStorage(tx));
      },
      { timeout: 30000, maxWait: 10000 },
    );
  }

  private async rows<T>(sql: string, ...args: unknown[]): Promise<T[]> {
    const rows = await this.db.$queryRawUnsafe<{ payload: T }[]>(sql, ...args);
    return rows.map((row) => row.payload);
  }

  async campaignMediaAvailable(): Promise<boolean> {
    try {
      const [row] = await this.db.$queryRawUnsafe<{ available: boolean }[]>(
        `SELECT CASE WHEN relation IS NULL THEN false ELSE has_table_privilege(relation,'SELECT') END AS available
           FROM (SELECT to_regclass('campaigns.media_assets') AS relation) media_relation`,
      );
      return row?.available === true;
    } catch {
      return false;
    }
  }

  /** Read-only migration/privilege proof; no upload budget or recipient data. */
  async campaignMediaDispatchReady(): Promise<boolean> {
    try {
      const [row] = await this.db.$queryRawUnsafe<{ available: boolean }[]>(
        `SELECT CASE WHEN asset_rel IS NULL OR provenance_rel IS NULL THEN false ELSE
             has_schema_privilege('campaigns','USAGE') AND
             has_table_privilege(asset_rel,'SELECT') AND has_any_column_privilege(asset_rel,'UPDATE') AND
             has_table_privilege(provenance_rel,'SELECT') AND has_table_privilege(provenance_rel,'INSERT') AND
             has_any_column_privilege(provenance_rel,'UPDATE')
           END AS available FROM (
             SELECT to_regclass('campaigns.media_assets') AS asset_rel,
               to_regclass('campaigns.media_audit_provenance') AS provenance_rel
           ) media_relations`,
      );
      if (row?.available !== true) return false;
      // Resolve the exact private migration columns without reading a single
      // row. Inside lifecycle/reservation transactions this also holds the
      // relation's read lock, so it cannot disappear before the write.
      await this.db.$queryRawUnsafe(
        `SELECT send_id,audit_id,instance_id,media_reference_id,media_sha256,created_at
           FROM campaigns.media_audit_provenance WHERE false`,
      );
      return true;
    } catch {
      return false;
    }
  }

  async campaignMediaCapacity(): Promise<CampaignMediaStorageCapacity | undefined> {
    if (!this.db.$transaction || !this.mediaStorageLimits) return undefined;
    try {
      // The upload transaction requires SELECT + INSERT and authority to take
      // SHARE ROW EXCLUSIVE (owner, superuser, UPDATE, DELETE or TRUNCATE).
      // Never grant privileges or mistake read-only access for upload availability.
      const [row] = await this.db.$queryRawUnsafe<{ available: boolean }[]>(
        `SELECT CASE WHEN relation IS NULL THEN false ELSE
             has_table_privilege(relation,'SELECT') AND has_table_privilege(relation,'INSERT') AND
             (has_table_privilege(relation,'UPDATE') OR has_table_privilege(relation,'DELETE') OR has_table_privilege(relation,'TRUNCATE'))
           END AS available FROM (SELECT to_regclass('campaigns.media_assets') AS relation) media_relation`,
      );
      return row?.available === true ? await readMediaCapacity(this.db, this.mediaStorageLimits) : undefined;
    } catch {
      return undefined;
    }
  }

  async saveCampaignMedia(asset: CampaignMediaAsset): Promise<CampaignMediaReference> {
    if (!isValidatedCampaignMediaAsset(asset)) throw new Error('Invalid campaign media asset');
    const limits = this.mediaStorageLimits;
    if (!this.db.$transaction || !limits) throw new CampaignMediaStorageUnavailableError();
    const reference = { ...asset.reference };
    const bytes = Buffer.from(asset.bytes);
    let result: { outcome: 'stored'; media: CampaignMediaReference } | { outcome: 'full' };
    try {
      result = await this.db.$transaction(
        async (tx) => {
          // First statement: one admission transaction at a time, conflicting
          // with ordinary table writers. Readers remain available. No provider
          // call or decoding while locked; no quota counter to drift from rows.
          await tx.$executeRawUnsafe('LOCK TABLE campaigns.media_assets IN SHARE ROW EXCLUSIVE MODE');
          const readback = new PostgresCampaignStorage(tx, limits);
          const [existing] = await tx.$queryRawUnsafe<CampaignMediaReference[]>(
            `SELECT ${mediaColumns} FROM campaigns.media_assets
           WHERE media_type=$1 AND mime_type=$2 AND file_name=$3 AND sha256=$4`,
            reference.type,
            reference.mimeType,
            reference.fileName,
            reference.sha256,
          );
          // Exact repeats are allowed at/above capacity and preserve original
          // identity, name, bytes and any historical definition/send reference.
          if (existing) {
            if (
              !validCampaignMediaReference(existing) ||
              !sameCampaignMediaReference(existing, { ...reference, id: existing.id }) ||
              !(await readback.getCampaignMedia(existing.id))?.bytes.equals(bytes)
            )
              throw new CampaignMediaStorageUnavailableError();
            return { outcome: 'stored', media: existing } as const;
          }
          const capacity = await readMediaCapacity(tx, limits);
          if (!capacity) throw new CampaignMediaStorageUnavailableError();
          if (!campaignMediaCapacityAllows(capacity, reference.sizeBytes)) return { outcome: 'full' } as const;
          const changed = await tx.$executeRawUnsafe(
            `INSERT INTO campaigns.media_assets(id,media_type,mime_type,file_name,size_bytes,sha256,content)
           VALUES ($1,$2,$3,$4,$5,$6,$7::bytea)`,
            reference.id,
            reference.type,
            reference.mimeType,
            reference.fileName,
            reference.sizeBytes,
            reference.sha256,
            bytes,
          );
          const stored = changed === 1 ? await readback.getCampaignMedia(reference.id) : undefined;
          if (!stored || !sameCampaignMediaReference(reference, stored.reference))
            throw new CampaignMediaStorageUnavailableError();
          return { outcome: 'stored', media: stored.reference } as const;
        },
        { timeout: 30000, maxWait: 10000, isolationLevel: 'ReadCommitted' },
      );
    } catch {
      // An unavailable or uncertain transaction is never permission to insert
      // outside the lock or erase existing bytes. Do not expose SQL details.
      throw new CampaignMediaStorageUnavailableError();
    }
    if (result.outcome === 'full') throw new CampaignMediaCapacityError();
    return result.media;
  }

  async getCampaignMediaReference(id: string): Promise<CampaignMediaReference | undefined> {
    return this.readCampaignMediaReference(id);
  }

  private async readCampaignMediaReference(id: string, lockRow = false): Promise<CampaignMediaReference | undefined> {
    // PostgreSQL's native SHA-256 hashes the actual BYTEA, not the declared
    // digest or just its length. Only the exact indexed asset is inspected.
    const [reference] = await this.db.$queryRawUnsafe<CampaignMediaReference[]>(
      `SELECT ${mediaColumns} FROM campaigns.media_assets WHERE id=$1 AND octet_length(content)=size_bytes
         AND encode(sha256(content),'hex')=sha256${lockRow ? ' FOR SHARE' : ''}`,
      id,
    );
    return validCampaignMediaReference(reference) && reference.id === id ? reference : undefined;
  }

  async getCampaignMedia(id: string): Promise<CampaignMediaAsset | undefined> {
    return this.readCampaignMedia(id);
  }

  private async readCampaignMedia(id: string, lockRow = false): Promise<CampaignMediaAsset | undefined> {
    const [row] = await this.db.$queryRawUnsafe<(CampaignMediaReference & { content: Uint8Array })[]>(
      `SELECT ${mediaColumns},content FROM campaigns.media_assets WHERE id=$1 AND octet_length(content)=size_bytes
         ${lockRow ? ' FOR SHARE' : ''}`,
      id,
    );
    if (!row || !(row.content instanceof Uint8Array)) return undefined;
    const { content, ...reference } = row;
    const asset = { reference, bytes: Buffer.from(content) };
    return reference.id === id && verifyCampaignMediaAsset(asset) ? asset : undefined;
  }

  async scheduleInboundTrigger(event: Omit<InboundTrigger, 'campaignId' | 'dueAt'>): Promise<void> {
    await this.db.$executeRawUnsafe(
      `INSERT INTO campaigns.inbound_triggers(campaign_id,phone,instance_id,message_id,received_at,due_at)
       SELECT id,$1,$2,$3,$4::timestamptz,$4::timestamptz +
         ((payload->'inboundTrigger'->>'delayMinutes')::integer * interval '1 minute')
       FROM campaigns.definitions WHERE payload->>'lifecycle'='running'
         AND jsonb_typeof(payload->'inboundTrigger')='object'
         AND COALESCE(payload->'inboundTrigger'->>'messageMode','same') <> 'none'
         AND ($5::boolean OR NOT ${campaignMediaPresentSql('payload')})
       ON CONFLICT(campaign_id,phone) DO NOTHING`,
      event.phone,
      event.instanceId,
      event.messageId,
      event.receivedAt,
      campaignMediaDispatchEnabled(),
    );
  }

  async pendingInboundTriggers(campaignId: string): Promise<InboundTrigger[]> {
    return this.db.$queryRawUnsafe<InboundTrigger[]>(
      `SELECT campaign_id AS "campaignId", phone, instance_id AS "instanceId", message_id AS "messageId",
       to_char(received_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "receivedAt",
       to_char(due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "dueAt"
       FROM campaigns.inbound_triggers WHERE campaign_id=$1 AND completed_at IS NULL ORDER BY due_at`,
      campaignId,
    );
  }

  async finishInboundTrigger(campaignId: string, phone: string): Promise<void> {
    const changed = await this.db.$executeRawUnsafe(
      'UPDATE campaigns.inbound_triggers SET completed_at=now() WHERE campaign_id=$1 AND phone=$2 AND completed_at IS NULL',
      campaignId,
      phone,
    );
    if (changed !== 1) throw new Error('Inbound trigger completion could not be recorded');
  }

  /** Retain only receipts that could belong to an existing or in-flight campaign send. */
  async recordCampaignReceipt(value: CampaignReceipt): Promise<void> {
    await this.db.$executeRawUnsafe(
      `INSERT INTO campaigns.receipt_inbox(instance_id,jid,message_id,kind,occurred_at)
       SELECT $1,$2,$3,$4,$5::timestamptz WHERE EXISTS (
         SELECT 1 FROM campaigns.sends s WHERE s.payload->>'instanceId'=$1
         AND (s.payload->>'messageId'=$3 OR (s.payload->>'state' IN ('dispatching','uncertain') AND s.payload->>'messageId' IS NULL))
         AND $5::timestamptz + interval '1 second' >= (s.payload->>'createdAt')::timestamptz
         AND (CASE WHEN $2 LIKE '%@s.whatsapp.net' THEN s.phone='+' || split_part($2,'@',1) ELSE true END)
       ) ON CONFLICT(instance_id,jid,message_id,kind) DO NOTHING`,
      value.instanceId,
      value.jid,
      value.messageId,
      value.kind,
      value.occurredAt,
    );
  }

  async listPendingCampaignReceipts(limit: number): Promise<PendingCampaignReceipt[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('Invalid receipt batch size');
    return this.db.$queryRawUnsafe<PendingCampaignReceipt[]>(
      `SELECT id::text AS id, instance_id AS "instanceId", jid, message_id AS "messageId", kind,
       to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "occurredAt"
       FROM campaigns.receipt_inbox WHERE processed_at IS NULL AND next_attempt_at<=now() ORDER BY id LIMIT $1`,
      limit,
    );
  }

  /** Keep early number-wide receipts until the audit has its provider message ID. */
  async recordSenderReceipt(value: CampaignReceipt): Promise<void> {
    await this.db.$executeRawUnsafe(
      `INSERT INTO campaigns.sender_receipt_inbox(instance_id,jid,message_id,kind,occurred_at)
       SELECT $1,$2,$3,$4,$5::timestamptz WHERE EXISTS (
         SELECT 1 FROM "OutboundMessageAudit" a WHERE a."instanceId"=$1
           AND (a."providerMessageId"=$3 OR (a.status='PENDING' AND a."providerMessageId" IS NULL))
           AND $5::timestamptz + interval '1 second' >= a."requestedAt"
           AND (CASE WHEN $2 LIKE '%@s.whatsapp.net' THEN a.recipient=$2 ELSE true END)
       ) ON CONFLICT(instance_id,jid,message_id,kind) DO NOTHING`,
      value.instanceId,
      value.jid,
      value.messageId,
      value.kind,
      value.occurredAt,
    );
  }

  async listPendingSenderReceipts(limit: number): Promise<PendingCampaignReceipt[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('Invalid receipt batch size');
    return this.db.$queryRawUnsafe<PendingCampaignReceipt[]>(
      `SELECT id::text AS id, instance_id AS "instanceId", jid, message_id AS "messageId", kind,
       to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "occurredAt"
       FROM campaigns.sender_receipt_inbox WHERE processed_at IS NULL AND next_attempt_at<=now() ORDER BY id LIMIT $1`,
      limit,
    );
  }

  /** A receipt is applied only to one exact sender, provider ID and resolved direct recipient. */
  async applySenderReceipt(id: string, phone?: string): Promise<boolean> {
    const rows = await this.db.$queryRawUnsafe<{ applied: boolean }[]>(
      `WITH evidence AS MATERIALIZED (
         SELECT * FROM campaigns.sender_receipt_inbox WHERE id=$1::bigint AND processed_at IS NULL FOR UPDATE SKIP LOCKED
       ), candidates AS MATERIALIZED (
         SELECT a.id, a.recipient, e.kind, e.occurred_at FROM "OutboundMessageAudit" a CROSS JOIN evidence e
         WHERE a."instanceId"=e.instance_id AND a."providerMessageId"=e.message_id AND a.status='SENT'
           AND e.occurred_at + interval '1 second' >= a."requestedAt"
       ), matched AS MATERIALIZED (
         SELECT * FROM candidates WHERE (SELECT count(*) FROM candidates)=1
           AND recipient=substring($2 from 2) || '@s.whatsapp.net'
       ), saved AS (
         INSERT INTO campaigns.sender_receipts(audit_id,kind,occurred_at)
         SELECT id,kind,occurred_at FROM matched ON CONFLICT(audit_id,kind)
         DO UPDATE SET occurred_at=LEAST(campaigns.sender_receipts.occurred_at,EXCLUDED.occurred_at)
         RETURNING audit_id
       ), done AS (
         UPDATE campaigns.sender_receipt_inbox i SET processed_at=CASE WHEN EXISTS(SELECT 1 FROM saved) THEN now() ELSE NULL END,
           next_attempt_at=now()+interval '60 seconds' FROM evidence e WHERE i.id=e.id
         RETURNING i.processed_at IS NOT NULL AS applied
       ) SELECT applied FROM done`,
      id,
      phone ?? null,
    );
    return rows[0]?.applied ?? false;
  }

  /** Read the direct-message audit and receipt snapshot for the existing rate calculator. */
  async listSenderAuditReceipts(instanceId: string): Promise<import('./opt-out-rate').SenderAuditReceipt[]> {
    const rows = await this.db.$queryRawUnsafe<
      Array<{
        instanceId: string;
        recipient: string;
        providerMessageId: string | null;
        status: string;
        sentAt: Date | null;
        deliveredAt: Date | null;
        readAt: Date | null;
      }>
    >(
      `SELECT a."instanceId",a.recipient,a."providerMessageId",a.status,a."sentAt",
         delivered.occurred_at AS "deliveredAt",seen.occurred_at AS "readAt"
       FROM "OutboundMessageAudit" a
       LEFT JOIN campaigns.sender_receipts delivered ON delivered.audit_id=a.id AND delivered.kind='delivered'
       LEFT JOIN campaigns.sender_receipts seen ON seen.audit_id=a.id AND seen.kind='read'
       WHERE a."instanceId"=$1 AND a.status='SENT'
         AND (a.recipient LIKE '%@s.whatsapp.net' OR a.recipient LIKE '%@lid')`,
      instanceId,
    );
    return rows.map((row) => ({
      ...row,
      sentAt: row.sentAt?.toISOString() ?? null,
      deliveredAt: row.deliveredAt?.toISOString() ?? null,
      readAt: row.readAt?.toISOString() ?? null,
    }));
  }

  /** Calculate only; persistence of a pause and admission enforcement are separate work. */
  async evaluateSenderOptOutRate(instanceId: string, thresholdPercent: number) {
    const [audits, optOuts] = await Promise.all([
      this.listSenderAuditReceipts(instanceId),
      this.listOptOutEvidence(instanceId),
    ]);
    return reconstructSenderOptOutRate(instanceId, audits, optOuts, thresholdPercent);
  }

  /** The same read-only measurement is used by admission, inspection and audited recovery. */
  private async senderProtectionDecision(
    instanceId: string,
    campaignId?: string,
    ignorePause = false,
    inspection?: {
      optOuts: readonly CampaignOptOutEvidence[];
      unattributed: Awaited<ReturnType<typeof inspectUnattributedOptOutHolds>>;
    },
  ): Promise<
    EffectiveSenderOptOutThreshold & {
      decision: 'allowed' | 'hold' | 'paused';
      reason: string;
      numerator?: number;
      denominator?: number;
      unmatchedSuppressions?: number;
      advisoryReasons?: SenderProtectionAdvisoryReason[];
    }
  > {
    // Invalid configuration and missing campaign context remain independent hard safeguards.
    const setting = await readNumberOptOutThreshold(this.db, instanceId);
    const campaign = campaignId ? await this.getCampaign(campaignId) : undefined;
    const limits = resolveSenderOptOutThreshold(setting, campaign?.optOutPausePercent);
    if (limits.threshold === null) return { ...limits, decision: 'hold', reason: 'invalid_threshold' };
    const effective = campaignId && !campaign ? { ...limits, threshold: null, thresholdSource: null } : limits;
    if (
      !ignorePause &&
      (
        await this.db.$queryRawUnsafe<{ instance_id: string }[]>(
          'SELECT instance_id FROM campaigns.sender_pauses WHERE instance_id=$1',
          instanceId,
        )
      ).length
    )
      return { ...effective, decision: 'paused', reason: 'threshold_crossed' };
    if (campaignId && !campaign) return { ...effective, decision: 'hold', reason: 'campaign_unavailable' };

    const unattributed = inspection?.unattributed ?? (await inspectUnattributedOptOutHolds(this.db, instanceId));
    const advisoryReasons: SenderProtectionAdvisoryReason[] = [];
    // Missing attribution is advisory only when the exact captured recipient is already
    // suppressed. An unresolved/conflicting identity or untracked hold still cannot prove
    // that the recipient is protected and remains an independent fail-closed condition.
    if (unattributed.present && !unattributed.blocked) advisoryReasons.push('unattributed_opt_out');
    const unmatchedSuppressions = inspection ? await countUnattributedSuppressions(this.db, instanceId) : undefined;
    if (
      unmatchedSuppressions === undefined
        ? await hasUnattributedSuppression(this.db, instanceId)
        : unmatchedSuppressions > 0
    )
      advisoryReasons.push('unmatched_suppression');

    const optOuts = inspection?.optOuts ?? (await this.listOptOutEvidence(instanceId));
    const assessment = () => ({
      ...limits,
      ...(advisoryReasons.length ? { advisoryReasons: [...advisoryReasons] } : {}),
      ...(unmatchedSuppressions === undefined || unmatchedSuppressions === 0 ? {} : { unmatchedSuppressions }),
    });
    const unavailableMeasurement = (reason: SenderProtectionAdvisoryReason) => {
      advisoryReasons.push(reason);
      if (unattributed.blocked)
        return { ...assessment(), decision: 'hold' as const, reason: 'unattributed_identity_unresolved' };
      // An advisory allows ordinary sender admission but is never sufficient evidence to
      // remove an already verified durable pause through the existing recovery endpoint.
      if (ignorePause) return { ...assessment(), decision: 'hold' as const, reason: advisoryReasons[0] };
      return { ...assessment(), decision: 'allowed' as const, reason };
    };
    if (!optOuts.length) {
      if (unattributed.blocked)
        return { ...assessment(), decision: 'hold', reason: 'unattributed_identity_unresolved' };
      if (ignorePause)
        return { ...assessment(), decision: 'hold', reason: advisoryReasons[0] ?? 'missing_opt_out_history' };
      return { ...assessment(), decision: 'allowed', reason: advisoryReasons[0] ?? 'no_opt_outs' };
    }
    const uncertain = await this.db.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM "OutboundMessageAudit" WHERE "instanceId"=$1
       AND (recipient LIKE '%@s.whatsapp.net' OR recipient LIKE '%@lid') AND "requestedAt" <= $2::timestamptz
       AND (status='PENDING' OR (status='FAILED' AND reason='delivery_unknown')) LIMIT 1`,
      instanceId,
      optOuts[0].optedOutAt,
    );
    // This query is solely a completeness check on the rate's historical denominator.
    // The core outbound service still reserves pending/unknown audit claims in its hard
    // hourly/outreach limits; campaign uncertain sends still cannot be redispatched.
    if (uncertain.length) return unavailableMeasurement('uncertain_delivery');
    const result = reconstructSenderOptOutRate(
      instanceId,
      await this.listSenderAuditReceipts(instanceId),
      optOuts,
      limits.threshold,
    );
    if (result.kind === 'insufficient_evidence') return unavailableMeasurement('insufficient_evidence');

    const measured = { ...assessment(), numerator: result.numerator, denominator: result.denominator };
    // Never short-circuit a separately sufficient measured threshold crossing merely
    // because some unrelated suppression or captured attribution also needs review.
    if (result.pause) return { ...measured, decision: 'paused', reason: 'threshold_crossed' };
    if (unattributed.blocked) return { ...measured, decision: 'hold', reason: 'unattributed_identity_unresolved' };
    if (ignorePause && advisoryReasons.length) return { ...measured, decision: 'hold', reason: advisoryReasons[0] };
    return { ...measured, decision: 'allowed', reason: 'below_threshold' };
  }

  /** Only a sufficient measured threshold crossing creates a durable sender pause. */
  async senderProtection(instanceId: string, campaignId?: string): Promise<'allowed' | 'hold' | 'paused'> {
    const result = await this.senderProtectionDecision(instanceId, campaignId);
    // A durable pause readback has current policy metadata but is not a new measurement.
    // Persist only a freshly evaluated crossing; never overwrite the existing pause snapshot.
    if (
      result.decision === 'paused' &&
      result.threshold !== null &&
      result.numerator !== undefined &&
      result.denominator !== undefined
    )
      await this.db.$executeRawUnsafe(
        `INSERT INTO campaigns.sender_pauses(instance_id,threshold_percent,numerator,denominator) VALUES ($1,$2,$3,$4) ON CONFLICT(instance_id) DO NOTHING`,
        instanceId,
        result.threshold,
        result.numerator,
        result.denominator,
      );
    return result.decision;
  }

  async listSenderProtection(campaignId?: string): Promise<{
    campaignId?: string;
    globalHold?: { generation: string; observedAt: string; legacyUntracked?: boolean; active?: boolean };
    numbers: SenderProtectionDetail[];
  }> {
    const holds = await this.db.$queryRawUnsafe<
      Array<{ instanceId: string; generation: string; observedAt: Date; legacyUntracked: boolean }>
    >(
      'SELECT instance_id AS "instanceId",generation,observed_at AS "observedAt",legacy_untracked AS "legacyUntracked" FROM campaigns.unattributed_optout_holds',
    );
    const pauses = await this.db.$queryRawUnsafe<
      Array<{
        instanceId: string;
        generation: string;
        pausedAt: Date;
        threshold: number;
        numerator: number;
        denominator: number;
      }>
    >(
      'SELECT instance_id AS "instanceId",generation,paused_at AS "pausedAt",threshold_percent::float8 AS threshold,numerator,denominator FROM campaigns.sender_pauses',
    );
    const instances = await this.db.$queryRawUnsafe<Array<{ id: string; name: string }>>(
      'SELECT id,name FROM "Instance" ORDER BY name,id',
    );
    const global = holds.find((row) => row.instanceId === '');
    const globalHold = global
      ? {
          generation: global.generation,
          observedAt: global.observedAt.toISOString(),
          legacyUntracked: global.legacyUntracked,
          active: (await inspectUnattributedOptOutHolds(this.db, '')).globalHoldActive,
        }
      : undefined;
    const numbers = await Promise.all(
      instances.map(async (instance) => {
        const p = pauses.find((row) => row.instanceId === instance.id),
          h = holds.find((row) => row.instanceId === instance.id);
        const [optOuts, unattributed] = await Promise.all([
          this.listOptOutEvidence(instance.id),
          inspectUnattributedOptOutHolds(this.db, instance.id),
        ]);
        const result = await this.senderProtectionDecision(instance.id, campaignId, false, { optOuts, unattributed });
        return {
          instanceId: instance.id,
          name: instance.name,
          ...result,
          optOutEvidenceCount: optOuts.length,
          optOutTag: campaignOptOutTagSummary(instance.id, optOuts),
          ...(unattributed.present
            ? {
                unattributedObservations: unattributed.observations,
                unresolvedIdentityObservations: unattributed.unresolvedIdentityObservations,
              }
            : {}),
          ...(p
            ? {
                pause: {
                  generation: p.generation,
                  pausedAt: p.pausedAt.toISOString(),
                  threshold: p.threshold,
                  numerator: p.numerator,
                  denominator: p.denominator,
                },
              }
            : {}),
          ...(h
            ? {
                hold: {
                  generation: h.generation,
                  observedAt: h.observedAt.toISOString(),
                  legacyUntracked: h.legacyUntracked,
                  active: unattributed.holdActive,
                },
              }
            : {}),
          ...(globalHold ? { globalHold } : {}),
        };
      }),
    );
    return { ...(campaignId ? { campaignId } : {}), ...(globalHold ? { globalHold } : {}), numbers };
  }

  async listSenderProtectionActions(instanceId: string) {
    const rows = await this.db.$queryRawUnsafe<
      Array<{ target: string; action: string; outcome: string; operator: string; evidence: string; recordedAt: Date }>
    >(
      'SELECT target,action,outcome,operator,evidence,recorded_at AS "recordedAt" FROM campaigns.sender_operator_actions WHERE instance_id=$1 ORDER BY recorded_at DESC,id DESC LIMIT 50',
      instanceId,
    );
    return rows.map((row) => ({ ...row, recordedAt: row.recordedAt.toISOString() }));
  }

  async listFollowUpActions(campaignId: string, phone: string) {
    const rows = await this.db.$queryRawUnsafe<
      Array<{ action: string; operator: string; evidence: string; recordedAt: Date }>
    >(
      'SELECT action,operator,evidence,recorded_at AS "recordedAt" FROM campaigns.follow_up_operator_actions WHERE campaign_id=$1 AND phone=$2 ORDER BY recorded_at DESC,id DESC LIMIT 50',
      campaignId,
      phone,
    );
    return rows.map((row) => ({ ...row, recordedAt: row.recordedAt.toISOString() }));
  }

  /** Versioned, audited resolution never overrides a current threshold or unresolved evidence. */
  async resolveSenderProtection(
    value: SenderProtectionResolution,
  ): Promise<{ outcome: 'kept' | 'released' | 'blocked' | 'stale'; reason?: string }> {
    if (!this.db.$transaction) throw new Error('Sender protection transaction unavailable');
    return this.db.$transaction(
      async (tx) => {
        await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 1689002))::text', value.instanceId);
        if (value.target === 'assessment') {
          const detail = await new PostgresCampaignStorage(tx).senderProtectionDecision(value.instanceId);
          const hasAssessment = detail.decision !== 'allowed' || Boolean(detail.advisoryReasons?.length);
          const outcome = value.action === 'keep' && hasAssessment ? 'kept' : 'blocked';
          await tx.$executeRawUnsafe(
            'INSERT INTO campaigns.sender_operator_actions(id,instance_id,target,generation,action,outcome,operator,evidence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
            randomUUID(),
            value.instanceId,
            value.target,
            value.generation,
            value.action,
            outcome,
            value.operator,
            value.evidence,
          );
          return { outcome, ...(outcome === 'blocked' ? { reason: 'evidence_must_be_resolved' } : {}) };
        }
        const table = value.target === 'pause' ? 'campaigns.sender_pauses' : 'campaigns.unattributed_optout_holds';
        const rows = await tx.$queryRawUnsafe<Array<{ generation: string }>>(
          `SELECT generation FROM ${table} WHERE instance_id=$1 FOR UPDATE`,
          value.instanceId,
        );
        if (!rows.length || rows[0].generation !== value.generation) {
          await tx.$executeRawUnsafe(
            'INSERT INTO campaigns.sender_operator_actions(id,instance_id,target,generation,action,outcome,operator,evidence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
            randomUUID(),
            value.instanceId,
            value.target,
            value.generation,
            value.action,
            'stale',
            value.operator,
            value.evidence,
          );
          return { outcome: 'stale' as const };
        }
        let outcome: 'kept' | 'released' | 'blocked' = 'kept';
        let reason: string | undefined;
        if (value.action === 'release') {
          if (value.target === 'unattributed') {
            const pending = await tx.$queryRawUnsafe<Array<{ count: bigint }>>(
              'SELECT count(*) AS count FROM campaigns.unattributed_optout_observations WHERE hold_instance_id=$1 AND resolved_at IS NULL',
              value.instanceId,
            );
            const support = await tx.$queryRawUnsafe<Array<{ legacy: boolean; attached: boolean }>>(
              `SELECT h.legacy_untracked AS legacy, EXISTS(SELECT 1 FROM campaigns.sender_operator_actions a
                WHERE a.instance_id=h.instance_id AND a.generation=h.generation AND a.action='attach_evidence:legacy' AND a.outcome='attached') AS attached
               FROM campaigns.unattributed_optout_holds h WHERE h.instance_id=$1`,
              value.instanceId,
            );
            const legacyConflict = support[0]?.legacy
              ? await tx.$queryRawUnsafe<Array<{ conflict: boolean }>>(
                  `SELECT EXISTS(SELECT 1 FROM campaigns.opt_out_evidence WHERE ($1='' OR instance_id=$1)) OR
                EXISTS(SELECT 1 FROM campaigns.suppressions s WHERE NOT EXISTS
                  (SELECT 1 FROM campaigns.opt_out_evidence e WHERE e.phone=s.phone)) AS conflict`,
                  value.instanceId,
                )
              : [];
            if (Number(pending[0].count) > 0) {
              outcome = 'blocked';
              reason = 'observations_unresolved';
            } else if (support[0]?.legacy && !support[0].attached) {
              outcome = 'blocked';
              reason = 'legacy_evidence_required';
            } else if (legacyConflict[0]?.conflict) {
              outcome = 'blocked';
              reason = 'legacy_conflicting_opt_out_evidence';
            } else if (value.verifiedFalsePositive !== true) {
              outcome = 'blocked';
              reason = 'verification_required';
            } else outcome = 'released';
          } else {
            const storage = new PostgresCampaignStorage(tx);
            const campaigns = (await storage.listCampaigns()).filter(
              (c) =>
                c.optOutPausePercent !== undefined &&
                (c.participatingInstances === 'all' || c.participatingInstances.includes(value.instanceId)),
            );
            const checks = [await storage.senderProtectionDecision(value.instanceId, undefined, true)];
            for (const campaign of campaigns)
              checks.push(await storage.senderProtectionDecision(value.instanceId, campaign.id, true));
            // An advisory-only allowed admission is not proof of a recovered measured pause.
            // Every applicable policy must have an independently evaluated below-threshold rate.
            const blocker = checks.find(
              (result) =>
                result.decision !== 'allowed' ||
                result.reason !== 'below_threshold' ||
                result.threshold === null ||
                result.numerator === undefined ||
                result.denominator === undefined ||
                !Number.isSafeInteger(result.numerator) ||
                !Number.isSafeInteger(result.denominator) ||
                result.numerator < 0 ||
                result.denominator <= 0 ||
                result.numerator > result.denominator,
            );
            if (blocker) {
              outcome = 'blocked';
              reason = blocker.reason === 'below_threshold' ? 'insufficient_evidence' : blocker.reason;
            } else outcome = 'released';
          }
          if (outcome === 'released')
            await tx.$executeRawUnsafe(
              `DELETE FROM ${table} WHERE instance_id=$1 AND generation=$2`,
              value.instanceId,
              value.generation,
            );
        }
        await tx.$executeRawUnsafe(
          'INSERT INTO campaigns.sender_operator_actions(id,instance_id,target,generation,action,outcome,operator,evidence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
          randomUUID(),
          value.instanceId,
          value.target,
          value.generation,
          value.action,
          outcome,
          value.operator,
          value.evidence,
        );
        return { outcome, ...(reason ? { reason } : {}) };
      },
      { timeout: 30000, maxWait: 10000 },
    );
  }

  /** Match all exact campaign references and atomically update state, outbox, and inbox. */
  async applyCampaignReceipt(id: string, phone?: string): Promise<boolean> {
    const rows = await this.db.$queryRawUnsafe<{ applied: boolean }[]>(
      `WITH evidence AS MATERIALIZED (
         SELECT * FROM campaigns.receipt_inbox WHERE id=$1::bigint AND processed_at IS NULL FOR UPDATE SKIP LOCKED
       ), matched AS MATERIALIZED (
         SELECT s.id,s.campaign_id,s.payload AS old,e.kind,e.occurred_at
         FROM campaigns.sends s CROSS JOIN evidence e
         WHERE s.phone=$2 AND s.payload->>'instanceId'=e.instance_id AND s.payload->>'messageId'=e.message_id
           AND s.payload->>'state' IN ('sent','delivered','read','replied')
           AND e.occurred_at + interval '1 second' >= (s.payload->>'createdAt')::timestamptz FOR UPDATE OF s
       ), changed AS (
         UPDATE campaigns.sends s SET payload=s.payload || jsonb_build_object(
           'state', CASE WHEN s.payload->>'state'='replied' THEN 'replied'
             WHEN m.kind='read' THEN 'read'
             WHEN s.payload->>'state'='sent' THEN 'delivered' ELSE s.payload->>'state' END,
           'updatedAt', to_char(GREATEST((s.payload->>'updatedAt')::timestamptz,m.occurred_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ||
           CASE WHEN m.kind='read' AND s.payload->>'readAt' IS NULL THEN jsonb_build_object('readAt',to_char(m.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                WHEN m.kind='delivered' AND s.payload->>'deliveredAt' IS NULL THEN jsonb_build_object('deliveredAt',to_char(m.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                ELSE '{}'::jsonb END
         FROM matched m WHERE s.id=m.id RETURNING s.id,s.campaign_id,s.payload,m.old,m.kind,m.occurred_at
       ), queued AS (
         INSERT INTO campaigns.webhook_events(campaign_id,id,payload)
         SELECT c.campaign_id, 'send:'||c.id||':'||c.kind, jsonb_build_object(
           'id','send:'||c.id||':'||c.kind,'campaignId',c.campaign_id,'event','recipient.'||c.kind,
           'occurredAt',to_char(c.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'data',c.payload)
         FROM changed c JOIN campaigns.definitions d ON d.id=c.campaign_id
         WHERE jsonb_typeof(d.payload->'webhook')='object'
           AND CASE WHEN c.kind='read' THEN c.old->>'readAt' IS NULL ELSE c.old->>'deliveredAt' IS NULL END
         ON CONFLICT DO NOTHING
       ), done AS (
         UPDATE campaigns.receipt_inbox i SET processed_at=CASE WHEN EXISTS(SELECT 1 FROM matched) THEN now() ELSE NULL END,
           next_attempt_at=now()+interval '60 seconds' FROM evidence e WHERE i.id=e.id RETURNING i.processed_at IS NOT NULL AS applied
       ) SELECT applied FROM done`,
      id,
      phone ?? null,
    );
    return rows[0]?.applied ?? false;
  }

  /** Database-clock leases fence concurrent workers; expired claims are recoverable. */
  async claimWebhook(leaseMs: number): Promise<CampaignWebhookClaim | undefined> {
    if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0) throw new Error('Invalid webhook lease');
    // If a worker recorded a successful HTTP response but died before finishing its lease,
    // settle the expired claim instead of replaying the delivery or leaving it pending forever.
    await this.db.$executeRawUnsafe(
      `UPDATE campaigns.webhook_events e SET delivery_result='delivered',claim_token=NULL,lease_until=NULL
       WHERE e.delivery_result IS NULL AND (e.lease_until IS NULL OR e.lease_until<=now())
         AND EXISTS (SELECT 1 FROM campaigns.webhook_attempts a WHERE a.campaign_id=e.campaign_id
           AND a.event_id=e.id AND (a.payload->>'statusCode')::integer BETWEEN 200 AND 299
           AND a.payload->>'error' IS NULL)`,
    );
    const token = randomUUID();
    const rows = await this.db.$queryRawUnsafe<{ event: CampaignWebhookEvent; token: string }[]>(
      `WITH candidate AS (
         SELECT e.campaign_id,e.id FROM campaigns.webhook_events e
         JOIN campaigns.definitions d ON d.id=e.campaign_id
         WHERE e.delivery_result IS NULL AND e.next_attempt_at<=now() AND (e.lease_until IS NULL OR e.lease_until<=now())
           AND jsonb_typeof(d.payload->'webhook')='object'
           AND NOT EXISTS (
             SELECT 1 FROM campaigns.webhook_attempts a
             WHERE a.campaign_id=e.campaign_id AND a.event_id=e.id
               AND (a.payload->>'statusCode')::integer BETWEEN 200 AND 299
               AND a.payload->>'error' IS NULL
           )
         ORDER BY e.payload->>'occurredAt',e.campaign_id,e.id
         LIMIT 1 FOR UPDATE OF e SKIP LOCKED
       )
       UPDATE campaigns.webhook_events e
       SET claim_token=$1,lease_until=now()+($2::bigint * interval '1 millisecond')
       FROM candidate c WHERE e.campaign_id=c.campaign_id AND e.id=c.id
       RETURNING e.payload AS event,e.claim_token AS token`,
      token,
      leaseMs,
    );
    return rows[0];
  }

  async renewWebhook(claim: CampaignWebhookClaim, leaseMs: number): Promise<boolean> {
    if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0) throw new Error('Invalid webhook lease');
    const changed = await this.db.$executeRawUnsafe(
      `UPDATE campaigns.webhook_events SET lease_until=now()+($4::bigint * interval '1 millisecond')
       WHERE campaign_id=$1 AND id=$2 AND claim_token=$3 AND delivery_result IS NULL AND lease_until>now()`,
      claim.event.campaignId,
      claim.event.id,
      claim.token,
      leaseMs,
    );
    return changed === 1;
  }

  async finishWebhook(claim: CampaignWebhookClaim, result: CampaignWebhookDeliveryResult): Promise<boolean> {
    const changed = await this.db.$executeRawUnsafe(
      `UPDATE campaigns.webhook_events SET
         delivery_failures=delivery_failures + CASE WHEN $4='failed' THEN 1 ELSE 0 END,
         delivery_result=CASE WHEN $4='failed' AND delivery_failures + 1 < 5 THEN NULL ELSE $4 END,
         next_attempt_at=CASE WHEN $4='failed' AND delivery_failures + 1 < 5
           THEN now() + (LEAST(3600,30 * power(2,LEAST(delivery_failures,7))) * interval '1 second')
           ELSE next_attempt_at END,
         claim_token=NULL,lease_until=NULL
       WHERE campaign_id=$1 AND id=$2 AND claim_token=$3 AND delivery_result IS NULL AND lease_until>now()`,
      claim.event.campaignId,
      claim.event.id,
      claim.token,
      result,
    );
    return changed === 1;
  }

  async recordWebhookAttempt(attempt: CampaignWebhookAttempt): Promise<boolean> {
    return (
      (await this.db.$executeRawUnsafe(
        `INSERT INTO campaigns.webhook_attempts(campaign_id,event_id,id,payload)
         SELECT campaign_id,id,$3,$4::jsonb FROM campaigns.webhook_events
         WHERE campaign_id=$1 AND id=$2 ON CONFLICT DO NOTHING`,
        attempt.campaignId,
        attempt.eventId,
        attempt.id,
        JSON.stringify(attempt),
      )) === 1
    );
  }

  async listWebhookAttempts(campaignId: string) {
    return this.rows<CampaignWebhookAttempt>(
      "SELECT payload FROM campaigns.webhook_attempts WHERE campaign_id=$1 ORDER BY payload->>'attemptedAt',id",
      campaignId,
    );
  }

  async enqueueWebhook(event: CampaignWebhookEvent): Promise<boolean> {
    return (
      (await this.db.$executeRawUnsafe(
        'INSERT INTO campaigns.webhook_events(campaign_id,id,payload) VALUES ($1,$2,$3::jsonb) ON CONFLICT DO NOTHING',
        event.campaignId,
        event.id,
        JSON.stringify(event),
      )) === 1
    );
  }

  async listWebhookEvents(campaignId: string) {
    return this.rows<CampaignWebhookEvent>(
      'SELECT payload FROM campaigns.webhook_events WHERE campaign_id=$1 ORDER BY id',
      campaignId,
    );
  }

  async getOutcomeLabelClaim(campaignId: string, phone: string) {
    const rows = await this.db.$queryRawUnsafe<{ claim: CampaignOutcomeLabelClaim | null }[]>(
      "SELECT payload->'outcomeLabelClaims'->$2::text AS claim FROM campaigns.definitions WHERE id=$1",
      campaignId,
      phone,
    );
    return rows[0]?.claim ?? undefined;
  }

  async claimOutcomeLabel(claim: CampaignOutcomeLabelClaim) {
    return (
      (await this.db.$executeRawUnsafe(
        `UPDATE campaigns.definitions SET payload=jsonb_set(payload, '{outcomeLabelClaims}',
       COALESCE(payload->'outcomeLabelClaims','{}'::jsonb) || jsonb_build_object($2::text,$3::jsonb))
       WHERE id=$1 AND NOT (COALESCE(payload->'outcomeLabelClaims','{}'::jsonb) ? $2)`,
        claim.change.campaignId,
        claim.change.phone,
        JSON.stringify(claim),
      )) === 1
    );
  }

  async releaseOutcomeLabel(campaignId: string, phone: string, outcomeId: string, claimId: string) {
    return (
      (await this.db.$executeRawUnsafe(
        `UPDATE campaigns.definitions SET payload=jsonb_set(payload, '{outcomeLabelClaims}', (payload->'outcomeLabelClaims') - $2::text)
       WHERE id=$1 AND payload->'outcomeLabelClaims'->$2::text->'change'->>'id'=$3
         AND COALESCE(payload->'outcomeLabelClaims'->$2::text->>'claimId', 'legacy:' || $3::text)=$4`,
        campaignId,
        phone,
        outcomeId,
        claimId,
      )) === 1
    );
  }

  async recordOutcomeLabelResolution(campaignId: string, resolution: CampaignOutcomeLabelResolution) {
    const count = await this.db.$executeRawUnsafe(
      `UPDATE campaigns.definitions SET payload=jsonb_set(payload, '{outcomeLabelResolutions}',
       COALESCE(payload->'outcomeLabelResolutions','[]'::jsonb) || jsonb_build_array($2::jsonb)) WHERE id=$1`,
      campaignId,
      JSON.stringify(resolution),
    );
    if (count !== 1) throw new Error('Campaign not found');
  }

  async appendOutcome(value: Omit<CampaignOutcomeChange, 'previousStatusId'>): Promise<CampaignOutcomeChange> {
    const rows = await this.db.$queryRawUnsafe<{ change: CampaignOutcomeChange }[]>(
      `WITH changed AS (UPDATE campaigns.definitions
       SET payload = jsonb_set(payload, '{outcomeHistory}',
         COALESCE(payload->'outcomeHistory', '[]'::jsonb) || jsonb_build_array(
           $2::jsonb || jsonb_build_object('previousStatusId', (
             SELECT entry->>'statusId' FROM jsonb_array_elements(COALESCE(payload->'outcomeHistory', '[]'::jsonb))
               WITH ORDINALITY AS h(entry, position)
             WHERE entry->>'phone'=$3 ORDER BY position DESC LIMIT 1
           ))))
       WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(payload->'outcomeHistory', '[]'::jsonb)) AS entry WHERE entry->>'id'=$4)
       RETURNING id, payload->'outcomeHistory'->-1 AS change, payload->'webhook' AS webhook
       ), queued AS (
         INSERT INTO campaigns.webhook_events(campaign_id,id,payload)
         SELECT id, 'outcome:' || (change->>'id'), jsonb_build_object(
           'id', 'outcome:' || (change->>'id'),
           'campaignId', id,
           'event', 'recipient.outcome_changed',
           'occurredAt', change->>'markedAt',
           'data', change)
         FROM changed WHERE jsonb_typeof(webhook)='object'
         ON CONFLICT DO NOTHING
       )
       SELECT change FROM changed`,
      value.campaignId,
      JSON.stringify(value),
      value.phone,
      value.id,
    );
    if (rows.length) return rows[0].change;
    const existing = (await this.listOutcomes(value.campaignId, value.phone)).find((item) => item.id === value.id);
    if (!existing) throw new Error('Campaign not found');
    return existing;
  }

  async listOutcomes(campaignId: string, phone: string) {
    return this.rows<CampaignOutcomeChange>(
      `SELECT entry AS payload FROM campaigns.definitions,
       jsonb_array_elements(COALESCE(payload->'outcomeHistory', '[]'::jsonb)) WITH ORDINALITY AS h(entry, position)
       WHERE id=$1 AND entry->>'phone'=$2 ORDER BY position`,
      campaignId,
      phone,
    );
  }

  async listUsedOutcomeStatusIds(campaignId: string): Promise<string[]> {
    const rows = await this.db.$queryRawUnsafe<{ status_id: string }[]>(
      `SELECT DISTINCT status_id FROM (
         SELECT h.entry->>'statusId' AS status_id FROM campaigns.definitions d
         CROSS JOIN LATERAL jsonb_array_elements(COALESCE(d.payload->'outcomeHistory','[]'::jsonb)) AS h(entry)
         WHERE d.id=$1
         UNION ALL
         SELECT c.claim->'change'->>'statusId' AS status_id FROM campaigns.definitions d
         CROSS JOIN LATERAL jsonb_each(COALESCE(d.payload->'outcomeLabelClaims','{}'::jsonb)) AS c(phone, claim)
         WHERE d.id=$1
       ) used WHERE status_id IS NOT NULL ORDER BY status_id`,
      campaignId,
    );
    return rows.map((row) => row.status_id);
  }

  async saveCampaign(value: CampaignDefinition) {
    if (!(await campaignMediaReferencesValid(value, (id) => this.getCampaignMediaReference(id))))
      throw new Error('Invalid campaign media reference');
    const changed = await this.db.$executeRawUnsafe(
      `INSERT INTO campaigns.definitions(id,payload)
       SELECT $1,$2::jsonb WHERE NOT $3::boolean OR COALESCE($2::jsonb->>'lifecycle','draft')='draft'
       ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload || jsonb_build_object('lifecycle', COALESCE(campaigns.definitions.payload->>'lifecycle', 'draft'), 'startKey', campaigns.definitions.payload->>'startKey', 'startOrder', campaigns.definitions.payload->'startOrder', 'enrolledInstanceIds', campaigns.definitions.payload->'enrolledInstanceIds', 'outcomeHistory', COALESCE(campaigns.definitions.payload->'outcomeHistory', '[]'::jsonb), 'outcomeLabelClaims', COALESCE(campaigns.definitions.payload->'outcomeLabelClaims', '{}'::jsonb), 'outcomeLabelResolutions', COALESCE(campaigns.definitions.payload->'outcomeLabelResolutions', '[]'::jsonb))
       WHERE COALESCE(campaigns.definitions.payload->>'lifecycle','draft')='draft' OR
       (NOT ${campaignMediaPresentSql('campaigns.definitions.payload')} AND NOT $3::boolean)`,
      value.id,
      JSON.stringify(value),
      campaignHasMedia(value),
    );
    if (changed !== 1) throw new Error('Campaign media definition is sealed');
  }

  async listCampaigns() {
    return this.rows<CampaignDefinition>(
      "SELECT payload FROM campaigns.definitions WHERE COALESCE(payload->>'lifecycle','draft') <> 'deleted' ORDER BY (payload->>'startOrder')::bigint NULLS LAST, id",
    );
  }

  async getCampaign(id: string) {
    return (
      await this.rows<CampaignDefinition>(
        "SELECT payload FROM campaigns.definitions WHERE id=$1 AND COALESCE(payload->>'lifecycle','draft') <> 'deleted'",
        id,
      )
    )[0];
  }

  async updateDraft(value: CampaignDefinition, expected: CampaignDefinition): Promise<boolean> {
    if (!(await campaignMediaReferencesValid(value, (id) => this.getCampaignMediaReference(id)))) return false;
    if (
      outcomeStatusConfigChanged(expected, value) &&
      changedUsedOutcomeStatusIds(expected, value, await this.listUsedOutcomeStatusIds(value.id)).length
    )
      return false;
    const changed = await this.db.$executeRawUnsafe(
      `UPDATE campaigns.definitions SET payload=$2::jsonb || jsonb_build_object('lifecycle','draft',
       'outcomeHistory',COALESCE(payload->'outcomeHistory','[]'::jsonb), 'outcomeLabelClaims',COALESCE(payload->'outcomeLabelClaims','{}'::jsonb), 'outcomeLabelResolutions',COALESCE(payload->'outcomeLabelResolutions','[]'::jsonb))
       WHERE id=$1 AND COALESCE(payload->>'lifecycle','draft')='draft' AND payload=$3::jsonb
         AND NOT EXISTS (SELECT 1 FROM campaigns.sends s WHERE s.campaign_id=$1)`,
      value.id,
      JSON.stringify(value),
      JSON.stringify(expected),
    );
    return changed === 1;
  }

  /** Serialize active content edits with new reservations. Merge under the locked
   * definition row so concurrent outcomes, enrollment and audit fields survive. */
  async updateContent(id: string, edit: CampaignContentEdit): Promise<CampaignDefinition | undefined> {
    if (!this.db.$transaction) throw new Error('Campaign content transaction unavailable');
    return this.db.$transaction(
      async (tx) => {
        const [row] = await tx.$queryRawUnsafe<{ payload: CampaignDefinition }[]>(
          "SELECT payload FROM campaigns.definitions WHERE id=$1 AND payload->>'lifecycle' IN ('running','paused') FOR UPDATE",
          id,
        );
        if (!row) return undefined;
        const updated = applyCampaignContentEdit(row.payload, edit, randomUUID(), new Date().toISOString());
        if (!updated) return undefined;
        if (updated === row.payload) return row.payload;
        const changed = await tx.$executeRawUnsafe(
          "UPDATE campaigns.definitions SET payload=$2::jsonb WHERE id=$1 AND payload=$3::jsonb AND payload->>'lifecycle' IN ('running','paused')",
          id,
          JSON.stringify(updated),
          JSON.stringify(row.payload),
        );
        return changed === 1 ? updated : undefined;
      },
      { timeout: 15000 },
    );
  }

  /** A tombstone retains related records and global suppression; start/update cannot revive it. */
  async deleteDraft(id: string): Promise<boolean> {
    const changed = await this.db.$executeRawUnsafe(
      `UPDATE campaigns.definitions SET payload=jsonb_set(payload,'{lifecycle}','"deleted"'::jsonb)
       WHERE id=$1 AND COALESCE(payload->>'lifecycle','draft')='draft'
         AND NOT EXISTS (SELECT 1 FROM campaigns.sends s WHERE s.campaign_id=$1)`,
      id,
    );
    return changed === 1;
  }

  /** Existing definitions without a lifecycle field are drafts. No schema change is required. */
  async getLifecycle(id: string): Promise<CampaignState | undefined> {
    const rows = await this.db.$queryRawUnsafe<{ state: CampaignState }[]>(
      "SELECT COALESCE(payload->>'lifecycle', 'draft') AS state FROM campaigns.definitions WHERE id=$1 AND COALESCE(payload->>'lifecycle','draft') <> 'deleted'",
      id,
    );
    return rows[0]?.state;
  }

  /**
   * Only a media lifecycle fallback enters this boundary. Lock the actual
   * current definition, verify all distinct immutable asset rows and keep
   * their row-share locks until the exact existing lifecycle write/receipt.
   */
  private async withLockedMediaLifecycle<T>(
    id: string,
    missing: T,
    ineligible: T,
    eligible: (state: CampaignState, startKey: string | null) => boolean,
    mutate: (storage: PostgresCampaignStorage, allowVerifiedMedia: boolean) => Promise<T>,
  ): Promise<T> {
    if (!campaignMediaDispatchEnabled()) return ineligible;
    if (!this.db.$transaction) throw new CampaignMediaStorageUnavailableError();
    let result: { outcome: 'result'; value: T } | { outcome: 'invalid' } | { outcome: 'unavailable' };
    try {
      result = await this.db.$transaction(
        async (tx) => {
          const [row] = await tx.$queryRawUnsafe<
            {
              payload: CampaignDefinition;
              state: CampaignState;
              startKey: string | null;
              hasMedia: boolean;
            }[]
          >(
            `SELECT payload,COALESCE(payload->>'lifecycle','draft') AS state,
               payload->>'startKey' AS "startKey",${campaignMediaPresentSql('payload')} AS "hasMedia"
               FROM campaigns.definitions WHERE id=$1 AND COALESCE(payload->>'lifecycle','draft')<>'deleted' FOR UPDATE`,
            id,
          );
          if (!row) return { outcome: 'result', value: missing } as const;
          if (!eligible(row.state, row.startKey)) return { outcome: 'result', value: ineligible } as const;
          const storage = new PostgresCampaignStorage(tx, this.mediaStorageLimits);
          const hasMedia = campaignHasMedia(row.payload);
          if (hasMedia !== row.hasMedia || row.payload.id !== id) return { outcome: 'invalid' } as const;
          if (hasMedia) {
            if (!campaignMediaDispatchEnabled()) return { outcome: 'result', value: ineligible } as const;
            if (!(await storage.campaignMediaDispatchReady())) return { outcome: 'unavailable' } as const;
            if (
              !(await campaignMediaReferencesReady(row.payload, (mediaId) => storage.readCampaignMedia(mediaId, true)))
            )
              return { outcome: 'invalid' } as const;
          }
          return { outcome: 'result', value: await mutate(storage, hasMedia) } as const;
        },
        { timeout: 30000, maxWait: 10000, isolationLevel: 'ReadCommitted' },
      );
    } catch {
      // Unavailable storage/locking is not permission or a fabricated missing
      // asset. Do not retry the lifecycle write outside this transaction.
      throw new CampaignMediaStorageUnavailableError();
    }
    if (result.outcome === 'invalid') throw new CampaignMediaAssetUnavailableError();
    if (result.outcome === 'unavailable') throw new CampaignMediaStorageUnavailableError();
    return result.value;
  }

  /** Compare-and-set: concurrent commands cannot both advance the same state. */
  async transitionLifecycle(
    id: string,
    expected: CampaignState,
    command: CampaignCommand,
    enrolled: readonly string[] = [],
  ): Promise<boolean> {
    if (!nextCampaignState(expected, command)) return false;
    // Keep the original one-statement text path. It can never admit media.
    if (await this.transitionLifecycleMutation(id, expected, command, enrolled, false)) return true;
    if ((command !== 'start' && command !== 'resume') || !campaignMediaDispatchEnabled()) return false;
    const current = await this.getCampaign(id);
    if (!current || !campaignHasMedia(current)) return false;
    return this.withLockedMediaLifecycle<boolean>(
      id,
      false,
      false,
      (state) => state === expected,
      (storage, allowVerifiedMedia) =>
        storage.transitionLifecycleMutation(id, expected, command, enrolled, allowVerifiedMedia),
    );
  }

  private async transitionLifecycleMutation(
    id: string,
    expected: CampaignState,
    command: CampaignCommand,
    enrolled: readonly string[],
    allowVerifiedMedia: boolean,
  ): Promise<boolean> {
    const next = nextCampaignState(expected, command);
    if (!next) return false;
    return (
      (
        await this.db.$queryRawUnsafe<{ id: string }[]>(
          `WITH changed AS (
           UPDATE campaigns.definitions
           SET payload = jsonb_set(payload, '{lifecycle}', to_jsonb($3::text)) ||
             CASE WHEN $7::text = 'start' THEN jsonb_build_object('startOrder', nextval('campaigns.start_order')::text, 'enrolledInstanceIds', $8::jsonb)
               ELSE '{}'::jsonb END
           WHERE id=$1 AND COALESCE(payload->>'lifecycle', 'draft')=$2
             AND ($7::text NOT IN ('start','resume') OR $9::boolean OR NOT ${campaignMediaPresentSql('payload')})
           RETURNING id, payload->'webhook' AS webhook
         ), queued AS (
           INSERT INTO campaigns.webhook_events(campaign_id,id,payload)
           SELECT id, $4, jsonb_build_object(
             'id', $4::text, 'campaignId', id, 'event', $5::text, 'occurredAt', $6::text,
             'data', jsonb_build_object('previousState', $2::text, 'state', $3::text))
           FROM changed WHERE $5::text IS NOT NULL AND jsonb_typeof(webhook)='object'
         )
         SELECT id FROM changed`,
          id,
          expected,
          next,
          randomUUID(),
          lifecycleWebhookEvents[command] ?? null,
          new Date().toISOString(),
          command,
          JSON.stringify(enrolled),
          allowVerifiedMedia,
        )
      ).length === 1
    );
  }

  /** Atomically persist the start receipt alongside the state in the same locked row. */
  async startIdempotent(
    id: string,
    key: string,
    enrolled: readonly string[] = [],
  ): Promise<'started' | 'missing' | 'conflict'> {
    // Includes text idempotent replay. Neither the UPDATE nor receipt query
    // can report a media campaign ready before its locked full-byte check.
    const ordinary = await this.startIdempotentMutation(id, key, enrolled, false);
    if (ordinary !== 'conflict' || !campaignMediaDispatchEnabled()) return ordinary;
    const current = await this.getCampaign(id);
    if (!current || !campaignHasMedia(current)) return ordinary;
    return this.withLockedMediaLifecycle<'started' | 'missing' | 'conflict'>(
      id,
      'missing',
      'conflict',
      (state, startKey) => state === 'draft' || startKey === key,
      (storage, allowVerifiedMedia) => storage.startIdempotentMutation(id, key, enrolled, allowVerifiedMedia),
    );
  }

  private async startIdempotentMutation(
    id: string,
    key: string,
    enrolled: readonly string[],
    allowVerifiedMedia: boolean,
  ): Promise<'started' | 'missing' | 'conflict'> {
    const changed = await this.db.$queryRawUnsafe<{ id: string }[]>(
      `WITH changed AS (
         UPDATE campaigns.definitions
         SET payload = payload || jsonb_build_object('lifecycle', 'running', 'startKey', $2::text,
           'startOrder', nextval('campaigns.start_order')::text, 'enrolledInstanceIds', $6::jsonb)
         WHERE id=$1 AND COALESCE(payload->>'lifecycle', 'draft')='draft'
           AND ($7::boolean OR NOT ${campaignMediaPresentSql('payload')})
         RETURNING id, payload->'webhook' AS webhook
       ), queued AS (
         INSERT INTO campaigns.webhook_events(campaign_id,id,payload)
         SELECT id, $3, jsonb_build_object(
           'id', $3::text, 'campaignId', id, 'event', $4::text, 'occurredAt', $5::text,
           'data', jsonb_build_object('previousState', 'draft', 'state', 'running'))
         FROM changed WHERE jsonb_typeof(webhook)='object'
       )
       SELECT id FROM changed`,
      id,
      key,
      randomUUID(),
      lifecycleWebhookEvents.start,
      new Date().toISOString(),
      JSON.stringify(enrolled),
      allowVerifiedMedia,
    );
    if (changed.length === 1) return 'started';
    const rows = await this.db.$queryRawUnsafe<{ matches: boolean }[]>(
      `SELECT (COALESCE(payload->>'startKey'=$2, false) AND
       ($3::boolean OR NOT ${campaignMediaPresentSql('payload')})) AS matches
       FROM campaigns.definitions WHERE id=$1 AND COALESCE(payload->>'lifecycle','draft') <> 'deleted'`,
      id,
      key,
      allowVerifiedMedia,
    );
    if (!rows.length) return 'missing';
    return rows[0].matches ? 'started' : 'conflict';
  }

  async enrollSender(id: string, instanceId: string): Promise<boolean> {
    const changed = await this.db.$queryRawUnsafe<{ id: string }[]>(
      `UPDATE campaigns.definitions SET payload=jsonb_set(payload,'{enrolledInstanceIds}',
       CASE WHEN jsonb_typeof(payload->'enrolledInstanceIds')='array' AND payload->'enrolledInstanceIds' ? $2 THEN payload->'enrolledInstanceIds'
         ELSE (CASE WHEN jsonb_typeof(payload->'enrolledInstanceIds')='array' THEN payload->'enrolledInstanceIds' ELSE '[]'::jsonb END) || to_jsonb($2::text) END)
       WHERE id=$1 AND payload->>'lifecycle' IN ('running','paused')
       AND (payload->>'participatingInstances'='all' OR payload->'participatingInstances' ? $2) RETURNING id`,
      id,
      instanceId,
    );
    return changed.length === 1;
  }

  async importRecipients(
    request: CampaignIdempotencyRecord,
    rows: CampaignRecipient[],
  ): Promise<'imported' | 'conflict'> {
    // The receipt and all recipient writes share a single atomic PostgreSQL statement.
    await this.db.$executeRawUnsafe(
      `WITH claimed AS (
         INSERT INTO campaigns.requests(campaign_id,operation,key,payload)
         VALUES ($1,'import',$2,$3::jsonb) ON CONFLICT DO NOTHING RETURNING campaign_id
       )
       INSERT INTO campaigns.recipients AS r(campaign_id,phone,payload)
       SELECT claimed.campaign_id, row->>'phone', row
       FROM claimed CROSS JOIN jsonb_array_elements($4::jsonb) AS items(row)
       ON CONFLICT(campaign_id,phone) DO UPDATE SET payload =
         r.payload || ((CASE WHEN EXCLUDED.payload->'location' = 'null'::jsonb THEN EXCLUDED.payload - 'location' ELSE EXCLUDED.payload END) -
           (CASE WHEN r.payload->>'timezoneSource' = 'provided' AND EXCLUDED.payload->>'timezoneSource' IN ('phone-prefix', 'unknown')
             THEN ARRAY['timezone', 'timezoneSource'] ELSE ARRAY[]::text[] END)) || jsonb_build_object(
           'sources', (SELECT jsonb_agg(DISTINCT s) FROM jsonb_array_elements(
             (r.payload->'sources') || (EXCLUDED.payload->'sources')) AS t(s)),
           'variables', (r.payload->'variables') || (EXCLUDED.payload->'variables'),
           'variableOrigins', COALESCE(r.payload->'variableOrigins','{}'::jsonb) || COALESCE(EXCLUDED.payload->'variableOrigins','{}'::jsonb))`,
      request.campaignId,
      request.key,
      JSON.stringify(request),
      JSON.stringify(mergeImportRows(rows)),
    );
    // A separate statement sees the committed winner even after a concurrent insert conflict.
    const [existing] = await this.rows<CampaignIdempotencyRecord>(
      "SELECT payload FROM campaigns.requests WHERE campaign_id=$1 AND operation='import' AND key=$2",
      request.campaignId,
      request.key,
    );
    return existing?.requestFingerprint === request.requestFingerprint ? 'imported' : 'conflict';
  }

  async resolveRecipientDefaults(value: CampaignRecipient): Promise<CampaignRecipient> {
    const [resolved] = await this.rows<CampaignRecipient>(
      `INSERT INTO campaigns.recipients AS r(campaign_id,phone,payload) VALUES ($1,$2,$3::jsonb)
       ON CONFLICT(campaign_id,phone) DO UPDATE SET payload =
         EXCLUDED.payload || r.payload || jsonb_build_object(
           'sources', (SELECT jsonb_agg(DISTINCT s) FROM jsonb_array_elements(
             (r.payload->'sources') || (EXCLUDED.payload->'sources')) AS t(s)),
           'variables', (EXCLUDED.payload->'variables') || COALESCE((
             SELECT jsonb_object_agg(k,v) FROM jsonb_each_text(r.payload->'variables') AS entries(k,v)
             WHERE v ~ '[^[:space:]]'), '{}'::jsonb),
           'variableOrigins', COALESCE(EXCLUDED.payload->'variableOrigins','{}'::jsonb) || COALESCE((
             SELECT jsonb_object_agg(k, COALESCE(r.payload->'variableOrigins'->k, '"unknownStored"'::jsonb))
             FROM jsonb_each_text(r.payload->'variables') AS entries(k,v) WHERE v ~ '[^[:space:]]'), '{}'::jsonb))
       RETURNING payload`,
      value.campaignId,
      value.phone,
      JSON.stringify(value),
    );
    return resolved;
  }

  async upsertRecipient(value: CampaignRecipient) {
    await this.db.$executeRawUnsafe(
      `INSERT INTO campaigns.recipients AS r(campaign_id,phone,payload) VALUES ($1,$2,$3::jsonb)
       ON CONFLICT(campaign_id,phone) DO UPDATE SET payload =
       r.payload || ((CASE WHEN EXCLUDED.payload->'location' = 'null'::jsonb THEN EXCLUDED.payload - 'location' ELSE EXCLUDED.payload END) -
           (CASE WHEN r.payload->>'timezoneSource' = 'provided' AND EXCLUDED.payload->>'timezoneSource' IN ('phone-prefix', 'unknown')
             THEN ARRAY['timezone', 'timezoneSource'] ELSE ARRAY[]::text[] END)) || jsonb_build_object(
         'sources', (SELECT jsonb_agg(DISTINCT s) FROM jsonb_array_elements(
           (r.payload->'sources') || (EXCLUDED.payload->'sources')) AS t(s)),
         'variables', (r.payload->'variables') || (EXCLUDED.payload->'variables'),
           'variableOrigins', COALESCE(r.payload->'variableOrigins','{}'::jsonb) || COALESCE(EXCLUDED.payload->'variableOrigins','{}'::jsonb))`,
      value.campaignId,
      value.phone,
      JSON.stringify(value),
    );
  }

  async listRecipients(campaignId: string) {
    return this.rows<CampaignRecipient>('SELECT payload FROM campaigns.recipients WHERE campaign_id=$1', campaignId);
  }

  async recordRetroMatch(value: CampaignSendRecord) {
    if (
      value.state !== 'sent' ||
      value.source !== 'retro-matched' ||
      !value.messageId ||
      value.mediaReferenceId !== undefined ||
      value.mediaSha256 !== undefined
    )
      return false;
    return (
      (await this.db.$executeRawUnsafe(
        `WITH allowed_campaign AS (
           SELECT id FROM campaigns.definitions WHERE id=$2 AND NOT ${campaignMediaPresentSql('payload')} FOR SHARE
         ), recipient AS (
           INSERT INTO campaigns.recipients(campaign_id,phone,payload)
           SELECT id,$3,jsonb_build_object('campaignId',$2::text,'phone',$3::text,'sources',jsonb_build_array('imported'),'variables','{}'::jsonb)
           FROM allowed_campaign ON CONFLICT DO NOTHING
         )
         INSERT INTO campaigns.sends(id,campaign_id,phone,payload)
         SELECT $1,id,$3,$4::jsonb FROM allowed_campaign ON CONFLICT DO NOTHING`,
        value.id,
        value.campaignId,
        value.phone,
        JSON.stringify(value),
      )) === 1
    );
  }

  async reserve(value: CampaignSendRecord, expectedContentRevision?: string | null) {
    if (value.state !== 'reserved') return false;
    const mediaEnabled = campaignMediaDispatchEnabled();
    const mediaSnapshot = value.mediaReferenceId !== undefined || value.mediaSha256 !== undefined;
    if (!mediaEnabled && mediaSnapshot) return false;
    if (!this.db.$transaction) throw new Error('Campaign reservation transaction unavailable');
    return this.db.$transaction(
      async (tx) => {
        await tx.$queryRawUnsafe(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 1689004))::text',
          JSON.stringify([value.campaignId, value.phone]),
        );
        // A definition edit and a new durable reservation must observe a single
        // order. If a stale tick prepared old body text, reject before insertion.
        // The media admission gate applies even to the legacy lower-level caller.
        // Lock the definition before checking both template groups and revision.
        const [current] = await tx.$queryRawUnsafe<
          {
            payload: CampaignDefinition;
            revision: string | null;
            lifecycle: string | null;
            hasMedia: boolean;
          }[]
        >(
          `SELECT payload,payload->>'contentRevision' AS revision,payload->>'lifecycle' AS lifecycle,
           ${campaignMediaPresentSql('payload')} AS "hasMedia"
           FROM campaigns.definitions WHERE id=$1 FOR SHARE`,
          value.campaignId,
        );
        if (!mediaEnabled && current?.hasMedia) return false;
        if (
          expectedContentRevision !== undefined &&
          (!current ||
            current.lifecycle !== 'running' ||
            current.revision !== expectedContentRevision ||
            (value.contentRevision ?? null) !== expectedContentRevision)
        )
          return false;
        if (mediaSnapshot || current?.hasMedia) {
          if (
            !current ||
            expectedContentRevision === undefined ||
            current.lifecycle !== 'running' ||
            !campaignSendRevisionKnown(current.payload, value)
          )
            return false;
          const template = campaignTemplateForSend(current.payload, value);
          if (!template) return false;
          const expected = template.media;
          if (mediaSnapshot || expected) {
            if (!expected || expected.id !== value.mediaReferenceId || expected.sha256 !== value.mediaSha256)
              return false;
            const mediaStorage = new PostgresCampaignStorage(tx);
            if (
              !(await mediaStorage.campaignMediaDispatchReady()) ||
              !sameCampaignMediaReference(expected, await mediaStorage.readCampaignMediaReference(expected.id, true))
            )
              return false;
          }
        }
        return (
          (await tx.$executeRawUnsafe(
            `INSERT INTO campaigns.sends(id,campaign_id,phone,payload)
         SELECT $1,$2,$3,$4::jsonb WHERE NOT EXISTS (SELECT 1 FROM campaigns.suppressions WHERE phone=$3)
         AND NOT EXISTS (SELECT 1 FROM campaigns.follow_up_dispositions WHERE campaign_id=$2 AND phone=$3)
         ON CONFLICT DO NOTHING`,
            value.id,
            value.campaignId,
            value.phone,
            JSON.stringify(value),
          )) === 1
        );
      },
      { timeout: 15000 },
    );
  }

  async transition(id: string, expected: SendState, next: SendState, at: string, messageId?: string) {
    if (!(sendTransitions[expected] as readonly SendState[]).includes(next)) return false;
    const changed = await this.db.$queryRawUnsafe<{ id: string }[]>(
      `WITH changed AS (
         UPDATE campaigns.sends SET payload=payload || $3::jsonb
         WHERE id=$1 AND payload->>'state'=$2
         AND ($4::text IS NULL OR payload->>'messageId' IS NULL OR payload->>'messageId'=$4)
         RETURNING id, campaign_id, payload
       ), queued AS (
         INSERT INTO campaigns.webhook_events(campaign_id,id,payload)
         SELECT c.campaign_id, $5, jsonb_build_object(
           'id', $5::text, 'campaignId', c.campaign_id, 'event', $6::text,
           'occurredAt', c.payload->>'updatedAt', 'data', c.payload)
         FROM changed c JOIN campaigns.definitions d ON d.id=c.campaign_id
         WHERE $6::text IS NOT NULL AND jsonb_typeof(d.payload->'webhook')='object'
         ON CONFLICT DO NOTHING
       )
       SELECT id FROM changed`,
      id,
      expected,
      JSON.stringify({
        state: next,
        updatedAt: at,
        messageId,
        ...(next === 'sent' ? { sentAt: at } : {}),
        ...(next === 'delivered' ? { deliveredAt: at } : {}),
        ...(next === 'read' ? { readAt: at } : {}),
      }),
      messageId ?? null,
      'send:' + id + ':' + next,
      sendWebhookEvents[next] ?? null,
    );
    return changed.length === 1;
  }

  async reconcileQueueFailure(id: string, queueId: string, at: string): Promise<boolean> {
    const rows = await this.db.$queryRawUnsafe<{ id: string }[]>(
      `WITH changed AS (
         UPDATE campaigns.sends SET payload=payload || $3::jsonb
         WHERE id=$1 AND payload->>'queueId'=$2 AND payload->>'state'='uncertain'
         RETURNING id,campaign_id,payload
       ), queued AS (
         INSERT INTO campaigns.webhook_events(campaign_id,id,payload)
         SELECT c.campaign_id,$4,jsonb_build_object(
           'id',$4::text,'campaignId',c.campaign_id,'event',$5::text,
           'occurredAt',c.payload->>'updatedAt','data',c.payload)
         FROM changed c JOIN campaigns.definitions d ON d.id=c.campaign_id
         WHERE jsonb_typeof(d.payload->'webhook')='object' ON CONFLICT DO NOTHING
       ) SELECT id FROM changed`,
      id,
      queueId,
      JSON.stringify({ state: 'failed', updatedAt: at }),
      'send:' + id + ':failed',
      sendWebhookEvents.failed,
    );
    return rows.length === 1;
  }

  async findQueuedSend(instanceId: string, queueId: string) {
    const rows = await this.rows<CampaignSendRecord>(
      "SELECT payload FROM campaigns.sends WHERE payload->>'instanceId'=$1 AND payload->>'queueId'=$2 LIMIT 1",
      instanceId,
      queueId,
    );
    return rows[0];
  }

  async directSendProtection(
    instanceId: string,
    sendId: string,
    admittedCap?: number,
    admittedHourlyCap?: number,
  ): Promise<'allowed' | 'hold' | 'paused'> {
    const [send] = await this.rows<CampaignSendRecord>(
      "SELECT payload FROM campaigns.sends WHERE id=$1 AND payload->>'instanceId'=$2",
      sendId,
      instanceId,
    );
    if (!send || send.state !== 'dispatching' || (await this.getLifecycle(send.campaignId)) !== 'running')
      return 'hold';
    if (!(await this.senderReady(instanceId))) return 'hold';
    if (await this.getOptOut(send.phone)) return 'hold';
    const campaign = await this.getCampaign(send.campaignId);
    if (!campaign) return 'hold';
    const mediaSnapshot = send.mediaReferenceId !== undefined || send.mediaSha256 !== undefined;
    if (!campaignMediaDispatchEnabled() && (mediaSnapshot || campaignHasMedia(campaign))) return 'hold';
    if (mediaSnapshot || campaignHasMedia(campaign)) {
      if (!campaignSendRevisionKnown(campaign, send)) return 'hold';
      const template = campaignTemplateForSend(campaign, send);
      if (!template) return 'hold';
      const expected = template.media;
      if (mediaSnapshot || expected) {
        if (!expected || expected.id !== send.mediaReferenceId || expected.sha256 !== send.mediaSha256) return 'hold';
      }
    }
    try {
      const cap = numberCapWithWarmup(campaign.defaultDailyCap, campaign.warmup, new Date());
      if (admittedCap !== undefined && (cap === undefined || cap < admittedCap)) return 'hold';
      if (
        campaign.hourlyCap !== undefined &&
        (admittedHourlyCap === undefined || campaign.hourlyCap < admittedHourlyCap)
      )
        return 'hold';
    } catch {
      return 'hold';
    }
    if (!campaign.enrolledInstanceIds?.includes(instanceId)) return 'hold';
    if (
      campaign.followUpOfCampaignId &&
      (await this.followUpDecision(campaign.followUpOfCampaignId, send.phone)) !== 'eligible'
    )
      return 'hold';
    return this.senderProtection(instanceId, send.campaignId);
  }

  /** Additional direct media proof; caller must also recheck directSendProtection
   * with the same admitted cap, and retain the actual worker/native connection fence. */
  async directCampaignMediaProtection(
    instanceId: string,
    sendId: string,
    phone: string,
    reference: CampaignMediaReference,
  ): Promise<'allowed' | 'hold'> {
    if (
      !campaignMediaDispatchEnabled() ||
      process.env.CAMPAIGN_DISPATCH_ENABLED !== 'true' ||
      !/^\+[1-9][0-9]{1,14}$/.test(phone) ||
      !validCampaignMediaReference(reference)
    )
      return 'hold';
    const [send] = await this.rows<CampaignSendRecord>(
      "SELECT payload FROM campaigns.sends WHERE id=$1 AND phone=$2 AND payload->>'instanceId'=$3",
      sendId,
      phone,
      instanceId,
    );
    if (
      !send ||
      send.phone !== phone ||
      send.instanceId !== instanceId ||
      send.state !== 'dispatching' ||
      send.mediaReferenceId !== reference.id ||
      send.mediaSha256 !== reference.sha256
    )
      return 'hold';
    const campaign = await this.getCampaign(send.campaignId);
    if (
      !campaign ||
      (await this.getLifecycle(send.campaignId)) !== 'running' ||
      !campaign.enrolledInstanceIds?.includes(instanceId) ||
      !campaignSendRevisionKnown(campaign, send) ||
      !sameCampaignMediaReference(reference, campaignMediaReferenceForSend(campaign, send)) ||
      !sameCampaignMediaReference(reference, await this.getCampaignMediaReference(reference.id))
    )
      return 'hold';
    const [recipient] = await this.rows<CampaignRecipient>(
      'SELECT payload FROM campaigns.recipients WHERE campaign_id=$1 AND phone=$2',
      send.campaignId,
      phone,
    );
    if (!recipient || recipient.phone !== phone || recipient.campaignId !== send.campaignId) return 'hold';
    if (await this.getOptOut(phone)) return 'hold';
    if (!campaignWindowAllowed(campaign, recipient, new Date(), productionCampaignPolicy())) return 'hold';
    return campaignMediaDispatchEnabled() && process.env.CAMPAIGN_DISPATCH_ENABLED === 'true' ? 'allowed' : 'hold';
  }

  async senderReady(instanceId: string): Promise<boolean> {
    return readCampaignNumberReady(this.db, instanceId);
  }

  async recordQueueAdmission(id: string, queueId: string, at: string): Promise<boolean> {
    if (!queueId) return false;
    if (campaignMediaDispatchEnabled()) {
      // Text locales of a mixed campaign may use the existing text queue.
      // Compare the exact verified definition and send in the mutation itself,
      // locking the definition for the same statement/outer queue transaction.
      const [row] = await this.db.$queryRawUnsafe<{ send: CampaignSendRecord; campaign: CampaignDefinition }[]>(
        `SELECT s.payload AS send,d.payload AS campaign FROM campaigns.sends s
           JOIN campaigns.definitions d ON d.id=s.campaign_id WHERE s.id=$1`,
        id,
      );
      if (!row) return false;
      if (campaignHasMedia(row.campaign)) {
        if (row.send.state !== 'dispatching' || !campaignQueuedTextEligible(row.campaign, row.send)) return false;
        const changed = await this.db.$executeRawUnsafe(
          `WITH locked_definition AS MATERIALIZED (
             SELECT id FROM campaigns.definitions WHERE id=$3 AND payload=$4::jsonb FOR SHARE
           )
           UPDATE campaigns.sends AS s SET payload=s.payload || $2::jsonb
           FROM locked_definition d WHERE s.id=$1 AND s.campaign_id=d.id AND s.payload=$5::jsonb
             AND s.payload->>'state'='dispatching'
             AND NOT (s.payload ? 'mediaReferenceId' OR s.payload ? 'mediaSha256')`,
          id,
          JSON.stringify({ state: 'uncertain', queueId, updatedAt: at }),
          row.send.campaignId,
          JSON.stringify(row.campaign),
          JSON.stringify(row.send),
        );
        return changed === 1;
      }
    }
    const changed = await this.db.$executeRawUnsafe(
      `UPDATE campaigns.sends AS s SET payload=s.payload || $2::jsonb
       WHERE s.id=$1 AND s.payload->>'state'='dispatching'
       AND NOT (s.payload ? 'mediaReferenceId' OR s.payload ? 'mediaSha256')
       AND NOT EXISTS (SELECT 1 FROM campaigns.definitions d WHERE d.id=s.campaign_id
         AND ${campaignMediaPresentSql('d.payload')})`,
      id,
      JSON.stringify({ state: 'uncertain', queueId, updatedAt: at }),
    );
    return changed === 1;
  }

  async listSends(campaignId: string) {
    return this.rows<CampaignSendRecord>('SELECT payload FROM campaigns.sends WHERE campaign_id=$1', campaignId);
  }

  /** A follow-up requires a confirmed parent send and reply evidence from the parent campaign numbers. */
  async followUpDecision(parentCampaignId: string, phone: string): Promise<'eligible' | 'replied' | 'unavailable'> {
    const rows = await this.db.$queryRawUnsafe<
      Array<{
        sentAt: string | null;
        createdAt: string | null;
        state: string;
        lastInboundAt: Date | null;
        engagement: string | null;
        unresolved: boolean;
      }>
    >(
      `SELECT s.payload->>'sentAt' AS "sentAt",s.payload->>'createdAt' AS "createdAt",s.payload->>'state' AS state,
         e.id AS engagement,
         (SELECT max(other."lastInboundAt") FROM "RecipientEngagement" other
          WHERE other.recipient=substring(s.phone from 2)||'@s.whatsapp.net'
            AND (parent.payload->>'participatingInstances'='all'
              OR parent.payload->'participatingInstances' ? other."instanceId")) AS "lastInboundAt",
         EXISTS(SELECT 1 FROM "RecipientEngagement" unknown
          WHERE (parent.payload->>'participatingInstances'='all'
              OR parent.payload->'participatingInstances' ? unknown."instanceId")
            AND unknown.recipient LIKE '%@lid'
            AND unknown."lastInboundAt" >= (s.payload->>'createdAt')::timestamptz) AS unresolved
       FROM campaigns.sends s JOIN campaigns.definitions parent ON parent.id=s.campaign_id
       LEFT JOIN "RecipientEngagement" e
         ON e."instanceId"=s.payload->>'instanceId' AND e.recipient=substring(s.phone from 2)||'@s.whatsapp.net'
       WHERE s.campaign_id=$1 AND s.phone=$2 AND s.payload->>'state' IN ('sent','delivered','read','replied')
         AND NULLIF(s.payload->>'messageId','') IS NOT NULL
       ORDER BY s.payload->>'sentAt' DESC NULLS LAST LIMIT 1`,
      parentCampaignId,
      phone,
    );
    const row = rows[0];
    if (
      !row?.sentAt ||
      !row.createdAt ||
      !Number.isFinite(Date.parse(row.sentAt)) ||
      !Number.isFinite(Date.parse(row.createdAt))
    )
      return 'unavailable';
    if (row.state === 'replied') return 'replied';
    if (row.lastInboundAt && row.lastInboundAt.getTime() >= Date.parse(row.sentAt)) return 'replied';
    if (!row.engagement || row.unresolved) return 'unavailable';
    if (row.lastInboundAt && row.lastInboundAt.getTime() >= Date.parse(row.createdAt)) return 'unavailable';
    return 'eligible';
  }

  async listFollowUpDispositions(campaignId: string): Promise<string[]> {
    const rows = await this.db.$queryRawUnsafe<Array<{ phone: string }>>(
      'SELECT phone FROM campaigns.follow_up_dispositions WHERE campaign_id=$1',
      campaignId,
    );
    return rows.map((row) => row.phone);
  }

  /** Lists materialized follow-up recipients; dynamic contact sources may add more later. */
  async listFollowUpReviews(): Promise<FollowUpReview[]> {
    const reviews: FollowUpReview[] = [];
    for (const campaign of await this.listCampaigns()) {
      const state = await this.getLifecycle(campaign.id);
      if (!campaign.followUpOfCampaignId || (state !== 'running' && state !== 'paused')) continue;
      const [recipients, sends, skipped] = await Promise.all([
        this.listRecipients(campaign.id),
        this.listSends(campaign.id),
        this.listFollowUpDispositions(campaign.id),
      ]);
      for (const recipient of recipients) {
        if (
          skipped.includes(recipient.phone) ||
          sends.some((send) => send.phone === recipient.phone && send.state !== 'released')
        )
          continue;
        const reason = await this.followUpDecision(campaign.followUpOfCampaignId, recipient.phone);
        if (reason !== 'eligible')
          reviews.push({
            campaignId: campaign.id,
            campaignName: campaign.name,
            parentCampaignId: campaign.followUpOfCampaignId,
            phone: recipient.phone,
            reason,
          });
      }
    }
    return reviews;
  }

  async resolveFollowUp(value: FollowUpResolution): Promise<'kept' | 'skipped' | 'in_flight' | 'not_found'> {
    if (!this.db.$transaction) throw new Error('Follow-up transaction unavailable');
    return this.db.$transaction(
      async (tx) => {
        await tx.$queryRawUnsafe(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 1689004))::text',
          JSON.stringify([value.campaignId, value.phone]),
        );
        const rows = await tx.$queryRawUnsafe<Array<{ found: boolean; active: boolean }>>(
          `SELECT EXISTS(SELECT 1 FROM campaigns.recipients r JOIN campaigns.definitions d ON d.id=r.campaign_id
          WHERE r.campaign_id=$1 AND r.phone=$2 AND NULLIF(d.payload->>'followUpOfCampaignId','') IS NOT NULL) AS found,
          EXISTS(SELECT 1 FROM campaigns.sends WHERE campaign_id=$1 AND phone=$2 AND payload->>'state'<>'released') AS active`,
          value.campaignId,
          value.phone,
        );
        const rejected = !rows[0]?.found
          ? 'not_found'
          : value.action === 'skip' && rows[0].active
            ? 'in_flight'
            : undefined;
        if (rejected) {
          await tx.$executeRawUnsafe(
            'INSERT INTO campaigns.follow_up_operator_actions(id,campaign_id,phone,action,operator,evidence) VALUES ($1,$2,$3,$4,$5,$6)',
            randomUUID(),
            value.campaignId,
            value.phone,
            value.action + ':' + rejected,
            value.operator,
            value.evidence,
          );
          return rejected;
        }
        if (value.action === 'skip')
          await tx.$executeRawUnsafe(
            `INSERT INTO campaigns.follow_up_dispositions(campaign_id,phone,operator,evidence) VALUES ($1,$2,$3,$4)
         ON CONFLICT(campaign_id,phone) DO NOTHING`,
            value.campaignId,
            value.phone,
            value.operator,
            value.evidence,
          );
        await tx.$executeRawUnsafe(
          'INSERT INTO campaigns.follow_up_operator_actions(id,campaign_id,phone,action,operator,evidence) VALUES ($1,$2,$3,$4,$5,$6)',
          randomUUID(),
          value.campaignId,
          value.phone,
          value.action,
          value.operator,
          value.evidence,
        );
        return value.action === 'skip' ? 'skipped' : 'kept';
      },
      { timeout: 15000 },
    );
  }

  /**
   * Attribute a received message only to one verified sender/phone/confirmed-send thread.
   * Non-exclusive conversation activity remains available through the core engagement adapter.
   */
  async recordInboundReply(value: Omit<CampaignReply, 'id' | 'campaignId' | 'direction'>, quotedMessageId?: string) {
    if (!this.db.$transaction) throw new Error('Campaign inbound reply transaction unavailable');
    await this.db.$transaction(
      async (tx) => {
        await tx.$queryRawUnsafe(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 1689004))::text',
          JSON.stringify([value.instanceId, value.messageId]),
        );
        const seen = await tx.$queryRawUnsafe<{ seen: boolean }[]>(
          'SELECT EXISTS(SELECT 1 FROM campaigns.replies WHERE instance_id=$1 AND message_id=$2) AS seen',
          value.instanceId,
          value.messageId,
        );
        if (seen[0]?.seen) return;
        const storage = new PostgresCampaignStorage(tx);
        const sends = await storage.rows<CampaignSendRecord>(
          `SELECT s.payload FROM campaigns.sends s JOIN campaigns.definitions d ON d.id=s.campaign_id
         WHERE s.phone=$1 AND s.payload->>'instanceId'=$2
           AND s.payload->>'state' IN ('sent','delivered','read','replied')
           AND NULLIF(s.payload->>'messageId','') IS NOT NULL
           AND COALESCE(d.payload->>'lifecycle','draft') <> 'deleted'`,
          value.phone,
          value.instanceId,
        );
        const eligible = sends.filter(
          (send) =>
            send.sentAt &&
            Date.parse(send.sentAt) <= Date.parse(value.createdAt) &&
            (quotedMessageId === undefined || send.messageId === quotedMessageId),
        );
        if (eligible.length !== 1) return;
        await storage.saveReply({
          ...value,
          id: randomUUID(),
          campaignId: eligible[0].campaignId,
          direction: 'inbound',
        });
      },
      { timeout: 15000 },
    );
  }

  async saveReply(value: CampaignReply) {
    const inserted = await this.db.$queryRawUnsafe<{ campaign_id: string }[]>(
      `WITH inserted AS (
         INSERT INTO campaigns.replies(campaign_id,instance_id,message_id,payload)
         VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING RETURNING campaign_id,payload
       ), queued AS (
         INSERT INTO campaigns.webhook_events(campaign_id,id,payload)
         SELECT r.campaign_id, $5, jsonb_build_object(
           'id', $5::text, 'campaignId', r.campaign_id, 'event', 'recipient.reply_received',
           'occurredAt', r.payload->>'createdAt', 'data', r.payload || jsonb_build_object('language', (
             SELECT s.payload->>'language' FROM campaigns.sends s
             WHERE s.campaign_id=r.campaign_id AND s.phone=r.payload->>'phone'
               AND s.payload->>'instanceId'=r.payload->>'instanceId'
             ORDER BY (s.payload->>'state'='released'), s.payload->>'createdAt' DESC, s.id LIMIT 1
           )))
         FROM inserted r JOIN campaigns.definitions d ON d.id=r.campaign_id
         WHERE r.payload->>'direction'='inbound' AND jsonb_typeof(d.payload->'webhook')='object'
         ON CONFLICT DO NOTHING
       )
       SELECT campaign_id FROM inserted`,
      value.campaignId,
      value.instanceId,
      value.messageId,
      JSON.stringify(value),
      'reply:' + JSON.stringify([value.campaignId, value.instanceId, value.messageId]),
    );
    return inserted.length === 1;
  }

  async listReplies(campaignId: string) {
    return this.rows<CampaignReply>('SELECT payload FROM campaigns.replies WHERE campaign_id=$1', campaignId);
  }

  async getOwnerResidence() {
    const rows = await this.rows<unknown>("SELECT payload FROM campaigns.settings WHERE key='owner-residence'");
    return parseOwnerResidence(rows[0]);
  }

  async saveOwnerResidence(value: OwnerResidenceSetting) {
    const parsed = parseOwnerResidence(value);
    if (!parsed) throw new Error('Invalid owner residence');
    await this.db.$executeRawUnsafe(
      "INSERT INTO campaigns.settings(key,payload) VALUES ('owner-residence',$1::jsonb) ON CONFLICT(key) DO UPDATE SET payload=EXCLUDED.payload",
      JSON.stringify(parsed),
    );
  }

  async getOptOutSentences() {
    const rows = await this.rows<Record<string, string[]>>(
      "SELECT payload FROM campaigns.settings WHERE key='opt-out-sentences'",
    );
    return rows[0] ?? defaultOptOutSentences();
  }

  async saveOptOutSentences(value: Record<string, string[]>) {
    await this.db.$executeRawUnsafe(
      "INSERT INTO campaigns.settings(key,payload) VALUES ('opt-out-sentences',$1::jsonb) ON CONFLICT(key) DO UPDATE SET payload=EXCLUDED.payload",
      JSON.stringify(value),
    );
  }

  async optOut(value: CampaignOptOut) {
    await this.db.$executeRawUnsafe(
      `WITH evidence AS (
         INSERT INTO campaigns.opt_out_evidence(instance_id,message_id,phone,opted_out_at)
         SELECT $2::jsonb->>'instanceId', $2::jsonb->>'messageId', $1, ($2::jsonb->>'evidenceAt')::timestamptz
         WHERE NULLIF($2::jsonb->>'instanceId','') IS NOT NULL AND NULLIF($2::jsonb->>'messageId','') IS NOT NULL AND NULLIF($2::jsonb->>'evidenceAt','') IS NOT NULL
         ON CONFLICT DO NOTHING
       ), suppressed AS (
         INSERT INTO campaigns.suppressions(phone,payload) VALUES ($1,$2::jsonb)
         ON CONFLICT DO NOTHING RETURNING phone,payload
       )
       INSERT INTO campaigns.webhook_events(campaign_id,id,payload)
       SELECT d.id, 'opt-out:' || o.phone, jsonb_build_object(
         'id', 'opt-out:' || o.phone, 'campaignId', d.id, 'event', 'recipient.opt_out',
         'occurredAt', o.payload->>'optedOutAt', 'data', o.payload || jsonb_build_object(
           'instanceId', s.payload->>'instanceId', 'language', s.payload->>'language'))
       FROM suppressed o CROSS JOIN campaigns.definitions d
       LEFT JOIN LATERAL (
         SELECT payload FROM campaigns.sends
         WHERE campaign_id=d.id AND phone=o.phone AND payload->>'state'<>'released'
         ORDER BY payload->>'createdAt' DESC, id LIMIT 1
       ) s ON true
       WHERE jsonb_typeof(d.payload->'webhook')='object' AND (
         d.id=o.payload->>'sourceCampaignId' OR s.payload IS NOT NULL OR EXISTS (
           SELECT 1 FROM campaigns.recipients r WHERE r.campaign_id=d.id AND r.phone=o.phone
         ))
       ON CONFLICT DO NOTHING`,
      value.phone,
      JSON.stringify(value),
    );
  }

  async markUnattributedOptOut(instanceId: string, capture?: import('./storage').UnattributedCapture) {
    if (!this.db.$transaction) throw new Error('Unattributed capture transaction unavailable');
    await this.db.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 1689002))::text', instanceId);
      await tx.$executeRawUnsafe(
        `INSERT INTO campaigns.unattributed_optout_holds(instance_id,generation,legacy_untracked) VALUES ($1,$2,$3)
         ON CONFLICT(instance_id) DO UPDATE SET generation=EXCLUDED.generation,observed_at=now(),
           legacy_untracked=campaigns.unattributed_optout_holds.legacy_untracked OR EXCLUDED.legacy_untracked`,
        instanceId,
        randomUUID(),
        !capture,
      );
      if (capture)
        await tx.$executeRawUnsafe(
          `INSERT INTO campaigns.unattributed_optout_observations(id,hold_instance_id,message_id,jid,jid_alt,message_text,occurred_at,observed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,$8::timestamptz)`,
          randomUUID(),
          instanceId,
          capture.messageId ?? null,
          capture.jid ?? null,
          capture.jidAlt ?? null,
          capture.messageText,
          capture.occurredAt ?? null,
          capture.observedAt,
        );
    });
  }

  /** Attach operator-verified context without claiming it proves an identity or clearing the hold. */
  async attachUnattributedEvidence(value: {
    instanceId: string;
    generation: string;
    observationId?: string;
    reference: string;
    operator: string;
    evidence: string;
    action?: 'attach' | 'keep';
  }): Promise<{ outcome: 'attached' | 'kept' | 'stale' | 'blocked'; reason?: string }> {
    if (!this.db.$transaction) throw new Error('Unattributed evidence transaction unavailable');
    return this.db.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 1689002))::text', value.instanceId);
      const holds = await tx.$queryRawUnsafe<Array<{ generation: string; legacy_untracked: boolean }>>(
        'SELECT generation,legacy_untracked FROM campaigns.unattributed_optout_holds WHERE instance_id=$1 FOR UPDATE',
        value.instanceId,
      );
      const observations = value.observationId
        ? await tx.$queryRawUnsafe<Array<{ id: string }>>(
            'SELECT id FROM campaigns.unattributed_optout_observations WHERE hold_instance_id=$1 AND id=$2 AND resolved_at IS NULL FOR UPDATE',
            value.instanceId,
            value.observationId,
          )
        : [];
      const stale =
        !holds.length || holds[0].generation !== value.generation || (!!value.observationId && !observations.length);
      const outcome = stale
        ? 'stale'
        : !value.observationId && !holds[0].legacy_untracked
          ? 'blocked'
          : value.action === 'keep'
            ? 'kept'
            : 'attached';
      const generation = outcome === 'attached' || outcome === 'kept' ? randomUUID() : value.generation;
      if (outcome === 'attached' || outcome === 'kept')
        await tx.$executeRawUnsafe(
          'UPDATE campaigns.unattributed_optout_holds SET generation=$2 WHERE instance_id=$1',
          value.instanceId,
          generation,
        );
      await tx.$executeRawUnsafe(
        'INSERT INTO campaigns.sender_operator_actions(id,instance_id,target,generation,action,outcome,operator,evidence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        randomUUID(),
        value.instanceId,
        'unattributed',
        generation,
        (value.action === 'keep' ? 'keep_observation:' : 'attach_evidence:') + (value.observationId ?? 'legacy'),
        outcome,
        value.operator,
        value.action === 'keep' ? value.evidence : 'Reference: ' + value.reference + '\n' + value.evidence,
      );
      return { outcome, ...(outcome === 'blocked' ? { reason: 'no_legacy_hold' } : {}) };
    });
  }

  async listUnattributedObservations(instanceId: string) {
    const rows = await this.db.$queryRawUnsafe<
      Array<{
        id: string;
        holdInstanceId: string;
        messageId: string | null;
        jid: string | null;
        jidAlt: string | null;
        occurredAt: Date | null;
        observedAt: Date;
        messageText: string;
      }>
    >(
      `SELECT id,hold_instance_id AS "holdInstanceId",message_id AS "messageId",jid,jid_alt AS "jidAlt",
       occurred_at AS "occurredAt",observed_at AS "observedAt",message_text AS "messageText" FROM campaigns.unattributed_optout_observations
       WHERE hold_instance_id=$1 AND resolved_at IS NULL ORDER BY observed_at,id`,
      instanceId,
    );
    return Promise.all(
      rows.map(async (row) => {
        const candidates = row.messageId
          ? await this.db.$queryRawUnsafe<Array<{ id: string; instanceName: string }>>(
              `SELECT m.id,i.name AS "instanceName" FROM "Message" m JOIN "Instance" i ON i.id=m."instanceId"
         WHERE COALESCE(m."waMessageId",m.key->>'id')=$1 AND ($2='' OR m."instanceId"=$2) ORDER BY m.id LIMIT 20`,
              row.messageId,
              instanceId,
            )
          : [];
        return {
          id: row.id,
          holdInstanceId: row.holdInstanceId,
          ...(row.messageId ? { messageId: row.messageId } : {}),
          ...(row.jid ? { jid: row.jid } : {}),
          ...(row.jidAlt ? { jidAlt: row.jidAlt } : {}),
          ...(row.occurredAt ? { occurredAt: row.occurredAt.toISOString() } : {}),
          observedAt: row.observedAt.toISOString(),
          messageText: row.messageText,
          candidates,
        };
      }),
    );
  }

  /** A source record must independently match the captured event; the operator cannot supply an identity. */
  async reconcileUnattributedOptOut(value: {
    instanceId: string;
    generation: string;
    observationId: string;
    archiveRecordId: string;
    operator: string;
    evidence: string;
    resolution?: 'opt_out' | 'false_positive';
    verifiedFalsePositive?: boolean;
  }): Promise<{ outcome: 'reconciled' | 'stale' | 'blocked'; reason?: string }> {
    if (!this.db.$transaction) throw new Error('Unattributed reconciliation transaction unavailable');
    return this.db.$transaction(
      async (tx) => {
        await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 1689002))::text', value.instanceId);
        const holds = await tx.$queryRawUnsafe<Array<{ generation: string; legacy_untracked: boolean }>>(
          'SELECT generation,legacy_untracked FROM campaigns.unattributed_optout_holds WHERE instance_id=$1 FOR UPDATE',
          value.instanceId,
        );
        const observations = await tx.$queryRawUnsafe<
          Array<{
            message_id: string | null;
            jid: string | null;
            jid_alt: string | null;
            message_text: string;
            occurred_at: Date | null;
            observed_at: Date;
          }>
        >(
          'SELECT message_id,jid,jid_alt,message_text,occurred_at,observed_at FROM campaigns.unattributed_optout_observations WHERE id=$1 AND hold_instance_id=$2 AND resolved_at IS NULL FOR UPDATE',
          value.observationId,
          value.instanceId,
        );
        let outcome: 'reconciled' | 'stale' | 'blocked' = 'blocked';
        let reason = 'evidence_mismatch';
        const o = observations[0];
        if (!holds.length || holds[0].generation !== value.generation || !o) {
          outcome = 'stale';
          reason = 'stale';
        } else if (value.resolution === 'false_positive' && value.verifiedFalsePositive !== true) {
          reason = 'verification_required';
        } else if (!o.message_id) {
          // Matching text, address and second-level timestamp cannot prove the same event.
          reason = 'message_id_missing';
        } else {
          const records = await tx.$queryRawUnsafe<
            Array<{
              id: string;
              instanceId: string;
              key: any;
              message: any;
              messageTimestamp: number;
              remoteJid: string | null;
              remoteJidAlt: string | null;
              archiveState: string;
              waMessageId: string | null;
            }>
          >(
            `SELECT id,"instanceId",key,message,"messageTimestamp","remoteJid","remoteJidAlt","archiveState","waMessageId" FROM "Message"
             WHERE COALESCE("waMessageId",key->>'id')=$1`,
            o.message_id,
          );
          const row = records.find((r) => r.id === value.archiveRecordId);
          const observedJids = [o.jid, o.jid_alt].filter((x): x is string => !!x);
          const jids = row
            ? [row.remoteJid, row.remoteJidAlt, row.key?.remoteJid, row.key?.remoteJidAlt].filter(
                (x): x is string => typeof x === 'string',
              )
            : [];
          const phones = [
            ...new Set(
              jids.filter((j) => /^[1-9][0-9]{1,14}@s\.whatsapp\.net$/.test(j)).map((j) => '+' + j.split('@')[0]),
            ),
          ];
          const text = row?.message?.conversation ?? row?.message?.extendedTextMessage?.text;
          const verifiedMessageId = o.message_id;
          const consistent =
            row &&
            records.length === 1 &&
            typeof verifiedMessageId === 'string' &&
            verifiedMessageId.length > 0 &&
            (!value.instanceId || row.instanceId === value.instanceId) &&
            row.archiveState === 'AUTHORITATIVE' &&
            row.key?.fromMe === false &&
            observedJids.some((j) => jids.includes(j)) &&
            phones.length === 1 &&
            text === o.message_text &&
            Number.isFinite(row.messageTimestamp) &&
            row.messageTimestamp > 0 &&
            (!o.occurred_at || Math.abs(row.messageTimestamp * 1000 - o.occurred_at.getTime()) < 1000) &&
            row.messageTimestamp * 1000 <= o.observed_at.getTime() + 5000;
          const conflicts =
            consistent && row && value.resolution === 'false_positive'
              ? await tx.$queryRawUnsafe<Array<{ conflict: boolean }>>(
                  `SELECT EXISTS(SELECT 1 FROM campaigns.opt_out_evidence WHERE message_id=$1) OR
                  EXISTS(SELECT 1 FROM campaigns.suppressions WHERE phone=$2) AS conflict`,
                  verifiedMessageId,
                  phones[0],
                )
              : [];
          if (consistent && row && conflicts[0]?.conflict) reason = 'conflicting_opt_out_evidence';
          if (consistent && row && !conflicts[0]?.conflict) {
            const phone = phones[0];
            const at = new Date(row.messageTimestamp * 1000).toISOString();
            if (value.resolution !== 'false_positive')
              await new PostgresCampaignStorage(tx).optOut({
                phone,
                optedOutAt: o.observed_at.toISOString(),
                instanceId: row.instanceId,
                messageId: verifiedMessageId,
                evidenceAt: at,
              });
            await tx.$executeRawUnsafe(
              'UPDATE campaigns.unattributed_optout_observations SET resolved_at=now(),resolved_instance_id=$2,resolved_phone=$3,archive_record_id=$4,resolution_kind=$5 WHERE id=$1',
              value.observationId,
              value.resolution === 'false_positive' ? null : row.instanceId,
              value.resolution === 'false_positive' ? null : phone,
              row.id,
              value.resolution === 'false_positive' ? 'false_positive' : 'opt_out',
            );
            const pending = await tx.$queryRawUnsafe<Array<{ count: bigint }>>(
              'SELECT count(*) AS count FROM campaigns.unattributed_optout_observations WHERE hold_instance_id=$1 AND resolved_at IS NULL',
              value.instanceId,
            );
            if (Number(pending[0].count) === 0 && !holds[0].legacy_untracked)
              await tx.$executeRawUnsafe(
                'DELETE FROM campaigns.unattributed_optout_holds WHERE instance_id=$1 AND generation=$2',
                value.instanceId,
                value.generation,
              );
            else
              await tx.$executeRawUnsafe(
                'UPDATE campaigns.unattributed_optout_holds SET generation=$2 WHERE instance_id=$1',
                value.instanceId,
                randomUUID(),
              );
            outcome = 'reconciled';
            reason = value.resolution === 'false_positive' ? 'false_positive_recorded' : 'recorded';
          }
        }
        await tx.$executeRawUnsafe(
          'INSERT INTO campaigns.sender_operator_actions(id,instance_id,target,generation,action,outcome,operator,evidence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
          randomUUID(),
          value.instanceId,
          'unattributed',
          value.generation,
          (value.resolution === 'false_positive' ? 'false_positive:' : 'reconcile:') +
            value.observationId +
            ':' +
            value.archiveRecordId,
          outcome,
          value.operator,
          value.evidence,
        );
        return { outcome, reason };
      },
      { timeout: 30000 },
    );
  }

  async listOptOutEvidence(instanceId: string) {
    const rows = await this.db.$queryRawUnsafe<
      Array<{ instanceId: string; messageId: string; phone: string; optedOutAt: Date }>
    >(
      'SELECT instance_id AS "instanceId", message_id AS "messageId", phone, opted_out_at AS "optedOutAt" FROM campaigns.opt_out_evidence WHERE instance_id=$1 ORDER BY opted_out_at DESC, message_id',
      instanceId,
    );
    return rows.map((row): CampaignOptOutEvidence => ({ ...row, optedOutAt: row.optedOutAt.toISOString() }));
  }

  async getOptOut(phone: string) {
    return (await this.rows<CampaignOptOut>('SELECT payload FROM campaigns.suppressions WHERE phone=$1', phone))[0];
  }

  async recordIdempotency(value: CampaignIdempotencyRecord) {
    const [existing] = await this.rows<CampaignIdempotencyRecord>(
      `INSERT INTO campaigns.requests AS r(campaign_id,operation,key,payload) VALUES ($1,$2,$3,$4::jsonb)
       ON CONFLICT(campaign_id,operation,key) DO UPDATE SET payload=r.payload RETURNING payload`,
      value.campaignId,
      value.operation,
      value.key,
      JSON.stringify(value),
    );
    if (existing.requestFingerprint !== value.requestFingerprint) {
      throw new Error('Idempotency key reused with different request');
    }
    return existing;
  }
}
