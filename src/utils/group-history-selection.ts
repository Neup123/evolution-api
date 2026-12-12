const groupJidPattern = /^\d+(?:-\d+)?@g\.us$/;
const memberJidPattern = /^\d+(?::\d+)?@(lid|s\.whatsapp\.net)$/;
const validId = (id: unknown): id is string =>
  typeof id === 'string' &&
  id.length > 0 &&
  id.length <= 100 &&
  !/\s/.test(id) &&
  ![...id].some((char) => char.charCodeAt(0) < 32);

export function validateHistorySelection(data: any) {
  if (
    !data ||
    typeof data.groupJid !== 'string' ||
    data.groupJid.length > 100 ||
    !groupJidPattern.test(data.groupJid) ||
    typeof data.recipient !== 'string' ||
    data.recipient.length > 100 ||
    !/^\d+@(lid|s\.whatsapp\.net)$/.test(data.recipient)
  )
    throw new Error('Group and one recipient JID required');
  if (data.confirm !== true) throw new Error('Explicit confirmation required to share selected history');
  if (
    !Array.isArray(data.messageIds) ||
    data.messageIds.length < 1 ||
    data.messageIds.length > 100 ||
    data.messageIds.some((id) => !validId(id)) ||
    new Set(data.messageIds).size !== data.messageIds.length
  )
    throw new Error('Select 1–100 unique local message IDs');
  return {
    groupJid: data.groupJid as string,
    recipient: data.recipient as string,
    messageIds: data.messageIds as string[],
  };
}

function hasDisappearingEvidence(row: any): boolean {
  const message = row.message;
  return !!(
    message?.ephemeralMessage ||
    message?.viewOnceMessage ||
    message?.viewOnceMessageV2 ||
    message?.viewOnceMessageV2Extension ||
    row.ephemeralDuration ||
    row.ephemeralStartTimestamp ||
    row.keepInChat ||
    row.contextInfo?.expiration ||
    row.contextInfo?.ephemeralSettingTimestamp ||
    message?.extendedTextMessage?.contextInfo?.expiration ||
    message?.extendedTextMessage?.contextInfo?.ephemeralSettingTimestamp ||
    message?.messageContextInfo?.expiration
  );
}

export function selectGroupHistoryRows(
  rows: any[],
  selection: ReturnType<typeof validateHistorySelection>,
  instanceId: string,
  now = Date.now(),
) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const seen = new Set<string>();
  return selection.messageIds.map((id) => {
    const row = byId.get(id);
    if (
      !row ||
      row.instanceId !== instanceId ||
      row.key?.remoteJid !== selection.groupJid ||
      !validId(row.key?.id) ||
      typeof row.key.fromMe !== 'boolean'
    )
      throw new Error('Selected message not found in this instance and group');
    if (
      !['conversation', 'extendedTextMessage'].includes(row.messageType) ||
      row.message?.groupStatusMessageV2 ||
      row.statusKind ||
      row.isGroupStatus ||
      !row.message ||
      hasDisappearingEvidence(row) ||
      ['FAILED', 'PROVISIONAL'].includes(row.archiveState) ||
      ['FAILED', 'ERROR'].includes(row.status) ||
      !Number.isSafeInteger(row.messageTimestamp) ||
      row.messageTimestamp <= 0 ||
      row.messageTimestamp * 1000 < now - 30 * 86400000 ||
      row.messageTimestamp * 1000 > now
    )
      throw new Error('Only recent ordinary non-disappearing text messages supported');
    const participant = row.key.participant ?? row.participant;
    if (
      (!row.key.fromMe && !participant) ||
      (participant !== undefined &&
        participant !== null &&
        (typeof participant !== 'string' || participant.length > 100 || !memberJidPattern.test(participant)))
    )
      throw new Error('Archived group message author unavailable');
    const identity = JSON.stringify([row.key.id, row.key.fromMe, participant ?? null]);
    if (seen.has(identity)) throw new Error('Duplicate original message identity');
    seen.add(identity);
    const text = row.message.conversation ?? row.message.extendedTextMessage?.text;
    if (typeof text !== 'string' || !text.length) throw new Error('Missing archived text');
    // Keep only the original identity and text. Never forward quoted text, alternate IDs or arbitrary key metadata.
    return {
      key: {
        id: row.key.id,
        remoteJid: selection.groupJid,
        fromMe: row.key.fromMe,
        ...(participant ? { participant } : {}),
      },
      message: { conversation: text },
      messageTimestamp: row.messageTimestamp,
    };
  });
}
