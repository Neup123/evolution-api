import type { BaileysCommunitySubgroupCountsResponse } from '@api/dto/baileys.dto';
import { isScopedGroupMetadataJid } from '@api/services/scoped-group-metadata-batch.service';

export const maxBaileysCommunitySubgroupCountRows = 100;

export type BaileysCommunitySubgroupCountsResult = BaileysCommunitySubgroupCountsResponse['result'];

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function ownData(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor?.enumerable && 'value' in descriptor ? descriptor.value : undefined;
}

/** The reviewed 7.4 communitySubgroupCounts native method requires explicit
 * sub_groups.edges and validates actual group IDs and participant counts.
 * Preserve only the returned bounded rows, not a complete directory, total,
 * membership or eligibility. parentJid is the already-bound request context,
 * not an independent parent field returned by the native row. An explicit
 * empty array is the observed returned set; absent/malformed native output
 * is not an empty success. No provider/owner lookup occurs in this projector.
 */
export function projectBaileysCommunitySubgroupCounts(
  parentJid: unknown,
  value: unknown,
): BaileysCommunitySubgroupCountsResult | undefined {
  try {
    if (
      !isScopedGroupMetadataJid(parentJid) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Array.prototype ||
      value.length > maxBaileysCommunitySubgroupCountRows ||
      Reflect.ownKeys(value).length !== value.length + 1
    )
      return undefined;
    const counts: BaileysCommunitySubgroupCountsResult['counts'] = [];
    const seen = new Set<string>();
    for (let index = 0; index < value.length; index++) {
      const row = ownData(value, String(index));
      if (!plainRecord(row)) return undefined;
      const id = ownData(row, 'id');
      const participantCount = ownData(row, 'participantCount');
      if (
        !isScopedGroupMetadataJid(id) ||
        id === parentJid ||
        seen.has(id) ||
        typeof participantCount !== 'number' ||
        !Number.isSafeInteger(participantCount) ||
        participantCount < 0
      )
        return undefined;
      seen.add(id);
      // Do not read/serialize unreviewed fields, even if a future native
      // response gains names, owners, participants, flags or other metadata.
      counts.push({ id, participantCount });
    }
    return { parentJid, counts };
  } catch {
    return undefined;
  }
}
