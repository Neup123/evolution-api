import type { CampaignWebhookClaim, CampaignWebhookDeliveryResult } from './model';
import type { CampaignStorage } from './storage';
import { deliverConfiguredWebhook, StoredWebhookTransport } from './webhook-delivery';

export interface WebhookWorkerStorage extends CampaignStorage {
  claimWebhook(leaseMs: number): Promise<CampaignWebhookClaim | undefined>;
  renewWebhook(claim: CampaignWebhookClaim, leaseMs: number): Promise<boolean>;
  finishWebhook(claim: CampaignWebhookClaim, result: CampaignWebhookDeliveryResult): Promise<boolean>;
}

export interface WebhookWorkerOptions {
  leaseMs: number;
  pollMs: number;
  batchSize: number;
}

export function webhookWorkerOptions(env: NodeJS.ProcessEnv): WebhookWorkerOptions | undefined {
  if ((env.DATABASE_PROVIDER ?? 'postgresql') !== 'postgresql' || env.CAMPAIGN_WEBHOOK_WORKER_ENABLED === 'false') {
    return undefined;
  }
  return {
    leaseMs: Number(env.CAMPAIGN_WEBHOOK_LEASE_MS ?? 60000),
    pollMs: Number(env.CAMPAIGN_WEBHOOK_POLL_MS ?? 1000),
    batchSize: Number(env.CAMPAIGN_WEBHOOK_BATCH_SIZE ?? 10),
  };
}

export class CampaignWebhookWorker {
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  private active = false;
  private stopped = false;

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
      while (!this.stopped && count < this.options.batchSize) {
        const claim = await this.storage.claimWebhook(this.options.leaseMs);
        if (!claim) break;
        let lost = false;
        let pending: Promise<void> | undefined;
        const heartbeat = setInterval(
          () => {
            if (pending || lost) return;
            pending = this.storage
              .renewWebhook(claim, this.options.leaseMs)
              .then((renewed) => {
                if (!renewed) lost = true;
              })
              .catch(() => {
                lost = true;
              })
              .finally(() => {
                pending = undefined;
              });
          },
          Math.max(1, Math.floor(this.options.leaseMs / 3)),
        );
        heartbeat.unref();
        let result: CampaignWebhookDeliveryResult;
        try {
          result = (await this.deliver(this.storage, this.transport, claim.event.campaignId, claim.event.id))
            ? 'delivered'
            : 'disabled';
        } catch {
          result = 'failed';
        } finally {
          clearInterval(heartbeat);
          await pending;
        }
        if (lost || !(await this.storage.finishWebhook(claim, result))) this.reportError();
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
    this.stopped = false;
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
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }
}
