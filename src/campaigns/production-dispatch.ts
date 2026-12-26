import { randomUUID } from 'node:crypto';

import { CampaignDispatcher, DispatchPolicy, DispatchTransport } from './dispatch';
import { selectAudience } from './distribution';
import type { CampaignPlanningSource } from './router';
import { isShabbatBlocked } from './shabbat-calendar';
import type { CampaignStorage } from './storage';

/** Runs one eligible recipient per tick using fresh audience, sender and conversation data. */
export class CampaignDispatchWorker {
  private running = false;
  private readonly dispatcher: CampaignDispatcher;

  constructor(
    private readonly storage: CampaignStorage,
    private readonly source: CampaignPlanningSource,
    transport: DispatchTransport,
    policy: DispatchPolicy,
    clock?: () => Date,
  ) {
    this.dispatcher = new CampaignDispatcher(storage, transport, policy, clock);
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (!this.storage.listCampaigns || !this.source.contextFor)
        throw new Error('Campaign planning source unavailable');
      const campaigns = await this.storage.listCampaigns();
      for (const campaign of campaigns) {
        if ((await this.storage.getLifecycle(campaign.id)) !== 'running') continue;
        const snapshot = await this.source.snapshot(campaign);
        const recipients = selectAudience(campaign, [
          ...(await this.storage.listRecipients(campaign.id)),
          ...snapshot.recipients,
        ]);
        const currentSends = await this.storage.listSends(campaign.id);
        for (const recipient of recipients) {
          if (currentSends.some((row) => row.phone === recipient.phone && row.state !== 'released')) continue;
          // Fetch even for imported-only recipients; a missing lookup must never mean no prior conversation.
          const context = await this.source.contextFor(recipient.phone);
          const prior = (
            await Promise.all(
              campaigns.filter((row) => row.id !== campaign.id).map((row) => this.storage.listSends(row.id)),
            )
          )
            .flat()
            .filter((row) => row.phone === recipient.phone && !['released', 'failed'].includes(row.state))
            .map((row) => row.updatedAt)
            .sort()
            .slice(-1)[0];
          if (prior) context.lastCampaignAt = prior;
          const result = await this.dispatcher.dispatch(campaign, recipient, context, snapshot.senders);
          if (['sent', 'queued', 'uncertain', 'paced', 'worker_busy'].includes(result)) return;
        }
        await this.dispatcher.completeIfFinished(campaign);
      }
    } finally {
      this.running = false;
    }
  }
}

/** A durable fence is not expired automatically while an external send may still be in flight. */
export async function runCampaignTickWithLock(
  db: { $queryRawUnsafe<T>(sql: string, ...args: unknown[]): Promise<T> },
  worker: Pick<CampaignDispatchWorker, 'tick'>,
): Promise<void> {
  const token = randomUUID();
  const rows = await db.$queryRawUnsafe<{ token: string }[]>(
    'UPDATE campaigns.dispatch_fence SET token=$1 WHERE id=1 AND token IS NULL RETURNING token',
    token,
  );
  if (!rows.length) return;
  try {
    await worker.tick();
  } finally {
    await db.$queryRawUnsafe(
      'UPDATE campaigns.dispatch_fence SET token=NULL WHERE id=1 AND token=$1 RETURNING id',
      token,
    );
  }
}

/** Shared by fresh dispatch and delayed queue delivery. */
export function productionCampaignPolicy(env: NodeJS.ProcessEnv = process.env): DispatchPolicy {
  return {
    startHour: Number(env.CAMPAIGN_WINDOW_START_HOUR ?? 9),
    endHour: Number(env.CAMPAIGN_WINDOW_END_HOUR ?? 17),
    minimumIntervalMs: Number(env.CAMPAIGN_MINIMUM_INTERVAL_MS ?? 3000),
    jitterMs: Number(env.CAMPAIGN_JITTER_MS ?? 1000),
    failureThreshold: Number(env.CAMPAIGN_FAILURE_THRESHOLD ?? 3),
    breakerPauseMs: Number(env.CAMPAIGN_BREAKER_PAUSE_MS ?? 60000),
    isShabbat: isShabbatBlocked,
  };
}

export function startCampaignDispatchWorker(
  worker: CampaignDispatchWorker,
  intervalMs: number,
  run: () => Promise<void> = () => worker.tick(),
): NodeJS.Timeout {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1000) throw new Error('Invalid campaign polling interval');
  const timer = setInterval(() => {
    void run().catch(() => console.error('Campaign dispatch tick failed'));
  }, intervalMs);
  timer.unref?.();
  return timer;
}

/** Restrict this boundary to services that explicitly implement campaign admission. */
export function createCoreCampaignTransport(
  resolve: (instanceId: string) => Promise<
    | {
        connected: boolean;
        sendCampaignMessage(
          phone: string,
          template: import('./model').CampaignTemplate,
          sendId: string,
          campaignDailyCap: number,
        ): Promise<import('./dispatch').DispatchReceipt>;
      }
    | undefined
  >,
): DispatchTransport {
  return {
    send: async (instanceId, phone, template, sendId, campaignDailyCap) => {
      const service = await resolve(instanceId);
      if (!service?.connected) throw new Error('Campaign sending instance unavailable');
      return service.sendCampaignMessage(phone, template, sendId, campaignDailyCap);
    },
  };
}
