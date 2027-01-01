export class BaileysInvokeDto {
  args?: unknown[];
}

export class BaileysNamedInvokeDto {
  [key: string]: unknown;
}

/** Exact Evolution archive primary row ID; never a caller-constructed WhatsApp key. */
export class BaileysStoredMessageReadDto {
  messageId: string;
}

export class BaileysMarkPlayedDto extends BaileysStoredMessageReadDto {}

export class BaileysReadStoredMessagesDto {
  messageIds: string[];
  perChat?: boolean;
}

/** Exact current stored incoming poll and explicit selection; [] clears the vote. */
export class BaileysPollVoteStoredDto extends BaileysStoredMessageReadDto {
  selectedOptions: string[];
}

/** One matching native vote submission, not delivery, ACK or an aggregate update. */
export type BaileysPollVoteStoredResponse = {
  method: 'pollVoteStored';
  result: {
    nativeMessageId: string;
    submitted: true;
    deliveryVerified: false;
  };
};

export type BaileysObservedMessageKey = {
  id: string;
  remoteJid: string;
  fromMe: boolean;
  participant?: string;
  remoteJidAlt?: string;
  participantAlt?: string;
  addressingMode?: 'pn' | 'lid';
  device?: number;
};

export type BaileysSafeInteractiveResponse =
  | { type: 'buttons' | 'template' | 'list'; id: string }
  | { type: 'native_flow'; name: 'quick_reply' | 'single_select'; id: string; version?: number }
  | { type: 'native_flow'; name: 'form_message' | 'galaxy_message'; version?: number; hasParsedResponse: boolean };

export type BaileysStoredInteractiveResult = {
  messageId: string;
  response: BaileysSafeInteractiveResponse | null;
  /** Verified matching outgoing archive row, never a native quote ID,
   * selected-option membership or a current-account attribution. */
  parentMessageId?: string;
};

export type BaileysMessageEvidence = {
  messageId: string;
  key: BaileysObservedMessageKey;
  playedAt: string | null;
  status: 'ERROR' | 'PENDING' | 'SERVER_ACK' | 'DELIVERY_ACK' | 'READ' | 'PLAYED' | 'FAILED' | 'EDITED' | null;
  archiveState: 'PROVISIONAL' | 'SERVER_ACCEPTED' | 'AUTHORITATIVE' | 'DELIVERED' | 'READ' | 'PLAYED' | 'FAILED' | null;
};

export type BaileysConnectionEvidence = {
  version: string;
  nativeSocketStatus: 'idle' | 'connecting' | 'open' | 'closing' | 'reconnecting' | 'closed' | 'destroyed' | null;
  sendReady: boolean;
  authStore: 'provider-files' | 'redis' | 'database' | null;
  nativeLifecycleEnabled: boolean | null;
  loginFailure: {
    kind:
      | 'logged-out'
      | 'temporarily-banned'
      | 'locked'
      | 'banned'
      | 'client-outdated'
      | 'bad-client'
      | 'server-error'
      | 'unknown';
    reason: number;
    expiresAt?: string;
  } | null;
  passkeyRequired: true | null;
};

/** Checked publication route support on this instance's reviewed provider.
 * Capability is independent of send readiness or a particular recipient.
 * pollAddOption describes poll creation with allowAddOption, not an archived
 * poll mutation. Missing/unsupported capability is omitted from the response. */
export type BaileysPublicationCapabilities = {
  checkedTextPoll: boolean;
  checkedEvent: boolean;
  pollAddOption: boolean;
};

/** Exact explicit group JIDs only; no implicit account-wide list or suffix inference. */
export class BaileysGroupMetadataBatchDto {
  jids: string[];
}

export type BaileysGroupMetadataSummary = {
  id: string;
  subject?: string;
  size?: number;
  announce?: boolean;
  restrict?: boolean;
  isCommunity?: boolean;
  isCommunityAnnounce?: boolean;
  joinApprovalMode?: boolean;
  addressingMode?: 'lid';
  ephemeralDuration?: number;
};

export type BaileysGroupMetadataBatchResponse = {
  method: 'groupMetadataBatch';
  result: {
    groups: BaileysGroupMetadataSummary[];
    errors: { jid: string }[];
    truncated: { jid: string }[];
    missing: string[];
  };
};

/** Current authenticated account only; no caller-supplied target or live switch. */
export type BaileysAccountSelfDiagnosticDto = Record<string, never>;

export type BaileysDefaultDisappearingModeEvidence = {
  duration: number;
  timestamp: number;
};

export type BaileysDefaultDisappearingModeResponse = {
  method: 'fetchDefaultDisappearingMode';
  result: BaileysDefaultDisappearingModeEvidence;
};

/** Observations only, not a local send limit, remaining amount or eligibility. */
export type BaileysNewChatThreadCapEvidence = {
  total_quota?: number;
  used_quota?: number;
  cycle_start_timestamp?: string;
  cycle_end_timestamp?: string;
  server_sent_timestamp?: string;
  capping_status?: 'NONE' | 'FIRST_WARNING' | 'SECOND_WARNING' | 'CAPPED';
  ote_status?: 'NOT_ELIGIBLE' | 'ELIGIBLE' | 'ACTIVE_IN_CURRENT_CYCLE' | 'EXHAUSTED';
  mv_status?: 'NOT_ELIGIBLE' | 'NOT_ACTIVE' | 'ACTIVE' | 'ACTIVE_UPGRADE_AVAILABLE';
};

export type BaileysNewChatThreadCapResponse = {
  method: 'fetchNewChatThreadCap';
  result: BaileysNewChatThreadCapEvidence;
};

/** Exact already-authorized parent community only; no hint or arbitrary child query. */
export class BaileysCommunitySubgroupCountsDto {
  parentJid: string;
}

export type BaileysCommunitySubgroupCount = {
  id: string;
  participantCount: number;
};

/** Actual reported rows for a bound native request, not a complete directory or membership proof. */
export type BaileysCommunitySubgroupCountsResponse = {
  method: 'communitySubgroupCounts';
  result: {
    parentJid: string;
    counts: BaileysCommunitySubgroupCount[];
  };
};

/** A self-account privacy exception category. Status means About, not Story audience. */
export type BaileysPrivacyExceptionCategory = 'last' | 'profile' | 'status' | 'groupadd';

export class BaileysPrivacyExceptionsDto {
  category: BaileysPrivacyExceptionCategory;
}

/** Version-backed observed primary IDs only; no active-setting or completeness claim. */
export type BaileysPrivacyExceptionsResponse = {
  method: 'fetchPrivacyExceptions';
  result: {
    category: BaileysPrivacyExceptionCategory;
    observedExceptionIds: string[];
  };
};

/** Current local owner scope only; no target or refresh/provider query. */
export type BaileysObservedStatusMutesDto = Record<string, never>;

export type BaileysObservedStatusMute = {
  id: string;
  muted: boolean;
};

/** Bounded retained actual event observations, not complete/current remote settings. */
export type BaileysObservedStatusMutesResponse = {
  method: 'getObservedStatusMutes';
  result: { observations: BaileysObservedStatusMute[] };
};
