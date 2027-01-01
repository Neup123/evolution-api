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
