/** Commands change scheduling intent only; they never send messages themselves. */
export const lifecycleTransitions = {
  draft: { start: 'running', cancel: 'cancelled' },
  running: { pause: 'paused', cancel: 'cancelled' },
  paused: { resume: 'running', cancel: 'cancelled' },
  cancelled: {},
} as const;

export type CampaignState = keyof typeof lifecycleTransitions;
export type CampaignCommand = 'start' | 'pause' | 'resume' | 'cancel';

export function nextCampaignState(state: CampaignState, command: CampaignCommand): CampaignState | undefined {
  const transitions: Partial<Record<CampaignCommand, CampaignState>> = lifecycleTransitions[state];
  return transitions[command];
}
