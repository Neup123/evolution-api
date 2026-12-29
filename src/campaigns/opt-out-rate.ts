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
