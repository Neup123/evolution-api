import { randomUUID } from 'node:crypto';

import { numberCapWithWarmup } from '../utils/outreach-warmup';
import { assignRecipient, RecipientContext, selectAudience, SenderSnapshot } from './distribution';
import { CampaignState } from './lifecycle';
import { campaignHasMedia, campaignMediaDispatchEnabled } from './media';
import { CampaignDefinition, CampaignRecipient, CampaignTemplate } from './model';
import { CampaignQueueWindowError } from './pre-transport-error';
import { CampaignStorage } from './storage';
import { campaignVariableNames, isBuiltInCampaignVariable, resolveCampaignVariables } from './variable-fields';

export interface DispatchPolicy {
  startHour: number;
  endHour: number;
  minimumIntervalMs: number;
  jitterMs: number;
  failureThreshold: number;
  breakerPauseMs: number;
  isShabbat: (at: Date, timezone: string, recipient?: CampaignRecipient) => boolean;
}

export type DispatchReceipt = { messageId: string } | { queued: true; queueId: string; correlated: true };

export interface DispatchTransport {
  send(
    instanceId: string,
    phone: string,
    template: CampaignTemplate,
    sendId: string,
    campaignDailyCap: number,
    campaignHourlyCap?: number,
    /** Internal current worker advisory-fence check, required only for media. */
    transportFence?: () => Promise<void>,
  ): Promise<DispatchReceipt>;
}

/** Fail closed on missing timezone or calendar errors. Hours are local, end exclusive. */
export function withinSendingWindow(
  at: Date,
  timezone: string | undefined,
  policy: DispatchPolicy,
  recipient?: CampaignRecipient,
): boolean {
  if (!timezone) return false;
  try {
    const hour = Number(
      new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: 'numeric', hourCycle: 'h23' }).format(at),
    );
    const { startHour, endHour } = policy;
    if (startHour < 0 || startHour >= 24 || endHour < 0 || endHour > 24 || startHour === endHour) return false;
    const inWindow = startHour < endHour ? hour >= startHour && hour < endHour : hour >= startHour || hour < endHour;
    return inWindow && !policy.isShabbat(at, timezone, recipient);
  } catch {
    return false;
  }
}

export function campaignWindowAllowed(
  campaign: CampaignDefinition,
  recipient: CampaignRecipient,
  now: Date,
  policy: DispatchPolicy,
): boolean {
  if (!recipient.timezone) return false;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: recipient.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const get = (type: string) => parts.find((part) => part.type === type)?.value;
    const localDate = `${get('year')}-${get('month')}-${get('day')}`;
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(localDate) ||
      (campaign.startDate && localDate < campaign.startDate) ||
      (campaign.endDate && localDate > campaign.endDate)
    )
      return false;
  } catch {
    return false;
  }
  const window = campaign.sendingWindow ?? { startHour: 9, endHour: 22 };
  if (!withinSendingWindow(now, recipient.timezone, { ...policy, ...window }, recipient)) return false;
  return true;
}

/** Process-local pacing/breaker state. One dispatcher must own a sender at a time. */
export class CampaignDispatcher {
  private readonly nextAt = new Map<string, number>();
  private readonly failures = new Map<string, number>();
  private readonly pausedUntil = new Map<string, number>();
  private busy = false;

  constructor(
    private readonly storage: CampaignStorage & { getLifecycle?(id: string): Promise<CampaignState | undefined> },
    private readonly transport: DispatchTransport,
    private readonly policy: DispatchPolicy,
    private readonly clock = () => new Date(),
    private readonly random = Math.random,
    private readonly variablesFor?: (
      phone: string,
      instanceId: string,
      language: string,
      timezone?: string,
    ) => Promise<Record<string, string>>,
  ) {
    if (
      !Number.isFinite(policy.minimumIntervalMs) ||
      policy.minimumIntervalMs < 0 ||
      !Number.isFinite(policy.jitterMs) ||
      policy.jitterMs < 0 ||
      !Number.isInteger(policy.failureThreshold) ||
      policy.failureThreshold < 1 ||
      !Number.isFinite(policy.breakerPauseMs) ||
      policy.breakerPauseMs <= 0
    )
      throw new Error('Invalid dispatch policy');
  }

  /** Only a fully materialized audience can be completed; live contact audiences need a scheduler snapshot. */
  async completeIfFinished(campaign: CampaignDefinition): Promise<boolean> {
    if ((await this.storage.getLifecycle(campaign.id)) !== 'running') return false;
    if (campaign.inboundTrigger || campaign.audience.sources.includes('contacts')) return false;
    const recipients = selectAudience(campaign, await this.storage.listRecipients(campaign.id));
    if (!recipients.length) return false;
    const sends = await this.storage.listSends(campaign.id);
    // Released attempts are pending, and ambiguous deliveries are not confirmed terminal outcomes.
    const finished = new Set(
      sends
        .filter((row) => ['sent', 'delivered', 'read', 'replied', 'failed'].includes(row.state))
        .map((row) => row.phone),
    );
    for (const phone of (await this.storage.listFollowUpDispositions?.(campaign.id)) ?? []) finished.add(phone);
    if (!recipients.every((recipient) => finished.has(recipient.phone))) return false;
    return this.storage.transitionLifecycle(campaign.id, 'running', 'complete');
  }

  async dispatch(
    campaign: CampaignDefinition,
    recipient: CampaignRecipient,
    context: RecipientContext,
    senders: readonly SenderSnapshot[],
    source?: 'inbound-trigger',
  ): Promise<string> {
    if (this.busy) return 'worker_busy';
    this.busy = true;
    try {
      if (!this.storage.getLifecycle || (await this.storage.getLifecycle(campaign.id)) !== 'running') {
        return 'campaign_inactive';
      }
      // A prepared media definition is not a permission to start delivery.
      // Fail closed on the entire mixed campaign until media lifecycle review.
      if (campaignHasMedia(campaign) && !campaignMediaDispatchEnabled()) return 'media_dispatch_unavailable';
      const now = this.clock();
      if (!campaignWindowAllowed(campaign, recipient, now, this.policy)) return 'outside_window';
      if (await this.storage.getOptOut(recipient.phone)) return 'opted_out';
      const candidates = senders.filter(
        (sender) =>
          (this.pausedUntil.get(sender.id) ?? 0) <= now.getTime() &&
          sender.connected &&
          sender.campaignsAllowed &&
          !sender.safetyDisabled &&
          (campaign.participatingInstances === 'all' || campaign.participatingInstances.includes(sender.id)),
      );
      const protection = this.storage.senderProtection;
      const decisions = protection
        ? await Promise.all(candidates.map((sender) => protection.call(this.storage, sender.id, campaign.id)))
        : candidates.map(() => 'allowed');
      const available = candidates.filter((_, index) => decisions[index] === 'allowed');
      const planned = assignRecipient(campaign, recipient, context, available, now);
      if ('excluded' in planned) return planned.excluded;
      const database =
        this.variablesFor && campaignVariableNames(campaign).length
          ? await this.variablesFor(recipient.phone, planned.instanceId, planned.language, recipient.timezone)
          : {};
      const resolved = resolveCampaignVariables(campaign, recipient, database, {
        region: context.region,
        senderName: available.find((sender) => sender.id === planned.instanceId)?.name,
      });
      const persisted = await this.storage.resolveRecipientDefaults({
        ...recipient,
        variables: { ...recipient.variables, ...resolved.values },
        variableOrigins: Object.fromEntries(
          Object.entries(resolved.sources).filter(([, origin]) => origin !== 'missing'),
        ) as CampaignRecipient['variableOrigins'],
      });
      // Resolve built-ins again from the persisted recipient; imports cannot impersonate them.
      const effectiveResolved = resolveCampaignVariables(campaign, persisted, database, {
        region: context.region,
        senderName: available.find((sender) => sender.id === planned.instanceId)?.name,
      });
      const currentOrigins = { ...persisted.variableOrigins };
      const builtInValues: Record<string, string> = {};
      for (const [name, value] of Object.entries(effectiveResolved.values)) {
        if (!isBuiltInCampaignVariable(name)) continue;
        builtInValues[name] = value;
        delete currentOrigins[name];
        if (effectiveResolved.sources[name] !== 'missing') currentOrigins[name] = effectiveResolved.sources[name];
      }
      const assignment = assignRecipient(
        campaign,
        {
          ...persisted,
          variables: { ...persisted.variables, ...builtInValues },
          variableOrigins: currentOrigins,
        },
        context,
        available,
        now,
      );
      if ('excluded' in assignment) return assignment.excluded;
      if (assignment.instanceId !== planned.instanceId || assignment.language !== planned.language)
        return 'assignment_changed';
      if (campaign.followUpOfCampaignId) {
        const followUp = await this.storage.followUpDecision?.(campaign.followUpOfCampaignId, recipient.phone);
        if (followUp !== 'eligible')
          return followUp === 'replied' ? 'follow_up_replied' : 'follow_up_evidence_unavailable';
      }
      const media = assignment.template.media;
      if ((assignment.template.type !== undefined && assignment.template.type !== 'text') || media !== undefined) {
        if (!campaignMediaDispatchEnabled() || !media || assignment.template.type !== media.type)
          return 'media_dispatch_unavailable';
      }
      const sender = assignment.instanceId;
      if (this.storage.senderProtection && (await this.storage.senderProtection(sender, campaign.id)) !== 'allowed')
        return 'sender_protection_hold';
      if ((this.nextAt.get(sender) ?? 0) > now.getTime()) return 'paced';
      const id = randomUUID();
      const at = now.toISOString();
      const reserved = await this.storage.reserve(
        {
          id,
          campaignId: campaign.id,
          phone: recipient.phone,
          instanceId: sender,
          language: assignment.language,
          ...(campaign.contentRevision ? { contentRevision: campaign.contentRevision } : {}),
          ...(media ? { mediaReferenceId: media.id, mediaSha256: media.sha256 } : {}),
          ...(source ? { source } : {}),
          state: 'reserved',
          createdAt: at,
          updatedAt: at,
        },
        campaign.contentRevision ?? null,
      );
      if (!reserved) {
        const current = await this.storage.getCampaign(campaign.id);
        if (current && (current.contentRevision ?? null) !== (campaign.contentRevision ?? null))
          return 'content_changed';
        await this.completeIfFinished(campaign);
        return 'not_reserved';
      }
      if ((await this.storage.getLifecycle(campaign.id)) !== 'running') {
        if (!(await this.storage.transition(id, 'reserved', 'released', this.clock().toISOString()))) {
          throw new Error('Inactive campaign reservation could not be released');
        }
        return 'campaign_inactive';
      }
      if (!(await this.storage.transition(id, 'reserved', 'dispatching', at))) return 'reservation_lost';
      // Recheck after the asynchronous reservation transition, immediately before transport.
      // The repository cannot atomically fence an external transport invocation.
      if ((await this.storage.getLifecycle(campaign.id)) !== 'running') {
        if (!(await this.storage.transition(id, 'dispatching', 'released', this.clock().toISOString()))) {
          throw new Error('Inactive campaign dispatch could not be released');
        }
        return 'campaign_inactive';
      }
      if (await this.storage.getOptOut(recipient.phone)) {
        if (!(await this.storage.transition(id, 'dispatching', 'released', this.clock().toISOString())))
          throw new Error('Opted-out campaign dispatch could not be released');
        return 'opted_out';
      }
      if (this.storage.senderProtection && (await this.storage.senderProtection(sender, campaign.id)) !== 'allowed') {
        if (!(await this.storage.transition(id, 'dispatching', 'released', this.clock().toISOString())))
          throw new Error('Protected sender reservation could not be released');
        return 'sender_protection_hold';
      }
      if (campaign.followUpOfCampaignId) {
        const followUp = await this.storage.followUpDecision?.(campaign.followUpOfCampaignId, recipient.phone);
        if (followUp !== 'eligible') {
          if (!(await this.storage.transition(id, 'dispatching', 'released', this.clock().toISOString())))
            throw new Error('Follow-up reservation could not be released');
          return followUp === 'replied' ? 'follow_up_replied' : 'follow_up_evidence_unavailable';
        }
      }
      const interval = this.policy.minimumIntervalMs + this.random() * this.policy.jitterMs;
      this.nextAt.set(sender, now.getTime() + interval);
      let result: DispatchReceipt;
      try {
        result = await this.transport.send(
          sender,
          recipient.phone,
          assignment.template,
          id,
          numberCapWithWarmup(campaign.defaultDailyCap, campaign.warmup, this.clock())!,
          campaign.hourlyCap,
        );
      } catch (error) {
        if (error instanceof CampaignQueueWindowError) {
          if (!(await this.storage.transition(id, 'dispatching', 'released', this.clock().toISOString())))
            throw new Error('Pre-transport hold could not release reservation');
          return 'sender_protection_hold';
        }
        const failures = (this.failures.get(sender) ?? 0) + 1;
        this.failures.set(sender, failures);
        if (failures >= this.policy.failureThreshold) {
          this.pausedUntil.set(sender, this.clock().getTime() + this.policy.breakerPauseMs);
          this.failures.set(sender, 0);
        }
        // Transport exceptions are ambiguous; never release or retry this reservation.
        if (!(await this.storage.transition(id, 'dispatching', 'uncertain', this.clock().toISOString()))) {
          const current = (await this.storage.listSends(campaign.id)).find((send) => send.id === id);
          if (!current?.queueId) throw new Error('Campaign delivery state could not be recorded');
        }
        return 'uncertain';
      } finally {
        // Start pacing after the transport finishes, including typing and acknowledgement time.
        this.nextAt.set(sender, this.clock().getTime() + interval);
      }
      this.failures.set(sender, 0);
      if ('queued' in result) {
        // The transport commits correlation with queue admission, before a worker can claim it.
        if (!result.correlated || !result.queueId) throw new Error('Campaign queue admission was not correlated');
        return 'queued';
      }
      if (!(await this.storage.transition(id, 'dispatching', 'sent', this.clock().toISOString(), result.messageId)))
        throw new Error('Campaign acknowledgement could not be recorded');
      await this.completeIfFinished(campaign);
      return 'sent';
    } finally {
      this.busy = false;
    }
  }
}
