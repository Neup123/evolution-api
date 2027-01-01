import { numberCapWithWarmup } from '../utils/outreach-warmup';
import { campaignWindowAllowed } from './dispatch';
import { campaignHasMedia, campaignMediaDispatchEnabled, campaignQueuedTextEligible } from './media';
import { productionCampaignPolicy } from './production-dispatch';
import type { CampaignStorage } from './storage';
export { CampaignQueueWindowError } from './pre-transport-error';

export type QueueWindowDecision =
  | { kind: 'ordinary' | 'allowed' | 'hold' }
  | {
      kind: 'terminal';
      reason:
        | 'dispatch_disabled'
        | 'campaign_cancelled'
        | 'campaign_completed'
        | 'campaign_expired'
        | 'follow_up_replied';
    };

/** Re-evaluate the current campaign and recipient, distinguishing permanent and temporary blocks. */
export async function queuedCampaignWindowDecision(
  storage: Pick<
    CampaignStorage,
    'findQueuedSend' | 'getLifecycle' | 'listRecipients' | 'getCampaign' | 'senderProtection' | 'followUpDecision'
  > &
    Partial<Pick<CampaignStorage, 'senderReady'>> &
    Partial<Pick<CampaignStorage, 'getOptOut'>>,
  instanceId: string,
  queueId: string,
  at = new Date(),
  dispatchEnabled = process.env.CAMPAIGN_DISPATCH_ENABLED === 'true',
): Promise<QueueWindowDecision> {
  const send = await storage.findQueuedSend(instanceId, queueId);
  if (!send) return { kind: 'ordinary' };
  if (!dispatchEnabled) return { kind: 'terminal', reason: 'dispatch_disabled' };
  const state = await storage.getLifecycle(send.campaignId);
  if (state === 'cancelled') return { kind: 'terminal', reason: 'campaign_cancelled' };
  if (state === 'completed') return { kind: 'terminal', reason: 'campaign_completed' };
  const recipient = (await storage.listRecipients(send.campaignId)).find((row) => row.phone === send.phone);
  const campaign = await storage.getCampaign(send.campaignId);
  if (!recipient || !campaign || !recipient.timezone) return { kind: 'hold' };
  if (
    send.mediaReferenceId !== undefined ||
    send.mediaSha256 !== undefined ||
    (campaignHasMedia(campaign) && (!campaignMediaDispatchEnabled() || !campaignQueuedTextEligible(campaign, send)))
  )
    return { kind: 'hold' };
  if (campaign.followUpOfCampaignId) {
    const followUp = await storage.followUpDecision?.(campaign.followUpOfCampaignId, send.phone);
    if (followUp === 'replied') return { kind: 'terminal', reason: 'follow_up_replied' };
    if (followUp !== 'eligible') return { kind: 'hold' };
  }
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: recipient.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(at);
    const get = (type: string) => parts.find((part) => part.type === type)?.value;
    const date = `${get('year')}-${get('month')}-${get('day')}`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { kind: 'hold' };
    if (campaign.endDate && date > campaign.endDate) return { kind: 'terminal', reason: 'campaign_expired' };
  } catch {
    return { kind: 'hold' };
  }
  if (state !== 'running') return { kind: 'hold' };
  if (!campaign.enrolledInstanceIds?.includes(instanceId)) return { kind: 'hold' };
  if (storage.senderReady && !(await storage.senderReady(instanceId))) return { kind: 'hold' };
  if (storage.getOptOut && (await storage.getOptOut(send.phone))) return { kind: 'hold' };
  if (storage.senderProtection && (await storage.senderProtection(instanceId, send.campaignId)) !== 'allowed')
    return { kind: 'hold' };
  return campaignWindowAllowed(campaign, recipient, at, productionCampaignPolicy())
    ? { kind: 'allowed' }
    : { kind: 'hold' };
}

/** Backward-compatible boolean view used by existing callers. */
export async function queuedCampaignWindowBlocked(
  storage: Pick<
    CampaignStorage,
    'findQueuedSend' | 'getLifecycle' | 'listRecipients' | 'getCampaign' | 'senderProtection' | 'followUpDecision'
  > &
    Partial<Pick<CampaignStorage, 'senderReady'>> &
    Partial<Pick<CampaignStorage, 'getOptOut'>>,
  instanceId: string,
  queueId: string,
  at = new Date(),
  dispatchEnabled = process.env.CAMPAIGN_DISPATCH_ENABLED === 'true',
): Promise<boolean> {
  const decision = await queuedCampaignWindowDecision(storage, instanceId, queueId, at, dispatchEnabled);
  return decision.kind === 'hold' || decision.kind === 'terminal';
}

/** A queued campaign must not retain a cap that is higher than its current definition. */
export async function queuedCampaignLimit(
  storage: Pick<CampaignStorage, 'findQueuedSend' | 'getCampaign'>,
  instanceId: string,
  queueId: string,
  admittedCap?: number,
  admittedHourlyCap?: number,
): Promise<{ kind: 'ordinary' } | { kind: 'hold' } | { kind: 'campaign'; cap: number; hourlyCap?: number }> {
  const send = await storage.findQueuedSend(instanceId, queueId);
  if (!send) return { kind: 'ordinary' };
  // Individual plain media has no durable outbound-queue path. An admitted
  // media marker must never be treated as an ordinary/legacy queued text body.
  if (send.mediaReferenceId !== undefined || send.mediaSha256 !== undefined) return { kind: 'hold' };
  const campaign = await storage.getCampaign(send.campaignId);
  if (
    !campaign ||
    (campaignHasMedia(campaign) && (!campaignMediaDispatchEnabled() || !campaignQueuedTextEligible(campaign, send))) ||
    !Number.isSafeInteger(campaign.defaultDailyCap) ||
    campaign.defaultDailyCap < 0 ||
    (admittedCap !== undefined && (!Number.isSafeInteger(admittedCap) || admittedCap < 0))
  )
    return { kind: 'hold' };
  try {
    const cap = numberCapWithWarmup(campaign.defaultDailyCap, campaign.warmup, new Date())!;
    const hourlyCaps = [campaign.hourlyCap, admittedHourlyCap].filter((value): value is number => value !== undefined);
    if (!hourlyCaps.every((value) => Number.isSafeInteger(value) && value >= 1 && value <= 1000000))
      return { kind: 'hold' };
    return {
      kind: 'campaign',
      cap: Math.min(cap, admittedCap ?? cap),
      ...(hourlyCaps.length ? { hourlyCap: Math.min(...hourlyCaps) } : {}),
    };
  } catch {
    return { kind: 'hold' };
  }
}
