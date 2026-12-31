import type { CampaignDatabase } from './postgres-storage';

/** Bound each read by the remaining gate budget on the PostgreSQL server itself. */
export async function withCampaignEligibilityDeadline<T>(
  db: CampaignDatabase,
  timeoutMs: number,
  signal: AbortSignal,
  action: (db: CampaignDatabase) => Promise<T>,
): Promise<T> {
  if (!db.$transaction || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1)
    throw new Error('Campaign eligibility transaction unavailable');
  const deadline = Date.now() + timeoutMs;
  const assertActive = () => {
    if (signal.aborted || Date.now() >= deadline) throw new Error('Campaign eligibility deadline expired');
  };
  return db.$transaction(
    async (tx) => {
      const bound = async <R>(query: () => Promise<R>): Promise<R> => {
        assertActive();
        // Keep a small margin for setup and cancellation to reach PostgreSQL before the gate deadline.
        const remaining = Math.max(1, deadline - Date.now() - 50);
        await tx.$queryRawUnsafe("SELECT set_config('statement_timeout', $1, true)", `${remaining}ms`);
        assertActive();
        const result = await query();
        assertActive();
        return result;
      };
      return action({
        $queryRawUnsafe: <R>(sql: string, ...args: unknown[]) => bound(() => tx.$queryRawUnsafe<R>(sql, ...args)),
        $executeRawUnsafe: (sql: string, ...args: unknown[]) => bound(() => tx.$executeRawUnsafe(sql, ...args)),
      });
    },
    { maxWait: timeoutMs, timeout: timeoutMs + 1000 },
  );
}
