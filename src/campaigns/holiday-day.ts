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
