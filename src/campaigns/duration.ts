import { warmupCap } from '../utils/outreach-warmup';
import { assignRecipient, consumesColdOpening, RecipientContext, selectAudience, SenderSnapshot } from './distribution';
import { CampaignDefinition, CampaignRecipient } from './model';

const DAY_MS = 86_400_000;
const MAX_DAYS = 366;
const MAX_EVALUATIONS = 100_000;

type PreviewAssignment = { phone: string; instanceId?: string; excluded?: string };

/**
 * Capacity-only estimate, not a reservation or delivery schedule. Future rolling
 * windows assume today's counted openings have expired and no other work uses
 * capacity. Time windows, pacing, holidays, failures and changing data are not
 * predicted. Excluded and already-processed recipients are not forecast sends.
 */
export function forecastCampaignDuration(
  campaign: CampaignDefinition,
  recipients: readonly CampaignRecipient[],
  contexts: ReadonlyMap<string, RecipientContext>,
  senders: readonly SenderSnapshot[],
  assignments: readonly PreviewAssignment[],
  now: Date,
) {
  const rows = new Map(selectAudience(campaign, recipients).map((recipient) => [recipient.phone, recipient]));
  let forecastedRecipients = assignments.filter((row) => row.instanceId !== undefined).length;
  let excludedRecipients = 0;
  let pending: CampaignRecipient[] = [];
  let evaluations = 0;
  let lastDay = forecastedRecipients ? 1 : 0;
  const targetRecipients = assignments.filter((row) => row.excluded !== 'already_processed').length;
  const limited = () => ({
    status: 'limit' as const,
    estimatedDays: null,
    forecastedRecipients,
    excludedRecipients,
    unresolvedRecipients: targetRecipients - forecastedRecipients - excludedRecipients,
    horizonDays: MAX_DAYS,
  });
  const future = new Date(now.getTime() + DAY_MS);
  const emptySenders = senders.map((sender) => ({ ...sender, usedToday: 0 }));

  for (const row of assignments) {
    if (!row.excluded || row.excluded === 'already_processed') continue;
    const recipient = rows.get(row.phone);
    if (recipient && row.excluded === 'cooldown') {
      pending.push(recipient);
      continue;
    }
    if (!recipient || !['no_eligible_sender', 'sticky_sender_unavailable'].includes(row.excluded)) {
      excludedRecipients++;
      continue;
    }
    if (++evaluations > MAX_EVALUATIONS) {
      return limited();
    }
    const context = contexts.get(row.phone) ?? { region: '' };
    const candidate = assignRecipient(campaign, recipient, context, emptySenders, future);
    if (
      'instanceId' in candidate ||
      campaign.warmup !== undefined ||
      senders.some((sender) => sender.warmup !== undefined)
    )
      pending.push(recipient);
    else excludedRecipients++;
  }

  for (let day = 2; pending.length && day <= MAX_DAYS; day++) {
    const at = new Date(now.getTime() + (day - 1) * DAY_MS);
    const simulated = senders.map((sender) => ({ ...sender, usedToday: 0 }));
    const next: CampaignRecipient[] = [];
    let assignedThisDay = 0;
    let waitingForCooldown = false;
    for (const recipient of pending) {
      if (++evaluations > MAX_EVALUATIONS) {
        return limited();
      }
      const context = contexts.get(recipient.phone) ?? { region: '' };
      const result = assignRecipient(campaign, recipient, context, simulated, at);
      if ('instanceId' in result) {
        const sender = simulated.find((item) => item.id === result.instanceId)!;
        if (consumesColdOpening(sender, context, at)) sender.usedToday++;
        forecastedRecipients++;
        assignedThisDay++;
      } else {
        if (result.excluded === 'cooldown') waitingForCooldown = true;
        next.push(recipient);
      }
    }
    const waitingForWarmup =
      warmupCap(campaign.warmup, at) !== undefined ||
      senders.some((sender) => warmupCap(sender.warmup, at) !== undefined);
    if (!assignedThisDay && !waitingForCooldown && !waitingForWarmup) {
      excludedRecipients += next.length;
      pending = [];
      break;
    }
    lastDay = day;
    pending = next;
  }
  if (pending.length) return limited();
  return {
    status: forecastedRecipients === 0 && excludedRecipients > 0 ? ('blocked' as const) : ('estimated' as const),
    estimatedDays: forecastedRecipients === 0 && excludedRecipients > 0 ? null : lastDay,
    forecastedRecipients,
    excludedRecipients,
    unresolvedRecipients: 0,
    horizonDays: MAX_DAYS,
  };
}
