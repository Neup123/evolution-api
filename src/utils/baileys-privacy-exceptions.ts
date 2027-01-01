import type {
  BaileysPrivacyExceptionCategory as NativePrivacyExceptionCategory,
  BaileysPrivacyExceptionsResponse,
} from '@api/dto/baileys.dto';

const privacyCategories = ['last', 'profile', 'status', 'groupadd'] as const;
export type BaileysPrivacyExceptionCategory = NativePrivacyExceptionCategory;
export type BaileysPrivacyExceptionsResult = BaileysPrivacyExceptionsResponse['result'];

export const maxBaileysObservedPrivacyExceptionIds = 100;
const maxNativeListVersionLength = 512;
const primaryPrivacyExceptionJid = /^(?:[1-9][0-9]{1,14}@s\.whatsapp\.net|[1-9][0-9]{0,79}@lid)$/;

export function isBaileysPrivacyExceptionCategory(value: unknown): value is BaileysPrivacyExceptionCategory {
  return typeof value === 'string' && (privacyCategories as readonly string[]).includes(value);
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function ownData(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor?.enumerable && 'value' in descriptor ? descriptor.value : undefined;
}

function primaryId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 100 && !/\s/.test(value) && primaryPrivacyExceptionJid.test(value)
  );
}

function nativeListVersionPresent(value: unknown): boolean {
  // A list version attribute was actually present in the native parsed reply.
  // This is private presence evidence only, not a token the client may use or
  // a claim of cryptographic validity. Never retain, copy or expose its value.
  if (
    typeof value !== 'string' ||
    value === 'none' ||
    value.length > maxNativeListVersionLength ||
    !/\S/.test(value)
  )
    return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

/** Current self-account parsed exception rows, not a full/active list.
 * Baileys 7.4 parsePrivacyExceptions echoes the requested category, chooses
 * the actual primary id (LID else PN), skips rows with no recognized native
 * identity and can omit the list/version. The native addressingMode may also
 * be synthesized. Require actual nonblank, non-sentinel native version presence and exact
 * known request context; never assume that an empty parsed array means no one
 * was excluded. Return only observed canonical primary IDs, in native order.
 * No check/merge of aliases, username, mode, dhash or other raw fields.
 */
export function projectBaileysPrivacyExceptions(
  category: unknown,
  value: unknown,
): BaileysPrivacyExceptionsResult | undefined {
  try {
    if (
      !isBaileysPrivacyExceptionCategory(category) ||
      !plainRecord(value) ||
      ownData(value, 'category') !== category ||
      !nativeListVersionPresent(ownData(value, 'dhash'))
    )
      return undefined;
    const users = ownData(value, 'users');
    if (
      !Array.isArray(users) ||
      Object.getPrototypeOf(users) !== Array.prototype ||
      users.length > maxBaileysObservedPrivacyExceptionIds ||
      Reflect.ownKeys(users).length !== users.length + 1
    )
      return undefined;
    const observedExceptionIds: string[] = [];
    const seen = new Set<string>();
    for (let index = 0; index < users.length; index++) {
      const row = ownData(users, String(index));
      if (!plainRecord(row)) return undefined;
      const id = ownData(row, 'id');
      if (!primaryId(id) || seen.has(id)) return undefined;
      seen.add(id);
      // Do not infer identity equivalence from another namespace, nor expose
      // any caller/provider alternate identity or free text.
      observedExceptionIds.push(id);
    }
    return { category, observedExceptionIds };
  } catch {
    return undefined;
  }
}
