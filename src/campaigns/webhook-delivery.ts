import type { AxiosInstance } from 'axios';

import type { CampaignStorage } from './storage';
import { createCampaignWebhookClient } from './webhook-destination';

export interface StoredWebhookTransport {
  deliverStoredCampaignEvent(
    client: AxiosInstance,
    signingSecret: string,
    storage: CampaignStorage,
    campaignId: string,
    eventId: string,
  ): Promise<void>;
}

/** Single-event delivery boundary; scheduling and claiming belong to the outbox worker. */
export async function deliverConfiguredWebhook(
  storage: CampaignStorage,
  transport: StoredWebhookTransport,
  campaignId: string,
  eventId: string,
  createClient: (target: string) => Promise<AxiosInstance> = createCampaignWebhookClient,
): Promise<boolean> {
  const campaign = await storage.getCampaign(campaignId);
  if (!campaign?.webhook) return false;
  const client = await createClient(campaign.webhook.targetUrl);
  try {
    await transport.deliverStoredCampaignEvent(client, campaign.webhook.signingSecret, storage, campaignId, eventId);
    return true;
  } finally {
    client.defaults.httpsAgent?.destroy();
  }
}
