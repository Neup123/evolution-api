/**
 * Pure percentage calculation over already-correlated, sender-scoped evidence.
 * The caller must provide a verified cutoff and one row per distinct recipient;
 * this function does not infer a sender, delivery, read receipt or opt-out.
 */
export interface OptOutRateRecipient {
  phone: string;
  lastReceivedAt: string;
  seen: boolean;
  optedOut: boolean;
}

export type OptOutRateResult =
  | { kind: 'insufficient_evidence' }
  | { kind: 'evaluated'; numerator: number; denominator: number; percentage: number; pause: boolean };

export function evaluateOptOutRate(
  cutoffReceivedAt: string | undefined,
  recipients: readonly OptOutRateRecipient[],
  thresholdPercent: number,
): OptOutRateResult {
  if (!Number.isFinite(thresholdPercent) || thresholdPercent <= 0 || thresholdPercent > 100)
    throw new Error('Invalid opt-out percentage threshold');
  const cutoff = cutoffReceivedAt === undefined ? NaN : Date.parse(cutoffReceivedAt);
  if (!Number.isFinite(cutoff)) return { kind: 'insufficient_evidence' };
  const phones = new Set<string>();
  let numerator = 0;
  let denominator = 0;
  for (const recipient of recipients) {
    const received = Date.parse(recipient.lastReceivedAt);
    if (!recipient.phone || phones.has(recipient.phone) || !Number.isFinite(received))
      return { kind: 'insufficient_evidence' };
    phones.add(recipient.phone);
    if (!recipient.seen || received > cutoff) continue;
    denominator++;
    if (recipient.optedOut) numerator++;
  }
  if (!denominator) return { kind: 'insufficient_evidence' };
  const percentage = (numerator * 100) / denominator;
  return { kind: 'evaluated', numerator, denominator, percentage, pause: percentage >= thresholdPercent };
}

/** A sent outbound audit and its independently correlated direct-message receipts. */
export interface SenderAuditReceipt {
  instanceId: string;
  recipient: string;
  providerMessageId: string | null;
  status: string;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
}

/**
 * Prepare number-wide audit evidence for the existing cutoff calculation.
 * Callers must supply the complete sender snapshot and independently correlated
 * receipts; ambiguous provider IDs or unresolved identities fail closed.
 * This function does not persist receipts or enforce a pause.
 */
export function reconstructSenderOptOutRate(
  instanceId: string,
  audits: readonly SenderAuditReceipt[],
  optOuts: readonly import('./model').CampaignOptOutEvidence[],
  thresholdPercent: number,
): OptOutRateResult {
  const scoped = audits.filter((audit) => audit.instanceId === instanceId && audit.status === 'SENT');
  const ids = new Set<string>();
  const sends: import('./model').CampaignSendRecord[] = [];
  for (const audit of scoped) {
    if (!audit.providerMessageId || !audit.sentAt) return { kind: 'insufficient_evidence' };
    if (ids.has(audit.providerMessageId)) return { kind: 'insufficient_evidence' };
    ids.add(audit.providerMessageId);
    // Only canonical phone JIDs can be joined safely to opt-out evidence.
    const match = /^([1-9][0-9]{1,14})@s\.whatsapp\.net$/.exec(audit.recipient);
    if (!match) return { kind: 'insufficient_evidence' };
    sends.push({
      id: audit.providerMessageId,
      campaignId: '',
      phone: '+' + match[1],
      instanceId,
      language: '',
      state: 'sent',
      messageId: audit.providerMessageId,
      sentAt: audit.sentAt,
      deliveredAt: audit.deliveredAt ?? undefined,
      readAt: audit.readAt ?? undefined,
      createdAt: audit.sentAt,
      updatedAt: audit.sentAt,
    });
  }
  return reconstructCampaignOptOutRate(instanceId, sends, optOuts, thresholdPercent);
}

/**
 * Reconstruct a campaign-only snapshot from confirmed sender-scoped receipts.
 * This deliberately does not cover ordinary non-campaign sends and must not be
 * used for number-wide enforcement until those sends have comparable evidence.
 */
export function reconstructCampaignOptOutRate(
  instanceId: string,
  sends: readonly import('./model').CampaignSendRecord[],
  optOuts: readonly import('./model').CampaignOptOutEvidence[],
  thresholdPercent: number,
): OptOutRateResult {
  const evidence = optOuts.filter((entry) => entry.instanceId === instanceId);
  if (
    !evidence.length ||
    evidence.some((entry) => !entry.phone || !entry.messageId || !Number.isFinite(Date.parse(entry.optedOutAt)))
  )
    return { kind: 'insufficient_evidence' };
  const eventTime = Math.max(...evidence.map((entry) => Date.parse(entry.optedOutAt)));
  const confirmed = sends.filter((send) => {
    if (send.instanceId !== instanceId || !send.messageId || !send.sentAt || !send.deliveredAt) return false;
    const sent = Date.parse(send.sentAt),
      delivered = Date.parse(send.deliveredAt);
    return Number.isFinite(sent) && Number.isFinite(delivered) && delivered >= sent && delivered <= eventTime;
  });
  // Every opt-out must have correlated receipt evidence. The cutoff is the
  // last receipt of the person who opted out most recently, not the latest
  // receipt of an earlier opt-out. Tied people are ambiguous and fail closed.
  const optOutReceipts = evidence.map((entry) =>
    confirmed.filter(
      (send) => send.phone === entry.phone && Date.parse(send.deliveredAt!) <= Date.parse(entry.optedOutAt),
    ),
  );
  if (optOutReceipts.some((matches) => !matches.length)) return { kind: 'insufficient_evidence' };
  const latest = evidence.filter((entry) => Date.parse(entry.optedOutAt) === eventTime);
  if (new Set(latest.map((entry) => entry.phone)).size !== 1) return { kind: 'insufficient_evidence' };
  const latestReceipts = optOutReceipts.flat().filter((send) => send.phone === latest[0].phone);
  const cutoff = Math.max(...latestReceipts.map((send) => Date.parse(send.deliveredAt!)));
  const perRecipient = new Map<string, OptOutRateRecipient>();
  for (const send of confirmed) {
    const received = Date.parse(send.deliveredAt!);
    if (received > cutoff) continue;
    const read = send.readAt ? Date.parse(send.readAt) : NaN;
    const optedOut = evidence.some(
      (entry) =>
        entry.phone === send.phone &&
        Date.parse(entry.optedOutAt) >= received &&
        Date.parse(entry.optedOutAt) <= eventTime,
    );
    const seen = (Number.isFinite(read) && read >= received && read <= eventTime) || optedOut;
    const previous = perRecipient.get(send.phone);
    if (!previous)
      perRecipient.set(send.phone, { phone: send.phone, lastReceivedAt: send.deliveredAt!, seen, optedOut });
    else {
      if (received > Date.parse(previous.lastReceivedAt)) previous.lastReceivedAt = send.deliveredAt!;
      previous.seen ||= seen;
      previous.optedOut ||= optedOut;
    }
  }
  return evaluateOptOutRate(new Date(cutoff).toISOString(), [...perRecipient.values()], thresholdPercent);
}
