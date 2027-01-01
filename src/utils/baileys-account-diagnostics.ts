import type { BaileysDefaultDisappearingModeEvidence, BaileysNewChatThreadCapEvidence } from '@api/dto/baileys.dto';

export type BaileysDefaultDisappearingModeResult = BaileysDefaultDisappearingModeEvidence;
export type BaileysNewChatThreadCapResult = BaileysNewChatThreadCapEvidence;

// Exact known 7.4 native enum members (Types/State.d.ts). A newly introduced
// value is not admitted silently just because the provider started emitting it.
const cappingStatuses = ['NONE', 'FIRST_WARNING', 'SECOND_WARNING', 'CAPPED'] as const;
const oteStatuses = ['NOT_ELIGIBLE', 'ELIGIBLE', 'ACTIVE_IN_CURRENT_CYCLE', 'EXHAUSTED'] as const;
const mvStatuses = ['NOT_ELIGIBLE', 'NOT_ACTIVE', 'ACTIVE', 'ACTIVE_UPGRADE_AVAILABLE'] as const;

const quotaFields = ['total_quota', 'used_quota'] as const;
const timestampFields = ['cycle_start_timestamp', 'cycle_end_timestamp', 'server_sent_timestamp'] as const;

const absent = Symbol('absent native observation');
const malformed = Symbol('malformed native observation');

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// Read only reviewed own enumerable data properties. In particular, do NOT
// enumerate, coerce or read subscription_status/name/status, raw metadata or
// unreviewed fields (including getters). Missing/undefined/null is not zero.
function observed(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return absent;
  if (!descriptor.enumerable || !('value' in descriptor)) return malformed;
  return descriptor.value == null ? absent : descriptor.value;
}

function safeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function decimalTimestamp(value: unknown): value is string {
  // Native timestamps are strings. Keep the exact decimal bytes, not a
  // Number/Date conversion which could lose precision or invent a date.
  return typeof value === 'string' && value.length >= 1 && value.length <= 20 && !/[^0-9]/.test(value);
}

function allowed<T extends string>(value: unknown, values: readonly T[]): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

/** Reviewed native parsed-output contract, not raw wire validation.
 * Baileys fetchDefaultDisappearingMode returns both parsed integers or throws.
 * Never manufacture a timer from a missing response, cache or default. */
export function projectBaileysDefaultDisappearingMode(
  value: unknown,
): BaileysDefaultDisappearingModeResult | undefined {
  try {
    if (!plainRecord(value)) return undefined;
    const duration = observed(value, 'duration');
    const timestamp = observed(value, 'timestamp');
    if (!safeInteger(duration) || duration < 0 || !safeInteger(timestamp) || timestamp < 0) return undefined;
    return { duration, timestamp };
  } catch {
    return undefined;
  }
}

/** Current self-account new-chat thread diagnostics only. Baileys returns
 * optional signed counts and strips nulls from its native response. Preserve
 * actual values, including zero/negative counts; derive no quota, remaining
 * amount, expiry, unlimited state, eligibility, or send policy. An empty or
 * unknown-only response is not evidence that there is no restriction. */
export function projectBaileysNewChatThreadCap(value: unknown): BaileysNewChatThreadCapResult | undefined {
  try {
    if (!plainRecord(value)) return undefined;
    const result: BaileysNewChatThreadCapResult = {};

    for (const key of quotaFields) {
      const field = observed(value, key);
      if (field === absent) continue;
      if (!safeInteger(field)) return undefined;
      result[key] = field;
    }
    for (const key of timestampFields) {
      const field = observed(value, key);
      if (field === absent) continue;
      if (!decimalTimestamp(field)) return undefined;
      result[key] = field;
    }
    const capping = observed(value, 'capping_status');
    if (capping !== absent) {
      if (!allowed(capping, cappingStatuses)) return undefined;
      result.capping_status = capping;
    }
    const ote = observed(value, 'ote_status');
    if (ote !== absent) {
      if (!allowed(ote, oteStatuses)) return undefined;
      result.ote_status = ote;
    }
    const mv = observed(value, 'mv_status');
    if (mv !== absent) {
      if (!allowed(mv, mvStatuses)) return undefined;
      result.mv_status = mv;
    }

    return Object.keys(result).length ? result : undefined;
  } catch {
    // Includes malformed own descriptors. Do not stringify the response or
    // echo an arbitrary provider field/error to either logs or the operator.
    return undefined;
  }
}
