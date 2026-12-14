export type ParticipantIdentifierType = 'phone-number' | 'lid' | 'unknown';

export interface NormalizedParticipantIdentity {
  id: string | null;
  username: string | null;
  lid: string | null;
  phoneNumber: string | null;
  phoneNumberDigits: string | null;
  canonicalJid: string | null;
  identifierType: ParticipantIdentifierType;
  identityResolved: boolean;
  resolutionReason: 'phone_number_available' | 'username_lid_only' | 'lid_only' | 'unresolved';
  participantDigits: string | null;
}

function jid(value: unknown, suffix: string) {
  return typeof value === 'string' && value.endsWith(suffix) ? value : null;
}

export function normalizeParticipantIdentity(
  participant: Record<string, unknown> | null | undefined,
  observedId?: string | null,
): NormalizedParticipantIdentity {
  const sourceId = typeof participant?.id === 'string' ? participant.id : null;
  const id = observedId ?? sourceId;
  const username = typeof participant?.username === 'string' ? participant.username : null;
  const phoneNumber =
    jid(participant?.phoneNumber, '@s.whatsapp.net') ??
    jid(sourceId, '@s.whatsapp.net') ??
    jid(observedId, '@s.whatsapp.net');
  const lid = jid(participant?.lid, '@lid') ?? jid(sourceId, '@lid') ?? jid(observedId, '@lid');

  return {
    id,
    username,
    lid,
    phoneNumber,
    phoneNumberDigits: phoneNumber?.split('@')[0] ?? null,
    canonicalJid: phoneNumber ?? lid ?? id,
    identifierType: id?.endsWith('@lid') ? 'lid' : id?.endsWith('@s.whatsapp.net') ? 'phone-number' : 'unknown',
    identityResolved: Boolean(phoneNumber),
    resolutionReason: phoneNumber
      ? 'phone_number_available'
      : username && lid
        ? 'username_lid_only'
        : lid
          ? 'lid_only'
          : 'unresolved',
    participantDigits: id?.split('@')[0] ?? null,
  };
}

export function normalizeGroupJoinRequestIdentity(request: Record<string, unknown>) {
  const jidValue = typeof request.jid === 'string' ? request.jid : null;
  const username = typeof request.username === 'string' ? request.username : null;
  const identity = normalizeParticipantIdentity({ id: jidValue, username }, jidValue);

  return {
    ...request,
    username,
    lid: identity.lid,
    phoneNumber: identity.phoneNumber,
    canonicalJid: identity.canonicalJid,
    identifierType: identity.identifierType,
    identityResolved: Boolean(identity.canonicalJid),
    resolutionReason: identity.lid
      ? username
        ? 'username_lid_available'
        : 'lid_available'
      : identity.phoneNumber
        ? 'phone_number_available'
        : 'jid_unavailable',
  };
}

export class AuthoritativeLidRegistry {
  private readonly lids = new Set<string>();

  observeJoinRequests(requests: unknown[]): void {
    for (const request of requests) {
      if (!request || typeof request !== 'object') continue;
      const jid = (request as Record<string, unknown>).jid;
      if (typeof jid === 'string' && jid.endsWith('@lid')) this.lids.add(jid.toLowerCase());
    }
  }

  has(jid: string): boolean {
    return this.lids.has(jid.toLowerCase());
  }
}

export function responseContainsAuthoritativeLid(value: unknown, lid: string): boolean {
  const result =
    value && typeof value === 'object' && 'result' in (value as Record<string, unknown>)
      ? (value as Record<string, unknown>).result
      : value;
  return (
    Array.isArray(result) &&
    result.some(
      (request) =>
        request &&
        typeof request === 'object' &&
        typeof (request as Record<string, unknown>).jid === 'string' &&
        ((request as Record<string, unknown>).jid as string).toLowerCase() === lid.toLowerCase(),
    )
  );
}

export type OutboundIdentifierValidation =
  | { valid: true }
  | { valid: false; code: 'username_resolution_required'; message: string };

export function validateOutboundIdentifier(value: string): OutboundIdentifierValidation {
  const trimmed = value.trim();
  if (trimmed.startsWith('@') && !trimmed.includes('.')) {
    return {
      valid: false,
      code: 'username_resolution_required',
      message:
        'A raw WhatsApp username cannot be used as a message destination. Resolve it to an authoritative @lid JID first.',
    };
  }
  return { valid: true };
}

export type MessageKeyValidation = { valid: true } | { valid: false; code: 'invalid_whatsapp_jid'; message: string };

export function validateMessageKeyRemoteJid(value: string): MessageKeyValidation {
  const valid =
    /^(?:\d+@(?:s\.whatsapp\.net|lid)|\d+(?:-\d+)?@g\.us|status@broadcast)$/.test(value) ||
    /^[^@\s]+@broadcast$/.test(value);
  if (valid) return { valid: true };
  return {
    valid: false,
    code: 'invalid_whatsapp_jid',
    message:
      'remoteJid must be a full WhatsApp JID such as 15551234567@s.whatsapp.net, 153081895514146@lid, or 120363000000000000@g.us.',
  };
}

/** Native 7.x emits GroupParticipant objects; older consumers expect JID strings.
 * Prefer socket-observed identity, and use matching metadata only for enrichment.
 * Do not infer a phone number from LID digits or merge conflicting aliases.
 */
export function projectGroupParticipantEvent(participants: readonly unknown[], metadata: readonly unknown[] = []) {
  const record = (value: unknown): Record<string, unknown> | undefined =>
    typeof value === 'string'
      ? { id: value }
      : value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
  const rows = new Map<string, Record<string, unknown>>();
  for (const value of participants) {
    const native = record(value);
    if (!native || typeof native.id !== 'string' || !native.id) continue;
    const observed = normalizeParticipantIdentity(native);
    const matches = metadata.map(record).filter((candidate) => {
      if (!candidate) return false;
      const known = normalizeParticipantIdentity(candidate);
      const same =
        known.id === observed.id ||
        (!!observed.lid && known.lid === observed.lid) ||
        (!!observed.phoneNumber && known.phoneNumber === observed.phoneNumber);
      return (
        same &&
        (!known.phoneNumber || !observed.phoneNumber || known.phoneNumber === observed.phoneNumber) &&
        (!known.lid || !observed.lid || known.lid === observed.lid)
      );
    });
    const extra = matches.length === 1 ? matches[0] : undefined;
    const known = normalizeParticipantIdentity(extra);
    const merged = {
      ...extra,
      ...native,
      phoneNumber: observed.phoneNumber ?? known.phoneNumber,
      lid: observed.lid ?? known.lid,
      username: observed.username ?? known.username,
    };
    const identity = normalizeParticipantIdentity(merged, native.id);
    // Keep distinct original JIDs unless an explicit PN/LID pair proves equivalence.
    const key = identity.phoneNumber && identity.lid ? identity.phoneNumber + '|' + identity.lid : native.id;
    const existing = rows.get(key);
    const name = typeof native.name === 'string' && native.name.trim() ? native.name : extra?.name;
    rows.set(key, {
      ...identity,
      ...(existing
        ? { id: existing.id, identifierType: existing.identifierType, participantDigits: existing.participantDigits }
        : {}),
      jid: existing?.jid ?? native.id,
      name: name ?? existing?.name,
      imgUrl: native.imgUrl ?? extra?.imgUrl ?? existing?.imgUrl,
    });
  }
  const participantsData = [...rows.values()];
  return { participants: participantsData.map((item) => item.jid as string), participantsData };
}

/** Resolve only authoritative PN/LID pairs, never interpret LID digits as a phone number.
 * Baileys getLIDForPN already consults its local store before USync; the reverse
 * mapping is local-only. Preserve the native result and refuse ambiguous inputs.
 */
export async function resolveGroupParticipantAddresses(
  participants: readonly string[],
  metadata: { addressingMode?: string; participants?: readonly unknown[] },
  lookup: (jid: string, mode: 'lid' | 'pn') => Promise<string | null | undefined>,
  preserveRequestLids = false,
): Promise<string[]> {
  const canonical = (value: unknown) =>
    typeof value === 'string' && /^\d+(?::\d+)?@(?:lid|s\.whatsapp\.net)$/.test(value)
      ? value.replace(/:\d+@/, '@')
      : null;
  const mode = metadata.addressingMode;
  const targetSuffix = mode === 'lid' ? '@lid' : mode === 'pn' ? '@s.whatsapp.net' : null;
  const pairs = (metadata.participants ?? [])
    .filter((row): row is Record<string, unknown> => !!row && typeof row === 'object' && !Array.isArray(row))
    .map((row) => normalizeParticipantIdentity(row));
  const resolved = new Map<string, string>();
  for (const raw of participants) {
    const jid = canonical(raw);
    if (!jid) throw new Error('Group participant requires a full PN or LID JID');
    if (resolved.has(jid)) continue;
    // Join-request LIDs are authoritative moderation IDs even when the group uses PN.
    if (!targetSuffix || jid.endsWith(targetSuffix) || (preserveRequestLids && jid.endsWith('@lid'))) {
      resolved.set(jid, jid);
      continue;
    }
    const matches = new Set(
      pairs
        .filter((pair) => canonical(mode === 'lid' ? pair.phoneNumber : pair.lid) === jid)
        .map((pair) => canonical(mode === 'lid' ? pair.lid : pair.phoneNumber))
        .filter((value): value is string => !!value && value.endsWith(targetSuffix)),
    );
    if (matches.size > 1) throw new Error('Conflicting group participant identity mappings');
    const mapped = matches.size === 1 ? [...matches][0] : canonical(await lookup(jid, mode as 'lid' | 'pn'));
    if (!mapped || !mapped.endsWith(targetSuffix))
      throw new Error('Group participant identity could not be resolved for the group addressing mode');
    resolved.set(jid, mapped);
  }
  return [...new Set(resolved.values())];
}
