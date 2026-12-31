/** Campaign-owned records. Core instance and message references are opaque IDs. */
export type CampaignId = string;
export type InstanceId = string;
export type NormalizedPhone = string;

export type AudienceSource = 'imported' | 'contacts' | 'inbound-trigger';
export type AudienceSelection = {
  sources: readonly AudienceSource[];
  combine: 'AND' | 'OR';
};

export type RoutingRule = {
  dimension: 'language' | 'region';
  recipientValue: string;
  senderValue: string;
  enforcement: 'prefer' | 'mandatory';
};

export interface CampaignButton {
  id: string;
  label: string;
}

export interface CampaignTemplate {
  text: string;
  /** Whether a plain-text URL should generate a preview card. */
  linkPreview?: boolean;
  optOutLine?: string;
  buttons?: readonly CampaignButton[];
}

/** Stable IDs are persisted in markings; labels and colors are display configuration. */
export interface CampaignOutcomeStatus {
  id: string;
  name: string;
  color: string;
  countsAsSuccess: boolean;
  labelId?: string;
}

export const defaultOutcomeStatuses: readonly CampaignOutcomeStatus[] = [
  { id: 'successful', name: 'Successful', color: '#15803d', countsAsSuccess: true },
  { id: 'not-successful', name: 'Not successful', color: '#b91c1c', countsAsSuccess: false },
  { id: 'needs-follow-up', name: 'Needs follow-up', color: '#b45309', countsAsSuccess: false },
  { id: 'pending', name: 'Pending', color: '#64748b', countsAsSuccess: false },
  { id: 'not-relevant', name: 'Not relevant', color: '#475569', countsAsSuccess: false },
];

/** The workflow default is always available, even in a legacy custom status list. */
export function effectiveOutcomeStatuses(campaign: Pick<CampaignDefinition, 'outcomeStatuses'>) {
  const statuses = campaign.outcomeStatuses ?? defaultOutcomeStatuses;
  if (statuses.some((status) => status.id === 'needs-follow-up')) return statuses;
  return [...statuses, defaultOutcomeStatuses.find((status) => status.id === 'needs-follow-up')!];
}

export interface CampaignOutcomeChange {
  id: string;
  campaignId: CampaignId;
  phone: NormalizedPhone;
  previousStatusId: string | null;
  statusId: string;
  note?: string;
  markedBy: string;
  markedAt: string;
}

/** Internal configuration; the signing secret must never be serialized in public responses. */
export interface CampaignWebhookConfiguration {
  targetUrl: string;
  signingSecret: string;
}

export interface CampaignDefinition {
  id: CampaignId;
  name: string;
  startDate?: string;
  endDate?: string;
  sendingWindow?: { startHour: number; endHour: number };
  outcomeStatuses?: readonly CampaignOutcomeStatus[];
  webhook?: CampaignWebhookConfiguration;
  inboundTrigger?: {
    delayMinutes: number;
    existing: boolean;
    newRecipients: boolean;
    messageMode?: 'same' | 'different' | 'none';
    templates?: Readonly<Record<string, CampaignTemplate>>;
  };
  audience: AudienceSelection;
  templates: Readonly<Record<string, CampaignTemplate>>;
  variableDefaults: Readonly<Record<string, string>>;
  fallbackLanguage: string;
  participatingInstances: 'all' | readonly InstanceId[];
  /** Immutable start snapshot, extended only by an explicit operator action. */
  enrolledInstanceIds?: readonly InstanceId[];
  defaultDailyCap: number;
  /** Optional rolling-hour cap per sender; omitted inherits the number policy. */
  hourlyCap?: number;
  /** Optional per-sender campaign ramp, further restricted by number limits. */
  warmup?: import('../utils/outreach-warmup').OutreachWarmup;
  /** Optional parent: only send a follow-up when its recipient has not replied. */
  followUpOfCampaignId?: string;
  optOutPausePercent?: number;
  routingRules: readonly RoutingRule[];
  cooldownDays: number;
  optOutKeywords: Readonly<Record<string, readonly string[]>>;
  optOutLines?: Readonly<Record<string, string>>;
}

/** Unique persistence key: (campaignId, phone). Preview never writes this record's assignment. */
export interface CampaignRecipient {
  campaignId: CampaignId;
  phone: NormalizedPhone;
  sources: readonly AudienceSource[];
  explicitLanguage?: string;
  variables: Readonly<Record<string, string>>;
  variableOrigins?: Readonly<Record<string, 'custom' | 'database' | 'default' | 'unknownStored'>>;
  timezone?: string;
  location?: { latitude: number; longitude: number } | null;
  country?: string | null;
  timezoneSource?: 'phone-prefix' | 'provided' | 'unknown';
}

/**
 * A durable reservation precedes any transport attempt.
 * An uncertain outcome must never be treated as an unsent message.
 * Only the dispatch service may advance the send state.
 */
export const sendTransitions = {
  reserved: ['dispatching', 'released'],
  // Release only when the dispatcher knows transport has not been invoked.
  dispatching: ['sent', 'uncertain', 'failed', 'released'],
  uncertain: ['sent'],
  sent: ['delivered', 'read', 'replied'],
  delivered: ['read', 'replied'],
  read: ['replied'],
  replied: [],
  failed: [],
  released: [],
} as const;

export type SendState = keyof typeof sendTransitions;

export const sendWebhookEvents: Partial<Record<SendState, string>> = {
  sent: 'recipient.sent',
  failed: 'recipient.failed',
  delivered: 'recipient.delivered',
  read: 'recipient.read',
};

export interface CampaignSendRecord {
  id: string;
  campaignId: CampaignId;
  phone: NormalizedPhone;
  instanceId: InstanceId;
  language: string;
  state: SendState;
  messageId?: string;
  queueId?: string;
  source?: 'retro-matched' | 'inbound-trigger';
  /** Time the transport acknowledgement was confirmed, not the reservation time. */
  sentAt?: string;
  deliveredAt?: string;
  readAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CampaignReply {
  id: string;
  campaignId: CampaignId;
  phone: NormalizedPhone;
  instanceId: InstanceId;
  messageId: string;
  direction: 'inbound' | 'outbound';
  text: string;
  createdAt: string;
}

/** Immutable inbound evidence, keyed by receiving instance and provider message ID. */
export interface CampaignOptOutEvidence {
  instanceId: InstanceId;
  messageId: string;
  phone: NormalizedPhone;
  optedOutAt: string;
}

/** Global suppression survives campaign deletion. */
export interface CampaignOptOut {
  phone: NormalizedPhone;
  optedOutAt: string;
  instanceId?: InstanceId;
  messageId?: string;
  evidenceAt?: string;
  sourceCampaignId?: CampaignId;
}

/** Unique persistence key: (campaignId, operation, key). */
export interface CampaignIdempotencyRecord {
  campaignId: CampaignId;
  operation: 'import' | 'start';
  key: string;
  requestFingerprint: string;
  result: unknown;
}

/** Durable campaign webhook outbox entry; no destination credentials are stored here. */
export interface CampaignWebhookEvent {
  id: string;
  campaignId: CampaignId;
  event: string;
  occurredAt: string;
  data: unknown;
}

/** Sanitized delivery observations; never store HTTP headers, bodies or credentials. */
export interface CampaignWebhookAttempt {
  id: string;
  campaignId: CampaignId;
  eventId: string;
  attemptedAt: string;
  statusCode: number | null;
  error: 'network' | 'timeout' | 'http' | null;
}

export interface CampaignWebhookClaim {
  event: CampaignWebhookEvent;
  token: string;
}

export type CampaignWebhookDeliveryResult = 'delivered' | 'failed' | 'disabled';
