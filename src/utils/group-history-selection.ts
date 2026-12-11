export function validateHistorySelection(data: any) {
  if (!data || !/^\d+(?:-\d+)?@g\.us$/.test(data.groupJid) || !/^\d+@(lid|s\.whatsapp\.net)$/.test(data.recipient))
    throw new Error('Group and one recipient JID required');
  if (data.confirm !== true) throw new Error('Explicit confirmation required to share selected history');
  if (
    !Array.isArray(data.messageIds) ||
    data.messageIds.length < 1 ||
    data.messageIds.length > 100 ||
    data.messageIds.some((id) => typeof id !== 'string' || !id || id.length > 100) ||
    new Set(data.messageIds).size !== data.messageIds.length
  )
    throw new Error('Select 1–100 unique local message IDs');
  return {
    groupJid: data.groupJid as string,
    recipient: data.recipient as string,
    messageIds: data.messageIds as string[],
  };
}
export function selectGroupHistoryRows(
  rows: any[],
  selection: ReturnType<typeof validateHistorySelection>,
  instanceId: string,
  now = Date.now(),
) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return selection.messageIds.map((id) => {
    const row = byId.get(id);
    if (
      !row ||
      row.instanceId !== instanceId ||
      row.key?.remoteJid !== selection.groupJid ||
      !row.key?.id ||
      typeof row.key.fromMe !== 'boolean'
    )
      throw new Error('Selected message not found in this instance and group');
    if (
      !['conversation', 'extendedTextMessage'].includes(row.messageType) ||
      row.message?.groupStatusMessageV2 ||
      !row.message ||
      !Number.isSafeInteger(row.messageTimestamp) ||
      row.messageTimestamp * 1000 < now - 30 * 86400000 ||
      row.messageTimestamp * 1000 > now
    )
      throw new Error('Only recent ordinary text messages supported');
    // Share original text and identity only. Do not copy quoted/context content or internal metadata.
    const text = row.message.conversation ?? row.message.extendedTextMessage?.text;
    if (typeof text !== 'string' || !text.length) throw new Error('Missing archived text');
    return { key: row.key, message: { conversation: text }, messageTimestamp: row.messageTimestamp };
  });
}
