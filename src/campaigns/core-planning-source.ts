import type { PrismaRepository } from '@api/repository/repository.service';
import { applyNumberOutreachLimit } from '@api/services/outbound-safety.service';

import { validateOutreachWarmup } from '../utils/outreach-warmup';
import { readOutreachSnapshot } from './outreach-adapter';
import { CoreCampaignPlanningSource } from './planning-source';

export function createCoreCampaignPlanningSource(
  prisma: PrismaRepository,
  monitor: { waInstances: Record<string, { connectionStatus?: { state?: string } } | undefined> },
) {
  return new CoreCampaignPlanningSource(
    prisma,
    (name) => monitor.waInstances[name]?.connectionStatus?.state === 'open',
    async (instanceId) => {
      const binding = await prisma.settingsTemplateBinding.findUnique({
        where: { instanceId_scope_target: { instanceId, scope: 'instance', target: '' } },
        include: { Template: true },
      });
      const settings = binding?.Template.settings as {
        campaigns?: { allowed?: boolean; region?: string; languages?: string[]; dailyCap?: number; warmup?: unknown };
        automationSafety?: import('@api/dto/settings.dto').AutomationSafetySettings;
      } | null;
      const policy = settings?.campaigns;
      // Until campaign-specific settings are provisioned, do not assume sending permission.
      if (
        !policy ||
        typeof policy.allowed !== 'boolean' ||
        typeof policy.region !== 'string' ||
        !Array.isArray(policy.languages) ||
        !policy.languages.every((language) => typeof language === 'string') ||
        (policy.dailyCap !== undefined && (!Number.isSafeInteger(policy.dailyCap) || policy.dailyCap < 0))
      )
        return undefined;
      const warmup = validateOutreachWarmup(policy.warmup) ? policy.warmup : undefined;
      if (policy.warmup !== undefined && !warmup) return undefined;
      const outreach = await readOutreachSnapshot(
        prisma,
        instanceId,
        applyNumberOutreachLimit(settings?.automationSafety, settings?.automationSafety, policy.dailyCap),
        policy.dailyCap,
      );
      if (!outreach) return undefined;
      return {
        campaignsAllowed: policy.allowed,
        region: policy.region,
        languages: policy.languages,
        ...outreach,
        ...(warmup ? { warmup } : {}),
      };
    },
    async (phone) => {
      const jid = phone.slice(1) + '@s.whatsapp.net';
      const previous = await prisma.message.findFirst({
        where: { OR: [{ remoteJid: jid }, { remoteJidAlt: jid }] },
        orderBy: [{ messageTimestamp: 'desc' }, { id: 'asc' }],
        select: { instanceId: true },
      });
      const [engagements, queued] = await Promise.all([
        prisma.recipientEngagement.findMany({
          where: { recipient: jid },
          select: { instanceId: true, lastInboundAt: true, lastOutreachAt: true },
        }),
        prisma.outboundMessageQueue.findMany({
          where: { recipient: jid, status: { in: ['PENDING', 'PROCESSING'] } },
          distinct: ['instanceId'],
          select: { instanceId: true },
        }),
      ]);
      const engagementByInstance: Record<
        string,
        { lastInboundAt?: string; lastOutreachAt?: string; pendingCold?: boolean }
      > = {};
      for (const row of engagements)
        engagementByInstance[row.instanceId] = {
          lastInboundAt: row.lastInboundAt?.toISOString(),
          lastOutreachAt: row.lastOutreachAt?.toISOString(),
        };
      for (const row of queued)
        engagementByInstance[row.instanceId] = {
          ...engagementByInstance[row.instanceId],
          pendingCold: true,
        };
      return { region: '', previousInstanceId: previous?.instanceId, engagementByInstance };
    },
  );
}
