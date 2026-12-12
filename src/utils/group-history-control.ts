export type HistoryImportRequest = { groupJid: string; messageId: string };
export type HistoryPolicy =
  | { groupJid: string; kind: 'member-share-mode'; mode: 'admin_share' | 'all_member_share' }
  | { groupJid: string; kind: 'default-share'; enabled: boolean };

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected object');
  return value as Record<string, unknown>;
}
function group(value: unknown): string {
  if (typeof value !== 'string' || value.length > 100 || !/^\d+(?:-\d+)?@g\.us$/.test(value))
    throw new Error('Valid group JID required');
  return value;
}
function hasControlOrWhitespace(value: string): boolean {
  return /\s/.test(value) || [...value].some((char) => char.charCodeAt(0) < 32);
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !value.length || value.length > 100 || hasControlOrWhitespace(value))
    throw new Error('Valid message ID required');
  return value;
}
function member(value: unknown): string {
  if (typeof value !== 'string' || !/^\d+(?::\d+)?@(lid|s\.whatsapp\.net)$/.test(value))
    throw new Error('Valid member identity required');
  return value.replace(/:\d+@/, '@');
}
export function validateHistoryImport(input: unknown): HistoryImportRequest {
  const data = object(input);
  if (data.confirm !== true) throw new Error('Explicit confirmation required to import history');
  return { groupJid: group(data.groupJid), messageId: id(data.messageId) };
}
export function validateHistoryPolicy(input: unknown): HistoryPolicy {
  const data = object(input);
  if (data.confirm !== true) throw new Error('Explicit confirmation required to change group history policy');
  const groupJid = group(data.groupJid);
  if (data.kind === 'member-share-mode' && (data.mode === 'admin_share' || data.mode === 'all_member_share'))
    return { groupJid, kind: data.kind, mode: data.mode };
  if (data.kind === 'default-share' && typeof data.enabled === 'boolean')
    return { groupJid, kind: data.kind, enabled: data.enabled };
  throw new Error('Unsupported group history policy');
}
export function requireHistoryMembership(
  participants: readonly { id: string; admin?: string | null }[],
  selfIds: readonly string[],
  adminRequired: boolean,
  recipient?: string,
): string[] {
  const self = selfIds.flatMap((value) => {
    try {
      return [member(value)];
    } catch {
      return [];
    }
  });
  const current = participants.some((p) => {
    try {
      return self.includes(member(p.id)) && (!adminRequired || p.admin === 'admin' || p.admin === 'superadmin');
    } catch {
      return false;
    }
  });
  if (!current)
    throw new Error(adminRequired ? 'Current group administrator required' : 'Current group membership required');
  if (recipient !== undefined) {
    const target = member(recipient);
    if (
      self.includes(target) ||
      !participants.some((participant) => {
        try {
          return member(participant.id) === target;
        } catch {
          return false;
        }
      })
    )
      throw new Error('Recipient must be another current group member');
  }
  return self;
}
export function prepareHistoryImport(
  row: unknown,
  selection: HistoryImportRequest,
  instanceId: string,
  self: readonly string[],
  hydrate: (value: unknown) => Uint8Array,
  now = Math.floor(Date.now() / 1000),
) {
  const record = object(row);
  const key = object(record.key);
  if (record.id !== selection.messageId || record.instanceId !== instanceId || key.remoteJid !== selection.groupJid)
    throw new Error('Bundle not found in this instance and group');
  const bundleId = id(key.id);
  if (key.fromMe !== false) throw new Error('Only received history bundles may be imported');
  const participant = key.participant ?? record.participant;
  if (self.includes(member(participant))) throw new Error('Cannot import an own bundle');
  const timestamp = record.messageTimestamp;
  if (
    typeof timestamp !== 'number' ||
    !Number.isSafeInteger(timestamp) ||
    timestamp <= 0 ||
    timestamp > now ||
    now - timestamp > 14 * 86400
  )
    throw new Error('History bundle expired or invalid timestamp');
  const bundle = object(object(record.message).messageHistoryBundle);
  const metadata = object(bundle.messageHistoryMetadata);
  const receivers = metadata.historyReceivers;
  if (
    !Array.isArray(receivers) ||
    !receivers.some((receiver) => {
      try {
        return self.includes(member(receiver));
      } catch {
        return false;
      }
    })
  )
    throw new Error('Bundle not addressed to this account');
  if (
    typeof metadata.messageCount !== 'number' ||
    !Number.isSafeInteger(metadata.messageCount) ||
    metadata.messageCount < 1 ||
    metadata.messageCount > 100
  )
    throw new Error('Unsupported history bundle size');
  // Native downloader selects the media host. No stored URL/host is forwarded.
  const directPath = bundle.directPath;
  if (
    typeof directPath !== 'string' ||
    directPath.length > 4096 ||
    !directPath.startsWith('/') ||
    directPath.startsWith('//') ||
    directPath.includes('\\') ||
    hasControlOrWhitespace(directPath)
  )
    throw new Error('Invalid native media path');
  const nativeBundle = { ...bundle };
  delete nativeBundle.url;
  return {
    bundleId,
    message: {
      key: { remoteJid: selection.groupJid, id: bundleId, fromMe: false, participant },
      messageTimestamp: timestamp,
      message: {
        messageHistoryBundle: {
          ...nativeBundle,
          mediaKey: hydrate(bundle.mediaKey),
          fileSha256: hydrate(bundle.fileSha256),
          fileEncSha256: hydrate(bundle.fileEncSha256),
        },
      },
    },
  };
}

export type ImportState = 'CLAIMED' | 'DISPATCHED' | 'UNCERTAIN';
export type ImportKey = { instanceId: string; groupJid: string; bundleId: string };
export type ImportRecord = { state: ImportState; count: number | null };
export interface HistoryImportLedger {
  claim(key: ImportKey): Promise<boolean>;
  read(key: ImportKey): Promise<ImportRecord | null>;
  finish(key: ImportKey, state: 'DISPATCHED' | 'UNCERTAIN', count: number | null): Promise<void>;
}

/** A durable unique claim must be written before the native event can be emitted. */
export async function dispatchHistoryOnce(ledger: HistoryImportLedger, key: ImportKey, invoke: () => Promise<number>) {
  if (!(await ledger.claim(key))) {
    const record = await ledger.read(key);
    if (record?.state === 'DISPATCHED')
      return { state: 'DISPATCHED', repeated: true, count: record.count, persistenceVerified: false } as const;
    throw new Error('Prior import in progress or outcome unknown; reconcile without automatic retry');
  }
  try {
    const count = await invoke();
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid native import result');
    await ledger.finish(key, 'DISPATCHED', count);
    return { state: 'DISPATCHED', repeated: false, count, persistenceVerified: false } as const;
  } catch {
    // Native import may have emitted events before failing. Never release the claim.
    await ledger.finish(key, 'UNCERTAIN', null).catch(() => undefined);
    throw new Error('Import outcome unknown; reconcile without automatic retry');
  }
}
