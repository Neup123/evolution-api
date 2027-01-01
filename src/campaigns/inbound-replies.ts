import { observedCampaignChoiceText } from './inbound-choice';
import type { CampaignReply } from './model';
import { phoneFromJid } from './planning-source';

type InboundReply = Omit<CampaignReply, 'id' | 'campaignId' | 'direction'>;
const directJid = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9][0-9]{1,14}(?::[0-9]+)?@(s\.whatsapp\.net|lid)$/.test(value);

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);
const messageKeys = new Set([
  'conversation',
  'extendedTextMessage',
  'imageMessage',
  'videoMessage',
  'audioMessage',
  'documentMessage',
  'stickerMessage',
  'ptvMessage',
  'contactMessage',
  'contactsArrayMessage',
  'locationMessage',
  'liveLocationMessage',
  'buttonsResponseMessage',
  'listResponseMessage',
  'templateButtonReplyMessage',
  'interactiveResponseMessage',
  'pollCreationMessage',
  'pollCreationMessageV2',
  'pollCreationMessageV3',
  'pollUpdateMessage',
  'reactionMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'ephemeralMessage',
  'documentWithCaptionMessage',
]);

/** Capture only explicit, direct, dated inbound provider messages. Never guess a LID or quote. */
export async function captureInboundReplies(
  store: { recordInboundReply(value: InboundReply, quotedMessageId?: string): Promise<void> },
  instanceId: string,
  data: unknown,
  now: Date,
) {
  for (const raw of Array.isArray(data) ? data : [data]) {
    const row = object(raw);
    const key = object(row?.key);
    const content = object(row?.message);
    const messageId = text(key?.id);
    if (
      !row ||
      !key ||
      !content ||
      key.fromMe !== false ||
      row.statusKind ||
      row.isGroupStatus ||
      !messageId ||
      messageId.length > 200 ||
      !directJid(key.remoteJid) ||
      (row.instanceId !== undefined && row.instanceId !== instanceId) ||
      (key.remoteJidAlt !== undefined && key.remoteJidAlt !== null && !directJid(key.remoteJidAlt))
    )
      continue;
    const addresses = [key.remoteJid, key.remoteJidAlt].filter(directJid);
    const phones = [
      ...new Set(
        addresses
          .map((jid) => phoneFromJid(jid.replace(/:[0-9]+@/, '@')))
          .filter((phone): phone is string => Boolean(phone)),
      ),
    ];
    if (phones.length !== 1) continue; // Ambiguous or LID-only: core engagement may still resolve it.
    if (typeof row.messageTimestamp !== 'number' && typeof row.messageTimestamp !== 'string') continue;
    const stamp = Number(row.messageTimestamp) * 1000;
    if (!Number.isFinite(stamp) || stamp <= 0 || stamp > now.getTime() + 5000) continue;
    const messageType = Object.keys(content).find((name) => messageKeys.has(name) && content[name] != null);
    if (!messageType) continue;
    const part = object(content[messageType]);
    const quoted = [text(object(row.contextInfo)?.stanzaId), text(object(part?.contextInfo)?.stanzaId)].filter(
      (id): id is string => Boolean(id),
    );
    if (new Set(quoted).size > 1) continue;
    // Rich content stays in the existing archive; do not copy media or quoted message payloads.
    const replyText =
      text(content.conversation) ??
      text(part?.text) ??
      text(part?.caption) ??
      text(part?.selectedDisplayText) ??
      text(part?.title) ??
      observedCampaignChoiceText(row) ??
      '';
    await store.recordInboundReply(
      {
        phone: phones[0],
        instanceId,
        messageId,
        text: replyText,
        createdAt: new Date(stamp).toISOString(),
      },
      quoted[0],
    );
  }
}
