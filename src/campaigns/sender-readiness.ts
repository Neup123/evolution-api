/** A logged-in transport state is not enough to admit a campaign send.
 * The actual Baileys service owns the current socket/catch-up observation.
 * Unknown, unsupported, stale or failing capability checks are not readiness.
 * Normal per-recipient and per-number safety/transport checks still apply. */
export interface CampaignSenderReadinessService {
  connectionStatus?: { state?: string };
  isSendReady?: () => boolean;
}

export function isCampaignSenderReady(service: CampaignSenderReadinessService | undefined): boolean {
  try {
    return (
      service?.connectionStatus?.state === 'open' &&
      typeof service.isSendReady === 'function' &&
      service.isSendReady() === true
    );
  } catch {
    return false;
  }
}
