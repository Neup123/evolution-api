import type { CampaignOptOutEvidence } from './model';

/** Internal Evolution tag; never a provider label or contact block. */
export interface CampaignOptOutTagSummary {
  id: 'campaign-opt-out';
  type: 'internal';
  recipientCount: number;
}

/**
 * Reuse immutable attributed opt-out evidence as the tag assignment ledger.
 * Global recipient suppression is independent: missing or unattributed evidence
 * must not manufacture a tag on an arbitrary number or clear a suppression.
 */
export function projectCampaignOptOutTag(
  instanceId: string,
  evidence: readonly CampaignOptOutEvidence[],
): ReadonlySet<string> {
  const phones = new Set<string>();
  if (!instanceId) return phones;
  for (const row of evidence) {
    if (
      row.instanceId === instanceId &&
      /^\+[1-9][0-9]{1,14}$/.test(row.phone) &&
      typeof row.messageId === 'string' &&
      row.messageId.trim() &&
      Number.isFinite(Date.parse(row.optedOutAt))
    )
      phones.add(row.phone);
  }
  return phones;
}

export function campaignOptOutTagSummary(
  instanceId: string,
  evidence: readonly CampaignOptOutEvidence[],
): CampaignOptOutTagSummary {
  return {
    id: 'campaign-opt-out',
    type: 'internal',
    recipientCount: projectCampaignOptOutTag(instanceId, evidence).size,
  };
}
