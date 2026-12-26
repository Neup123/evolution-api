/** Commands change scheduling intent only; they never send messages themselves. */
export const lifecycleTransitions = {
  draft: { start: 'running', cancel: 'cancelled' },
  running: { pause: 'paused', cancel: 'cancelled', complete: 'completed' },
  paused: { resume: 'running', cancel: 'cancelled' },
  cancelled: {},
  completed: {},
} as const;

export type CampaignState = keyof typeof lifecycleTransitions;
export type CampaignCommand = 'start' | 'pause' | 'resume' | 'cancel' | 'complete';

export function nextCampaignState(state: CampaignState, command: CampaignCommand): CampaignState | undefined {
  if (!Object.prototype.hasOwnProperty.call(lifecycleTransitions, state)) return undefined;
  const transitions: Partial<Record<CampaignCommand, CampaignState>> = lifecycleTransitions[state];
  if (!Object.prototype.hasOwnProperty.call(transitions, command)) return undefined;
  return transitions[command];
}

/** Only successful lifecycle transitions listed here produce campaign webhook events. */
export const lifecycleWebhookEvents: Partial<Record<CampaignCommand, string>> = {
  start: 'campaign.started',
  pause: 'campaign.paused',
  complete: 'campaign.completed',
};
