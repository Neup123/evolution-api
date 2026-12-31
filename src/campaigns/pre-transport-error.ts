import type { QueueWindowDecision } from './queue-window';

/** A verified stop before the provider transport starts. */
export class CampaignQueueWindowError extends Error {
  constructor(public readonly decision: QueueWindowDecision) {
    super('Campaign is no longer eligible for transport');
  }
}
