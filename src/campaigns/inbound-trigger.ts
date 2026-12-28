import { phoneFromJid } from './planning-source';

export interface InboundTrigger {
  campaignId: string;
  phone: string;
  instanceId: string;
  messageId: string;
  receivedAt: string;
  dueAt: string;
}

/** Only fresh, direct, inbound events with a stable identity can initiate automation. */
export async function captureInboundTriggers(
  store: { scheduleInboundTrigger(event: Omit<InboundTrigger, 'campaignId' | 'dueAt'>): Promise<void> },
  instanceId: string,
  event: string,
  data: unknown,
  now: Date,
) {
  if (event.toLowerCase().replace(/_/g, '.') !== 'messages.upsert') return;
  for (const raw of Array.isArray(data) ? data : [data]) {
    const row = raw as {
      key?: { id?: string; fromMe?: boolean; remoteJid?: string; remoteJidAlt?: string };
      messageTimestamp?: number | string;
      message?: unknown;
    } | null;
    if (!row?.message || typeof row.message !== 'object' || row.key?.fromMe !== false || !row.key.id) continue;
    const content = row.message as Record<string, unknown>;
    if (
      ![
        'conversation',
        'extendedTextMessage',
        'imageMessage',
        'videoMessage',
        'audioMessage',
        'documentMessage',
        'stickerMessage',
      ].some((key) => content[key])
    )
      continue;
    if (!row.key.remoteJid || (!row.key.remoteJid.endsWith('@s.whatsapp.net') && !row.key.remoteJid.endsWith('@lid')))
      continue;
    const phone = [row.key.remoteJid, row.key.remoteJidAlt].map((jid) => phoneFromJid(jid ?? '')).find(Boolean);
    const timestamp = Number(row.messageTimestamp) * 1000;
    // Reject history replays, undated events and implausible future timestamps.
    if (!phone || !Number.isFinite(timestamp) || timestamp > now.getTime() + 5000 || now.getTime() - timestamp > 60000)
      continue;
    await store.scheduleInboundTrigger({ instanceId, phone, messageId: row.key.id, receivedAt: now.toISOString() });
  }
}
