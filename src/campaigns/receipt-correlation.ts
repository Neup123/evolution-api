import { directReceiptEvidence } from '../api/services/message-archive.service';

export type CampaignReceipt = {
  instanceId: string;
  jid: string;
  messageId: string;
  kind: 'delivered' | 'read';
  occurredAt: string;
};

export type PendingCampaignReceipt = CampaignReceipt & { id: string };

export interface CampaignReceiptStore {
  recordCampaignReceipt(value: CampaignReceipt): Promise<void>;
  listPendingCampaignReceipts(limit: number): Promise<PendingCampaignReceipt[]>;
  applyCampaignReceipt(id: string, phone?: string): Promise<boolean>;
  recordSenderReceipt?(value: CampaignReceipt): Promise<void>;
  listPendingSenderReceipts?(limit: number): Promise<PendingCampaignReceipt[]>;
  applySenderReceipt?(id: string, phone?: string): Promise<boolean>;
  senderProtection?(instanceId: string): Promise<'allowed' | 'hold' | 'paused'>;
}

const directJid = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9][0-9]{1,14}(?::[0-9]+)?@(s\.whatsapp\.net|lid)$/.test(value);
const pn = (value: string) => (value.endsWith('@s.whatsapp.net') ? '+' + value.split('@')[0] : undefined);

/** Only explicit outbound direct-message evidence can affect campaign records. */
export function extractCampaignReceipts(
  instanceId: string,
  event: string,
  data: unknown,
  at: string,
): CampaignReceipt[] {
  if (!instanceId) return [];
  const name = event
    .toLowerCase()
    .replace(/_/g, '.')
    .replace(/^message\.receipt\.update$/, 'message-receipt.update');
  if (!['messages.update', 'message-receipt.update'].includes(name)) return [];
  const output: CampaignReceipt[] = [];
  for (const raw of Array.isArray(data) ? data : [data]) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as any;
    const key = name === 'messages.update' ? { id: row.keyId, remoteJid: row.remoteJid, fromMe: row.fromMe } : row.key;
    if (
      key?.fromMe !== true ||
      !directJid(key.remoteJid) ||
      typeof key.id !== 'string' ||
      !key.id ||
      key.id.length > 200
    )
      continue;
    if (row.instanceId !== undefined && row.instanceId !== instanceId) continue;
    const base = { instanceId, jid: key.remoteJid.replace(/:[0-9]+@/, '@'), messageId: key.id };
    if (name === 'messages.update') {
      const stamp = new Date(at);
      if (!Number.isFinite(stamp.getTime())) continue;
      const kind =
        row.status === 'DELIVERY_ACK' ? 'delivered' : ['READ', 'PLAYED'].includes(row.status) ? 'read' : undefined;
      if (kind) output.push({ ...base, kind, occurredAt: stamp.toISOString() });
    } else {
      const numericTimestamp = (value: unknown) => {
        if (value === null || value === undefined || typeof value === 'boolean') return undefined;
        try {
          const number = Number(value);
          return Number.isSafeInteger(number) ? number : undefined;
        } catch {
          return undefined;
        }
      };
      const receipt = row.receipt ?? {};
      const evidence = directReceiptEvidence(
        key,
        {
          receiptTimestamp: numericTimestamp(receipt.receiptTimestamp),
          readTimestamp: numericTimestamp(receipt.readTimestamp),
          playedTimestamp: numericTimestamp(receipt.playedTimestamp),
        },
        {},
        0,
      );
      if (evidence?.deliveredAt)
        output.push({ ...base, kind: 'delivered', occurredAt: evidence.deliveredAt.toISOString() });
      const read = evidence?.readAt ?? evidence?.playedAt;
      if (read) output.push({ ...base, kind: 'read', occurredAt: read.toISOString() });
    }
  }
  return output;
}

export async function captureCampaignReceipts(
  store: CampaignReceiptStore,
  instanceId: string,
  event: string,
  data: unknown,
  at: string,
) {
  for (const receipt of extractCampaignReceipts(instanceId, event, data, at)) {
    await store.recordCampaignReceipt(receipt);
    await store.recordSenderReceipt?.(receipt);
  }
}

/** A missing or ambiguous LID mapping stays pending for the next reconciliation pass. */
export async function reconcileCampaignReceipts(
  store: CampaignReceiptStore,
  resolveLid: (instanceId: string, jid: string, messageId: string) => Promise<string | undefined>,
  limit = 100,
) {
  const reconcile = async (
    pending: PendingCampaignReceipt[],
    apply: (id: string, phone?: string) => Promise<boolean>,
    senderEvidence = false,
  ) => {
    for (const receipt of pending) {
      let phone = pn(receipt.jid);
      if (!phone) {
        try {
          phone = await resolveLid(receipt.instanceId, receipt.jid, receipt.messageId);
        } catch {
          // Defer this identity rather than starving other receipts in the batch.
        }
      }
      const applied = await apply(receipt.id, phone && /^\+[1-9][0-9]{1,14}$/.test(phone) ? phone : undefined);
      if (applied && senderEvidence && store.senderProtection) await store.senderProtection(receipt.instanceId);
    }
  };
  await reconcile(await store.listPendingCampaignReceipts(limit), store.applyCampaignReceipt.bind(store));
  if (store.listPendingSenderReceipts && store.applySenderReceipt)
    await reconcile(await store.listPendingSenderReceipts(limit), store.applySenderReceipt.bind(store), true);
}
