import type { AutomationSafetySettings } from '@api/dto/settings.dto';
import type { PrismaRepository } from '@api/repository/repository.service';
import { normalizeAutomationSafety } from '@api/services/outbound-safety.service';
import { classifyOutreachRecipient } from '@utils/outreach-classification';

/** Read the fork's rolling outreach counter and reserve space for queued cold recipients. */
export async function readOutreachSnapshot(
  prisma: PrismaRepository,
  instanceId: string,
  rawSafety: AutomationSafetySettings | null | undefined,
  privateCap: number | undefined,
  now = new Date(),
): Promise<{ usedToday: number; privateDailyCap: number; dormantAfterDays: number } | undefined> {
  const safety = normalizeAutomationSafety(rawSafety);
  // The core counter is not maintained with safety or outreach disabled.
  if (!safety.enabled || !safety.outreach.enabled) return undefined;
  const start = new Date(now.getTime() - 86_400_000);
  const queued = await prisma.outboundMessageQueue.findMany({
    where: { instanceId, status: { in: ['PENDING', 'PROCESSING'] } },
    distinct: ['recipient'],
    select: { recipient: true },
  });
  const rows = await prisma.recipientEngagement.findMany({
    where: {
      instanceId,
      OR: [{ lastOutreachAt: { gte: start } }, { recipient: { in: queued.map((row) => row.recipient) } }],
    },
    select: { recipient: true, lastInboundAt: true, lastOutreachAt: true },
  });
  const byRecipient = new Map(rows.map((row) => [row.recipient, row]));
  const counted = new Set(
    rows.filter((row) => row.lastOutreachAt && row.lastOutreachAt >= start).map((row) => row.recipient),
  );
  for (const { recipient } of queued) {
    const direct = /@(s\.whatsapp\.net|lid)$/.test(recipient);
    const category = classifyOutreachRecipient(
      direct,
      byRecipient.get(recipient)?.lastInboundAt,
      now,
      safety.outreach.dormantAfterDays,
    );
    if (category === 'NEW' || category === 'DORMANT') counted.add(recipient);
  }
  return {
    usedToday: counted.size,
    privateDailyCap: Math.min(
      privateCap ?? safety.outreach.newOrDormantRecipientsPerDay,
      safety.outreach.newOrDormantRecipientsPerDay,
    ),
    dormantAfterDays: safety.outreach.dormantAfterDays,
  };
}
