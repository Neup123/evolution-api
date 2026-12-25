import type { Prisma } from '@prisma/client';

import { PostgresCampaignStorage } from './postgres-storage';

/** Used by the core queue transaction; failure must abort insertion of the queue row. */
export function campaignQueueAdmission(sendId: string) {
  return async (tx: Prisma.TransactionClient, queueId: string): Promise<void> => {
    const recorded = await new PostgresCampaignStorage(tx).recordQueueAdmission(
      sendId,
      queueId,
      new Date().toISOString(),
    );
    if (!recorded) throw new Error('Campaign queue admission could not be recorded');
  };
}
