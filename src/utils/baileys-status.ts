type StatusKind = 'personal' | 'group' | 'channel';
export function statusKind(message: any): StatusKind | undefined {
  if (message?.statusKind === 'personal' || message?.statusKind === 'group' || message?.statusKind === 'channel')
    return message.statusKind;
  if (message?.isGroupStatus === true || message?.message?.groupStatusMessageV2) return 'group';
  if (message?.key?.remoteJid === 'status@broadcast') return 'personal';
  return undefined;
}
export function statusReadEnabled(message: any, settings: { readMessages?: boolean; readStatus?: boolean }) {
  if (message?.key?.fromMe !== false) return false;
  return statusKind(message) ? settings.readStatus === true : settings.readMessages === true;
}
export function validateStatusOptions(jid: string, message: any, options: any, enabled: boolean) {
  if (!options?.groupStatus && options?.statusMentions === undefined) return;
  if (!enabled) throw new Error('Experimental native status operations are disabled');
  if (options.groupStatus !== undefined && options.groupStatus !== true) throw new Error('groupStatus must be true');
  if (options.groupStatus && !/^\d+(?:-\d+)?@g\.us$/.test(jid)) throw new Error('Group status requires a group JID');
  if (options.statusMentions !== undefined) {
    if (jid !== 'status@broadcast' || options.groupStatus) throw new Error('Status mentions require personal status');
    const mentions = options.statusMentions;
    if (
      !Array.isArray(mentions) ||
      mentions.length > 5 ||
      new Set(mentions).size !== mentions.length ||
      mentions.some((x) => typeof x !== 'string' || !/^\d+(?:-\d+)?@(s\.whatsapp\.net|lid|g\.us)$/.test(x))
    )
      throw new Error('At most five unique status mention JIDs');
    if (!Array.isArray(options.statusJidList) || !options.statusJidList.length)
      throw new Error('Explicit status audience required');
  }
  for (const key of [message?.delete, message?.react?.key, options?.quoted?.key]) {
    if (key && key.remoteJid !== jid) throw new Error('Status target must belong to the destination');
  }
}
