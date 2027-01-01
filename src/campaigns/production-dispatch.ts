import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { CampaignDispatcher, DispatchPolicy, DispatchTransport } from './dispatch';
import { latestPriorCampaignTimes, outreachCategory, selectAudience } from './distribution';
import type { InboundTrigger } from './inbound-trigger';
import { campaignHasMedia, campaignMediaDispatchEnabled } from './media';
import { CampaignQueueWindowError } from './pre-transport-error';
import type { CampaignPlanningSource } from './router';
import { type CampaignSenderReadinessService, isCampaignSenderReady } from './sender-readiness';
import { isShabbatBlocked } from './shabbat-calendar';
import type { CampaignStorage } from './storage';

/** Runs one eligible recipient per tick using fresh audience, sender and conversation data. */
export class CampaignDispatchWorker {
  private running = false;
  private readonly dispatcher: CampaignDispatcher;
  private fenceGuard?: () => Promise<void>;

  constructor(
    private readonly storage: CampaignStorage & {
      pendingInboundTriggers?(campaignId: string): Promise<InboundTrigger[]>;
      finishInboundTrigger?(campaignId: string, phone: string): Promise<void>;
    },
    private readonly source: CampaignPlanningSource,
    transport: DispatchTransport,
    policy: DispatchPolicy,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.dispatcher = new CampaignDispatcher(
      storage,
      {
        send: async (instanceId, phone, template, sendId, dailyCap, hourlyCap) => {
          const guard = this.fenceGuard;
          if (template.media || (template.type !== undefined && template.type !== 'text')) {
            if (!guard) throw new CampaignQueueWindowError({ kind: 'hold' });
            try {
              await guard();
            } catch {
              throw new CampaignQueueWindowError({ kind: 'hold' });
            }
            return transport.send(instanceId, phone, template, sendId, dailyCap, hourlyCap, guard);
          }
          await guard?.();
          return transport.send(instanceId, phone, template, sendId, dailyCap, hourlyCap);
        },
      },
      policy,
      this.clock,
      Math.random,
      source.variablesFor?.bind(source),
    );
  }

  async tick(guard?: () => Promise<void>): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.fenceGuard = guard;
    try {
      if (!this.storage.listCampaigns || !this.source.contextFor)
        throw new Error('Campaign planning source unavailable');
      const campaigns = await this.storage.listCampaigns();
      for (const campaign of campaigns) {
        if ((await this.storage.getLifecycle(campaign.id)) !== 'running') continue;
        if (campaignHasMedia(campaign) && !campaignMediaDispatchEnabled()) continue;
        const snapshot = await this.source.snapshot(campaign);
        // Legacy running campaigns without a start snapshot must be explicitly enrolled.
        snapshot.senders = snapshot.senders.filter((sender) => campaign.enrolledInstanceIds?.includes(sender.id));
        const allRecipients = [...(await this.storage.listRecipients(campaign.id)), ...snapshot.recipients];
        const recipients = selectAudience(campaign, allRecipients);
        const currentSends = await this.storage.listSends(campaign.id);
        if (campaign.inboundTrigger && (!this.storage.pendingInboundTriggers || !this.storage.finishInboundTrigger))
          throw new Error('Inbound trigger storage unavailable');
        const triggers =
          campaign.inboundTrigger && this.storage.pendingInboundTriggers
            ? await this.storage.pendingInboundTriggers(campaign.id)
            : [];
        for (const trigger of triggers) {
          if (campaign.inboundTrigger?.messageMode === 'none') {
            await this.storage.finishInboundTrigger?.(campaign.id, trigger.phone);
            continue;
          }
          if (currentSends.some((row) => row.phone === trigger.phone && row.state !== 'released')) {
            await this.storage.finishInboundTrigger?.(campaign.id, trigger.phone);
            continue;
          }
          if (Date.parse(trigger.dueAt) > this.clock().getTime()) continue;
          const existing = recipients.find((row) => row.phone === trigger.phone);
          // Known but filtered-out people are not treated as new recipients.
          if (
            !existing &&
            allRecipients.some(
              (row) => row.phone === trigger.phone && row.sources.some((source) => source !== 'inbound-trigger'),
            )
          )
            continue;
          if (existing ? !campaign.inboundTrigger?.existing : !campaign.inboundTrigger?.newRecipients) continue;
          const context = await this.source.contextFor(trigger.phone);
          const sender = snapshot.senders.find((row) => row.id === trigger.instanceId);
          const lastInbound = context.engagementByInstance?.[trigger.instanceId]?.lastInboundAt;
          // Trust only the existing engagement record, on the number that received the event.
          if (
            !sender ||
            !lastInbound ||
            Date.parse(lastInbound) < Date.parse(trigger.receivedAt) - 60000 ||
            outreachCategory(sender, context, this.clock()) !== 'ENGAGED'
          )
            continue;
          context.previousInstanceId = trigger.instanceId;
          context.lastCampaignAt = latestPriorCampaignTimes(
            campaign.id,
            (
              await Promise.all(
                campaigns.filter((row) => row.id !== campaign.id).map((row) => this.storage.listSends(row.id)),
              )
            ).flat(),
          ).get(trigger.phone);
          const supplied = allRecipients.find(
            (row) => row.phone === trigger.phone && row.sources.includes('inbound-trigger'),
          );
          const person = existing ??
            supplied ?? { campaignId: campaign.id, phone: trigger.phone, sources: [], variables: {} };
          const triggered = { ...person, sources: [...new Set([...person.sources, 'inbound-trigger' as const])] };
          const triggerCampaign = campaign.inboundTrigger?.templates
            ? { ...campaign, templates: campaign.inboundTrigger.templates }
            : campaign;
          const result = await this.dispatcher.dispatch(
            triggerCampaign,
            triggered,
            context,
            snapshot.senders,
            'inbound-trigger',
          );
          if (result === 'follow_up_replied' && this.storage.resolveFollowUp) {
            const resolved = await this.storage.resolveFollowUp({
              campaignId: campaign.id,
              phone: trigger.phone,
              action: 'skip',
              operator: 'system',
              evidence: 'Confirmed reply after parent campaign send.',
            });
            if (resolved === 'skipped') await this.storage.finishInboundTrigger?.(campaign.id, trigger.phone);
            continue;
          }
          if (['sent', 'queued', 'uncertain'].includes(result)) {
            await this.storage.finishInboundTrigger?.(campaign.id, trigger.phone);
            return;
          }
          if (result === 'not_reserved') {
            const sends = await this.storage.listSends(campaign.id);
            if (sends.some((row) => row.phone === trigger.phone && row.state !== 'released')) {
              await this.storage.finishInboundTrigger?.(campaign.id, trigger.phone);
            }
            continue;
          }
          if (['paced', 'worker_busy', 'content_changed'].includes(result)) return;
        }
        const waiting = new Set(triggers.map((row) => row.phone));
        for (const recipient of recipients) {
          if (waiting.has(recipient.phone)) continue;
          if (currentSends.some((row) => row.phone === recipient.phone && row.state !== 'released')) continue;
          // Fetch even for imported-only recipients; a missing lookup must never mean no prior conversation.
          const context = await this.source.contextFor(recipient.phone);
          const prior = latestPriorCampaignTimes(
            campaign.id,
            (
              await Promise.all(
                campaigns.filter((row) => row.id !== campaign.id).map((row) => this.storage.listSends(row.id)),
              )
            ).flat(),
          ).get(recipient.phone);
          if (prior) context.lastCampaignAt = prior;
          const result = await this.dispatcher.dispatch(campaign, recipient, context, snapshot.senders);
          if (result === 'follow_up_replied' && this.storage.resolveFollowUp) {
            await this.storage.resolveFollowUp({
              campaignId: campaign.id,
              phone: recipient.phone,
              action: 'skip',
              operator: 'system',
              evidence: 'Confirmed reply after parent campaign send.',
            });
            continue;
          }
          if (['sent', 'queued', 'uncertain', 'paced', 'worker_busy', 'content_changed'].includes(result)) return;
        }
        await this.dispatcher.completeIfFinished(campaign);
      }
    } finally {
      this.running = false;
      this.fenceGuard = undefined;
    }
  }
}

// A dedicated PostgreSQL transaction holds this lock until the tick ends or its
// connection dies. Transaction pooling is safe because the transaction pins its backend. The row remains an ownership marker for crash recovery and
// compatibility with installations that still have a legacy token.
const FENCE_KEY = 1689002187;
type FencePool = Pick<Pool, 'connect'>;
type FenceState = { busy: boolean; blockedSince?: number; lastAlert?: number };
const fenceStates = new WeakMap<object, FenceState>();

/** Commit recovery on a second connection while the lock transaction remains open. */
async function recoverFence(pool: FencePool, token: string | null, expectedToken?: string): Promise<void> {
  const client = await pool.connect();
  let failed = false;
  const onError = () => {
    failed = true;
  };
  client.on('error', onError);
  try {
    await client.query('BEGIN');
    const current = await client.query<{ token: string | null }>(
      'SELECT token FROM campaigns.dispatch_fence WHERE id=1 FOR UPDATE',
    );
    if (current.rows.length !== 1 || (expectedToken !== undefined && current.rows[0].token !== expectedToken))
      throw new Error('Campaign dispatch fence ownership changed');
    await client.query(`UPDATE campaigns.sends SET payload = payload || jsonb_build_object(
      'state', 'uncertain', 'updatedAt', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'recoveryReason', 'dispatch_fence_recovery') WHERE payload->>'state' = 'dispatching'`);
    const marker = await client.query('UPDATE campaigns.dispatch_fence SET token=$1 WHERE id=1', [token]);
    if (marker.rowCount !== 1) throw new Error('Campaign dispatch fence marker missing');
    await client.query('COMMIT');
  } catch (error) {
    failed = true;
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.removeListener('error', onError);
    client.release(failed ? new Error('Campaign fence recovery failed') : undefined);
  }
}

/** One owner per database; a dead PostgreSQL session automatically releases the lock. */
export async function runCampaignTickWithLock(
  pool: FencePool,
  worker: Pick<CampaignDispatchWorker, 'tick'>,
  alertMs = Number(process.env.CAMPAIGN_FENCE_ALERT_MS ?? 180000),
): Promise<void> {
  if (!Number.isSafeInteger(alertMs) || alertMs < 1000) throw new Error('Invalid campaign fence alert interval');
  const state = fenceStates.get(pool) ?? { busy: false };
  fenceStates.set(pool, state);
  const blocked = () => {
    const now = Date.now();
    state.blockedSince ??= now;
    if (now - state.blockedSince >= alertMs && (!state.lastAlert || now - state.lastAlert >= alertMs)) {
      console.error('Campaign dispatch fence has blocked dispatch for at least %d ms', now - state.blockedSince);
      state.lastAlert = now;
    }
  };
  if (state.busy) {
    blocked();
    return;
  }
  state.busy = true;
  let client: PoolClient | undefined;
  let broken = false;
  const onError = () => {
    broken = true;
  };
  try {
    client = await pool.connect();
    client.on('error', onError);
    await client.query('BEGIN');
    const acquired = await client.query<{ acquired: boolean }>('SELECT pg_try_advisory_xact_lock($1) AS acquired', [
      FENCE_KEY,
    ]);
    if (!acquired.rows[0]?.acquired) {
      blocked();
      return;
    }
    state.blockedSince = undefined;
    state.lastAlert = undefined;
    const token = randomUUID();
    await recoverFence(pool, token);
    const guard = async () => {
      if (broken) throw new Error('Campaign dispatch fence connection lost');
      await client!.query('SELECT 1');
      if (broken) throw new Error('Campaign dispatch fence connection lost');
    };
    await guard();
    await worker.tick(guard);
    // Never clear the marker until any interrupted dispatches are uncertain.
    await guard();
    await recoverFence(pool, null, token);
  } catch (error) {
    broken = true;
    throw error;
  } finally {
    if (client) {
      if (!broken) {
        try {
          await client.query('ROLLBACK');
        } catch {
          broken = true;
        }
      }
      client.removeListener('error', onError);
      client.release(broken ? new Error('Campaign fence connection lost') : undefined);
    }
    state.busy = false;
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

/** Bind the live sender without dropping campaign limits. */
export function bindCampaignService(
  service: CampaignSenderReadinessService & {
    sendCampaignMessage: (
      phone: string,
      template: import('./model').CampaignTemplate,
      sendId: string,
      campaignDailyCap: number,
      campaignHourlyCap?: number,
      transportFence?: () => Promise<void>,
    ) => Promise<import('./dispatch').DispatchReceipt>;
  },
) {
  return {
    get connected() {
      return isCampaignSenderReady(service);
    },
    sendCampaignMessage: (
      phone: string,
      template: import('./model').CampaignTemplate,
      sendId: string,
      campaignDailyCap: number,
      campaignHourlyCap?: number,
      transportFence?: () => Promise<void>,
    ) =>
      transportFence
        ? service.sendCampaignMessage(phone, template, sendId, campaignDailyCap, campaignHourlyCap, transportFence)
        : service.sendCampaignMessage(phone, template, sendId, campaignDailyCap, campaignHourlyCap),
  };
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
          campaignHourlyCap?: number,
          transportFence?: () => Promise<void>,
        ): Promise<import('./dispatch').DispatchReceipt>;
      }
    | undefined
  >,
): DispatchTransport {
  return {
    send: async (instanceId, phone, template, sendId, campaignDailyCap, campaignHourlyCap, transportFence) => {
      const media = template.media || (template.type !== undefined && template.type !== 'text');
      if (media && !transportFence) throw new CampaignQueueWindowError({ kind: 'hold' });
      const service = await resolve(instanceId);
      if (!service) throw new Error('Campaign sending instance unavailable');
      const connected = service.connected;
      // An explicit false is known before transport; missing or ambiguous evidence remains uncertain.
      if (connected === false) throw new CampaignQueueWindowError({ kind: 'hold' });
      if (connected !== true) throw new Error('Campaign sending instance unavailable');
      if (media)
        return service.sendCampaignMessage(
          phone,
          template,
          sendId,
          campaignDailyCap,
          campaignHourlyCap,
          transportFence,
        );
      return service.sendCampaignMessage(phone, template, sendId, campaignDailyCap, campaignHourlyCap);
    },
  };
}
