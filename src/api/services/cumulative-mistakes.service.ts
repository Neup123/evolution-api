import { randomUUID } from 'node:crypto';

import { applyCumulativeMistakes, CumulativeMistakeState } from './mistakes-generator.service';

interface Transaction {
  $executeRawUnsafe(sql: string, ...args: unknown[]): Promise<number>;
  $queryRawUnsafe<T>(sql: string, ...args: unknown[]): Promise<T>;
}
interface Database extends Transaction {
  $transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T>;
}

/**
 * idle -> pending: prepare one message and persist its proposed counter under a row lock.
 * pending -> idle: commit on accepted transport; rollback only on confirmed pre-transport failure.
 * Ambiguous delivery or a failed write leaves pending fenced for operator reconciliation.
 */
export class CumulativeMistakesService {
  constructor(private readonly db: Database) {}

  async prepare<T>(instanceId: string, recipient: string, message: T, interval: number, protectedSuffix?: string) {
    if (!instanceId || !recipient || !Number.isSafeInteger(interval) || interval < 1 || interval > 1000000)
      throw new Error('Invalid cumulative mistake stream');
    const token = randomUUID();
    return this.db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        'INSERT INTO campaigns.mistake_streams(instance_id,recipient,interval_chars) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        instanceId,
        recipient,
        interval,
      );
      const rows = await tx.$queryRawUnsafe<
        { characters: string; deferred: string; interval_chars: number; pending_token: string | null }[]
      >(
        `SELECT characters::text,deferred::text,interval_chars,pending_token FROM campaigns.mistake_streams
         WHERE instance_id=$1 AND recipient=$2 FOR UPDATE`,
        instanceId,
        recipient,
      );
      const row = rows[0];
      if (!row || row.pending_token) throw new Error('Cumulative mistake stream requires reconciliation');
      if (row.interval_chars !== interval)
        throw new Error('Cumulative mistake interval cannot change on an existing stream');
      const state: CumulativeMistakeState = { characters: Number(row.characters), deferred: Number(row.deferred) };
      const result = applyCumulativeMistakes(message, interval, state, Math.random, protectedSuffix);
      const changed = await tx.$executeRawUnsafe(
        `UPDATE campaigns.mistake_streams SET pending_token=$3,pending_characters=$4::bigint,pending_deferred=$5::bigint
         WHERE instance_id=$1 AND recipient=$2 AND pending_token IS NULL`,
        instanceId,
        recipient,
        token,
        result.state.characters,
        result.state.deferred,
      );
      if (changed !== 1) throw new Error('Cumulative mistake reservation failed');
      return { message: result.message, token };
    });
  }

  async finish(instanceId: string, recipient: string, token: string, accepted: boolean): Promise<void> {
    const changed = await this.db.$executeRawUnsafe(
      `UPDATE campaigns.mistake_streams SET
         characters=CASE WHEN $4::boolean THEN pending_characters ELSE characters END,
         deferred=CASE WHEN $4::boolean THEN pending_deferred ELSE deferred END,
         pending_token=NULL,pending_characters=NULL,pending_deferred=NULL
       WHERE instance_id=$1 AND recipient=$2 AND pending_token=$3`,
      instanceId,
      recipient,
      token,
      accepted,
    );
    if (changed !== 1) throw new Error('Cumulative mistake completion failed');
  }
}
