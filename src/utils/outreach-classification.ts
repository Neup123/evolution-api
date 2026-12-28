/** Core outbound safety and campaign planning use the same relationship classification. */
export type OutreachCategory = 'NON_DIRECT' | 'ENGAGED' | 'DORMANT' | 'NEW';

export function classifyOutreachRecipient(
  direct: boolean,
  lastInboundAt: Date | null | undefined,
  now: Date,
  dormantAfterDays: number,
): OutreachCategory {
  if (!direct) return 'NON_DIRECT';
  if (!lastInboundAt) return 'NEW';
  return lastInboundAt >= new Date(now.getTime() - dormantAfterDays * 86_400_000) ? 'ENGAGED' : 'DORMANT';
}
