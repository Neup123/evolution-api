import { addTime, getTimes } from 'suncalc';

import type { CampaignRecipient } from './model';

// 8.5 degrees is a conservative nightfall boundary; retain a 72-minute minimum.
addTime(-8.5, 'campaignDawn', 'campaignNightfall');

/** Missing or invalid location, timezone, or solar events always blocks dispatch. */
export function isShabbatBlocked(at: Date, timezone: string, recipient?: CampaignRecipient): boolean {
  try {
    const latitude = recipient?.location?.latitude;
    const longitude = recipient?.location?.longitude;
    if (
      !Number.isFinite(at.getTime()) ||
      typeof latitude !== 'number' ||
      !Number.isFinite(latitude) ||
      Math.abs(latitude) >= 60 ||
      typeof longitude !== 'number' ||
      !Number.isFinite(longitude) ||
      Math.abs(longitude) > 180
    )
      return true;
    // A grossly mismatched timezone and longitude cannot safely select the local day.
    const offsetName = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'shortOffset' })
      .formatToParts(at)
      .find((item) => item.type === 'timeZoneName')?.value;
    const offsetMatch = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(offsetName ?? '');
    const offset =
      offsetName === 'GMT'
        ? 0
        : offsetMatch
          ? (offsetMatch[1] === '-' ? -1 : 1) * (Number(offsetMatch[2]) + Number(offsetMatch[3] ?? 0) / 60)
          : NaN;
    const offsetDifference = Math.abs(((offset - longitude / 15 + 36) % 24) - 12);
    if (!Number.isFinite(offsetDifference) || offsetDifference > 3.5) return true;
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      weekday: 'short',
    }).formatToParts(at);
    const part = (type: string) => parts.find((item) => item.type === type)?.value;
    const year = Number(part('year'));
    const month = Number(part('month')) - 1;
    const day = Number(part('day'));
    const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(part('weekday') ?? '');
    if (weekday < 0 || !Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return true;
    // Approximate solar noon at this longitude to select the correct local solar date.
    const solar = (offset: number) =>
      getTimes(
        new Date(Date.UTC(year, month, day + offset, 12) - (longitude / 15) * 3600000),
        latitude,
        longitude,
      ) as unknown as Record<string, Date>;
    const saturday = solar(-((weekday + 1) % 7));
    const sunset = saturday.sunset?.getTime();
    const nightfall = saturday.campaignNightfall?.getTime();
    if (!Number.isFinite(sunset) || !Number.isFinite(nightfall)) return true;
    if (at.getTime() < Math.max(sunset + 72 * 60000, nightfall)) return true;
    if (weekday === 5) {
      const fridaySunset = solar(0).sunset?.getTime();
      if (!Number.isFinite(fridaySunset)) return true;
      if (at.getTime() >= fridaySunset - 18 * 60000) return true;
    }
    return false;
  } catch {
    return true;
  }
}
