/** Read a sender's archive without treating a historical LID as a permanent alias. */
export async function readCampaignThread(
  prisma: any,
  instanceName: string,
  phone: string,
  campaignMessageId: string,
  limit: number,
  cursor?: string,
) {
  const account = await prisma.archiveAccount.findUnique({ where: { instanceName }, select: { id: true } });
  if (!account) throw new Error('Campaign sender archive unavailable');
  const pn = phone.slice(1) + '@s.whatsapp.net';
  const mappings = await prisma.archiveIdentityMapping.findMany({
    where: { accountId: account.id, pnJid: pn, lidJid: { not: null } },
    select: { lidJid: true },
  });
  const aliases = [...new Set(mappings.map((row: any) => row.lidJid).filter(Boolean))];
  let position: { sentAt: string; id: string } | undefined;
  if (cursor) {
    try {
      position = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
      if (
        !position ||
        typeof position.id !== 'string' ||
        typeof position.sentAt !== 'string' ||
        Number.isNaN(Date.parse(position.sentAt))
      )
        throw new Error('invalid');
    } catch {
      throw new Error('Invalid thread cursor');
    }
  }
  const messages: any[] = [];
  let nextCursor: string | null = null;
  // Scan bounded batches: rejected aliases still advance the cursor, avoiding leaks and stalls.
  const rows = await prisma.archiveMessage.findMany({
    where: {
      accountId: account.id,
      chatJid: { in: [pn, ...aliases] },
      ...(position
        ? {
            OR: [
              { sentAt: { lt: new Date(position.sentAt) } },
              { sentAt: new Date(position.sentAt), id: { lt: position.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });
  const batch = rows.slice(0, limit);
  for (const row of batch) {
    if (row.chatJid !== pn) {
      const owners = await prisma.archiveIdentityMapping.findMany({
        where: {
          accountId: account.id,
          lidJid: row.chatJid,
          validFrom: { lte: row.sentAt },
          OR: [{ validTo: null }, { validTo: { gt: row.sentAt } }],
        },
        select: { pnJid: true },
      });
      if (!owners.length || !owners.every((owner: any) => owner.pnJid === pn)) continue;
    }
    const revision = await prisma.archiveMessageRevision.findFirst({
      where: { accountId: account.id, archiveMessageId: row.id },
      orderBy: { revision: 'desc' },
      select: { projection: true },
    });
    messages.push({
      id: row.waMessageId,
      sentAt: row.sentAt.toISOString(),
      fromMe: row.fromMe,
      messageType: row.messageType,
      deletedAt: row.deletedAt?.toISOString() ?? null,
      projection: revision?.projection ?? null,
      campaignStart: row.fromMe === true && row.waMessageId === campaignMessageId,
    });
  }
  if (rows.length > limit && batch.length) {
    const last = batch[batch.length - 1];
    nextCursor = Buffer.from(JSON.stringify({ sentAt: last.sentAt.toISOString(), id: last.id })).toString('base64url');
  }
  return { messages, nextCursor };
}
