/** Preserve rc14's bounded retry cache on the stable socket. */
export function retryCacheOptions(env: Record<string, string | undefined> = process.env) {
  const integer = (name: string, fallback: number, min: number, max: number) => {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < min || value > max)
      throw new Error(`Invalid ${name}: expected integer ${min}..${max}`);
    return value;
  };
  return {
    maxMessages: integer('EVOLUTION_RETRY_CACHE_MAX_MESSAGES', 512, 16, 4096),
    ttlMs: integer('EVOLUTION_RETRY_CACHE_TTL_MS', 300000, 1000, 3600000),
  };
}
