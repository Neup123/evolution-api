import type { CampaignReplyTransport } from './router';
import { isCampaignSenderReady, type CampaignSenderReadinessService } from './sender-readiness';

export type CampaignReplyFailureCode =
  | 'campaign_reply_sender_unavailable'
  | 'campaign_reply_transport_unavailable'
  | 'campaign_reply_opted_out'
  | 'campaign_reply_invalid'
  | 'campaign_reply_recipient_unverified'
  | 'campaign_reply_delivery_unknown'
  | 'campaign_reply_unexpected_queue';

/** A bounded, safe manual-reply error. Other core safety/uncertainty exceptions keep their existing contract. */
export class CampaignReplyTransportError extends Error {
  constructor(
    readonly status: number,
    readonly code: CampaignReplyFailureCode,
    message: string,
    readonly retryable: boolean,
    readonly queueId?: string,
  ) {
    super(message);
  }
}

export interface CampaignReplyService extends CampaignSenderReadinessService {
  // Only an explicitly supported provider may promise this checked, no-autoqueue path.
  sendManualCampaignReply?: (phone: string, text: string) => Promise<unknown>;
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function coreSafetyOrUncertain(error: unknown): boolean {
  if (!object(error)) return false;
  // textMessage's 429 is the existing pre-transport safety refusal. The no-autoqueue
  // call below does not swallow it or dispatch a message later.
  if (error.status === 429) return true;
  const details = Array.isArray(error.message) ? error.message[0] : error.message;
  return (
    error.status === 400 &&
    object(details) &&
    (details.code === 'delivery_unknown' || details.code === 'post_acceptance_failed')
  );
}

/**
 * Manual campaign replies use the original number's ordinary checked text path.
 * An explicitly supported provider must use its existing checked no-autoqueue
 * capability. In Baileys the textMessage third argument suppresses enqueue only;
 * admission, suppression, hard limits, pacing, native transport and audit remain.
 * An ordinary queued item has no durable campaign-reply identity/recheck, so
 * never invoke a provider's ordinary text method assuming its queue semantics.
 */
export function createCoreCampaignReplyTransport(
  resolveService: (instanceId: string) => Promise<CampaignReplyService | undefined>,
): CampaignReplyTransport {
  return {
    async send(instanceId, phone, text) {
      let service: CampaignReplyService | undefined;
      try {
        service = await resolveService(instanceId);
      } catch {
        // Lookup failed before invoking any provider.
      }
      if (!service || service.connectionStatus?.state !== 'open') {
        throw new CampaignReplyTransportError(
          503,
          'campaign_reply_sender_unavailable',
          'Original campaign sending instance unavailable',
          true,
        );
      }

      if (typeof service.sendManualCampaignReply !== 'function') {
        throw new CampaignReplyTransportError(
          503,
          'campaign_reply_transport_unavailable',
          'Original sending instance does not provide a checked direct campaign reply transport',
          false,
        );
      }

      if (!isCampaignSenderReady(service)) {
        throw new CampaignReplyTransportError(
          503,
          'campaign_reply_sender_unavailable',
          'Original campaign sending instance unavailable',
          true,
        );
      }

      let result: unknown;
      try {
        result = await service.sendManualCampaignReply(phone, text);
      } catch (error) {
        if (error instanceof CampaignReplyTransportError || coreSafetyOrUncertain(error)) throw error;
        // An unrecognized provider/processing error is not proof of no delivery.
        throw new CampaignReplyTransportError(
          409,
          'campaign_reply_delivery_unknown',
          'Reply delivery could not be confirmed. Reconcile before any retry.',
          false,
        );
      }

      if (object(result) && result.queued === true) {
        // Defensive handling if another transport ever ignores the no-autoqueue
        // argument. Do not silently report either a sent or retryable failed reply.
        const queueId =
          typeof result.queueId === 'string' && /^[a-zA-Z0-9._:-]{1,200}$/.test(result.queueId)
            ? result.queueId
            : undefined;
        throw new CampaignReplyTransportError(
          409,
          'campaign_reply_unexpected_queue',
          'Reply was unexpectedly queued; delivery is not confirmed. Reconcile before any retry.',
          false,
          queueId,
        );
      }
      const messageId = object(result) && object(result.key) ? result.key.id : undefined;
      if (typeof messageId !== 'string' || !messageId.trim()) {
        throw new CampaignReplyTransportError(
          409,
          'campaign_reply_delivery_unknown',
          'Reply acknowledgement missing. Reconcile before any retry.',
          false,
        );
      }
      return { messageId };
    },
  };
}
