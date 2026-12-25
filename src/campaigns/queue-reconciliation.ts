import type { CampaignStorage } from './storage';

export type QueueOutcome = { kind: 'sent'; messageId: string } | { kind: 'rejected' } | { kind: 'unknown' };

/** Only confirmed acknowledgements or definite pre-send rejections resolve a reservation. */
export async function reconcileCampaignQueue(
  storage: Pick<CampaignStorage, 'findQueuedSend' | 'transition' | 'reconcileQueueFailure'>,
  instanceId: string,
  queueId: string,
  outcome: QueueOutcome,
  at: string,
): Promise<boolean> {
  if (outcome.kind === 'unknown') return false;
  const send = await storage.findQueuedSend(instanceId, queueId);
  if (!send || send.state !== 'uncertain') return false;
  if (outcome.kind === 'rejected') return storage.reconcileQueueFailure(send.id, queueId, at);
  if (!outcome.messageId) return false;
  return storage.transition(send.id, 'uncertain', 'sent', at, outcome.messageId);
}
