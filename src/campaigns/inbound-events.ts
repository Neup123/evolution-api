import { captureInboundReplies } from './inbound-replies';
import { captureInboundTriggers } from './inbound-trigger';
import { suppressInboundOptOut } from './opt-out';
import type { PostgresCampaignStorage } from './postgres-storage';
import { captureCampaignReceipts } from './receipt-correlation';

type InboundOptions = {
  storage: PostgresCampaignStorage;
  resolveInstanceId: (instanceName: string) => Promise<string | undefined>;
  reconcileReceipts: () => Promise<void>;
  warn: (message: string) => void;
};

/** The production EventManager callback, independent of server startup and live providers. */
export function createCampaignInboundHandler({ storage, resolveInstanceId, reconcileReceipts, warn }: InboundOptions) {
  return async (event: string, data: unknown, transportDateTime: string, instanceName: string) => {
    // Channel webhook dateTime is local-clock formatted with a Z suffix; use actual UTC here.
    void transportDateTime;
    const eventName = event
      .toLowerCase()
      .replace(/_/g, '.')
      .replace(/^message\.receipt\.update$/, 'message-receipt.update');
    if (eventName === 'messages.upsert') {
      let instanceId: string | undefined;
      try {
        instanceId = await resolveInstanceId(instanceName);
      } catch {
        warn('Campaign opt-out sender attribution unavailable');
      }
      const optedOut = await suppressInboundOptOut(storage, event, data, new Date().toISOString(), instanceId);
      if (optedOut && instanceId) {
        try {
          await storage.senderProtection(instanceId);
        } catch {
          warn('Sender opt-out protection evaluation failed');
        }
      }
      if (instanceId) {
        try {
          await captureInboundReplies(storage, instanceId, data, new Date());
        } catch {
          warn('Campaign inbound reply capture failed');
        }
      }
      if (process.env.CAMPAIGN_DISPATCH_ENABLED === 'true') {
        try {
          const triggerInstanceId = await resolveInstanceId(instanceName);
          if (triggerInstanceId) await captureInboundTriggers(storage, triggerInstanceId, event, data, new Date());
        } catch {
          warn('Campaign inbound trigger capture failed');
        }
      }
      return;
    }
    if (!['messages.update', 'message-receipt.update'].includes(eventName)) return;
    try {
      const instanceId = await resolveInstanceId(instanceName);
      if (instanceId) {
        await captureCampaignReceipts(storage, instanceId, event, data, new Date().toISOString());
        void reconcileReceipts().catch(() => warn('Campaign receipt reconciliation failed'));
      }
    } catch {
      warn('Campaign receipt capture failed');
    }
  };
}
