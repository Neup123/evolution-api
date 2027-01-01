import { InstanceDto } from '@api/dto/instance.dto';
import {
  SendAudioDto,
  SendButtonsDto,
  SendContactDto,
  SendEventDto,
  SendListDto,
  SendLocationDto,
  SendMediaDto,
  SendPollDto,
  SendPtvDto,
  SendReactionDto,
  SendRequestLocationDto,
  SendStatusDto,
  SendStickerDto,
  SendTemplateDto,
  SendTextDto,
  SendTypedPollDto,
  TypedMessageAcceptance,
} from '@api/dto/sendMessage.dto';
import { WAMonitoringService } from '@api/services/monitor.service';
import { Integration } from '@api/types/wa.types';
import { BadRequestException, NotFoundException, TooManyRequestsException } from '@exceptions';
import { hasLegacyImagePoll, hasLegacyLinkedMedia } from '@utils/linked-media';
import { hasGifOptions, normalizeVideoGifOptions } from '@utils/media-gif-options';
import { projectObservedMessageKey } from '@utils/native-message-evidence';
import {
  hasTypedPollOptions,
  parseTypedEventRequest,
  parseTypedTextPollRequest,
  validateTypedPollRequest,
} from '@utils/typed-poll-event';
import {
  baileysStoredLocationRequestErrorDetail,
  checkedBaileysStoredLocationRequestResponse,
  parseBaileysStoredLocationRequest,
} from '@validate/baileys.schema';
import { isBase64, isURL } from 'class-validator';
import emojiRegex from 'emoji-regex';

// Only actual existing hard-policy reasons can cross the new closed route.
const storedLocationSafetyCodes = new Set([
  'recipient_suppressed',
  'recipient_not_allowed',
  'quiet_hours',
  'sender_protection_hold',
  'concurrency_limit',
  'failure_circuit_open',
  'instance_rate_limit',
  'instance_hourly_limit',
  'instance_daily_limit',
  'recipient_rate_limit',
  'recipient_daily_limit',
  'minimum_interval',
  'duplicate_message',
  'outreach_recipient_limit',
]);

const regex = emojiRegex();

function isEmoji(str: string) {
  if (str === '') return true;

  const match = str.match(regex);
  return match?.length === 1 && match[0] === str;
}

/** Do not return an event secret, a quiz proto or an invented acknowledgement
 * if a provider implementation unexpectedly returns another response shape.
 */
function typedMessageAcceptance(value: unknown, recipient: string): TypedMessageAcceptance {
  const result = value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  const key = projectObservedMessageKey(result?.key);
  if (
    !key ||
    key.fromMe !== true ||
    key.remoteJid !== recipient ||
    result?.accepted !== true ||
    result.deliveryVerified !== false
  ) {
    throw new BadRequestException({
      code: 'post_acceptance_failed',
      retryable: false,
      message: 'A matching accepted message key could not be verified. Do not retry automatically.',
    });
  }
  return { key, accepted: true, deliveryVerified: false };
}

export class SendMessageController {
  constructor(private readonly waMonitor: WAMonitoringService) {}

  public async sendTemplate({ instanceName }: InstanceDto, data: SendTemplateDto) {
    return await this.waMonitor.waInstances[instanceName].templateMessage(data);
  }

  public async sendText({ instanceName }: InstanceDto, data: SendTextDto) {
    return await this.waMonitor.waInstances[instanceName].textMessage(data);
  }

  public async outboundQueue({ instanceName }: InstanceDto, limit?: number) {
    return await this.waMonitor.waInstances[instanceName].outboundQueueStatus(limit);
  }

  public async clearOutboundQueue({ instanceName }: InstanceDto) {
    return await this.waMonitor.waInstances[instanceName].clearOutboundQueue();
  }

  public async sendMedia({ instanceName }: InstanceDto, data: SendMediaDto, file?: any) {
    if (hasLegacyLinkedMedia(data)) {
      if ((await this.waMonitor.waInstances[instanceName]?.integration) !== Integration.WHATSAPP_BAILEYS)
        throw new BadRequestException('Linked media requires a WhatsApp Baileys instance');
      return this.waMonitor.waInstances[instanceName].mediaMessage(data, file);
    }
    if (hasGifOptions(data)) {
      try {
        normalizeVideoGifOptions(data);
      } catch (error) {
        throw new BadRequestException(error.message);
      }
      if ((await this.waMonitor.waInstances[instanceName]?.integration) !== Integration.WHATSAPP_BAILEYS) {
        throw new BadRequestException('GIF playback options require a WhatsApp Baileys instance');
      }
    }
    if (isBase64(data?.media) && !data?.fileName && data?.mediatype === 'document') {
      throw new BadRequestException('For base64 the file name must be informed.');
    }

    if (file || isURL(data?.media) || isBase64(data?.media)) {
      return await this.waMonitor.waInstances[instanceName].mediaMessage(data, file);
    }
    throw new BadRequestException('Owned media must be a url or base64');
  }

  public async sendPtv({ instanceName }: InstanceDto, data: SendPtvDto, file?: any) {
    if (file || isURL(data?.video) || isBase64(data?.video)) {
      return await this.waMonitor.waInstances[instanceName].ptvMessage(data, file);
    }
    throw new BadRequestException('Owned media must be a url or base64');
  }

  public async sendSticker({ instanceName }: InstanceDto, data: SendStickerDto, file?: any) {
    if (file || isURL(data.sticker) || isBase64(data.sticker)) {
      return await this.waMonitor.waInstances[instanceName].mediaSticker(data, file);
    }
    throw new BadRequestException('Owned media must be a url or base64');
  }

  public async sendWhatsAppAudio({ instanceName }: InstanceDto, data: SendAudioDto, file?: any) {
    if (file?.buffer || isURL(data.audio) || isBase64(data.audio)) {
      // Si file existe y tiene buffer, o si es una URL o Base64, continúa
      return await this.waMonitor.waInstances[instanceName].audioWhatsapp(data, file);
    } else {
      console.error('El archivo no tiene buffer o el audio no es una URL o Base64 válida');
      throw new BadRequestException('Owned media must be a url, base64, or valid file with buffer');
    }
  }

  public async sendButtons({ instanceName }: InstanceDto, data: SendButtonsDto) {
    return await this.waMonitor.waInstances[instanceName].buttonMessage(data);
  }

  /** Explicit request bound to an exact current scoped incoming archived
   * message, not a location pin, recipient address or arbitrary send. */
  public async requestLocation({ instanceName }: InstanceDto, data: SendRequestLocationDto) {
    const input = parseBaileysStoredLocationRequest(data);
    const lookupCurrent = () => {
      const instances = this.waMonitor.waInstances;
      return Object.prototype.hasOwnProperty.call(instances, instanceName) ? instances[instanceName] : undefined;
    };
    const current = lookupCurrent();
    if (current?.integration !== Integration.WHATSAPP_BAILEYS || typeof current.requestLocationMessage !== 'function')
      throw new BadRequestException(baileysStoredLocationRequestErrorDetail('stored_location_request_unavailable'));

    const isCurrent = () => lookupCurrent() === current && current.integration === Integration.WHATSAPP_BAILEYS;
    const refuseUnknown = (): never => {
      throw new BadRequestException(baileysStoredLocationRequestErrorDetail('stored_location_request_outcome_unknown'));
    };
    try {
      const result = await current.requestLocationMessage(input);
      if (!isCurrent()) return refuseUnknown();
      return checkedBaileysStoredLocationRequestResponse(result);
    } catch (error) {
      // A replacement owner/instance after invocation cannot establish a
      // known-unsent outcome, even if the old instance returned a refusal.
      if (!isCurrent()) return refuseUnknown();
      const detail = Array.isArray(error?.message) ? error.message[0] : undefined;
      const code = detail?.code;
      if (
        error?.status === 400 &&
        (code === 'stored_location_request_invalid_request' ||
          code === 'stored_location_request_unavailable' ||
          code === 'stored_location_request_outcome_unknown')
      )
        throw new BadRequestException(baileysStoredLocationRequestErrorDetail(code));
      if (error?.status === 404 && code === 'stored_location_request_target_unverified')
        throw new NotFoundException(baileysStoredLocationRequestErrorDetail(code));
      if (
        error?.status === 409 &&
        (code === 'stored_owner_unproven' ||
          code === 'stored_location_request_parent_changed' ||
          code === 'stored_location_request_engagement_unproven' ||
          code === 'stored_location_request_reconciliation_required')
      )
        throw {
          status: 409,
          error: 'Conflict',
          message: [baileysStoredLocationRequestErrorDetail(code)],
        };
      if (
        error?.status === 429 &&
        error.error === 'Too Many Requests' &&
        typeof code === 'string' &&
        storedLocationSafetyCodes.has(code)
      )
        throw new TooManyRequestsException({
          code,
          ...(Number.isSafeInteger(detail.retryAfterSeconds) && detail.retryAfterSeconds >= 0
            ? { retryAfterSeconds: detail.retryAfterSeconds }
            : {}),
          message: 'Outbound message blocked by the instance automation safety policy.',
          retryable: false,
        });
      return refuseUnknown();
    }
  }

  public async sendLocation({ instanceName }: InstanceDto, data: SendLocationDto) {
    return await this.waMonitor.waInstances[instanceName].locationMessage(data);
  }

  public async sendList({ instanceName }: InstanceDto, data: SendListDto) {
    return await this.waMonitor.waInstances[instanceName].listMessage(data);
  }

  public async sendContact({ instanceName }: InstanceDto, data: SendContactDto) {
    return await this.waMonitor.waInstances[instanceName].contactMessage(data);
  }

  public async sendReaction({ instanceName }: InstanceDto, data: SendReactionDto) {
    if (!isEmoji(data.reaction)) {
      throw new BadRequestException('Reaction must be a single emoji or empty string');
    }
    return await this.waMonitor.waInstances[instanceName].reactionMessage(data);
  }

  public async sendPoll({ instanceName }: InstanceDto, data: SendPollDto) {
    try {
      validateTypedPollRequest(data);
    } catch {
      throw new BadRequestException('Invalid typed poll request');
    }
    const current = this.waMonitor.waInstances[instanceName];
    const advanced = hasTypedPollOptions(data);
    if ((advanced || hasLegacyImagePoll(data)) && current?.integration !== Integration.WHATSAPP_BAILEYS)
      throw new BadRequestException(
        advanced
          ? 'Typed poll options require a WhatsApp Baileys instance'
          : 'Image polls require a WhatsApp Baileys instance',
      );
    const result = await current.pollMessage(data);
    return advanced ? typedMessageAcceptance(result, data.number) : result;
  }

  public async sendTypedPoll({ instanceName }: InstanceDto, data: SendTypedPollDto) {
    let input: Readonly<SendTypedPollDto>;
    try {
      input = parseTypedTextPollRequest(data);
    } catch {
      throw new BadRequestException('Invalid typed poll request');
    }
    const lookupCurrent = () => {
      const instances = this.waMonitor.waInstances;
      return Object.prototype.hasOwnProperty.call(instances, instanceName) ? instances[instanceName] : undefined;
    };
    const current = lookupCurrent();
    if (current?.integration !== Integration.WHATSAPP_BAILEYS || typeof current.typedPollMessage !== 'function')
      throw new BadRequestException('Checked text polls require a WhatsApp Baileys instance');

    let result: unknown;
    try {
      result = await current.typedPollMessage(input);
    } catch (error) {
      // If the authenticated monitor owner changed while the native method was
      // running, this controller cannot establish a known-unsent outcome.
      if (lookupCurrent() !== current) return typedMessageAcceptance(undefined, input.number);
      throw error;
    }
    const response = typedMessageAcceptance(lookupCurrent() === current ? result : undefined, input.number);
    // The checked publication lane has a stricter native identifier bound
    // than legacy message-key evidence. A replacement service may not widen it.
    if (response.key.id.length > 100 || /\s/.test(response.key.id))
      return typedMessageAcceptance(undefined, input.number);
    return response;
  }

  public async sendEvent({ instanceName }: InstanceDto, data: SendEventDto) {
    let input: Readonly<SendEventDto>;
    try {
      input = parseTypedEventRequest(data);
    } catch {
      throw new BadRequestException('Invalid typed event request');
    }
    const current = this.waMonitor.waInstances[instanceName];
    if (current?.integration !== Integration.WHATSAPP_BAILEYS || typeof current.eventMessage !== 'function')
      throw new BadRequestException('Typed events require a WhatsApp Baileys instance');
    const result = await current.eventMessage(input);
    return typedMessageAcceptance(result, input.number);
  }

  public async sendStatus({ instanceName }: InstanceDto, data: SendStatusDto, file?: any) {
    return await this.waMonitor.waInstances[instanceName].statusMessage(data, file);
  }
}
