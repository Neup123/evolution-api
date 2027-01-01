/** Offline filename classification only. This does not establish a stable snapshot or authorization to import. */
const KEY_TYPES = ['pre-key', 'session', 'sender-key', 'sender-key-memory', 'app-state-sync-key', 'app-state-sync-version', 'lid-mapping', 'device-list', 'tctoken', 'identity-key', 'message-secret'] as const;

export function classifyUnambiguousAuthFiles(files: readonly string[]): Record<string, string[]> {
  const types = [...KEY_TYPES].sort((a, b) => b.length - a.length);
  const result: Record<string, string[]> = Object.fromEntries(KEY_TYPES.map((type) => [type, []]));
  const seen = new Set<string>();
  for (const filename of files) {
    if (typeof filename !== 'string' || seen.has(filename)) throw new Error('Invalid or duplicate auth filename');
    seen.add(filename);
    if (filename === 'creds.json') continue;
    if (!filename.endsWith('.json') || filename.includes('/') || filename.includes('\\')) throw new Error('Unrecognized auth file');
    const stem = filename.slice(0, -5);
    const matches = types.filter((candidate) => stem.startsWith(candidate + '-'));
    if (matches.length !== 1) throw new Error('Unknown or ambiguous auth category');
    const type = matches[0];
    const id = stem.slice(type.length + 1);
    // Legacy fixFileName maps both ':' to '-' and '/' to '__'. Neither representation can be reversed safely.
    if (!id || id.includes('-') || id.includes('__')) throw new Error('Ambiguous legacy auth filename');
    result[type].push(id);
  }
  for (const ids of Object.values(result)) ids.sort();
  return result;
}
