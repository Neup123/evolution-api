/** Prototype civil-day classification only; NOT wired to dispatch or a sunset calendar. */
export type HolidayRegion = 'israel' | 'diaspora';

/** Throws on invalid configuration: callers must fail closed, not assume a clear day. */
export function isFestivalCivilDay(at: Date, timezone: string, region: HolidayRegion): boolean {
  if (!Number.isFinite(at.getTime()) || (region !== 'israel' && region !== 'diaspora')) throw new Error('Invalid holiday calendar configuration');
  const formatter = new Intl.DateTimeFormat('en-u-ca-hebrew-nu-latn', { timeZone: timezone, day: 'numeric', month: 'long', year: 'numeric' });
  if (formatter.resolvedOptions().calendar !== 'hebrew') throw new Error('Hebrew calendar unavailable');
  const parts = formatter.formatToParts(at);
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = Number(parts.find((p) => p.type === 'day')?.value);
  const knownMonths = new Set(['Tishri', 'Heshvan', 'Kislev', 'Tevet', 'Shevat', 'Adar', 'Adar I', 'Adar II', 'Nisan', 'Iyar', 'Sivan', 'Tamuz', 'Av', 'Elul']);
  if (!month || !knownMonths.has(month) || !Number.isInteger(day) || day < 1 || day > 30) throw new Error('Invalid Hebrew calendar date');
  const twoDays = region === 'diaspora';
  if (month === 'Tishri') return day === 1 || day === 2 || day === 10 || day === 15 || (twoDays && day === 16) || day === 22 || (twoDays && day === 23);
  if (month === 'Nisan') return day === 15 || day === 21 || (twoDays && (day === 16 || day === 22));
  if (month === 'Sivan') return day === 6 || (twoDays && day === 7);
  return false;
}

/** Prototype only: local festival boundaries; not connected to dispatch. */
export function isFestivalBlocked(
  at: Date,
  place: { timezone: string; latitude: number; longitude: number; region: HolidayRegion },
  solar: (date: Date, latitude: number, longitude: number) => { sunset: Date; nightfall: Date },
): boolean {
  try {
    if (!Number.isFinite(at.getTime()) || !Number.isFinite(place.latitude) || Math.abs(place.latitude) >= 60 ||
      !Number.isFinite(place.longitude) || Math.abs(place.longitude) > 180) return true;
    const offsetName = new Intl.DateTimeFormat('en-US', { timeZone: place.timezone, timeZoneName: 'shortOffset' })
      .formatToParts(at).find((p) => p.type === 'timeZoneName')?.value;
    const match = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(offsetName ?? '');
    const offset = offsetName === 'GMT' ? 0 : match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) + Number(match[3] ?? 0) / 60) : NaN;
    if (!Number.isFinite(offset) || Math.abs(((offset - place.longitude / 15 + 36) % 24) - 12) > 3.5) return true;
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: place.timezone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(at);
    const part = (key: string) => Number(parts.find((p) => p.type === key)?.value);
    const year = part('year'), month = part('month') - 1, day = part('day');
    if (![year, month, day].every(Number.isFinite)) return true;
    const solarNoon = (days: number) => new Date(Date.UTC(year, month, day + days, 12) - place.longitude / 15 * 3600000);
    const times = solar(solarNoon(0), place.latitude, place.longitude);
    const sunset = times.sunset.getTime(), nightfall = times.nightfall.getTime();
    if (!Number.isFinite(sunset) || !Number.isFinite(nightfall)) return true;
    const end = Math.max(sunset + 72 * 60000, nightfall);
    if (isFestivalCivilDay(solarNoon(0), place.timezone, place.region) && at.getTime() < end) return true;
    if (isFestivalCivilDay(solarNoon(1), place.timezone, place.region) && at.getTime() >= sunset - 18 * 60000) return true;
    return false;
  } catch { return true; }
}
