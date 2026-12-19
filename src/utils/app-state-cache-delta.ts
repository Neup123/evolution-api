type ContactDelta = {
  id?: string;
  name?: string;
  verifiedName?: string;
  username?: string | null;
  imgUrl?: string | null;
};
export function contactDelta(contact: ContactDelta, instanceId: string) {
  if (!contact.id || !instanceId) return undefined;
  const name = contact.name ?? contact.verifiedName;
  const data = {
    remoteJid: contact.id,
    instanceId,
    ...(name !== undefined ? { pushName: name } : {}),
    ...(Object.prototype.hasOwnProperty.call(contact, 'username') ? { username: contact.username ?? null } : {}),
    ...(contact.imgUrl === null || (typeof contact.imgUrl === 'string' && contact.imgUrl !== 'changed')
      ? { profilePicUrl: contact.imgUrl === 'removed' ? null : contact.imgUrl }
      : {}),
  };
  return { data, pictureChanged: contact.imgUrl === 'changed' };
}
export function scopedGroupCacheKey(instanceId: string, groupJid: string): string {
  if (!instanceId || !groupJid.endsWith('@g.us')) throw new Error('Invalid scoped group cache key');
  return JSON.stringify([instanceId, groupJid]);
}
