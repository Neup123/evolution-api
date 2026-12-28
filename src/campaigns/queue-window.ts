import { campaignWindowAllowed } from './dispatch';
import { productionCampaignPolicy } from './production-dispatch';
import type { CampaignStorage } from './storage';

/** A delayed campaign must still satisfy current scheduling intent and its recipient's window. */
export async function queuedCampaignWindowBlocked(
  storage: Pick<CampaignStorage, 'findQueuedSend' | 'getLifecycle' | 'listRecipients' | 'getCampaign'>,
  instanceId: string,
  queueId: string,
  at = new Date(),
  dispatchEnabled = process.env.CAMPAIGN_DISPATCH_ENABLED === 'true',
): Promise<boolean> {
  const send = await storage.findQueuedSend(instanceId, queueId);
  if (!send) return false;
  if (!dispatchEnabled) return true;
  if ((await storage.getLifecycle(send.campaignId)) !== 'running') return true;
  const recipient = (await storage.listRecipients(send.campaignId)).find((row) => row.phone === send.phone);
  if (!recipient) return true;
  const campaign = await storage.getCampaign(send.campaignId);
  return !campaign || !campaignWindowAllowed(campaign, recipient, at, productionCampaignPolicy());
}

/** A queued campaign must not retain a cap that is higher than its current definition. */
export async function queuedCampaignLimit(
  storage: Pick<CampaignStorage, 'findQueuedSend' | 'getCampaign'>,
  instanceId: string,
  queueId: string,
  admittedCap?: number,
): Promise<{ kind: 'ordinary' } | { kind: 'hold' } | { kind: 'campaign'; cap: number }> {
  const send = await storage.findQueuedSend(instanceId, queueId);
  if (!send) return { kind: 'ordinary' };
  const campaign = await storage.getCampaign(send.campaignId);
  if (
    !campaign ||
    !Number.isSafeInteger(campaign.defaultDailyCap) ||
    campaign.defaultDailyCap < 0 ||
    (admittedCap !== undefined && (!Number.isSafeInteger(admittedCap) || admittedCap < 0))
  )
    return { kind: 'hold' };
  return { kind: 'campaign', cap: Math.min(campaign.defaultDailyCap, admittedCap ?? campaign.defaultDailyCap) };
}
