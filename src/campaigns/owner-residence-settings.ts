/** Prototype only: not wired to persistent settings or dispatch. */
export interface OwnerResidenceSetting {
  timezone: string;
  latitude: number;
  longitude: number;
  holidayRegion: 'israel' | 'diaspora';
}

/** Unset and malformed values are indistinguishable to the gate: both fail closed. */
export function parseOwnerResidence(value: unknown): OwnerResidenceSetting | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some((key) => !['timezone', 'latitude', 'longitude', 'holidayRegion'].includes(key))) return undefined;
  if (typeof row.timezone !== 'string' || !row.timezone.trim() || row.timezone !== row.timezone.trim() ||
    typeof row.latitude !== 'number' || !Number.isFinite(row.latitude) || Math.abs(row.latitude) >= 60 ||
    typeof row.longitude !== 'number' || !Number.isFinite(row.longitude) || Math.abs(row.longitude) > 180 ||
    (row.holidayRegion !== 'israel' && row.holidayRegion !== 'diaspora')) return undefined;
  try { new Intl.DateTimeFormat('en', { timeZone: row.timezone }).format(new Date(0)); } catch { return undefined; }
  return { timezone: row.timezone, latitude: row.latitude, longitude: row.longitude, holidayRegion: row.holidayRegion };
}
