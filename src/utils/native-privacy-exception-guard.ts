import { createHash } from 'node:crypto';

/** The exact emitted, reviewed 7.4 arrow function after the mandatory
 * patch-baileys-stable-pairing privacy guard. A caller must prove this
 * actual bound socket method before supplying the private closure; an
 * unpatched native method would silently ignore an extra argument.
 * No dynamic source, provider error or response is logged or returned.
 */
export const reviewedNativePrivacyExceptionReaderSha256 =
  'fdb402411952f135d5c7a8171d56c091e2d2b2ffc52113876946990db723d9d1';

export function isReviewedNativePrivacyExceptionReader(method: unknown): boolean {
  if (typeof method !== 'function') return false;
  try {
    return (
      createHash('sha256').update(Function.prototype.toString.call(method)).digest('hex') ===
      reviewedNativePrivacyExceptionReaderSha256
    );
  } catch {
    return false;
  }
}
