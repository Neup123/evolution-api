import type { CampaignWebhookClaim, CampaignWebhookDeliveryResult } from './model';
import type { CampaignStorage } from './storage';
import { deliverConfiguredWebhook, StoredWebhookTransport } from './webhook-delivery';

export interface WebhookWorkerStorage extends CampaignStorage {
  claimWebhook(leaseMs: number): Promise<CampaignWebhookClaim | undefined>;
  finishWebhook(claim: CampaignWebhookClaim, result: CampaignWebhookDeliveryResult): Promise<boolean>;
}

export interface WebhookWorkerOptions {
  leaseMs: number;
  pollMs: number;
  batchSize: number;
}

export class CampaignWebhookWorker {
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  private active = false;

  constructor(
    private readonly storage: WebhookWorkerStorage,
    private readonly transport: StoredWebhookTransport,
    private readonly options: WebhookWorkerOptions,
    private readonly reportError: () => void,
    private readonly deliver = deliverConfiguredWebhook,
  ) {
    for (const value of Object.values(options)) {
      if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Invalid webhook worker options');
    }
  }

  async drain(): Promise<number> {
    if (this.active) return 0;
    this.active = true;
    try {
      let count = 0;
      while (count < this.options.batchSize) {
        const claim = await this.storage.claimWebhook(this.options.leaseMs);
        if (!claim) break;
        let result: CampaignWebhookDeliveryResult;
        try {
          result = (await this.deliver(this.storage, this.transport, claim.event.campaignId, claim.event.id))
            ? 'delivered'
            : 'disabled';
        } catch {
          result = 'failed';
        }
        if (!(await this.storage.finishWebhook(claim, result))) this.reportError();
        count++;
      }
      return count;
    } finally {
      this.active = false;
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    const poll = async () => {
      try {
        await this.drain();
      } catch {
        this.reportError();
      } finally {
        if (this.running) {
          this.timer = setTimeout(poll, this.options.pollMs);
          this.timer.unref();
        }
      }
    };
    void poll();
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
  }
}
