import type { PrismaRepository } from '@api/repository/repository.service';
import { applyNumberOutreachLimit, normalizeAutomationSafety } from '@api/services/outbound-safety.service';

import { campaignNumberReady, validateOutreachWarmup } from '../utils/outreach-warmup';
import { readOutreachSnapshot } from './outreach-adapter';
import { CoreCampaignPlanningSource } from './planning-source';
import { readSenderPause } from './sender-protection-adapter';
import { isCampaignSenderReady, type CampaignSenderReadinessService } from './sender-readiness';

export function createCoreCampaignPlanningSource(
  prisma: PrismaRepository,
  monitor: { waInstances: Record<string, CampaignSenderReadinessService | undefined> },
) {
  return new CoreCampaignPlanningSource(
    prisma,
    (name) => isCampaignSenderReady(monitor.waInstances[name]),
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
      // The rolling counter is not maintained when number-level protection is off.
      // Reject before applying campaign limits, which otherwise enable the effective policy.
      const numberSafety = normalizeAutomationSafety(settings?.automationSafety);
      if (!numberSafety.outreach.enabled)
        return {
          campaignsAllowed: false,
          region: policy.region,
          languages: policy.languages,
          usedToday: 0,
          safetyDisabled: true,
        };
      const warmup = validateOutreachWarmup(policy.warmup) ? policy.warmup : undefined;
      if (policy.warmup !== undefined && !warmup) return undefined;
      const outreach = await readOutreachSnapshot(
        prisma,
        instanceId,
        applyNumberOutreachLimit(settings?.automationSafety, settings?.automationSafety, policy.dailyCap),
        policy.dailyCap,
      );
      if (!outreach) return undefined;
      const hourlyUsed = await prisma.outboundMessageAudit.count({
        where: {
          instanceId,
          OR: [
            { status: 'PENDING' },
            { status: 'SENT', sentAt: { gte: new Date(Date.now() - 3_600_000) } },
            { status: 'FAILED', reason: 'delivery_unknown' },
          ],
        },
      });
      return {
        hourlyUsed,
        ...(numberSafety.rateLimit.instancePerHour === undefined
          ? {}
          : { numberHourlyCap: numberSafety.rateLimit.instancePerHour }),
        campaignsAllowed: campaignNumberReady(settings),
        warmupMissing: policy.allowed && !validateOutreachWarmup(policy.warmup),
        senderPaused: await readSenderPause(prisma, instanceId),
        region: policy.region,
        languages: policy.languages,
        ...outreach,
        ...(warmup ? { warmup } : {}),
      };
    },
    async (phone) => {
      const jid = phone.slice(1) + '@s.whatsapp.net';
      // Archive mappings are account-scoped and historical: never treat a LID as a permanent global alias.
      const [previous] = await prisma.$queryRawUnsafe<{ instanceId: string }[]>(
        `SELECT m."instanceId" FROM "Message" m
         WHERE m."remoteJid"=$1 OR m."remoteJidAlt"=$1 OR (
           m."remoteJid" LIKE '%@lid' AND m."remoteJidAlt" IS NULL AND EXISTS (
             SELECT 1 FROM "Instance" i JOIN "ArchiveAccount" a ON a."instanceName"=i.name
             JOIN "ArchiveIdentityMapping" mapping ON mapping."accountId"=a.id
             WHERE i.id=m."instanceId" AND mapping."lidJid"=m."remoteJid" AND mapping."pnJid"=$1
               AND mapping."validFrom"<=to_timestamp(m."messageTimestamp")
               AND (mapping."validTo" IS NULL OR mapping."validTo">to_timestamp(m."messageTimestamp"))
               AND NOT EXISTS (SELECT 1 FROM "ArchiveIdentityMapping" conflicting
                 WHERE conflicting."accountId"=a.id AND conflicting."lidJid"=m."remoteJid"
                   AND conflicting."validFrom"<=to_timestamp(m."messageTimestamp")
                   AND (conflicting."validTo" IS NULL OR conflicting."validTo">to_timestamp(m."messageTimestamp"))
                   AND conflicting."pnJid" IS DISTINCT FROM $1)
           )) ORDER BY m."messageTimestamp" DESC, m.id ASC LIMIT 1`,
        jid,
      );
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
