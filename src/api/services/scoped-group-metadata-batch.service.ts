import { requireHistoryMembership } from '@utils/group-history-control';

export const maxScopedGroupMetadataBatch = 20;
export const scopedGroupMetadataJidPattern = '^\\d+(?:-\\d+)?@g\\.us$';
export const maxScopedGroupMetadataJidLength = 100;
export const maxScopedGroupSubjectLength = 512;

// Match the existing owner-scoped group metadata cache freshness contract.
// This is an upper bound on admission evidence, not a provider membership
// guarantee; the fresh complete result must independently prove membership.
const groupCacheMaxAgeMs = 3600000;
const groupJid = new RegExp(scopedGroupMetadataJidPattern);
const observedMemberJid = /^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/;
const currentOwnerJid = /^\d+@(s\.whatsapp\.net|lid)$/;

type GroupSummary = {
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

export type ScopedGroupMetadataBatchResult = {
  groups: GroupSummary[];
  errors: { jid: string }[];
  truncated: { jid: string }[];
  missing: string[];
};

const failures = {
  group_batch_invalid_request: {
    status: 400,
    message: 'Select one to twenty distinct full WhatsApp group JIDs.',
  },
  group_batch_unavailable: {
    status: 400,
    message: 'The current account or group metadata lookup is unavailable.',
  },
  group_membership_unproven: {
    status: 409,
    message:
      'Current account membership evidence is unavailable for one or more selected groups. Refresh an authorized group detail first.',
  },
  group_batch_unverified: {
    status: 400,
    message: 'The native group batch response could not be verified. No group details were returned.',
  },
} as const;

export type ScopedGroupBatchErrorCode = keyof typeof failures;

export class ScopedGroupBatchError extends Error {
  readonly status: (typeof failures)[ScopedGroupBatchErrorCode]['status'];

  constructor(readonly code: ScopedGroupBatchErrorCode) {
    super(failures[code].message);
    this.name = 'ScopedGroupBatchError';
    this.status = failures[code].status;
  }
}

export function scopedGroupBatchPublicError(error: unknown) {
  const code =
    error instanceof ScopedGroupBatchError && Object.prototype.hasOwnProperty.call(failures, error.code)
      ? error.code
      : 'group_batch_unavailable';
  const failure = failures[code];
  return {
    status: failure.status,
    error: failure.status === 409 ? 'Conflict' : 'Bad Request',
    message: [{ code, message: failure.message, retryable: false }],
  };
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const validGroupJid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= maxScopedGroupMetadataJidLength &&
  !/\s/.test(value) &&
  groupJid.test(value);
const nonnegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

// The already-reviewed canonical group identity is shared by the dedicated
// community count read; no bare ID, suffix inference or alternate identity.
export const isScopedGroupMetadataJid = validGroupJid;

function groupBatchRequest(data: unknown): string[] {
  if (
    !record(data) ||
    Object.keys(data).length !== 1 ||
    !Object.prototype.hasOwnProperty.call(data, 'jids') ||
    !Array.isArray(data.jids) ||
    data.jids.length < 1 ||
    data.jids.length > maxScopedGroupMetadataBatch ||
    !Array.from(data.jids).every(validGroupJid) ||
    new Set(data.jids).size !== data.jids.length
  )
    throw new ScopedGroupBatchError('group_batch_invalid_request');
  return [...data.jids];
}

function admittedMember(member: unknown): member is { id: string } & Record<string, unknown> {
  return (
    record(member) &&
    !member.error &&
    member.joinRequestPending !== true &&
    typeof member.id === 'string' &&
    !/\s/.test(member.id) &&
    observedMemberJid.test(member.id)
  );
}

function hasSelfMembership(metadata: Record<string, unknown>, selfIds: readonly string[]): boolean {
  if (
    !Array.isArray(metadata.participants) ||
    metadata.joinRequestPending === true ||
    metadata.groupJoinContext === true
  )
    return false;
  // A failed/awaiting-approval participant is not an admitted member.
  const admitted = metadata.participants.filter(admittedMember).map((member) => ({ id: member.id }));
  try {
    requireHistoryMembership(admitted, selfIds, false);
    return true;
  } catch {
    return false;
  }
}

function cachedMembership(
  cached: unknown,
  jid: string,
  ownerJid: string,
  selfIds: readonly string[],
  now: number,
): boolean {
  if (
    !record(cached) ||
    cached.owner !== ownerJid ||
    !nonnegativeInteger(cached.timestamp) ||
    cached.timestamp === 0 ||
    cached.timestamp > now ||
    now - cached.timestamp > groupCacheMaxAgeMs ||
    !record(cached.data) ||
    cached.data.id !== jid
  )
    return false;
  return hasSelfMembership(cached.data, selfIds);
}

/** Additional private cache provenance for administrator-scoped community
 * reads. The older member-scoped group batch continues to use its existing
 * cache contract. A per-service nonce prevents restart/generation reuse. */
export type ScopedCommunityAdminCacheOwner = Readonly<{
  nonce: string;
  generation: number;
  instanceId: string;
  ownerJid: string;
  selfLid: string | null;
}>;

function normalizedSelfMember(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 100 && !/\s/.test(value) && observedMemberJid.test(value)
    ? value.replace(/:\d+@/, '@')
    : undefined;
}

function exactSelfMembers(values: readonly string[]): Set<string> | undefined {
  if (!Array.isArray(values) || values.length < 1 || values.length > 2) return undefined;
  const self = new Set<string>();
  for (const value of values) {
    const member = normalizedSelfMember(value);
    if (!member) return undefined;
    self.add(member);
  }
  return self;
}

const absentOrFalse = (value: unknown) => value == null || value === false;
const maxCommunityAdminProofMembers = 50000; // Exact native group batch participant bound.

/** A positive administrator/creator role on an exact current self identity,
 * not group ownership inferred from an owner field or an invitation preview.
 * The reviewed group metadata parser carries the participant-completeness
 * marker and pending/error fields. The separate native <community> parser
 * omits those markers, so its ambiguous shape cannot prove this authority.
 */
export function hasCurrentCommunityAdmin(metadata: unknown, parentJid: string, selfIds: readonly string[]): boolean {
  try {
    const self = exactSelfMembers(selfIds);
    if (
      !self ||
      !validGroupJid(parentJid) ||
      !record(metadata) ||
      !['id', 'isCommunity', 'isCommunityAnnounce', 'missingParticipantIdentification', 'participants'].every((key) =>
        Object.prototype.hasOwnProperty.call(metadata, key),
      ) ||
      metadata.id !== parentJid ||
      metadata.isCommunity !== true ||
      metadata.isCommunityAnnounce !== false ||
      metadata.linkedParent != null ||
      metadata.missingParticipantIdentification !== false ||
      !absentOrFalse(metadata.joinRequestPending) ||
      !absentOrFalse(metadata.groupJoinContext) ||
      !Array.isArray(metadata.participants) ||
      metadata.participants.length > maxCommunityAdminProofMembers
    )
      return false;
    const matched: { id: string; admin: 'admin' | 'superadmin' }[] = [];
    const seen = new Set<string>();
    for (const participant of metadata.participants) {
      if (!record(participant)) continue;
      const member = normalizedSelfMember(participant.id);
      if (!member || !self.has(member)) continue;
      // Do not let a conflicting same-account row or a pending/failed add
      // resolve as a current admin merely because some other row says so.
      if (
        seen.has(member) ||
        !Object.prototype.hasOwnProperty.call(participant, 'id') ||
        !Object.prototype.hasOwnProperty.call(participant, 'admin') ||
        !admittedMember(participant) ||
        participant.error != null ||
        !absentOrFalse(participant.joinRequestPending) ||
        (participant.admin !== 'admin' && participant.admin !== 'superadmin')
      )
        return false;
      seen.add(member);
      matched.push({ id: member, admin: participant.admin });
    }
    requireHistoryMembership(matched, [...self], true);
    return true;
  } catch {
    return false;
  }
}

function sameAdminCacheOwner(value: unknown, expected: ScopedCommunityAdminCacheOwner): boolean {
  if (
    !record(value) ||
    typeof expected?.nonce !== 'string' ||
    !expected.nonce ||
    expected.nonce.length > 128 ||
    /\s/.test(expected.nonce) ||
    !nonnegativeInteger(expected.generation) ||
    typeof expected.instanceId !== 'string' ||
    !expected.instanceId ||
    expected.instanceId.length > 128 ||
    /\s/.test(expected.instanceId) ||
    typeof expected.ownerJid !== 'string' ||
    expected.ownerJid.length > 100 ||
    /\s/.test(expected.ownerJid) ||
    !currentOwnerJid.test(expected.ownerJid) ||
    (expected.selfLid !== null && (!normalizedSelfMember(expected.selfLid) || !expected.selfLid.endsWith('@lid')))
  )
    return false;
  const keys = ['nonce', 'generation', 'instanceId', 'ownerJid', 'selfLid'] as const;
  if (Reflect.ownKeys(value).length !== keys.length) return false;
  return keys.every((key) => {
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field?.enumerable === true && 'value' in field && field.value === expected[key];
  });
}

/** Existing owner/time/scoped membership checks plus a positive cached
 * current admin and exact physical provider owner/generation marker. Older
 * unmarked cache entries remain usable by the old batch, not by this read. */
export function hasScopedCachedCommunityAdmin(
  cached: unknown,
  parentJid: string,
  ownerJid: string,
  selfIds: readonly string[],
  expected: ScopedCommunityAdminCacheOwner,
  now = Date.now(),
): boolean {
  try {
    if (
      !nonnegativeInteger(now) ||
      now === 0 ||
      !record(cached) ||
      !Object.prototype.hasOwnProperty.call(cached, 'nativeOwnerScope') ||
      !expected ||
      expected.ownerJid !== ownerJid ||
      !sameAdminCacheOwner(cached.nativeOwnerScope, expected)
    )
      return false;
    const self = exactSelfMembers(selfIds);
    const expectedSelf = exactSelfMembers([
      expected.ownerJid,
      ...(expected.selfLid === null ? [] : [expected.selfLid]),
    ]);
    if (!self || !expectedSelf || self.size !== expectedSelf.size || [...self].some((id) => !expectedSelf.has(id)))
      return false;
    return (
      cachedMembership(cached, parentJid, ownerJid, selfIds, now) &&
      hasCurrentCommunityAdmin(cached.data, parentJid, selfIds)
    );
  } catch {
    return false;
  }
}

function safeSubject(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maxScopedGroupSubjectLength &&
    [...value].every((char) => {
      const code = char.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
  );
}

function observedGroupSize(metadata: Record<string, unknown>): number | undefined {
  if (
    !nonnegativeInteger(metadata.size) ||
    metadata.size === 0 ||
    !Array.isArray(metadata.participants) ||
    metadata.size < metadata.participants.length
  )
    return undefined;
  // The exact native parser defaults absent size to participants.length.
  // A larger consistent size proves a native explicit count; an equal size
  // is trustworthy as an observed complete list only without missing IDs.
  const members = metadata.participants.filter(admittedMember).map((member) => member.id.replace(/:\d+@/, '@'));
  const completeObservedList =
    metadata.missingParticipantIdentification === false &&
    members.length === metadata.participants.length &&
    new Set(members).size === members.length;
  return metadata.size > metadata.participants.length || completeObservedList ? metadata.size : undefined;
}

function groupSummary(metadata: Record<string, unknown>, id: string): GroupSummary {
  // Do not return or serialize native GroupMetadata. It contains participants,
  // owner/contact identities, invite credentials and arbitrary other fields.
  const size = observedGroupSize(metadata);
  return {
    id,
    ...(safeSubject(metadata.subject) ? { subject: metadata.subject } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(typeof metadata.announce === 'boolean' ? { announce: metadata.announce } : {}),
    ...(typeof metadata.restrict === 'boolean' ? { restrict: metadata.restrict } : {}),
    ...(typeof metadata.isCommunity === 'boolean' ? { isCommunity: metadata.isCommunity } : {}),
    ...(typeof metadata.isCommunityAnnounce === 'boolean' ? { isCommunityAnnounce: metadata.isCommunityAnnounce } : {}),
    ...(typeof metadata.joinApprovalMode === 'boolean' ? { joinApprovalMode: metadata.joinApprovalMode } : {}),
    // Native defaults missing addressing mode to PN; only explicit LID is proven.
    ...(metadata.addressingMode === 'lid' ? { addressingMode: 'lid' } : {}),
    ...(nonnegativeInteger(metadata.ephemeralDuration) ? { ephemeralDuration: metadata.ephemeralDuration } : {}),
  };
}

type Category =
  | { kind: 'groups'; summary: GroupSummary }
  | { kind: 'errors' }
  | { kind: 'truncated' }
  | { kind: 'missing' };

/** Provider result categories must account for each selected JID once. Never
 * expose unexpected targets or turn incomplete/failed metadata into success. */
export function projectScopedGroupBatch(
  raw: unknown,
  jids: readonly string[],
  selfIds: readonly string[],
): ScopedGroupMetadataBatchResult {
  const invalid = () => new ScopedGroupBatchError('group_batch_unverified');
  if (
    !record(raw) ||
    !record(raw.groups) ||
    !Array.isArray(raw.errors) ||
    !Array.isArray(raw.truncated) ||
    !Array.isArray(raw.missing)
  )
    throw invalid();

  const requested = new Set(jids);
  if (
    !jids.length ||
    jids.length > maxScopedGroupMetadataBatch ||
    requested.size !== jids.length ||
    !Array.from(jids).every(validGroupJid)
  )
    throw invalid();
  const categories = new Map<string, Category>();
  const add = (jid: unknown, category: Category) => {
    if (!validGroupJid(jid) || !requested.has(jid) || categories.has(jid)) throw invalid();
    categories.set(jid, category);
  };

  for (const [jid, metadata] of Object.entries(raw.groups)) {
    if (!record(metadata) || metadata.id !== jid || !Array.isArray(metadata.participants)) throw invalid();
    // A cached prior member can have left. A fresh complete result must still
    // show the exact connected account. Never expose a nonmember's metadata.
    if (!hasSelfMembership(metadata, selfIds)) add(jid, { kind: 'errors' });
    else add(jid, { kind: 'groups', summary: groupSummary(metadata, jid) });
  }
  for (const error of raw.errors) {
    if (!record(error) || typeof error.status !== 'string' || !error.status.length) throw invalid();
    add(error.jid, { kind: 'errors' }); // no raw provider code/message
  }
  for (const truncated of raw.truncated) {
    if (!record(truncated) || !nonnegativeInteger(truncated.size)) throw invalid();
    // No fresh full membership proof in a truncated result. Expose only its
    // requested identity and incomplete category, not provider size/roster.
    add(truncated.jid, { kind: 'truncated' });
  }
  for (const missing of raw.missing) add(missing, { kind: 'missing' });
  if (categories.size !== jids.length) throw invalid();

  const result: ScopedGroupMetadataBatchResult = { groups: [], errors: [], truncated: [], missing: [] };
  for (const jid of jids) {
    const category = categories.get(jid);
    if (!category) throw invalid();
    switch (category.kind) {
      case 'groups':
        result.groups.push(category.summary);
        break;
      case 'errors':
        result.errors.push({ jid });
        break;
      case 'truncated':
        result.truncated.push({ jid });
        break;
      case 'missing':
        result.missing.push(jid);
        break;
    }
  }
  return result;
}

type GroupBatchDependencies = {
  ownerJid?: string;
  selfIds: readonly string[];
  current: () => boolean;
  readCache: (jid: string) => Promise<unknown>;
  fetch: (jids: string[]) => Promise<unknown>;
  now?: () => number;
};

/** One selected native read, never a global listing or arbitrary group lookup.
 * A local membership gate admits the entire list before calling the provider.
 * Native may learn existing username/LID mappings as part of its read; no
 * group mutation, invite, participant projection or local cache write here. */
export async function executeScopedGroupMetadataBatch(
  data: unknown,
  deps: GroupBatchDependencies,
): Promise<{ method: 'groupMetadataBatch'; result: ScopedGroupMetadataBatchResult }> {
  const jids = groupBatchRequest(data);
  const ownerJid = deps.ownerJid;
  const selfIds = [...deps.selfIds];
  const isCurrent = () => {
    try {
      return deps.current() === true;
    } catch {
      return false;
    }
  };
  if (
    !ownerJid ||
    /\s/.test(ownerJid) ||
    !currentOwnerJid.test(ownerJid) ||
    !selfIds.includes(ownerJid) ||
    !isCurrent()
  )
    throw new ScopedGroupBatchError('group_batch_unavailable');
  let caches: unknown[];
  try {
    caches = await Promise.all(jids.map((jid) => deps.readCache(jid)));
  } catch {
    throw new ScopedGroupBatchError(isCurrent() ? 'group_membership_unproven' : 'group_batch_unavailable');
  }
  if (!isCurrent()) throw new ScopedGroupBatchError('group_batch_unavailable');
  const now = (deps.now ?? Date.now)();
  if (!nonnegativeInteger(now) || now === 0) throw new ScopedGroupBatchError('group_batch_unavailable');
  if (!jids.every((jid, index) => cachedMembership(caches[index], jid, ownerJid, selfIds, now)))
    throw new ScopedGroupBatchError('group_membership_unproven');
  if (!isCurrent()) throw new ScopedGroupBatchError('group_batch_unavailable');

  let raw: unknown;
  try {
    raw = await deps.fetch([...jids]);
  } catch {
    throw new ScopedGroupBatchError('group_batch_unavailable');
  }
  if (!isCurrent()) throw new ScopedGroupBatchError('group_batch_unavailable');
  const result = projectScopedGroupBatch(raw, jids, selfIds);
  if (!isCurrent()) throw new ScopedGroupBatchError('group_batch_unavailable');
  return { method: 'groupMetadataBatch', result };
}
