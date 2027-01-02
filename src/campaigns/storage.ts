import { parseOwnerResidence, type OwnerResidenceSetting } from './owner-residence-settings';
import { randomUUID } from 'node:crypto';

import { applyCampaignContentEdit, type CampaignContentEdit } from './content-edit';
import type { InboundTrigger } from './inbound-trigger';
import { CampaignCommand, CampaignState, lifecycleWebhookEvents, nextCampaignState } from './lifecycle';
import {
  campaignHasMedia,
  CampaignMediaAssetUnavailableError,
  campaignMediaDispatchEnabled,
  campaignMediaReferencesReady,
  campaignMediaReferencesValid,
  campaignQueuedTextEligible,
  campaignSendRevisionKnown,
  campaignTemplateForSend,
  isValidatedCampaignMediaAsset,
  sameCampaignMediaReference,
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
  CampaignWebhookEvent,
  changedUsedOutcomeStatusIds,
  outcomeStatusConfigChanged,
  SendState,
  sendTransitions,
  sendWebhookEvents,
} from './model';
import type { EffectiveSenderOptOutThreshold } from './opt-out-rate';
import type { CampaignOptOutTagSummary } from './opt-out-tag';

export interface CampaignOutcomeLabelClaim {
  claimId?: string;
  change: Omit<CampaignOutcomeChange, 'previousStatusId'>;
  instanceId: string;
  addLabelId?: string;
  removeLabelId?: string;
}

export interface CampaignOutcomeLabelResolution {
  claimId: string;
  outcomeId: string;
  phone: string;
  resolution: 'applied' | 'retryable';
  operator: string;
  evidence: string;
  resolvedAt: string;
}

export const outcomeLabelClaimId = (claim: CampaignOutcomeLabelClaim) => claim.claimId ?? 'legacy:' + claim.change.id;

export interface FollowUpReview {
  campaignId: string;
  campaignName: string;
  parentCampaignId: string;
  phone: string;
  reason: 'replied' | 'unavailable';
}
export interface FollowUpResolution {
  campaignId: string;
  phone: string;
  action: 'keep' | 'skip';
  operator: string;
  evidence: string;
}

export type SenderProtectionAdvisoryReason =
  | 'unmatched_suppression'
  | 'insufficient_evidence'
  | 'uncertain_delivery'
  | 'unattributed_opt_out';

export interface SenderProtectionDetail extends EffectiveSenderOptOutThreshold {
  instanceId: string;
  name: string;
  decision: 'allowed' | 'hold' | 'paused';
  reason: string;
  /** Present only for a freshly evaluated rate; the durable pause below is historical. */
  numerator?: number;
  denominator?: number;
  /** Concurrent incomplete-evidence assessments, never a sender pause or release override. */
  advisoryReasons?: SenderProtectionAdvisoryReason[];
  /** Exact attributed inbound evidence rows, not a measured numerator or recipient total. */
  optOutEvidenceCount?: number;
  optOutTag?: CampaignOptOutTagSummary;
  /** Exact matched suppression rows only; read-only assessment, never an override. */
  unmatchedSuppressions?: number;
  /** Pending captured observations in the applicable sender/global scope. Legacy rows may lack observations. */
  unattributedObservations?: number;
  unresolvedIdentityObservations?: number;
  pause?: { generation: string; pausedAt: string; threshold: number; numerator: number; denominator: number };
  hold?: { generation: string; observedAt: string; legacyUntracked?: boolean; active?: boolean };
  globalHold?: { generation: string; observedAt: string; legacyUntracked?: boolean; active?: boolean };
}
export interface UnattributedObservation {
  id: string;
  holdInstanceId: string;
  messageId?: string;
  jid?: string;
  jidAlt?: string;
  occurredAt?: string;
  observedAt: string;
  messageText: string;
  candidates: Array<{ id: string; instanceName: string }>;
}
export interface UnattributedCapture {
  messageId?: string;
  jid?: string;
  jidAlt?: string;
  occurredAt?: string;
  observedAt: string;
  messageText: string;
}
export interface SenderProtectionResolution {
  instanceId: string;
  target: 'pause' | 'unattributed' | 'assessment';
  action: 'keep' | 'release';
  generation: string;
  operator: string;
  evidence: string;
  verifiedFalsePositive?: boolean;
}

/** Implementations must make reservation, transition and idempotency writes atomic. */
export interface CampaignStorage {
  campaignMediaAvailable?(): Promise<boolean>;
  /** Dispatch storage/migration capability, independent of upload quota. */
  campaignMediaDispatchReady?(): Promise<boolean>;
  campaignMediaCapacity?(): Promise<CampaignMediaStorageCapacity | undefined>;
  saveCampaignMedia?(asset: CampaignMediaAsset): Promise<CampaignMediaReference>;
  getCampaignMediaReference?(id: string): Promise<CampaignMediaReference | undefined>;
  getCampaignMedia?(id: string): Promise<CampaignMediaAsset | undefined>;
  directCampaignMediaProtection?(
    instanceId: string,
    sendId: string,
    phone: string,
    reference: CampaignMediaReference,
  ): Promise<'allowed' | 'hold'>;
  recordWebhookAttempt?(attempt: CampaignWebhookAttempt): Promise<boolean>;
  listWebhookAttempts?(campaignId: string): Promise<CampaignWebhookAttempt[]>;
  enqueueWebhook?(event: CampaignWebhookEvent): Promise<boolean>;
  listWebhookEvents?(campaignId: string): Promise<CampaignWebhookEvent[]>;
  appendOutcome?(value: Omit<CampaignOutcomeChange, 'previousStatusId'>): Promise<CampaignOutcomeChange>;
  listOutcomes?(campaignId: string, phone: string): Promise<CampaignOutcomeChange[]>;
  /** Includes raw history and pending provider-label claims, not only current visible statuses. */
  listUsedOutcomeStatusIds?(campaignId: string): Promise<string[]>;
  getOutcomeLabelClaim?(campaignId: string, phone: string): Promise<CampaignOutcomeLabelClaim | undefined>;
  claimOutcomeLabel?(claim: CampaignOutcomeLabelClaim): Promise<boolean>;
  releaseOutcomeLabel?(campaignId: string, phone: string, outcomeId: string, claimId: string): Promise<boolean>;
  recordOutcomeLabelResolution?(campaignId: string, resolution: CampaignOutcomeLabelResolution): Promise<void>;
  withOutcomeLock?<T>(campaignId: string, phone: string, action: (storage: CampaignStorage) => Promise<T>): Promise<T>;
  listCampaigns?(): Promise<CampaignDefinition[]>;
  pendingInboundTriggers?(campaignId: string): Promise<InboundTrigger[]>;
  finishInboundTrigger?(campaignId: string, phone: string): Promise<void>;
  saveCampaign(value: CampaignDefinition): Promise<void>;
  getCampaign(id: string): Promise<CampaignDefinition | undefined>;
  updateDraft(value: CampaignDefinition, expected: CampaignDefinition): Promise<boolean>;
  /** Atomic active-campaign body-only compare-and-set, independent of send history. */
  updateContent?(id: string, edit: CampaignContentEdit): Promise<CampaignDefinition | undefined>;
  deleteDraft(id: string): Promise<boolean>;
  getLifecycle(id: string): Promise<CampaignState | undefined>;
  transitionLifecycle(
    id: string,
    expected: CampaignState,
    command: CampaignCommand,
    enrolled?: readonly string[],
  ): Promise<boolean>;
  startIdempotent(id: string, key: string, enrolled?: readonly string[]): Promise<'started' | 'missing' | 'conflict'>;
  enrollSender?(id: string, instanceId: string): Promise<boolean>;
  upsertRecipient(value: CampaignRecipient): Promise<void>;
  resolveRecipientDefaults(value: CampaignRecipient): Promise<CampaignRecipient>;
  importRecipients?(request: CampaignIdempotencyRecord, rows: CampaignRecipient[]): Promise<'imported' | 'conflict'>;
  listRecipients(campaignId: string): Promise<CampaignRecipient[]>;
  recordRetroMatch?(value: CampaignSendRecord): Promise<boolean>;
  /** New dispatcher reservations provide the observed body revision (null for legacy). */
  reserve(value: CampaignSendRecord, expectedContentRevision?: string | null): Promise<boolean>;
  transition(id: string, expected: SendState, next: SendState, at: string, messageId?: string): Promise<boolean>;
  reconcileQueueFailure(id: string, queueId: string, at: string): Promise<boolean>;
  findQueuedSend(instanceId: string, queueId: string): Promise<CampaignSendRecord | undefined>;
  recordQueueAdmission(id: string, queueId: string, at: string): Promise<boolean>;
  senderReady?(instanceId: string): Promise<boolean>;
  listSends(campaignId: string): Promise<CampaignSendRecord[]>;
  followUpDecision?(parentCampaignId: string, phone: string): Promise<'eligible' | 'replied' | 'unavailable'>;
  listFollowUpReviews?(): Promise<FollowUpReview[]>;
  listFollowUpDispositions?(campaignId: string): Promise<string[]>;
  resolveFollowUp?(value: FollowUpResolution): Promise<'kept' | 'skipped' | 'in_flight' | 'not_found'>;
  saveReply(value: CampaignReply): Promise<boolean>;
  listReplies(campaignId: string): Promise<CampaignReply[]>;
  getOwnerResidence?(): Promise<OwnerResidenceSetting | undefined>;
  saveOwnerResidence?(value: OwnerResidenceSetting): Promise<void>;
  getOptOutSentences?(): Promise<Record<string, string[]>>;
  saveOptOutSentences?(value: Record<string, string[]>): Promise<void>;
  optOut(value: CampaignOptOut): Promise<void>;
  getOptOut(phone: string): Promise<CampaignOptOut | undefined>;
  listOptOutEvidence(instanceId: string): Promise<CampaignOptOutEvidence[]>;
  markUnattributedOptOut?(instanceId: string, capture?: UnattributedCapture): Promise<void>;
  listUnattributedObservations?(instanceId: string): Promise<UnattributedObservation[]>;
  attachUnattributedEvidence?(value: {
    instanceId: string;
    generation: string;
    observationId?: string;
    reference: string;
    operator: string;
    evidence: string;
    action?: 'attach' | 'keep';
  }): Promise<{ outcome: 'attached' | 'kept' | 'stale' | 'blocked'; reason?: string }>;
  reconcileUnattributedOptOut?(value: {
    instanceId: string;
    generation: string;
    observationId: string;
    archiveRecordId: string;
    operator: string;
    evidence: string;
    resolution?: 'opt_out' | 'false_positive';
    verifiedFalsePositive?: boolean;
  }): Promise<{ outcome: 'reconciled' | 'stale' | 'blocked'; reason?: string }>;
  senderProtection?(instanceId: string, campaignId: string): Promise<'allowed' | 'hold' | 'paused'>;
  listSenderProtection?(campaignId?: string): Promise<{
    campaignId?: string;
    globalHold?: { generation: string; observedAt: string; legacyUntracked?: boolean; active?: boolean };
    numbers: SenderProtectionDetail[];
  }>;
  listSenderProtectionActions?(
    instanceId: string,
  ): Promise<
    Array<{ target: string; action: string; outcome: string; operator: string; evidence: string; recordedAt: string }>
  >;
  listFollowUpActions?(
    campaignId: string,
    phone: string,
  ): Promise<Array<{ action: string; operator: string; evidence: string; recordedAt: string }>>;
  resolveSenderProtection?(
    value: SenderProtectionResolution,
  ): Promise<{ outcome: 'kept' | 'released' | 'blocked' | 'stale'; reason?: string }>;
  recordIdempotency(value: CampaignIdempotencyRecord): Promise<CampaignIdempotencyRecord>;
}

export function mergeImportRows(rows: CampaignRecipient[]): CampaignRecipient[] {
  const unique = new Map<string, CampaignRecipient>();
  for (const row of rows) {
    const previous = unique.get(row.phone);
    unique.set(row.phone, {
      ...previous,
      ...row,
      ...(row.location === null && previous?.location ? { location: previous.location } : {}),
      ...(previous?.timezoneSource === 'provided' &&
      (row.timezoneSource === 'phone-prefix' || row.timezoneSource === 'unknown')
        ? { timezone: previous.timezone, timezoneSource: previous.timezoneSource }
        : {}),
      variables: { ...previous?.variables, ...row.variables },
      variableOrigins: { ...previous?.variableOrigins, ...row.variableOrigins },
    });
  }
  return [...unique.values()];
}

const key = (...parts: string[]) => JSON.stringify(parts);
const copy = <T>(value: T): T => structuredClone(value);

/** Defaults apply only when no global opt-out settings have been saved. */
export const defaultOptOutSentences = (): Record<string, string[]> => ({
  en: ['STOP'],
  he: ['הסר'],
  el: ['παύση'],
});

/** Reference adapter for isolated unit tests only; not durable across restarts. */
export class MemoryCampaignStorage implements CampaignStorage {
  private campaignMedia = new Map<string, CampaignMediaAsset>();
  private readonly mediaStorageLimits: Readonly<CampaignMediaStorageLimits> | undefined;

  constructor(mediaStorageLimits = resolveCampaignMediaStorageLimits()) {
    this.mediaStorageLimits = verifiedCampaignMediaStorageLimits(mediaStorageLimits);
  }

  private describeMediaCapacity(): CampaignMediaStorageCapacity | undefined {
    let usedBytes = 0;
    for (const asset of this.campaignMedia.values()) {
      if (asset.bytes.length !== asset.reference.sizeBytes) return undefined;
      usedBytes += asset.bytes.length;
      if (!Number.isSafeInteger(usedBytes)) return undefined;
    }
    return campaignMediaStorageCapacity(this.mediaStorageLimits, usedBytes, this.campaignMedia.size);
  }

  async campaignMediaCapacity(): Promise<CampaignMediaStorageCapacity | undefined> {
    return this.describeMediaCapacity();
  }

  async campaignMediaAvailable(): Promise<boolean> {
    return true; // Isolated fixture adapter, not durable production storage.
  }

  async campaignMediaDispatchReady(): Promise<boolean> {
    return true; // Synthetic lifecycle fixture only; directCampaignMediaProtection still holds.
  }

  async saveCampaignMedia(asset: CampaignMediaAsset): Promise<CampaignMediaReference> {
    if (!isValidatedCampaignMediaAsset(asset)) throw new Error('Invalid campaign media asset');
    if (!this.mediaStorageLimits) throw new CampaignMediaStorageUnavailableError();
    const { reference, bytes } = asset;
    const existing = [...this.campaignMedia.values()].find(
      (item) =>
        item.reference.type === reference.type &&
        item.reference.mimeType === reference.mimeType &&
        item.reference.fileName === reference.fileName &&
        item.reference.sha256 === reference.sha256,
    );
    if (existing) {
      if (!verifyCampaignMediaAsset(existing) || !existing.bytes.equals(bytes))
        throw new Error('Campaign media integrity failure');
      return { ...existing.reference };
    }
    // In-memory reference adapter: lookup, budget check and insertion share one synchronous turn.
    const capacity = this.describeMediaCapacity();
    if (!capacity) throw new CampaignMediaStorageUnavailableError();
    if (!campaignMediaCapacityAllows(capacity, reference.sizeBytes)) throw new CampaignMediaCapacityError();
    if (this.campaignMedia.has(reference.id)) throw new Error('Campaign media reference conflict');
    this.campaignMedia.set(reference.id, { reference: { ...reference }, bytes: Buffer.from(bytes) });
    return { ...reference };
  }

  async getCampaignMedia(id: string): Promise<CampaignMediaAsset | undefined> {
    const asset = this.campaignMedia.get(id);
    return asset && verifyCampaignMediaAsset(asset)
      ? { reference: { ...asset.reference }, bytes: Buffer.from(asset.bytes) }
      : undefined;
  }

  async getCampaignMediaReference(id: string): Promise<CampaignMediaReference | undefined> {
    return (await this.getCampaignMedia(id))?.reference;
  }

  async directCampaignMediaProtection(): Promise<'allowed' | 'hold'> {
    return 'hold'; // This reference adapter has no native delivery authority.
  }

  private webhookEvents = new Map<string, CampaignWebhookEvent>();
  private webhookAttempts = new Map<string, CampaignWebhookAttempt>();

  async recordWebhookAttempt(attempt: CampaignWebhookAttempt): Promise<boolean> {
    const id = key(attempt.campaignId, attempt.eventId, attempt.id);
    if (!this.webhookEvents.has(key(attempt.campaignId, attempt.eventId)) || this.webhookAttempts.has(id)) return false;
    this.webhookAttempts.set(id, copy(attempt));
    return true;
  }

  async listWebhookAttempts(campaignId: string) {
    return copy([...this.webhookAttempts.values()].filter((attempt) => attempt.campaignId === campaignId));
  }

  async enqueueWebhook(event: CampaignWebhookEvent): Promise<boolean> {
    const id = key(event.campaignId, event.id);
    if (this.webhookEvents.has(id)) return false;
    this.webhookEvents.set(id, copy(event));
    return true;
  }

  async listWebhookEvents(campaignId: string) {
    return copy([...this.webhookEvents.values()].filter((event) => event.campaignId === campaignId));
  }

  private outcomeLocks = new Map<string, Promise<void>>();

  async withOutcomeLock<T>(
    campaignId: string,
    phone: string,
    action: (storage: CampaignStorage) => Promise<T>,
  ): Promise<T> {
    const id = key(campaignId, phone);
    const previous = this.outcomeLocks.get(id) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.outcomeLocks.set(id, current);
    await previous;
    try {
      return await action(this);
    } finally {
      release();
      if (this.outcomeLocks.get(id) === current) this.outcomeLocks.delete(id);
    }
  }

  private outcomeLabelClaims = new Map<string, CampaignOutcomeLabelClaim>();

  async getOutcomeLabelClaim(campaignId: string, phone: string) {
    const claim = this.outcomeLabelClaims.get(key(campaignId, phone));
    return claim ? copy(claim) : undefined;
  }

  async claimOutcomeLabel(claim: CampaignOutcomeLabelClaim) {
    const id = key(claim.change.campaignId, claim.change.phone);
    if (this.outcomeLabelClaims.has(id)) return false;
    this.outcomeLabelClaims.set(id, copy(claim));
    return true;
  }

  private outcomeLabelResolutions = new Map<string, CampaignOutcomeLabelResolution[]>();

  async recordOutcomeLabelResolution(campaignId: string, resolution: CampaignOutcomeLabelResolution) {
    this.outcomeLabelResolutions.set(campaignId, [
      ...(this.outcomeLabelResolutions.get(campaignId) ?? []),
      copy(resolution),
    ]);
  }

  async releaseOutcomeLabel(campaignId: string, phone: string, outcomeId: string, claimId: string) {
    const id = key(campaignId, phone);
    const claim = this.outcomeLabelClaims.get(id);
    if (!claim || claim.change.id !== outcomeId || outcomeLabelClaimId(claim) !== claimId) return false;
    return this.outcomeLabelClaims.delete(id);
  }

  private outcomes = new Map<string, CampaignOutcomeChange[]>();
  private campaigns = new Map<string, CampaignDefinition>();
  private lifecycle = new Map<string, CampaignState>();
  private startKeys = new Map<string, string>();
  private startOrder = new Map<string, number>();
  private nextStartOrder = 0;
  private recipients = new Map<string, CampaignRecipient>();
  private sends = new Map<string, CampaignSendRecord>();
  private replies = new Map<string, CampaignReply>();
  private ownerResidence: OwnerResidenceSetting | undefined;
  private optOutSentences: Record<string, string[]> | undefined;
  private suppressions = new Map<string, CampaignOptOut>();
  private optOutEvidence = new Map<string, CampaignOptOutEvidence>();
  private requests = new Map<string, CampaignIdempotencyRecord>();

  async appendOutcome(value: Omit<CampaignOutcomeChange, 'previousStatusId'>) {
    const id = key(value.campaignId, value.phone);
    const history = this.outcomes.get(id) ?? [];
    const existing = history.find((item) => item.id === value.id);
    if (existing) return copy(existing);
    const change = { ...value, previousStatusId: history[history.length - 1]?.statusId ?? null };
    this.outcomes.set(id, [...history, copy(change)]);
    const campaign = this.campaigns.get(value.campaignId);
    if (campaign?.webhook) {
      const event: CampaignWebhookEvent = {
        id: 'outcome:' + change.id,
        campaignId: change.campaignId,
        event: 'recipient.outcome_changed',
        occurredAt: change.markedAt,
        data: change,
      };
      this.webhookEvents.set(key(event.campaignId, event.id), copy(event));
    }
    return copy(change);
  }

  async listOutcomes(campaignId: string, phone: string) {
    return copy(this.outcomes.get(key(campaignId, phone)) ?? []);
  }

  private usedOutcomeStatusIds(campaignId: string): string[] {
    const ids = new Set<string>();
    for (const history of this.outcomes.values())
      for (const change of history) if (change.campaignId === campaignId) ids.add(change.statusId);
    for (const claim of this.outcomeLabelClaims.values())
      if (claim.change.campaignId === campaignId) ids.add(claim.change.statusId);
    return [...ids].sort();
  }

  async listUsedOutcomeStatusIds(campaignId: string) {
    return this.usedOutcomeStatusIds(campaignId);
  }

  async listCampaigns() {
    return copy(
      [...this.campaigns.values()].sort(
        (a, b) =>
          (this.startOrder.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
            (this.startOrder.get(b.id) ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id),
      ),
    );
  }

  async saveCampaign(value: CampaignDefinition) {
    if (
      campaignHasMedia(value) &&
      !(await campaignMediaReferencesValid(value, (id) => this.getCampaignMediaReference(id)))
    )
      throw new Error('Invalid campaign media reference');
    const previous = this.campaigns.get(value.id);
    if (previous && this.lifecycle.get(value.id) !== 'draft' && (campaignHasMedia(previous) || campaignHasMedia(value)))
      throw new Error('Campaign media definition is sealed');
    this.campaigns.set(
      value.id,
      copy(
        previous && this.lifecycle.get(value.id) !== 'draft'
          ? { ...value, enrolledInstanceIds: previous.enrolledInstanceIds }
          : value,
      ),
    );
    if (!this.lifecycle.has(value.id)) this.lifecycle.set(value.id, 'draft');
  }

  async getCampaign(id: string) {
    return copy(this.campaigns.get(id));
  }

  async updateDraft(value: CampaignDefinition, expected: CampaignDefinition): Promise<boolean> {
    if (
      campaignHasMedia(value) &&
      !(await campaignMediaReferencesValid(value, (id) => this.getCampaignMediaReference(id)))
    )
      return false;
    if (
      this.lifecycle.get(value.id) !== 'draft' ||
      JSON.stringify(this.campaigns.get(value.id)) !== JSON.stringify(expected) ||
      [...this.sends.values()].some((row) => row.campaignId === value.id) ||
      (outcomeStatusConfigChanged(expected, value) &&
        ([...this.outcomeLocks.keys()].some((id) => JSON.parse(id)[0] === value.id) ||
          changedUsedOutcomeStatusIds(expected, value, this.usedOutcomeStatusIds(value.id)).length > 0))
    )
      return false;
    this.campaigns.set(value.id, copy(value));
    return true;
  }

  async updateContent(id: string, edit: CampaignContentEdit): Promise<CampaignDefinition | undefined> {
    const current = this.campaigns.get(id);
    const state = this.lifecycle.get(id);
    if (!current || (state !== 'running' && state !== 'paused')) return undefined;
    const updated = applyCampaignContentEdit(current, edit, randomUUID(), new Date().toISOString());
    if (!updated) return undefined;
    if (updated !== current) this.campaigns.set(id, copy(updated));
    return copy(updated);
  }

  async deleteDraft(id: string): Promise<boolean> {
    if (this.lifecycle.get(id) !== 'draft' || [...this.sends.values()].some((row) => row.campaignId === id))
      return false;
    this.campaigns.delete(id);
    this.lifecycle.delete(id);
    return true;
  }

  async getLifecycle(id: string): Promise<CampaignState | undefined> {
    return this.lifecycle.get(id);
  }

  async transitionLifecycle(
    id: string,
    expected: CampaignState,
    command: CampaignCommand,
    enrolled: readonly string[] = [],
  ): Promise<boolean> {
    if (this.lifecycle.get(id) !== expected) return false;
    const campaign = this.campaigns.get(id);
    const next = nextCampaignState(expected, command);
    if (!next) return false;
    if ((command === 'start' || command === 'resume') && campaign && campaignHasMedia(campaign)) {
      if (!campaignMediaDispatchEnabled()) return false;
      if (!(await this.campaignMediaDispatchReady())) throw new CampaignMediaStorageUnavailableError();
      const ready = await campaignMediaReferencesReady(campaign, (mediaId) => this.getCampaignMedia(mediaId));
      // The reference adapter cannot hold a SQL row lock across await; exact
      // stored object/state identity is its equivalent compare-and-set fence.
      if (this.campaigns.get(id) !== campaign || this.lifecycle.get(id) !== expected) return false;
      if (!ready) throw new CampaignMediaAssetUnavailableError();
    }
    this.lifecycle.set(id, next);
    if (command === 'start') this.campaigns.set(id, { ...this.campaigns.get(id)!, enrolledInstanceIds: [...enrolled] });
    if (command === 'start') this.startOrder.set(id, ++this.nextStartOrder);
    this.recordLifecycleWebhook(id, expected, next, command);
    return true;
  }

  async startIdempotent(
    id: string,
    key: string,
    enrolled: readonly string[] = [],
  ): Promise<'started' | 'missing' | 'conflict'> {
    if (!this.lifecycle.has(id)) return 'missing';
    const campaign = this.campaigns.get(id);
    if (campaign && campaignHasMedia(campaign)) {
      if (!campaignMediaDispatchEnabled()) return 'conflict';
      const state = this.lifecycle.get(id);
      const priorKey = this.startKeys.get(id);
      if (state !== 'draft' && priorKey !== key) return 'conflict';
      if (!(await this.campaignMediaDispatchReady())) throw new CampaignMediaStorageUnavailableError();
      const ready = await campaignMediaReferencesReady(campaign, (mediaId) => this.getCampaignMedia(mediaId));
      if (
        this.campaigns.get(id) !== campaign ||
        this.lifecycle.get(id) !== state ||
        this.startKeys.get(id) !== priorKey
      )
        return 'conflict';
      if (!ready) throw new CampaignMediaAssetUnavailableError();
    }
    if (this.startKeys.get(id) === key) return 'started';
    if (this.lifecycle.get(id) !== 'draft') return 'conflict';
    this.lifecycle.set(id, 'running');
    this.campaigns.set(id, { ...this.campaigns.get(id)!, enrolledInstanceIds: [...enrolled] });
    this.startOrder.set(id, ++this.nextStartOrder);
    this.startKeys.set(id, key);
    this.recordLifecycleWebhook(id, 'draft', 'running', 'start');
    return 'started';
  }

  async enrollSender(id: string, instanceId: string): Promise<boolean> {
    const campaign = this.campaigns.get(id);
    if (!campaign || !['running', 'paused'].includes(this.lifecycle.get(id) ?? '')) return false;
    if (campaign.participatingInstances !== 'all' && !campaign.participatingInstances.includes(instanceId))
      return false;
    this.campaigns.set(id, {
      ...campaign,
      enrolledInstanceIds: [...new Set([...(campaign.enrolledInstanceIds ?? []), instanceId])],
    });
    return true;
  }

  private recordLifecycleWebhook(
    id: string,
    previousState: CampaignState,
    state: CampaignState,
    command: CampaignCommand,
  ) {
    const name = lifecycleWebhookEvents[command];
    if (!name || !this.campaigns.get(id)?.webhook) return;
    const event: CampaignWebhookEvent = {
      id: randomUUID(),
      campaignId: id,
      event: name,
      occurredAt: new Date().toISOString(),
      data: { previousState, state },
    };
    this.webhookEvents.set(key(id, event.id), copy(event));
  }

  async importRecipients(request: CampaignIdempotencyRecord, rows: CampaignRecipient[]) {
    const id = key(request.campaignId, request.operation, request.key);
    const previous = this.requests.get(id);
    if (previous) return previous.requestFingerprint === request.requestFingerprint ? 'imported' : 'conflict';
    const merged = mergeImportRows(rows);
    // No await between receipt and writes in the reference adapter.
    for (const row of merged) {
      const recipientKey = key(row.campaignId, row.phone);
      const old = this.recipients.get(recipientKey);
      this.recipients.set(
        recipientKey,
        copy({
          ...old,
          ...row,
          ...(row.location === null && old?.location ? { location: old.location } : {}),
          ...(old?.timezoneSource === 'provided' &&
          (row.timezoneSource === 'phone-prefix' || row.timezoneSource === 'unknown')
            ? { timezone: old.timezone, timezoneSource: old.timezoneSource }
            : {}),
          sources: [...new Set([...(old?.sources ?? []), ...row.sources])],
          variables: { ...old?.variables, ...row.variables },
          variableOrigins: { ...old?.variableOrigins, ...row.variableOrigins },
        }),
      );
    }
    this.requests.set(id, copy(request));
    return 'imported';
  }

  async resolveRecipientDefaults(value: CampaignRecipient): Promise<CampaignRecipient> {
    const id = key(value.campaignId, value.phone);
    const previous = this.recipients.get(id);
    const resolved = copy({
      ...value,
      ...previous,
      sources: [...new Set([...(previous?.sources ?? []), ...value.sources])],
      variables: {
        ...value.variables,
        ...Object.fromEntries(Object.entries(previous?.variables ?? {}).filter(([, text]) => text.trim())),
      },
      variableOrigins: {
        ...value.variableOrigins,
        ...Object.fromEntries(
          Object.entries(previous?.variables ?? {})
            .filter(([, text]) => text.trim())
            .map(([name]) => [name, previous?.variableOrigins?.[name] ?? 'unknownStored']),
        ),
      },
    });
    this.recipients.set(id, resolved);
    return copy(resolved);
  }

  async upsertRecipient(value: CampaignRecipient) {
    const id = key(value.campaignId, value.phone);
    const previous = this.recipients.get(id);
    this.recipients.set(
      id,
      copy({
        ...previous,
        ...value,
        ...(value.location === null && previous?.location ? { location: previous.location } : {}),
        ...(previous?.timezoneSource === 'provided' &&
        (value.timezoneSource === 'phone-prefix' || value.timezoneSource === 'unknown')
          ? { timezone: previous.timezone, timezoneSource: previous.timezoneSource }
          : {}),
        sources: [...new Set([...(previous?.sources ?? []), ...value.sources])],
        variables: { ...previous?.variables, ...value.variables },
        variableOrigins: { ...previous?.variableOrigins, ...value.variableOrigins },
      }),
    );
  }

  async listRecipients(campaignId: string) {
    return copy([...this.recipients.values()].filter((row) => row.campaignId === campaignId));
  }

  async recordRetroMatch(value: CampaignSendRecord) {
    if (value.state !== 'sent' || value.source !== 'retro-matched' || !value.messageId) return false;
    const definition = this.campaigns.get(value.campaignId);
    if (
      value.mediaReferenceId !== undefined ||
      value.mediaSha256 !== undefined ||
      (definition && campaignHasMedia(definition))
    )
      return false;
    if (this.sends.has(value.id)) return false;
    if (
      [...this.sends.values()].some(
        (row) => row.campaignId === value.campaignId && row.phone === value.phone && row.state !== 'released',
      )
    )
      return false;
    const recipientKey = key(value.campaignId, value.phone);
    if (!this.recipients.has(recipientKey)) {
      this.recipients.set(recipientKey, {
        campaignId: value.campaignId,
        phone: value.phone,
        sources: ['imported'],
        variables: {},
      });
    }
    this.sends.set(value.id, copy(value));
    return true;
  }

  async reserve(value: CampaignSendRecord, expectedContentRevision?: string | null) {
    if (value.state !== 'reserved' || this.sends.has(value.id)) return false;
    const definition = this.campaigns.get(value.campaignId);
    if (
      !campaignMediaDispatchEnabled() &&
      (value.mediaReferenceId !== undefined ||
        value.mediaSha256 !== undefined ||
        (definition && campaignHasMedia(definition)))
    )
      return false;
    if (
      value.mediaReferenceId !== undefined ||
      value.mediaSha256 !== undefined ||
      (definition && campaignHasMedia(definition))
    ) {
      if (
        !definition ||
        expectedContentRevision === undefined ||
        this.lifecycle.get(value.campaignId) !== 'running' ||
        !campaignSendRevisionKnown(definition, value)
      )
        return false;
      const template = campaignTemplateForSend(definition, value);
      if (!template) return false;
      const expected = template.media;
      if (expected || value.mediaReferenceId !== undefined || value.mediaSha256 !== undefined) {
        if (
          !expected ||
          expected.id !== value.mediaReferenceId ||
          expected.sha256 !== value.mediaSha256 ||
          !(await this.campaignMediaDispatchReady()) ||
          !sameCampaignMediaReference(expected, await this.getCampaignMediaReference(expected.id)) ||
          this.campaigns.get(value.campaignId) !== definition
        )
          return false;
      }
    }
    if (expectedContentRevision !== undefined) {
      const current = this.campaigns.get(value.campaignId);
      if (
        !current ||
        this.lifecycle.get(value.campaignId) !== 'running' ||
        (current.contentRevision ?? null) !== expectedContentRevision ||
        (value.contentRevision ?? null) !== expectedContentRevision
      )
        return false;
    }
    if (this.suppressions.has(value.phone)) return false;
    if (
      [...this.sends.values()].some(
        (row) => row.campaignId === value.campaignId && row.phone === value.phone && row.state !== 'released',
      )
    )
      return false;
    this.sends.set(value.id, copy(value));
    return true;
  }

  async transition(id: string, expected: SendState, next: SendState, at: string, messageId?: string) {
    const row = this.sends.get(id);
    if (!row || row.state !== expected || !(sendTransitions[expected] as readonly SendState[]).includes(next))
      return false;
    if (row.messageId && messageId && row.messageId !== messageId) return false;
    const updated = {
      ...row,
      state: next,
      updatedAt: at,
      messageId: row.messageId ?? messageId,
      ...(next === 'sent' ? { sentAt: row.sentAt ?? at } : {}),
      ...(next === 'delivered' ? { deliveredAt: row.deliveredAt ?? at } : {}),
      ...(next === 'read' ? { readAt: row.readAt ?? at } : {}),
    };
    this.sends.set(id, updated);
    const name = sendWebhookEvents[next];
    if (name && this.campaigns.get(row.campaignId)?.webhook) {
      const event: CampaignWebhookEvent = {
        id: 'send:' + id + ':' + next,
        campaignId: row.campaignId,
        event: name,
        occurredAt: at,
        data: updated,
      };
      this.webhookEvents.set(key(event.campaignId, event.id), copy(event));
    }
    return true;
  }

  async reconcileQueueFailure(id: string, queueId: string, at: string): Promise<boolean> {
    const row = this.sends.get(id);
    if (!row || row.state !== 'uncertain' || row.queueId !== queueId) return false;
    const updated: CampaignSendRecord = { ...row, state: 'failed', updatedAt: at };
    this.sends.set(id, updated);
    if (this.campaigns.get(row.campaignId)?.webhook) {
      const event: CampaignWebhookEvent = {
        id: 'send:' + id + ':failed',
        campaignId: row.campaignId,
        event: sendWebhookEvents.failed!,
        occurredAt: at,
        data: updated,
      };
      this.webhookEvents.set(key(event.campaignId, event.id), copy(event));
    }
    return true;
  }

  async findQueuedSend(instanceId: string, queueId: string) {
    return copy([...this.sends.values()].find((row) => row.instanceId === instanceId && row.queueId === queueId));
  }

  async recordQueueAdmission(id: string, queueId: string, at: string): Promise<boolean> {
    const row = this.sends.get(id);
    if (
      !queueId ||
      !row ||
      row.state !== 'dispatching' ||
      row.mediaReferenceId !== undefined ||
      row.mediaSha256 !== undefined
    )
      return false;
    const campaign = this.campaigns.get(row.campaignId);
    if (
      campaign &&
      campaignHasMedia(campaign) &&
      (!campaignMediaDispatchEnabled() || !campaignQueuedTextEligible(campaign, row))
    )
      return false;
    this.sends.set(id, { ...row, state: 'uncertain', queueId, updatedAt: at });
    return true;
  }

  async listSends(campaignId: string) {
    return copy([...this.sends.values()].filter((row) => row.campaignId === campaignId));
  }

  async saveReply(value: CampaignReply) {
    const id = key(value.campaignId, value.instanceId, value.messageId);
    if (this.replies.has(id)) return false;
    this.replies.set(id, copy(value));
    if (value.direction === 'inbound' && this.campaigns.get(value.campaignId)?.webhook) {
      const send = [...this.sends.values()].find(
        (row) =>
          row.campaignId === value.campaignId && row.phone === value.phone && row.instanceId === value.instanceId,
      );
      const event: CampaignWebhookEvent = {
        id: 'reply:' + id,
        campaignId: value.campaignId,
        event: 'recipient.reply_received',
        occurredAt: value.createdAt,
        data: { ...value, language: send?.language ?? null },
      };
      this.webhookEvents.set(key(event.campaignId, event.id), copy(event));
    }
    return true;
  }

  async listReplies(campaignId: string) {
    return copy([...this.replies.values()].filter((row) => row.campaignId === campaignId));
  }

  async getOwnerResidence() {
    return this.ownerResidence ? copy(this.ownerResidence) : undefined;
  }

  async saveOwnerResidence(value: OwnerResidenceSetting) {
    const parsed = parseOwnerResidence(value);
    if (!parsed) throw new Error('Invalid owner residence');
    this.ownerResidence = copy(parsed);
  }

  async getOptOutSentences() {
    return copy(this.optOutSentences ?? defaultOptOutSentences());
  }

  async saveOptOutSentences(value: Record<string, string[]>) {
    this.optOutSentences = copy(value);
  }

  async optOut(value: CampaignOptOut) {
    if (value.instanceId && value.messageId && value.evidenceAt) {
      const evidenceId = key(value.instanceId, value.messageId);
      if (!this.optOutEvidence.has(evidenceId))
        this.optOutEvidence.set(evidenceId, {
          instanceId: value.instanceId,
          messageId: value.messageId,
          phone: value.phone,
          optedOutAt: value.evidenceAt,
        });
    }
    if (this.suppressions.has(value.phone)) return;
    this.suppressions.set(value.phone, copy(value));
    for (const campaign of this.campaigns.values()) {
      if (!campaign.webhook) continue;
      const recipient = this.recipients.get(key(campaign.id, value.phone));
      const send = [...this.sends.values()]
        .filter((row) => row.campaignId === campaign.id && row.phone === value.phone && row.state !== 'released')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (!recipient && !send && campaign.id !== value.sourceCampaignId) continue;
      const event: CampaignWebhookEvent = {
        id: 'opt-out:' + value.phone,
        campaignId: campaign.id,
        event: 'recipient.opt_out',
        occurredAt: value.optedOutAt,
        data: { ...value, instanceId: send?.instanceId ?? null, language: send?.language ?? null },
      };
      this.webhookEvents.set(key(campaign.id, event.id), copy(event));
    }
  }

  async listOptOutEvidence(instanceId: string) {
    return copy([...this.optOutEvidence.values()].filter((row) => row.instanceId === instanceId));
  }

  async getOptOut(phone: string) {
    return copy(this.suppressions.get(phone));
  }

  async recordIdempotency(value: CampaignIdempotencyRecord) {
    const id = key(value.campaignId, value.operation, value.key);
    const existing = this.requests.get(id);
    if (existing && existing.requestFingerprint !== value.requestFingerprint) {
      throw new Error('Idempotency key reused with different request');
    }
    if (!existing) this.requests.set(id, copy(value));
    return copy(this.requests.get(id)!);
  }
}
