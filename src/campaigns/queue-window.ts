import { withinSendingWindow } from './dispatch';
import { productionCampaignPolicy } from './production-dispatch';
import type { CampaignStorage } from './storage';

/** A delayed campaign must still satisfy current scheduling intent and its recipient's window. */
export async function queuedCampaignWindowBlocked(
  storage: Pick<CampaignStorage, 'findQueuedSend' | 'getLifecycle' | 'listRecipients'>,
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
  return !withinSendingWindow(at, recipient.timezone, productionCampaignPolicy(), recipient);
}
