/**
 * Global source-asset retention budget. These are payload-byte/count ceilings,
 * not disk-space guarantees: PostgreSQL also has index/TOAST/WAL overhead.
 * Operators can tighten the budget, never silently widen it. Existing assets
 * (including those above a newly tightened budget) are never deleted.
 */
export interface CampaignMediaStorageLimits {
  maxBytes: number;
  maxAssets: number;
}

export interface CampaignMediaStorageCapacity extends CampaignMediaStorageLimits {
  usedBytes: number;
  assetCount: number;
  /** A snapshot hint for new assets only, not a reservation or size guarantee. */
  newAssetsAvailable: boolean;
}

export const defaultCampaignMediaStorageLimits: Readonly<CampaignMediaStorageLimits> = Object.freeze({
  maxBytes: 512 * 1024 * 1024,
  maxAssets: 512,
});

export function resolveCampaignMediaStorageLimits(
  env: NodeJS.ProcessEnv = process.env,
): Readonly<CampaignMediaStorageLimits> | undefined {
  const tightened = (value: string | undefined, maximum: number): number | undefined => {
    if (value === undefined) return maximum;
    if (!/^[1-9][0-9]*$/.test(value)) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed <= maximum ? parsed : undefined;
  };
  const maxBytes = tightened(env.CAMPAIGN_MEDIA_STORAGE_MAX_BYTES, defaultCampaignMediaStorageLimits.maxBytes);
  const maxAssets = tightened(env.CAMPAIGN_MEDIA_STORAGE_MAX_ASSETS, defaultCampaignMediaStorageLimits.maxAssets);
  return maxBytes !== undefined && maxAssets !== undefined ? Object.freeze({ maxBytes, maxAssets }) : undefined;
}

export function verifiedCampaignMediaStorageLimits(
  value: CampaignMediaStorageLimits | undefined,
): Readonly<CampaignMediaStorageLimits> | undefined {
  if (
    !value ||
    !Number.isSafeInteger(value.maxBytes) ||
    value.maxBytes < 1 ||
    value.maxBytes > defaultCampaignMediaStorageLimits.maxBytes ||
    !Number.isSafeInteger(value.maxAssets) ||
    value.maxAssets < 1 ||
    value.maxAssets > defaultCampaignMediaStorageLimits.maxAssets
  )
    return undefined;
  return Object.freeze({ maxBytes: value.maxBytes, maxAssets: value.maxAssets });
}

export function campaignMediaStorageCapacity(
  limits: CampaignMediaStorageLimits | undefined,
  usedBytes: number,
  assetCount: number,
): CampaignMediaStorageCapacity | undefined {
  const config = verifiedCampaignMediaStorageLimits(limits);
  if (
    !config ||
    !Number.isSafeInteger(usedBytes) ||
    usedBytes < 0 ||
    !Number.isSafeInteger(assetCount) ||
    assetCount < 0
  )
    return undefined;
  return {
    ...config,
    usedBytes,
    assetCount,
    newAssetsAvailable: usedBytes < config.maxBytes && assetCount < config.maxAssets,
  };
}

export function campaignMediaCapacityAllows(capacity: CampaignMediaStorageCapacity, sizeBytes: number): boolean {
  return (
    Number.isSafeInteger(sizeBytes) &&
    sizeBytes > 0 &&
    capacity.assetCount < capacity.maxAssets &&
    sizeBytes <= capacity.maxBytes - capacity.usedBytes
  );
}

export class CampaignMediaCapacityError extends Error {
  constructor() {
    super('Campaign media storage capacity reached');
    this.name = 'CampaignMediaCapacityError';
  }
}

export class CampaignMediaStorageUnavailableError extends Error {
  constructor() {
    super('Campaign media storage unavailable');
    this.name = 'CampaignMediaStorageUnavailableError';
  }
}
