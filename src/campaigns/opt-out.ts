import { CampaignStorage } from './storage';

const words = (value: string) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim();

export async function suppressInboundOptOut(
  storage: CampaignStorage,
  event: string,
  data: unknown,
  at: string,
  instanceId?: string,
) {
  if (event.toLowerCase().replace(/_/g, '.') !== 'messages.upsert' || !storage.getOptOutSentences) return false;
  const messages = Array.isArray(data) ? data : [data];
  const phrases = Object.values(await storage.getOptOutSentences())
    .flat()
    .map(words)
    .filter(Boolean);
  if (!phrases.length) return false;
  let matched = false;
  for (const raw of messages) {
    const row = raw as {
      key?: { id?: string; fromMe?: boolean; remoteJid?: string; remoteJidAlt?: string };
      messageTimestamp?: number | string;
      message?: { conversation?: string; extendedTextMessage?: { text?: string } };
    } | null;
    if (row?.key?.fromMe !== false) continue;
    const jid = [row.key.remoteJid, row.key.remoteJidAlt].find(
      (value) => typeof value === 'string' && /^[1-9][0-9]{1,14}@s\.whatsapp\.net$/.test(value),
    );
    const message = row.message?.conversation ?? row.message?.extendedTextMessage?.text;
    const lid = [row.key.remoteJid, row.key.remoteJidAlt].find(
      (value) => typeof value === 'string' && /^[1-9][0-9]{1,14}@lid$/.test(value),
    );
    if ((!jid && !lid) || typeof message !== 'string') continue;
    const normalized = ' ' + words(message) + ' ';
    if (phrases.some((phrase) => normalized.includes(' ' + phrase + ' '))) {
      matched = true;
      const messageId = typeof row.key.id === 'string' && row.key.id.length ? row.key.id : undefined;
      const messageTime = Number(row.messageTimestamp) * 1000;
      const evidenceAt =
        Number.isFinite(messageTime) && messageTime > 0 && messageTime <= Date.parse(at) + 5000
          ? new Date(messageTime).toISOString()
          : undefined;
      if (!jid || !instanceId || !messageId || !evidenceAt)
        await storage.markUnattributedOptOut?.(instanceId ?? '', {
          messageId,
          jid: row.key.remoteJid,
          jidAlt: row.key.remoteJidAlt,
          occurredAt: evidenceAt,
          observedAt: at,
          messageText: message,
        });
      if (!jid) continue;
      await storage.optOut({
        phone: '+' + jid.split('@')[0],
        optedOutAt: at,
        ...(instanceId && messageId && evidenceAt ? { instanceId, messageId, evidenceAt } : {}),
      });
    }
  }
  return matched;
}

/** Recheck durable campaign suppression at the existing queue's delivery boundary. */
export async function queuedCampaignOptOut(
  storage: Pick<CampaignStorage, 'findQueuedSend' | 'getOptOut'>,
  instanceId: string,
  queueId: string,
): Promise<boolean> {
  const send = await storage.findQueuedSend(instanceId, queueId);
  return Boolean(send && (await storage.getOptOut(send.phone)));
}
