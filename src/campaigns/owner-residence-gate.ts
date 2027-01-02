/** Prototype only: not wired to dispatch. Calendar must cover both Shabbat and holidays. */
export type Residence = { timezone: string; latitude: number; longitude: number };
export type CalendarCheck = (at: Date, place: Residence) => boolean;

/** A calendar error or incomplete owner/recipient configuration blocks automated sending. */
export function ownerResidenceGate(
  kind: 'automated' | 'manual-reply',
  at: Date,
  owner: Residence | undefined,
  recipient: Residence | undefined,
  calendarBlocked: CalendarCheck,
): boolean {
  if (kind === 'manual-reply') return true;
  if (kind !== 'automated' || !owner || !recipient || !Number.isFinite(at.getTime())) return false;
  const valid = (place: Residence) => typeof place.timezone === 'string' && place.timezone.trim().length > 0 &&
    Number.isFinite(place.latitude) && Math.abs(place.latitude) < 60 && Number.isFinite(place.longitude) && Math.abs(place.longitude) <= 180;
  if (!valid(owner) || !valid(recipient)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: owner.timezone }).format(at);
    new Intl.DateTimeFormat('en', { timeZone: recipient.timezone }).format(at);
    return calendarBlocked(at, owner) === false && calendarBlocked(at, recipient) === false; } catch { return false; }
}
