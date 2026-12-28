import type { PrismaRepository } from '@api/repository/repository.service';

/** Resolve only unambiguous, instance-scoped LID aliases from existing core data. */
export async function resolveCampaignReceiptLid(
  prisma: Pick<PrismaRepository, 'message' | 'isOnWhatsapp'>,
  instanceId: string,
  jid: string,
  messageId: string,
): Promise<string | undefined> {
  const rows = await prisma.message.findMany({
    where: { instanceId, waMessageId: messageId, OR: [{ remoteJid: jid }, { remoteJidAlt: jid }] },
    select: { key: true, remoteJid: true, remoteJidAlt: true },
  });
  const candidates = new Set<string>();
  const add = (value: string | null | undefined) => {
    if (value && /^[1-9][0-9]{1,14}@s\.whatsapp\.net$/.test(value)) candidates.add('+' + value.split('@')[0]);
  };
  for (const row of rows) {
    if ((row.key as { fromMe?: boolean })?.fromMe !== true) continue;
    add(row.remoteJid);
    add(row.remoteJidAlt);
  }
  if (!candidates.size) {
    const mappings = await prisma.isOnWhatsapp.findMany({
      where: { instanceId, lid: jid, exists: true },
      select: { remoteJid: true, jidOptions: true },
    });
    for (const row of mappings) {
      add(row.remoteJid);
      for (const value of row.jidOptions?.split(',') ?? []) add(value);
    }
  }
  return candidates.size === 1 ? [...candidates][0] : undefined;
}
