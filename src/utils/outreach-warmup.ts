export const WARMUP_START_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

/** Explicit per-number ramp: caps apply for consecutive 24-hour periods from startedAt. */
export interface OutreachWarmup {
  startedAt: string;
  dailyCaps: number[];
}

/** A number may participate only after an instance template contains its ramp and active tracking. */
export function campaignNumberReady(settings: unknown): boolean {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return false;
  const value = settings as {
    campaigns?: { allowed?: unknown; warmup?: unknown };
    automationSafety?: { enabled?: unknown; outreach?: unknown };
  };
  const outreach = value.automationSafety?.outreach;
  const outreachEnabled =
    outreach === undefined ||
    (outreach !== null &&
      typeof outreach === 'object' &&
      !Array.isArray(outreach) &&
      ((outreach as { enabled?: unknown }).enabled === undefined ||
        (outreach as { enabled?: unknown }).enabled === true));
  return (
    value.campaigns?.allowed === true &&
    validateOutreachWarmup(value.campaigns.warmup) &&
    value.automationSafety?.enabled === true &&
    outreachEnabled
  );
}

export function validateOutreachWarmup(value: unknown): value is OutreachWarmup {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some((key) => key !== 'startedAt' && key !== 'dailyCaps')) return false;
  if (typeof row.startedAt !== 'string' || !WARMUP_START_PATTERN.test(row.startedAt)) return false;
  const parsed = Date.parse(row.startedAt);
  if (!Number.isFinite(parsed)) return false;
  // Date.parse can normalize invalid calendar dates; accept only canonical UTC timestamps.
  const canonical = new Date(parsed).toISOString();
  if (canonical !== (row.startedAt.length === 20 ? row.startedAt.replace('Z', '.000Z') : row.startedAt)) return false;
  return (
    Array.isArray(row.dailyCaps) &&
    row.dailyCaps.length > 0 &&
    row.dailyCaps.length <= 366 &&
    row.dailyCaps.every(
      (cap, i, values) => Number.isSafeInteger(cap) && cap >= 0 && cap <= 100000 && (i === 0 || cap >= values[i - 1]),
    )
  );
}

/** Undefined means no ramp restriction. Invalid configured policy fails closed. */
export function warmupCap(value: unknown, now: Date): number | undefined {
  if (value === undefined) return undefined;
  if (!validateOutreachWarmup(value) || !Number.isFinite(now.getTime())) throw new Error('Invalid outreach warm-up');
  const elapsed = now.getTime() - Date.parse(value.startedAt);
  if (elapsed < 0) return 0;
  return value.dailyCaps[Math.floor(elapsed / 86_400_000)];
}

/** Warm-up can only tighten, never raise, the existing hard number cap. */
export function numberCapWithWarmup(privateCap: unknown, warmup: unknown, now: Date): number | undefined {
  if (
    privateCap !== undefined &&
    (typeof privateCap !== 'number' || !Number.isSafeInteger(privateCap) || privateCap < 0)
  )
    throw new Error('Invalid number outreach cap');
  const cap = warmupCap(warmup, now);
  const checked = privateCap as number | undefined;
  if (cap === undefined) return checked;
  return checked === undefined ? cap : Math.min(checked, cap);
}
