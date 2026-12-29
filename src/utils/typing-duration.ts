export const MAX_TYPING_DURATION_MS = 40_000;

export function boundedTypingDuration(durationMs: number): number {
  return Number.isFinite(durationMs) ? Math.min(MAX_TYPING_DURATION_MS, Math.max(0, durationMs)) : 0;
}
