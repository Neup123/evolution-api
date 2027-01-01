import type {
  BaileysCommunitySubgroupCountsResponse,
  BaileysConnectionEvidence,
  BaileysDefaultDisappearingModeResponse,
  BaileysMessageEvidence,
  BaileysNewChatThreadCapResponse,
  BaileysObservedStatusMutesResponse,
  BaileysPollVoteStoredResponse,
  BaileysPrivacyExceptionCategory,
  BaileysPrivacyExceptionsResponse,
  BaileysPublicationCapabilities,
  BaileysStoredInteractiveResult,
} from '@api/dto/baileys.dto';
import { getCatalogDto, getCollectionsDto } from '@api/dto/business.dto';
import { NativeVoiceCommandDto, NativeVoiceReceiveDto, OfferCallDto } from '@api/dto/call.dto';
import {
  ArchiveChatDto,
  BlockUserDto,
  DeleteMessage,
  getBase64FromMediaMessageDto,
  LastMessage,
  MarkChatUnreadDto,
  NumberBusiness,
  OnWhatsAppDto,
  PrivacySettingDto,
  ReadMessageDto,
  SendPresenceDto,
  UpdateMessageDto,
  WhatsAppNumberDto,
} from '@api/dto/chat.dto';
import {
  AcceptGroupInvite,
  CreateGroupDto,
  GetParticipant,
  GroupDescriptionDto,
  GroupInvite,
  GroupJid,
  GroupPictureDto,
  GroupSendInvite,
  GroupSubjectDto,
  GroupToggleEphemeralDto,
  GroupUpdateParticipantDto,
  GroupUpdateSettingDto,
} from '@api/dto/group.dto';
import { InstanceDto, SetPresenceDto } from '@api/dto/instance.dto';
import { HandleLabelDto, LabelDto } from '@api/dto/label.dto';
import {
  Button,
  ContactMessage,
  KeyType,
  MediaMessage,
  Options,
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
  SendTextDto,
  SendTypedPollDto,
  StatusMessage,
  StoredLocationRequestAcceptance,
  TypeButton,
  TypedMessageAcceptance,
} from '@api/dto/sendMessage.dto';
import { SettingsDto } from '@api/dto/settings.dto';
import { BAILEYS_METHOD_METADATA } from '@api/integrations/channel/whatsapp/baileys.generated';
import { chatwootImport } from '@api/integrations/chatbot/chatwoot/utils/chatwoot-import-helper';
import * as s3Service from '@api/integrations/storage/s3/libs/minio.server';
import { ProviderFiles } from '@api/provider/sessions';
import { PrismaRepository } from '@api/repository/repository.service';
import { chatbotController, localReadService, waMonitor } from '@api/server.module';
import { CacheService } from '@api/services/cache.service';
import { ChannelStartupService } from '@api/services/channel.service';
import { CumulativeMistakesService } from '@api/services/cumulative-mistakes.service';
import { groupHistoryImportLedger } from '@api/services/group-history-import-ledger';
import { linkedMediaLedger } from '@api/services/linked-media-ledger';
import {
  acknowledgementTimestamps,
  alternateJid,
  directReceiptEvidence,
  isArchivedMessageDeleted,
  mergeMessageArchiveState,
  messageArchiveStateFromStatus,
  messageUpdateIdentity,
} from '@api/services/message-archive.service';
import {
  buildDeleteMessageKey,
  hydrateArchivedMessageSecret,
  MessageKeyLike,
  preserveMessageKey,
  reconcileArchivedKey,
  resolveDeleteMessageOwnership,
  resolveMaximumDeleteScope,
  revokeArchiveLookup,
  selectArchivedMessage,
} from '@api/services/message-key.service';
import { applyMistakesToMessage } from '@api/services/mistakes-generator.service';
import {
  OutboundMessageQueueService,
  OutboundQueueCapacityError,
  OutboundQueueDuplicateError,
  OutboundQueueWaitTooLongError,
  QUEUEABLE_OUTBOUND_SAFETY_CODES,
} from '@api/services/outbound-message-queue.service';
import {
  type CampaignMediaAdmissionIdentity,
  campaignMediaPolicyFingerprint,
  CHECKED_MANUAL_CAMPAIGN_REPLY,
  CHECKED_STORED_LOCATION_REQUEST,
  isStoredLocationNativeMessageId,
  OutboundSafetyService,
  StoredLocationRequestAdmission,
} from '@api/services/outbound-safety.service';
import {
  executeScopedGroupMetadataBatch,
  hasCurrentCommunityAdmin,
  hasScopedCachedCommunityAdmin,
  scopedGroupBatchPublicError,
} from '@api/services/scoped-group-metadata-batch.service';
import { SettingsTemplateService } from '@api/services/settings-template.service';
import {
  prepareStoredLocationRequestProof,
  StoredLocationRequestProofError,
  verifyStoredLocationRequestProof,
} from '@api/services/stored-location-request-proof.service';
import {
  captureStoredLocationInboundEvidence,
  CurrentStoredReceiptEvidence,
  executeStoredMessageReceipt,
  sameStoredReceiptScope,
  StoredLocationInboundObservation,
  StoredLocationRequestScope,
  StoredReceiptMethod,
  storedReceiptPublicError,
  StoredReceiptRow,
  StoredReceiptScope,
} from '@api/services/stored-message-receipt.service';
import {
  observeStoredPollContentDigest,
  prepareStoredPollVoteProof,
  StoredPollVoteProof,
  StoredPollVoteProofError,
  StoredPollVoteProofErrorCode,
  StoredPollVoteRow,
  validateStoredPollVoteRequest,
  verifiedStoredPollVoteSecret,
  verifyStoredPollVoteProof,
} from '@api/services/stored-poll-vote-proof.service';
import { Events, MessageSubtype, TypeMediaMessage, wa } from '@api/types/wa.types';
import { CacheEngine } from '@cache/cacheengine';
import {
  AudioConverter,
  CacheConf,
  Chatwoot,
  ConfigService,
  configService,
  ConfigSessionPhone,
  Database,
  Log,
  Openai,
  ProviderSession,
  QrCode,
  S3,
} from '@config/env.config';
import {
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
  TooManyRequestsException,
} from '@exceptions';
import ffmpegPath from '@ffmpeg-installer/ffmpeg';
import { Boom } from '@hapi/boom';
import { createId as cuid } from '@paralleldrive/cuid2';
import { Instance } from '@prisma/client';
import { contactDelta, scopedGroupCacheKey } from '@utils/app-state-cache-delta';
import { boundedMediaRead, coalesceArchivedReupload, hydrateMediaBytes } from '@utils/archive-media-recovery';
import {
  projectBaileysDefaultDisappearingMode,
  projectBaileysNewChatThreadCap,
} from '@utils/baileys-account-diagnostics';
import { projectBaileysCommunitySubgroupCounts } from '@utils/baileys-community-subgroup-counts';
import { CurrentObservedStatusMutes, ObservedStatusMuteScope } from '@utils/baileys-observed-status-mutes';
import { projectBaileysPrivacyExceptions } from '@utils/baileys-privacy-exceptions';
import { retryCacheOptions, retryCounterCacheOptions } from '@utils/baileys-retry-cache';
import {
  canonicalGroupStatusTarget,
  statusKind,
  statusReadEnabled,
  validateStatusOptions,
} from '@utils/baileys-status';
import { boundedRead } from '@utils/bounded-read';
import { CallOfferDeduplicator, callReplyRecipient } from '@utils/call-event-context';
import { safeCatalogGraphQLError } from '@utils/catalog-graphql-error';
import { createJid } from '@utils/createJid';
import { fetchConfiguredWaWebVersion } from '@utils/fetchLatestWaWebVersion';
import {
  dispatchHistoryOnce,
  prepareHistoryImport,
  requireHistoryMembership,
  validateHistoryImport,
  validateHistoryPolicy,
} from '@utils/group-history-control';
import { selectGroupHistoryRows, validateHistorySelection } from '@utils/group-history-selection';
import { httpContentType } from '@utils/http-content-type';
import { inboundEventReplayKey, inboundReplayKey, RecentInboundReplayGuard } from '@utils/inbound-replay-guard';
import {
  canonicalMediaParent,
  hasLegacyImagePoll,
  hasLegacyLinkedMedia,
  isLinkedMedia,
  legacyImagePollContent,
  legacyLinkedMediaContent,
  normalizeLinkedMedia,
  validateLinkedMedia,
} from '@utils/linked-media';
import {
  claimLinkedMediaPart,
  LinkedMediaClaim,
  linkedMediaParentPart,
  linkedMediaPart,
} from '@utils/linked-media-ledger';
import { buildLinkedQueuePayload, readLinkedQueuePayload } from '@utils/linked-publication-queue';
import { makeProxyAgent, makeProxyAgentUndici } from '@utils/makeProxyAgent';
import { normalizeVideoGifOptions } from '@utils/media-gif-options';
import { nativeButtons, nativeList, outgoingInteractiveError } from '@utils/native-interactive';
import {
  evidenceIsoDate,
  legacyInteractiveResponse,
  observedEvidenceIdentifier,
  projectArchiveState,
  projectArchiveStatus,
  projectInteractiveResponse,
  projectLoginFailure,
  projectNativeSocketStatus,
  projectObservedMessageKey,
} from '@utils/native-message-evidence';
import { isReviewedNativePrivacyExceptionReader } from '@utils/native-privacy-exception-guard';
import {
  DELIVERY_UNKNOWN,
  DeliveryUnknownError,
  isGatedApiTransport,
  MediaPreparationTimeoutError,
  nativeMediaIdleTimeout,
  NativeSendGate,
  PreTransportTimeoutError,
  queryFailureCode,
  SendBusyError,
} from '@utils/native-send-gate';
import {
  createNativeReconnectPolicy,
  NativeConstructionGate,
  NativeStopGate,
  restartNativeSocket,
  TARGET_NATIVE_BAILEYS_VERSION,
} from '@utils/native-socket-lifecycle';
import { voiceCallId, voiceCommand } from '@utils/native-voice-command';
import {
  canonicalNewsletterKey,
  mergeNewsletterAckKey,
  newsletterMutationKey,
  validateNewsletterPublication,
} from '@utils/newsletter-send';
import { getOnWhatsappCache, saveOnWhatsappCache } from '@utils/onWhatsappCache';
import { OptionalVoiceSocketOwner } from '@utils/optional-voip-owner';
import { assertNativeVoicePolicy, loadNativeVoiceOwner, nativeVoiceRequested } from '@utils/optional-voip-runtime';
import { PendingLinkedParentAcks } from '@utils/pending-linked-parent-ack';
import { status } from '@utils/renderStatus';
import { observeRevokeAck, RevokeAckOutcome } from '@utils/revoke-ack';
import { sendTelemetry } from '@utils/sendTelemetry';
import {
  prepareStoredInteractiveChoiceEvidence,
  prepareStoredInteractiveParent,
  projectStoredInteractiveParent,
} from '@utils/stored-interactive-parent';
import {
  buildTypedEventContent,
  buildTypedPollContent,
  buildTypedTextPollContent,
  hasTypedPollOptions,
  isTypedOrdinaryRecipient,
  parseTypedEventRequest,
  parseTypedTextPollRequest,
  validateTypedPollRequest,
} from '@utils/typed-poll-event';
import useMultiFileAuthStatePrisma from '@utils/use-multi-file-auth-state-prisma';
import { AuthStateProvider } from '@utils/use-multi-file-auth-state-provider-files';
import { useMultiFileAuthStateRedisDb } from '@utils/use-multi-file-auth-state-redis-db';
import {
  AuthoritativeLidRegistry,
  normalizeGroupJoinRequestIdentity,
  normalizeParticipantIdentity,
  projectGroupParticipantEvent,
  resolveGroupParticipantAddresses,
  responseContainsAuthoritativeLid,
  validateMessageKeyRemoteJid,
  validateOutboundIdentifier,
} from '@utils/whatsappIdentity';
import {
  baileysAccountSelfDiagnosticErrorDetail,
  baileysCommunityAdminReadErrorDetail,
  baileysPrivacyExceptionReadErrorDetail,
  baileysStatusMuteObservationErrorDetail,
  BaileysStoredLocationRequestErrorCode,
  baileysStoredLocationRequestErrorDetail,
  parseBaileysCommunitySubgroupCounts,
  parseBaileysObservedStatusMutes,
  parseBaileysPrivacyExceptions,
  parseBaileysStoredLocationRequest,
} from '@validate/baileys.schema';
import axios from 'axios';
import makeWASocket, {
  AnyMessageContent,
  BufferedEventData,
  BufferJSON,
  CacheStore,
  CatalogCollection,
  Chat,
  ConnectionState,
  Contact,
  decryptPollVote,
  delay,
  DisconnectReason,
  downloadMediaMessage,
  generateMessageIDV2,
  generateWAMessageFromContent,
  getAggregateVotesInPollMessage,
  getBizNodeForMessage,
  GetCatalogOptions,
  getContentType,
  getDevice,
  getInteractiveResponse,
  GroupMetadata,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isPnUser,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  MessageUpsertType,
  MessageUserReceiptUpdate,
  MiscMessageGenerationOptions,
  ParticipantAction,
  prepareWAMessageMedia,
  Product,
  proto,
  UserFacingSocketConfig,
  validateEvent,
  validatePoll,
  WABrowserDescription,
  WAMediaUpload,
  WAMessage,
  WAMessageKey,
  WAMessageStatus,
  WAPresence,
  WASocket,
} from 'baileys';
import { Label } from 'baileys/lib/Types/Label';
import { LabelAssociation } from 'baileys/lib/Types/LabelAssociation';
import { spawn } from 'child_process';
import { isArray, isBase64, isURL } from 'class-validator';
import { createHash } from 'crypto';
import EventEmitter2 from 'eventemitter2';
import ffmpeg from 'fluent-ffmpeg';
import FormData from 'form-data';
import Long from 'long';
import mimeTypes from 'mime-types';
import NodeCache from 'node-cache';
import cron from 'node-cron';
import { release } from 'os';
import { join } from 'path';
import P from 'pino';
import qrcode, { QRCodeToDataURLOptions } from 'qrcode';
import qrcodeTerminal from 'qrcode-terminal';
import sharp from 'sharp';
import { PassThrough, Readable } from 'stream';
import { v4 } from 'uuid';

import { campaignFooterAtRevision } from '../../../../campaigns/content-edit';
import { validCampaignQuickReplies } from '../../../../campaigns/interactive-template';
import { resolveCampaignLinkPreview } from '../../../../campaigns/link-preview';
import {
  campaignMediaDispatchEnabled,
  sameCampaignMediaReference,
  validCampaignMediaReference,
  validRenderedCampaignMediaCaption,
  verifyCampaignMediaAsset,
} from '../../../../campaigns/media';
import type { CampaignTemplate } from '../../../../campaigns/model';
import { queuedCampaignOptOut } from '../../../../campaigns/opt-out';
import { appendOptOutLine, canonicalQueuedOptOutText, validOptOutCopy } from '../../../../campaigns/opt-out-lines';
import { PostgresCampaignStorage } from '../../../../campaigns/postgres-storage';
import { type CampaignMediaSocketScope, CampaignPreparedMediaCache } from '../../../../campaigns/prepared-media';
import { campaignQueueAdmission } from '../../../../campaigns/queue-admission';
import { withCampaignEligibilityDeadline } from '../../../../campaigns/queue-eligibility-postgres';
import { QueueOutcome, reconcileCampaignQueue } from '../../../../campaigns/queue-reconciliation';
import {
  CampaignQueueWindowError,
  queuedCampaignLimit,
  queuedCampaignWindowDecision,
} from '../../../../campaigns/queue-window';
import { CampaignReplyTransportError } from '../../../../campaigns/reply-transport';
import { boundedTypingDuration } from '../../../../utils/typing-duration';
import { BAILEYS_VERSION, BaileysApiMethod, isBaileysApiMethod } from './baileys.methods';
import { BaileysMessageProcessor } from './baileysMessage.processor';
import { useVoiceCallsBaileys } from './voiceCalls/useVoiceCallsBaileys';

const groupMetadataCache = new CacheService(new CacheEngine(configService, 'groups').getEngine());

// Only the closed checked text-poll method can issue this internal capability.
// A plain poll with no advanced flag retains the legacy route and response.
const CHECKED_TYPED_TEXT_POLL = Symbol('checked-typed-text-poll');

/** This private execution context never crosses a route DTO. The selected
 * current inbound archive proof owns the derived exact recipient. */
type CheckedStoredLocationExecution = {
  admission: StoredLocationRequestAdmission;
  recipient: string;
  nativeParentId: string;
  assertParent: () => void;
  verifyParent: (signal: AbortSignal) => Promise<void>;
  onNativeInvocation: () => void;
};

// Keep getVideoDuration near the beginning of the file.
async function getVideoDuration(input: Buffer | string | Readable): Promise<number> {
  const MediaInfoFactory = (await import('mediainfo.js')).default;
  const mediainfo = await MediaInfoFactory({ format: 'JSON' });

  let fileSize: number;
  let readChunk: (size: number, offset: number) => Promise<Buffer>;

  if (Buffer.isBuffer(input)) {
    fileSize = input.length;
    readChunk = async (size: number, offset: number): Promise<Buffer> => {
      return input.slice(offset, offset + size);
    };
  } else if (typeof input === 'string') {
    const fs = await import('fs');
    const stat = await fs.promises.stat(input);
    fileSize = stat.size;
    const fd = await fs.promises.open(input, 'r');

    readChunk = async (size: number, offset: number): Promise<Buffer> => {
      const buffer = Buffer.alloc(size);
      await fd.read(buffer, 0, size, offset);
      return buffer;
    };

    try {
      const result = await mediainfo.analyzeData(() => fileSize, readChunk);
      const jsonResult = JSON.parse(result);

      const generalTrack = jsonResult.media.track.find((t: any) => t['@type'] === 'General');
      const duration = generalTrack.Duration;

      return Math.round(parseFloat(duration));
    } finally {
      await fd.close();
    }
  } else if (input instanceof Readable) {
    const chunks: Buffer[] = [];
    for await (const chunk of input) {
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks);
    fileSize = data.length;

    readChunk = async (size: number, offset: number): Promise<Buffer> => {
      return data.slice(offset, offset + size);
    };
  } else {
    throw new Error('Tipo de entrada não suportado');
  }

  const result = await mediainfo.analyzeData(() => fileSize, readChunk);
  const jsonResult = JSON.parse(result);

  const generalTrack = jsonResult.media.track.find((t: any) => t['@type'] === 'General');
  const duration = generalTrack.Duration;

  return Math.round(parseFloat(duration));
}

/** A checked recipient opted out before the manual reply reached the native socket. */
class ManualCampaignReplyOptOutError extends CampaignQueueWindowError {
  constructor() {
    super({ kind: 'hold' });
  }
}

/** A checked recipient or its socket could not be proven before native transport. */
class ManualCampaignReplyIdentityError extends CampaignQueueWindowError {
  constructor() {
    super({ kind: 'hold' });
  }
}

export class BaileysStartupService extends ChannelStartupService {
  private readonly authoritativeLids = new AuthoritativeLidRegistry();
  // Additive cache provenance for the new restricted community admin read.
  // A fresh service lifetime cannot reuse a prior process's generation.
  private readonly groupCacheAuthorityNonce = cuid();
  private messageProcessor = new BaileysMessageProcessor();
  private readonly outboundSafety: OutboundSafetyService;
  private readonly outboundMessageQueue: OutboundMessageQueueService;
  private readonly settingsTemplates: SettingsTemplateService;

  constructor(
    public readonly configService: ConfigService,
    public readonly eventEmitter: EventEmitter2,
    public readonly prismaRepository: PrismaRepository,
    public readonly cache: CacheService,
    public readonly chatwootCache: CacheService,
    public readonly baileysCache: CacheService,
    private readonly providerFiles: ProviderFiles,
  ) {
    super(configService, eventEmitter, prismaRepository, chatwootCache);
    this.outboundSafety = new OutboundSafetyService(
      prismaRepository,
      (process.env.DATABASE_PROVIDER ?? 'postgresql') === 'postgresql'
        ? (instanceId, repository) =>
            new PostgresCampaignStorage(repository ?? prismaRepository).senderProtection(instanceId)
        : undefined,
    );
    this.outboundMessageQueue = new OutboundMessageQueueService(
      prismaRepository,
      this.configService.get('OUTBOUND_QUEUE').MAX_TAIL_GAP_SECONDS * 1000,
    );
    this.settingsTemplates = new SettingsTemplateService(prismaRepository);
    this.instance.qrcode = { count: 0 };
    this.messageProcessor.mount({
      onMessageReceive: this.messageHandle['messages.upsert'].bind(this), // Bind the method to the current context
    });

    this.authStateProvider = new AuthStateProvider(this.providerFiles);
  }

  private authStateProvider: AuthStateProvider;
  private readonly msgRetryCounterCache: CacheStore = new NodeCache(retryCounterCacheOptions());
  private readonly userDevicesCache: CacheStore = new NodeCache({ stdTTL: 300000, useClones: false });
  private endSession = false;
  private logBaileys = this.configService.get<Log>('LOG').BAILEYS;
  private eventProcessingQueue: Promise<void> = Promise.resolve();
  private readonly inboundReplay = new RecentInboundReplayGuard();
  private readonly pendingLinkedParentAcks = new PendingLinkedParentAcks();
  private readonly callOffers = new CallOfferDeduplicator();
  private outboundQueueTimer?: NodeJS.Timeout;
  private outboundQueueProcessing = false;

  // Cache TTL constants (in seconds)
  private readonly MESSAGE_CACHE_TTL_SECONDS = 5 * 60; // 5 minutes - avoid duplicate message processing
  private readonly UPDATE_CACHE_TTL_SECONDS = 30 * 60; // 30 minutes - avoid duplicate status updates

  public stateConnection: wa.StateConnection = { state: 'close' };

  public phoneNumber: string;

  public get connectionStatus() {
    return this.stateConnection;
  }

  private readonly nativeConstruction = new NativeConstructionGate<WASocket>();
  private readonly nativeStop = new NativeStopGate();
  private nativeVoiceOwner?: OptionalVoiceSocketOwner;
  private nativeStopping = false;
  private nativeLogoutCleanupPending = false;
  private nativeRetired = false;
  public nativeLifecycleEnabled() {
    return (
      process.env.EVOLUTION_NATIVE_SOCKET_LIFECYCLE === 'true' && BAILEYS_VERSION === TARGET_NATIVE_BAILEYS_VERSION
    );
  }
  private nativeVoiceRequested() {
    return nativeVoiceRequested(this.instanceName);
  }

  public async setSettings(data: SettingsDto) {
    if (this.nativeLifecycleEnabled() && data.wavoipToken?.trim())
      throw new BadRequestException('Native socket lifecycle cannot share ownership with legacy WA VoIP');
    if (this.nativeVoiceRequested()) {
      try {
        assertNativeVoicePolicy(data);
      } catch (error) {
        throw new BadRequestException(error.message);
      }
    }
    return super.setSettings(data);
  }

  private async prepareNativeVoice() {
    if (!this.nativeVoiceRequested()) return undefined;
    if (!this.nativeLifecycleEnabled()) throw new BadRequestException('Native voice requires native socket lifecycle');
    try {
      assertNativeVoicePolicy(this.localSettings);
      this.nativeVoiceOwner ??= await loadNativeVoiceOwner(() => this.logger.warn('Native voice operation failed'));
      return this.nativeVoiceOwner;
    } catch {
      throw new BadRequestException('Native voice runtime or call ownership configuration unavailable');
    }
  }

  private startNativeConnection(socket: WASocket) {
    if (['open', 'connecting', 'reconnecting'].includes(socket.getStatus())) return;
    void socket.connect().catch(() => this.logger.warn('Native connection ended without opening'));
  }

  public logoutInstance() {
    if (!this.nativeLifecycleEnabled()) return this.performLogoutInstance();
    if (this.nativeRetired) return Promise.reject(new BadRequestException('Instance is being removed'));
    return this.nativeStop.run('logout', () => this.performLogoutInstance());
  }

  public canRetryNativeLogoutCleanup() {
    return this.nativeLifecycleEnabled() && this.nativeLogoutCleanupPending;
  }

  private async recordNativeClosed(reason: DisconnectReason) {
    this.instance.qrcode = { count: 0 };
    this.stateConnection = { state: 'close', statusReason: reason };
    await this.prismaRepository.instance.update({
      where: { id: this.instanceId },
      data: {
        connectionStatus: 'close',
        disconnectionAt: new Date(),
        disconnectionReasonCode: reason,
        disconnectionObject: JSON.stringify({ statusCode: reason, initiatedBy: 'local' }),
      },
    });
  }

  private async refuseNativePairing() {
    return this.nativeStop.run('refuse', async () => {
      if (this.nativeRetired) throw new Error('Instance is being removed');
      this.nativeStopping = true;
      this.endSession = true;
      await this.nativeConstruction.settle();
      this.endSession = true;
      this.stopOutboundQueueWorker();
      await this.client?.destroy();
      this.messageProcessor.onDestroy();
      try {
        await this.recordNativeClosed(DisconnectReason.connectionClosed);
      } finally {
        // A refusal never removes persisted auth; allow explicit re-pair after local disposal.
        this.nativeStopping = false;
      }
    });
  }

  public async expireNativePairing() {
    if (!this.nativeStopping && !this.endSession && this.client?.authState?.creds?.registered === false)
      await this.refuseNativePairing();
  }

  public async retireNativeInstance() {
    return this.nativeStop.run('remove', async () => {
      this.nativeRetired = true;
      this.nativeStopping = true;
      this.endSession = true;
      await this.nativeConstruction.settle();
      this.endSession = true;
      await this.eventProcessingQueue;
      this.stopOutboundQueueWorker();
      await this.client?.destroy();
      this.messageProcessor.onDestroy();
      await this.recordNativeClosed(DisconnectReason.connectionClosed);
    });
  }

  private async performLogoutInstance() {
    if (this.nativeLifecycleEnabled()) {
      this.nativeStopping = true;
      await this.nativeConstruction.settle();
      this.endSession = true;
      await this.eventProcessingQueue;
      if (!this.nativeLogoutCleanupPending) {
        try {
          if (!this.client || this.client.getStatus() === 'destroyed') throw new Error('Socket unavailable');
          await this.client.logout('Explicit instance logout');
        } catch {
          // Explicit logout must not discard credentials on a failed native logout.
          this.nativeStopping = false;
          this.endSession = false;
          throw new InternalServerErrorException('Native logout failed; credentials retained');
        }
        this.nativeLogoutCleanupPending = true;
      }
      await this.client?.destroy();
    }
    this.stopOutboundQueueWorker();
    this.messageProcessor.onDestroy();
    if (!this.nativeLifecycleEnabled()) {
      await this.client?.logout('Log out instance: ' + this.instanceName);
      this.client?.ws?.close();
    }

    const db = this.configService.get<Database>('DATABASE');
    const cache = this.configService.get<CacheConf>('CACHE');
    const provider = this.configService.get<ProviderSession>('PROVIDER');

    if (provider?.ENABLED) {
      const authState = await this.authStateProvider.authStateProvider(this.instance.id);

      await authState.removeCreds();
    }

    if (cache?.REDIS.ENABLED && cache?.REDIS.SAVE_INSTANCES) {
      const authState = await useMultiFileAuthStateRedisDb(this.instance.id, this.cache);

      await authState.removeCreds();
    }

    if (db.SAVE_DATA.INSTANCE) {
      const authState = await useMultiFileAuthStatePrisma(this.instance.id, this.cache);

      await authState.removeCreds();
    }

    const sessionExists = await this.prismaRepository.session.findFirst({ where: { sessionId: this.instanceId } });
    if (sessionExists) {
      await this.prismaRepository.session.delete({ where: { sessionId: this.instanceId } });
    }
    if (this.nativeLifecycleEnabled()) {
      await this.recordNativeClosed(DisconnectReason.loggedOut);
      this.nativeLogoutCleanupPending = false;
      await this.sendDataWebhook(Events.LOGOUT_INSTANCE, null).catch(() =>
        this.logger.warn('Native logout webhook failed'),
      );
      this.nativeStopping = false;
    }
  }

  public async getProfileName() {
    let profileName = this.client.user?.name ?? this.client.user?.verifiedName;
    if (!profileName) {
      const data = await this.prismaRepository.session.findUnique({ where: { sessionId: this.instanceId } });

      if (data) {
        const creds = JSON.parse(JSON.stringify(data.creds), BufferJSON.reviver);
        profileName = creds.me?.name || creds.me?.verifiedName;
      }
    }

    return profileName;
  }

  public async getProfileStatus() {
    const status = await this.client.fetchStatus(this.instance.wuid);

    return status[0]?.status;
  }

  public get profilePictureUrl() {
    return this.instance.profilePictureUrl;
  }

  public get qrCode(): wa.QrCode {
    return {
      pairingCode: this.instance.qrcode?.pairingCode,
      code: this.instance.qrcode?.code,
      base64: this.instance.qrcode?.base64,
      count: this.instance.qrcode?.count,
    };
  }

  private sendReadinessGeneration = 0;
  private readonly storedReceiptEvidence = new CurrentStoredReceiptEvidence();
  private readonly observedStatusMutes = new CurrentObservedStatusMutes();
  private pendingNotificationsSocket?: WASocket;
  private observedPendingNotificationsSocket?: WASocket;
  private failedCatchupGeneration?: number;

  /** Application outbound admission, not a provider delivery acknowledgement. */
  public isSendReady(socket = this.client, generation = this.sendReadinessGeneration): boolean {
    if (BAILEYS_VERSION !== '7.4.0') return this.stateConnection.state === 'open';
    if (
      !socket ||
      socket !== this.client ||
      !Number.isSafeInteger(generation) ||
      generation < 0 ||
      generation !== this.sendReadinessGeneration ||
      this.pendingNotificationsSocket !== socket ||
      this.endSession ||
      this.nativeStopping ||
      this.stateConnection.state !== 'open'
    )
      return false;
    try {
      return socket.getStatus() === 'open';
    } catch {
      return false;
    }
  }

  private invalidateSendReadiness() {
    this.sendReadinessGeneration = (this.sendReadinessGeneration ?? 0) + 1;
    this.pendingNotificationsSocket = undefined;
    this.observedPendingNotificationsSocket = undefined;
    this.failedCatchupGeneration = undefined;
    this.storedReceiptEvidence?.clear();
    this.observedStatusMutes?.clear();
    this.stopOutboundQueueWorker();
  }

  private observeSendReadiness(socket: WASocket, generation: number, update: Partial<ConnectionState>) {
    if (
      socket !== this.client ||
      generation !== this.sendReadinessGeneration ||
      this.failedCatchupGeneration === generation ||
      this.endSession ||
      this.nativeStopping ||
      update.connection === 'connecting' ||
      update.connection === 'close' ||
      update.receivedPendingNotifications === false
    )
      return;
    if (update.receivedPendingNotifications === true) {
      // A late signal from a socket that is already closed cannot certify a
      // later connection, even if its owner object is reused.
      try {
        const status = socket.getStatus();
        if (status !== 'connecting' && status !== 'open') return;
      } catch {
        return;
      }
      this.observedPendingNotificationsSocket = socket;
    }
    // The marker is promoted only after the serialized batch has finished
    // processing its inbound events, not while connectionUpdate sets open.
    // Open and catch-up can arrive separately; neither alone is sufficient.
    if (this.observedPendingNotificationsSocket === socket && this.stateConnection.state === 'open') {
      try {
        if (socket.getStatus() !== 'open') return;
      } catch {
        return;
      }
      this.pendingNotificationsSocket = socket;
    }
    if (this.isSendReady(socket, generation)) this.startOutboundQueueWorker();
  }

  private assertSendReady(socket: WASocket, generation: number) {
    if (!this.isSendReady(socket, generation)) throw new CampaignQueueWindowError({ kind: 'hold' });
  }

  private storedReceiptScope(socket: WASocket, generation: number): StoredReceiptScope | undefined {
    if (
      BAILEYS_VERSION !== '7.4.0' ||
      !socket ||
      socket !== this.client ||
      generation !== this.sendReadinessGeneration ||
      this.endSession ||
      this.nativeStopping
    )
      return undefined;
    try {
      if (socket.getStatus() !== 'open') return undefined;
      const ownerJid = socket.user?.id?.replace(/:\d+/, '');
      if (!ownerJid || ownerJid !== this.instance.wuid || !this.instanceId) return undefined;
      return { socket, generation, ownerJid, instanceId: this.instanceId };
    } catch {
      return undefined;
    }
  }

  /** Only the device suffix of an actual current native self address may
   * be removed. Poster IDs are not resolved or normalized by this ledger. */
  private statusMuteOwnerJid(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const match = /^([1-9]\d{0,79})(?::(0|[1-9]\d{0,2}))?@(s\.whatsapp\.net|lid)$/.exec(value);
    if (
      !match ||
      (match[2] !== undefined && Number(match[2]) > 255) ||
      (match[3] === 's.whatsapp.net' && (match[1].length < 2 || match[1].length > 15))
    )
      return undefined;
    return match[1] + '@' + match[3];
  }

  /** Native login stores the exact provider self LID (including an actual
   * device suffix when supplied). Keep this private scope fence byte-exact;
   * the ledger owns validation of this raw observed identity. */
  private statusMuteSelfLid(value: unknown): string | null | undefined {
    if (value === undefined || value === null) return null;
    return typeof value === 'string' ? value : undefined;
  }

  private statusMuteObservationScope(socket: WASocket, generation: number): ObservedStatusMuteScope | undefined {
    try {
      const scope = this.storedReceiptScope(socket, generation);
      const selection = this.selectedProviderSocket;
      if (
        BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION ||
        !scope ||
        selection?.socket !== socket ||
        selection.instanceId !== scope.instanceId ||
        this.statusMuteOwnerJid(socket.user?.id) !== scope.ownerJid
      )
        return undefined;
      const selfLid = this.statusMuteSelfLid((socket.user as { lid?: unknown } | undefined)?.lid);
      if (selfLid === undefined) return undefined;
      return { ...scope, selfLid };
    } catch {
      return undefined;
    }
  }

  /** Observe the physical native event synchronously, before any application
   * queue/await. Other events also fence a positively changed or unavailable
   * current scope. An old socket listener must never clear a newer ledger. */
  private observeStatusMuteAtEventEntry(socket: WASocket, instanceId: string, generation: number, events: unknown) {
    if (socket !== this.client || instanceId !== this.instanceId || generation !== this.sendReadinessGeneration) return;
    const scope = this.statusMuteObservationScope(socket, generation);
    if (!this.observedStatusMutes.synchronize(scope)) return;
    try {
      const observation =
        events && typeof events === 'object'
          ? Object.getOwnPropertyDescriptor(events, 'status-mute.update')
          : undefined;
      if (observation?.enumerable && 'value' in observation) this.observedStatusMutes.observe(scope, observation.value);
    } catch {
      // Invalid event evidence is not a new observation. No raw fields or
      // errors are logged, and this cannot interrupt existing inbound handlers.
    }
  }

  private selectedProviderSocket?: {
    socket: WASocket;
    instanceId: string;
    authStore: BaileysConnectionEvidence['authStore'];
    nativeLifecycleEnabled: boolean;
    // Actual private logger object passed to this physical socket, never a
    // public capability or configured-level inference.
    nativeLogger?: { level: string };
  };

  private providerLoginObservation?: {
    socket: WASocket;
    instanceId: string;
    loginFailure: BaileysConnectionEvidence['loginFailure'];
    passkeyRequired: BaileysConnectionEvidence['passkeyRequired'];
  };

  /** Same-image reviewed routes/native implementation, not live send readiness. */
  public getBaileysPublicationCapabilities(): BaileysPublicationCapabilities | undefined {
    if (BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION) return undefined;
    const checkedTextPoll = typeof this.typedPollMessage === 'function' && typeof validatePoll === 'function';
    const checkedEvent = typeof this.eventMessage === 'function' && typeof validateEvent === 'function';
    if (!checkedTextPoll && !checkedEvent) return undefined;
    return { checkedTextPoll, checkedEvent, pollAddOption: checkedTextPoll };
  }

  /** Current physical owner only. Transport open does not certify send readiness. */
  public getProviderConnectionEvidence(): BaileysConnectionEvidence {
    const socket = this.client;
    let nativeSocketStatus: BaileysConnectionEvidence['nativeSocketStatus'] = null;
    try {
      nativeSocketStatus = projectNativeSocketStatus(socket?.getStatus());
    } catch {
      // The current native socket may be unavailable; do not infer a state.
    }
    const owned = socket && nativeSocketStatus !== null && nativeSocketStatus !== 'destroyed';
    const selection = this.selectedProviderSocket;
    const observed = this.providerLoginObservation;
    const currentSelection =
      owned &&
      !this.endSession &&
      !this.nativeStopping &&
      selection?.socket === socket &&
      selection.instanceId === this.instanceId
        ? selection
        : undefined;
    const currentObservation =
      owned && observed?.socket === socket && observed.instanceId === this.instanceId ? observed : undefined;
    return {
      version: BAILEYS_VERSION,
      nativeSocketStatus,
      sendReady: BAILEYS_VERSION === '7.4.0' && nativeSocketStatus === 'open' && this.isSendReady(),
      loginFailure: currentObservation?.loginFailure ? { ...currentObservation.loginFailure } : null,
      passkeyRequired: currentObservation?.passkeyRequired ?? null,
      authStore: currentSelection?.authStore ?? null,
      nativeLifecycleEnabled: currentSelection?.nativeLifecycleEnabled ?? null,
    };
  }

  /** Capture the actual event before it waits behind async handlers. A fresh
   * connection attempt/owner/open creates a new observation, while the
   * refusal immediately preceding close remains visible on that attempt.
   */
  private observeProviderConnection(socket: WASocket, update: Partial<ConnectionState>) {
    if (socket !== this.client || BAILEYS_VERSION !== '7.4.0') return undefined;
    if (
      this.providerLoginObservation?.socket !== socket ||
      this.providerLoginObservation.instanceId !== this.instanceId ||
      update.connection === 'connecting' ||
      update.connection === 'open'
    ) {
      this.providerLoginObservation = {
        socket,
        instanceId: this.instanceId,
        loginFailure: null,
        passkeyRequired: null,
      };
    }
    const observation = this.providerLoginObservation;
    if (update.connection !== 'open') {
      const failure = projectLoginFailure(update.loginFailure);
      if (failure) observation.loginFailure = failure;
      if (update.passkeyRequired === true) observation.passkeyRequired = true;
    }
    const snapshot = {
      ...(observation.loginFailure ? { loginFailure: { ...observation.loginFailure } } : {}),
      ...(observation.passkeyRequired === true ? { passkeyRequired: true as const } : {}),
    };
    return () =>
      socket === this.client &&
      observation.instanceId === this.instanceId &&
      observation === this.providerLoginObservation
        ? snapshot
        : {};
  }

  private async connectionUpdate(
    { qr, connection, lastDisconnect, loginFailure, passkeyRequired }: Partial<ConnectionState>,
    observedEvidence?: () => Partial<Pick<BaileysConnectionEvidence, 'loginFailure' | 'passkeyRequired'>>,
  ) {
    if (qr) {
      const qrSocket = this.client;
      if (this.instance.qrcode.count === this.configService.get<QrCode>('QRCODE').LIMIT) {
        this.sendDataWebhook(Events.QRCODE_UPDATED, {
          message: 'QR code limit reached, please login again',
          statusCode: DisconnectReason.badSession,
        });

        if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
          this.chatwootService.eventWhatsapp(
            Events.QRCODE_UPDATED,
            { instanceName: this.instance.name, instanceId: this.instanceId },
            { message: 'QR code limit reached, please login again', statusCode: DisconnectReason.badSession },
          );
        }

        this.sendDataWebhook(Events.CONNECTION_UPDATE, {
          instance: this.instance.name,
          state: 'refused',
          statusReason: DisconnectReason.connectionClosed,
          wuid: this.instance.wuid,
          profileName: await this.getProfileName(),
          profilePictureUrl: this.instance.profilePictureUrl,
          ...observedEvidence?.(),
        });

        if (this.nativeLifecycleEnabled()) {
          await this.refuseNativePairing();
          return;
        }

        this.endSession = true;

        return this.eventEmitter.emit('no.connection', this.instance.name);
      }

      this.instance.qrcode.count++;
      const qrCount = this.instance.qrcode.count;
      const currentQr = () =>
        !this.nativeLifecycleEnabled() ||
        (qrSocket === this.client && !this.endSession && this.instance.qrcode.count === qrCount);

      const color = this.configService.get<QrCode>('QRCODE').COLOR;

      const optsQrcode: QRCodeToDataURLOptions = {
        margin: 3,
        scale: 4,
        errorCorrectionLevel: 'H',
        color: { light: '#ffffff', dark: color },
      };

      if (this.phoneNumber) {
        await delay(1000);
        if (!currentQr()) return;
        this.instance.qrcode.pairingCode = null;
        try {
          const pairingCode = await qrSocket.requestPairingCode(this.phoneNumber);
          if (!currentQr()) return;
          this.instance.qrcode.pairingCode = pairingCode;
        } catch {
          this.logger.warn('WhatsApp pairing code request failed; QR pairing remains available');
        }
      } else {
        this.instance.qrcode.pairingCode = null;
      }

      if (!currentQr()) return;
      qrcode.toDataURL(qr, optsQrcode, (error, base64) => {
        if (!currentQr()) return;
        if (error) {
          this.logger.error('Qrcode generate failed:' + error.toString());
          return;
        }

        this.instance.qrcode.base64 = base64;
        this.instance.qrcode.code = qr;

        this.sendDataWebhook(Events.QRCODE_UPDATED, {
          qrcode: { instance: this.instance.name, pairingCode: this.instance.qrcode.pairingCode, code: qr, base64 },
        });

        if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
          this.chatwootService.eventWhatsapp(
            Events.QRCODE_UPDATED,
            { instanceName: this.instance.name, instanceId: this.instanceId },
            {
              qrcode: { instance: this.instance.name, pairingCode: this.instance.qrcode.pairingCode, code: qr, base64 },
            },
          );
        }
      });

      qrcodeTerminal.generate(qr, { small: true }, (qrcode) =>
        this.logger.log(
          `\n{ instance: ${this.instance.name} pairingCode: ${this.instance.qrcode.pairingCode}, qrcodeCount: ${this.instance.qrcode.count} }\n` +
            qrcode,
        ),
      );

      await this.prismaRepository.instance.update({
        where: { id: this.instanceId },
        data: { connectionStatus: 'connecting' },
      });
    }

    if (connection) {
      this.stateConnection = {
        state: connection,
        statusReason: (lastDisconnect?.error as Boom)?.output?.statusCode ?? 200,
      };
    }

    if (connection === 'close') {
      this.stopOutboundQueueWorker();
      const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
      if (this.nativeLifecycleEnabled()) {
        // The native policy is the only reconnect scheduler. Never delete auth
        // or emit the legacy destructive logout event from a transport close.
        const last = lastDisconnect as any;
        await this.prismaRepository.instance.update({
          where: { id: this.instanceId },
          data: {
            connectionStatus: 'close',
            disconnectionAt: new Date(),
            disconnectionReasonCode: statusCode,
            disconnectionObject: JSON.stringify({ statusCode, initiatedBy: last?.initiatedBy }),
          },
        });
        await this.sendDataWebhook(Events.CONNECTION_UPDATE, {
          instance: this.instance.name,
          ...this.stateConnection,
          initiatedBy: last?.initiatedBy,
          ...observedEvidence?.(),
        });
        return;
      }
      const codesToNotReconnect = [DisconnectReason.loggedOut, DisconnectReason.forbidden, 402, 406];
      const shouldReconnect = !codesToNotReconnect.includes(statusCode);
      if (shouldReconnect) {
        await this.connectToWhatsapp(this.phoneNumber);
      } else {
        this.sendDataWebhook(Events.STATUS_INSTANCE, {
          instance: this.instance.name,
          status: 'closed',
          disconnectionAt: new Date(),
          disconnectionReasonCode: statusCode,
          disconnectionObject: JSON.stringify(lastDisconnect),
        });

        await this.prismaRepository.instance.update({
          where: { id: this.instanceId },
          data: {
            connectionStatus: 'close',
            disconnectionAt: new Date(),
            disconnectionReasonCode: statusCode,
            disconnectionObject: JSON.stringify(lastDisconnect),
          },
        });

        if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
          this.chatwootService.eventWhatsapp(
            Events.STATUS_INSTANCE,
            { instanceName: this.instance.name, instanceId: this.instanceId },
            { instance: this.instance.name, status: 'closed' },
          );
        }

        this.eventEmitter.emit('logout.instance', this.instance.name, 'inner');
        this.client?.ws?.close();
        this.client.end(new Error('Close connection'));

        this.sendDataWebhook(Events.CONNECTION_UPDATE, {
          instance: this.instance.name,
          ...this.stateConnection,
          ...observedEvidence?.(),
        });
      }
    }

    if (connection === 'open') {
      const openSocket = this.client;
      if (this.nativeLifecycleEnabled()) this.instance.qrcode = { count: 0 };
      else if (BAILEYS_VERSION !== '7.4.0') this.startOutboundQueueWorker();
      this.instance.wuid = this.client.user.id.replace(/:\d+/, '');
      try {
        const profilePic = await this.profilePicture(this.instance.wuid);
        this.instance.profilePictureUrl = profilePic.profilePictureUrl;
      } catch {
        this.instance.profilePictureUrl = null;
      }
      const profileName = await this.getProfileName();
      if (
        this.nativeLifecycleEnabled() &&
        (openSocket !== this.client || this.endSession || this.nativeStopping || openSocket.getStatus() !== 'open')
      )
        return;
      if (this.nativeLifecycleEnabled() && BAILEYS_VERSION !== '7.4.0') this.startOutboundQueueWorker();
      const formattedWuid = this.instance.wuid.split('@')[0].padEnd(30, ' ');
      const formattedName = this.instance.name;
      this.logger.info(
        `
        ┌──────────────────────────────┐
        │    CONNECTED TO WHATSAPP     │
        └──────────────────────────────┘`.replace(/^ +/gm, '  '),
      );
      this.logger.info(
        `
        wuid: ${formattedWuid}
        name: ${formattedName}
      `,
      );

      await this.prismaRepository.instance.update({
        where: { id: this.instanceId },
        data: {
          ownerJid: this.instance.wuid,
          profileName: profileName as string,
          profilePicUrl: this.instance.profilePictureUrl,
          connectionStatus: 'open',
        },
      });

      if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
        this.chatwootService.eventWhatsapp(
          Events.CONNECTION_UPDATE,
          { instanceName: this.instance.name, instanceId: this.instanceId },
          { instance: this.instance.name, status: 'open' },
        );
        this.syncChatwootLostMessages();
      }

      this.sendDataWebhook(Events.CONNECTION_UPDATE, {
        instance: this.instance.name,
        wuid: this.instance.wuid,
        profileName,
        profilePictureUrl: this.instance.profilePictureUrl,
        ...this.stateConnection,
        ...observedEvidence?.(),
      });
    }

    if (connection === 'connecting') {
      if (this.nativeLifecycleEnabled()) {
        await this.prismaRepository.instance.update({
          where: { id: this.instanceId },
          data: { connectionStatus: 'connecting' },
        });
      }
      this.sendDataWebhook(Events.CONNECTION_UPDATE, {
        instance: this.instance.name,
        ...this.stateConnection,
        ...observedEvidence?.(),
      });
    }

    // Baileys sends refusal/passkey observations without a connection field.
    // Publish only the bounded projection, not the native notice or credentials.
    if (!connection && (loginFailure || passkeyRequired === true)) {
      const evidence = observedEvidence?.();
      if (evidence?.loginFailure || evidence?.passkeyRequired === true) {
        await this.sendDataWebhook(Events.CONNECTION_UPDATE, {
          instance: this.instance.name,
          ...this.stateConnection,
          ...evidence,
        });
      }
    }
  }

  private async getMessage(key: MessageKeyLike, full = false, requireCompleteIdentity = false) {
    if (
      !key?.id ||
      (requireCompleteIdentity &&
        (!key.remoteJid ||
          typeof key.fromMe !== 'boolean' ||
          // A protocol lookup for another group member's message also needs
          // their exact participant. A matching message ID alone is not proof.
          (key.remoteJid.endsWith('@g.us') &&
            key.fromMe === false &&
            (typeof key.participant !== 'string' || !key.participant.trim()))))
    ) {
      return undefined;
    }
    try {
      const jsonPath = this.configService.get<Database>('DATABASE').PROVIDER === 'mysql' ? '$.id' : ['id'];
      const rows = await this.prismaRepository.message.findMany({
        where: {
          instanceId: this.instanceId,
          OR: [{ waMessageId: key.id }, { key: { path: jsonPath, equals: key.id } as any }],
        },
      });
      const stored = selectArchivedMessage(rows, this.instanceId, key, requireCompleteIdentity);
      if (!stored) return undefined;
      if (full) return stored as unknown as proto.IWebMessageInfo;
      if (isArchivedMessageDeleted(stored)) return undefined;
      return hydrateArchivedMessageSecret(stored.message as unknown as proto.IMessage);
    } catch {
      return undefined;
    }
  }

  private async getStoredMessageEvidenceRow(messageId: string, includeContent = false) {
    if (!this.instanceId || !observedEvidenceIdentifier(messageId)) {
      throw new NotFoundException('Archived message not found');
    }
    const instanceId = this.instanceId;
    let row;
    try {
      row = await this.prismaRepository.message.findFirst({
        where: { id: messageId, instanceId },
        select: {
          id: true,
          instanceId: true,
          waMessageId: true,
          key: true,
          status: true,
          archiveState: true,
          playedAt: true,
          message: includeContent,
        },
      });
    } catch {
      throw new InternalServerErrorException('Message evidence unavailable');
    }
    const key = projectObservedMessageKey(row?.key);
    if (
      !row ||
      row.id !== messageId ||
      row.instanceId !== instanceId ||
      instanceId !== this.instanceId ||
      isArchivedMessageDeleted(row) ||
      !key ||
      (row.waMessageId && row.waMessageId !== key.id) ||
      (key.remoteJid.endsWith('@g.us') && !key.fromMe && !key.participant)
    ) {
      throw new NotFoundException('Archived message not found');
    }
    return { row, key };
  }

  /** Read an exact stored message, without a provider call or content echo. */
  public async getMessageEvidence(messageId: string): Promise<BaileysMessageEvidence> {
    const { row, key } = await this.getStoredMessageEvidenceRow(messageId);
    if (row.instanceId !== this.instanceId) throw new NotFoundException('Archived message not found');
    return {
      messageId,
      key,
      // Only direct-chat archived playedAt is aggregate message evidence.
      // No played time is reconstructed from PLAYED, receipt or server time.
      playedAt: /^[^@]+@(s\.whatsapp\.net|lid)$/.test(key.remoteJid) ? evidenceIsoDate(row.playedAt) : null,
      status: projectArchiveStatus(row.status),
      archiveState: projectArchiveState(row.archiveState),
    };
  }

  public async getInteractiveResponse(messageId: string): Promise<BaileysStoredInteractiveResult> {
    const { row, key } = await this.getStoredMessageEvidenceRow(messageId, true);
    if (row.instanceId !== this.instanceId) throw new NotFoundException('Archived message not found');
    if (key.fromMe || !row.message || typeof row.message !== 'object') return { messageId, response: null };
    // The existing native utility parses the archive's actual response. It
    // receives nothing from the API caller except the separately scoped row ID.
    let nativeResponse: ReturnType<typeof getInteractiveResponse>;
    let response: BaileysStoredInteractiveResult['response'];
    try {
      nativeResponse = getInteractiveResponse({
        key,
        message: row.message as unknown as proto.IMessage,
      });
      response = projectInteractiveResponse(nativeResponse);
    } catch {
      return { messageId, response: null };
    }

    const result = { messageId, response };
    // Forms, unsupported choices and replies without an actual unambiguous
    // quoted stanza keep the existing response without any optional read.
    if (!response || !('id' in response) || !nativeResponse?.quotedId || nativeResponse.quotedParticipant != null) {
      return result;
    }
    // Parent association is supplementary archive evidence, not proof of
    // option membership, delivery, or current connected-account identity.
    // Keep the original read independent of optional archive columns.
    const instanceId = row.instanceId;
    let parentMessageId: string | undefined;
    try {
      const initialChoice = prepareStoredInteractiveChoiceEvidence(row, nativeResponse, response);
      if (initialChoice) {
        const provider = this.configService.get<Database>('DATABASE').PROVIDER;
        if ((provider === 'mysql' || provider === 'postgresql') && this.instanceId === instanceId) {
          const contentFingerprint = (
            stored: Pick<
              typeof row,
              'id' | 'instanceId' | 'waMessageId' | 'key' | 'message' | 'status' | 'archiveState'
            >,
          ) =>
            createHash('sha256')
              .update(
                JSON.stringify([
                  stored.id,
                  stored.instanceId,
                  stored.waMessageId,
                  stored.key,
                  stored.message,
                  stored.status,
                  stored.archiveState,
                ]),
              )
              .digest('hex');
          // Bind the optional metadata read to the exact original row and
          // chosen content. The digest is local only, never returned or stored.
          const fingerprint = contentFingerprint(row);
          const child = await this.prismaRepository.message.findFirst({
            where: { id: messageId, instanceId },
            select: {
              id: true,
              instanceId: true,
              waMessageId: true,
              key: true,
              status: true,
              archiveState: true,
              message: true,
              messageType: true,
              messageTimestamp: true,
              remoteJid: true,
              remoteJidAlt: true,
              participant: true,
              statusKind: true,
              contextInfo: true,
              archiveOrigin: true,
            },
          });
          if (child && this.instanceId === instanceId && contentFingerprint(child) === fingerprint) {
            const childKey = projectObservedMessageKey(child.key);
            const childNative = childKey
              ? getInteractiveResponse({ key: childKey, message: child.message as unknown as proto.IMessage })
              : undefined;
            const childResponse = projectInteractiveResponse(childNative);
            const lookup = prepareStoredInteractiveParent(child, childNative, childResponse, initialChoice);
            if (lookup && lookup.instanceId === instanceId && this.instanceId === instanceId) {
              const jsonPath = provider === 'mysql' ? '$.id' : ['id'];
              // Detect conflicts across the entire selected instance, including
              // retained legacy JSON keys. Never filter to an eligible row first.
              const parents = await this.prismaRepository.message.findMany({
                where: {
                  instanceId,
                  OR: [{ waMessageId: lookup.quotedId }, { key: { path: jsonPath, equals: lookup.quotedId } as any }],
                },
                take: 2,
                select: {
                  id: true,
                  instanceId: true,
                  key: true,
                  waMessageId: true,
                  remoteJid: true,
                  remoteJidAlt: true,
                  participant: true,
                  statusKind: true,
                  status: true,
                  archiveOrigin: true,
                  archiveState: true,
                  messageTimestamp: true,
                },
              });
              parentMessageId = projectStoredInteractiveParent(lookup, parents);
            }
          }
        }
      }
    } catch {
      // An optional lookup/validation failure cannot hide the existing reply.
    }
    if (instanceId !== this.instanceId) throw new NotFoundException('Archived message not found');
    return parentMessageId ? { ...result, parentMessageId } : result;
  }

  private async defineAuthState() {
    const db = this.configService.get<Database>('DATABASE');
    const cache = this.configService.get<CacheConf>('CACHE');

    const provider = this.configService.get<ProviderSession>('PROVIDER');

    if (provider?.ENABLED) {
      const authState = await this.authStateProvider.authStateProvider(this.instance.id);
      return { authState, store: 'provider-files' as const };
    }

    if (cache?.REDIS.ENABLED && cache?.REDIS.SAVE_INSTANCES) {
      this.logger.info('Redis enabled');
      const authState = await useMultiFileAuthStateRedisDb(this.instance.id, this.cache);
      return { authState, store: 'redis' as const };
    }

    if (db.SAVE_DATA.INSTANCE) {
      const authState = await useMultiFileAuthStatePrisma(this.instance.id, this.cache);
      return { authState, store: 'database' as const };
    }
  }

  private async createClient(number?: string): Promise<WASocket> {
    const authInstanceId = this.instanceId;
    const selectedAuth = await this.defineAuthState();
    this.instance.authState = selectedAuth?.authState;

    const session = this.configService.get<ConfigSessionPhone>('CONFIG_SESSION_PHONE');

    let browserOptions = {};

    if (number || this.phoneNumber) {
      this.phoneNumber = number;

      this.logger.info(`Phone number: ${number}`);
    } else {
      const browser: WABrowserDescription = [session.CLIENT, session.NAME, release()];
      browserOptions = { browser };

      this.logger.info(`Browser: ${browser}`);
    }

    // Retain the rollback baseline default until live pairing/reconnect acceptance.
    const baileysVersion = await fetchConfiguredWaWebVersion({ timeout: 6000 });
    const version = baileysVersion.version;
    const log = `Baileys version: ${version.join('.')}${'source' in baileysVersion ? ` (${baileysVersion.source})` : ''}`;

    this.logger.info(log);

    this.logger.info(`Group Ignore: ${this.localSettings.groupsIgnore}`);

    let options;

    if (this.localProxy?.enabled) {
      this.logger.info('Proxy enabled: ' + this.localProxy?.host);

      if (this.localProxy?.host?.includes('proxyscrape')) {
        try {
          const response = await axios.get(this.localProxy?.host);
          const text = response.data;
          const proxyUrls = text.split('\r\n');
          const rand = Math.floor(Math.random() * Math.floor(proxyUrls.length));
          const proxyUrl = 'http://' + proxyUrls[rand];
          options = { agent: makeProxyAgent(proxyUrl), fetchAgent: makeProxyAgentUndici(proxyUrl) };
        } catch {
          this.localProxy.enabled = false;
        }
      } else {
        options = {
          agent: makeProxyAgent({
            host: this.localProxy.host,
            port: this.localProxy.port,
            protocol: this.localProxy.protocol,
            username: this.localProxy.username,
            password: this.localProxy.password,
          }),
          fetchAgent: makeProxyAgentUndici({
            host: this.localProxy.host,
            port: this.localProxy.port,
            protocol: this.localProxy.protocol,
            username: this.localProxy.username,
            password: this.localProxy.password,
          }),
        };
      }
    }

    const socketConfig: UserFacingSocketConfig = {
      ...options,
      version,
      logger: P({ level: this.logBaileys }),
      printQRInTerminal: false,
      auth: {
        creds: this.instance.authState.state.creds,
        keys: makeCacheableSignalKeyStore(this.instance.authState.state.keys, P({ level: 'error' }) as any),
      },
      msgRetryCounterCache: this.msgRetryCounterCache,
      recentMessageCache: retryCacheOptions(),
      autoImportGroupHistory: false,
      generateHighQualityLinkPreview: true,
      getMessage: async (key) => (await this.getMessage(key, false, true)) as proto.IMessage | undefined,
      ...browserOptions,
      markOnlineOnConnect: this.localSettings.alwaysOnline,
      retryRequestDelayMs: 350,
      maxMsgRetryCount: 4,
      fireInitQueries: true,
      connectTimeoutMs: 30_000,
      keepAliveIntervalMs: 30_000,
      qrTimeout: 45_000,
      emitOwnEvents: false,
      shouldIgnoreJid: (jid) => {
        if (this.localSettings.syncFullHistory && isJidGroup(jid)) {
          return false;
        }

        const isGroupJid = this.localSettings.groupsIgnore && isJidGroup(jid);
        const isBroadcast = !this.localSettings.readStatus && isJidBroadcast(jid);
        const isNewsletter = isJidNewsletter(jid);

        return isGroupJid || isBroadcast || isNewsletter;
      },
      syncFullHistory: this.localSettings.syncFullHistory,
      shouldSyncHistoryMessage: (msg: proto.Message.IHistorySyncNotification) => {
        return this.historySyncNotification(msg);
      },
      cachedGroupMetadata: this.getGroupMetadataCache,
      userDevicesCache: this.userDevicesCache,
      transactionOpts: { maxCommitRetries: 10, delayBetweenTriesMs: 3000 },
      patchMessageBeforeSending(message) {
        if (
          message.deviceSentMessage?.message?.listMessage?.listType === proto.Message.ListMessage.ListType.PRODUCT_LIST
        ) {
          message = JSON.parse(JSON.stringify(message));

          message.deviceSentMessage.message.listMessage.listType = proto.Message.ListMessage.ListType.SINGLE_SELECT;
        }

        if (message.listMessage?.listType == proto.Message.ListMessage.ListType.PRODUCT_LIST) {
          message = JSON.parse(JSON.stringify(message));

          message.listMessage.listType = proto.Message.ListMessage.ListType.SINGLE_SELECT;
        }

        return message;
      },
    };

    if (this.nativeLifecycleEnabled() && this.nativeStopping) throw new Error('Instance is stopping');
    this.endSession = false;

    if (this.nativeLifecycleEnabled() && this.localSettings.wavoipToken)
      throw new BadRequestException('Native socket lifecycle cannot share ownership with legacy WA VoIP');
    const voiceOwner = await this.prepareNativeVoice();
    if (this.nativeLifecycleEnabled() && this.nativeStopping) throw new Error('Instance is stopping');
    if (BAILEYS_VERSION === '7.4.0') this.invalidateSendReadiness();
    const nativeLifecycleEnabled = this.nativeLifecycleEnabled();
    this.client = makeWASocket(
      nativeLifecycleEnabled
        ? {
            ...socketConfig,
            autoConnect: false,
            reconnect: createNativeReconnectPolicy(),
          }
        : socketConfig,
    );
    // The enum records the successfully selected auth adapter used by this
    // actual socket, not a credential value, config guess or a storage path.
    this.selectedProviderSocket = {
      socket: this.client,
      instanceId: authInstanceId,
      authStore: selectedAuth?.authState ? selectedAuth.store : null,
      nativeLifecycleEnabled,
      nativeLogger: socketConfig.logger,
    };
    this.providerLoginObservation = undefined;

    if (voiceOwner) {
      const socket = this.client;
      try {
        voiceOwner.attach(socket, {
          enabled: true,
          installedBaileysVersion: BAILEYS_VERSION,
          nativeLifecycle: this.nativeLifecycleEnabled(),
          legacyCallOwner: Boolean(this.localSettings.wavoipToken || this.localSettings.rejectCall),
        });
      } catch {
        this.endSession = true;
        await socket.destroy();
        throw new BadRequestException('Native voice attachment failed');
      }
    }
    if (this.localSettings.wavoipToken && this.localSettings.wavoipToken.length > 0) {
      useVoiceCallsBaileys(this.localSettings.wavoipToken, this.client, this.connectionStatus.state as any, true);
    }

    this.eventHandler();

    this.client.ws.on('CB:call', (packet) => {
      const payload = { event: 'CB:call', packet: packet };
      this.sendDataWebhook(Events.CALL, payload, true, ['websocket']);
    });

    this.client.ws.on('CB:ack,class:call', (packet) => {
      const payload = { event: 'CB:ack,class:call', packet: packet };
      this.sendDataWebhook(Events.CALL, payload, true, ['websocket']);
    });

    this.phoneNumber = number;
    if (this.nativeLifecycleEnabled()) {
      if (this.nativeStopping) {
        await this.client.destroy();
        throw new Error('Instance is stopping');
      }
      this.startNativeConnection(this.client);
    }

    return this.client;
  }

  public async connectToWhatsapp(number?: string): Promise<WASocket> {
    if (!this.nativeLifecycleEnabled()) return this.createLegacyConnection(number);
    if (this.nativeStopping) throw new BadRequestException('Instance is stopping');
    return this.nativeConstruction.run(async () => {
      if (this.nativeStopping) throw new BadRequestException('Instance is stopping');
      if (this.client && typeof this.client.getStatus === 'function' && this.client.getStatus() !== 'destroyed') {
        this.startNativeConnection(this.client);
        return this.client;
      }
      return this.createLegacyConnection(number);
    });
  }

  private async createLegacyConnection(number?: string): Promise<WASocket> {
    try {
      this.loadChatwoot();
      await this.loadSettings();
      await this.loadWebhook();
      this.loadProxy();

      // Recreate the message processor so it is active after reconnection.
      this.messageProcessor.mount({
        onMessageReceive: this.messageHandle['messages.upsert'].bind(this),
      });

      return await this.createClient(number);
    } catch (error) {
      this.logger.error(error);
      throw new InternalServerErrorException(error?.toString());
    }
  }

  public async restartNativeConnection(): Promise<WASocket> {
    if (!this.nativeLifecycleEnabled() || this.nativeStopping)
      throw new BadRequestException('Native restart unavailable');
    return this.nativeConstruction.run(async () => {
      if (this.nativeStopping) throw new BadRequestException('Instance is stopping');
      const socket = this.client;
      if (!socket || socket.getStatus() === 'destroyed') return this.createLegacyConnection(this.phoneNumber);
      return restartNativeSocket(
        socket,
        () => socket === this.client && !this.nativeStopping && !this.endSession,
        (owned) => this.startNativeConnection(owned),
      );
    });
  }

  public async reloadConnection(): Promise<WASocket> {
    if (this.nativeLifecycleEnabled()) return this.connectToWhatsapp(this.phoneNumber);
    try {
      return await this.createClient(this.phoneNumber);
    } catch (error) {
      this.logger.error(error);
      throw new InternalServerErrorException(error?.toString());
    }
  }

  private readonly chatHandle = {
    'chats.upsert': async (chats: Chat[]) => {
      const existingChatIds = await this.prismaRepository.chat.findMany({
        where: { instanceId: this.instanceId },
        select: { remoteJid: true },
      });

      const existingChatIdSet = new Set(existingChatIds.map((chat) => chat.remoteJid));

      const chatsToInsert = chats
        .filter((chat) => !existingChatIdSet?.has(chat.id))
        .map((chat) => ({
          remoteJid: chat.id,
          instanceId: this.instanceId,
          name: chat.name,
          unreadMessages: chat.unreadCount !== undefined ? chat.unreadCount : 0,
        }));

      this.sendDataWebhook(Events.CHATS_UPSERT, chatsToInsert);

      if (chatsToInsert.length > 0) {
        if (this.configService.get<Database>('DATABASE').SAVE_DATA.CHATS)
          await this.prismaRepository.chat.createMany({ data: chatsToInsert, skipDuplicates: true });
      }
    },

    'chats.update': async (
      chats: Partial<
        proto.IConversation & { lastMessageRecvTimestamp?: number } & {
          conditional: (bufferedData: BufferedEventData) => boolean;
        }
      >[],
    ) => {
      const chatsRaw = chats.map((chat) => {
        return { remoteJid: chat.id, instanceId: this.instanceId };
      });

      this.sendDataWebhook(Events.CHATS_UPDATE, chatsRaw);

      for (const chat of chats) {
        await this.prismaRepository.chat.updateMany({
          where: { instanceId: this.instanceId, remoteJid: chat.id, name: chat.name },
          data: { remoteJid: chat.id },
        });
      }
    },

    'chats.delete': async (chats: string[]) => {
      chats.forEach(
        async (chat) =>
          await this.prismaRepository.chat.deleteMany({ where: { instanceId: this.instanceId, remoteJid: chat } }),
      );

      this.sendDataWebhook(Events.CHATS_DELETE, [...chats]);
    },
  };

  private readonly contactHandle = {
    'contacts.upsert': async (contacts: Contact[]) => {
      try {
        const deltas = contacts.map((contact) => contactDelta(contact, this.instanceId)).filter(Boolean);
        let contactsRaw: {
          remoteJid: string;
          pushName: string | null;
          username?: string | null;
          profilePicUrl: string | null;
          instanceId: string;
        }[] = deltas.map(({ data }) => ({
          remoteJid: data.remoteJid,
          pushName: data.pushName ?? data.remoteJid.split('@')[0],
          ...(Object.prototype.hasOwnProperty.call(data, 'username') ? { username: data.username } : {}),
          profilePicUrl: data.profilePicUrl ?? null,
          instanceId: data.instanceId,
        }));

        if (contactsRaw.length > 0) {
          // Native contactAction emits contacts.upsert for both new and changed
          // records. Preserve existing names/photos when the event omits them.
          if (this.configService.get<Database>('DATABASE').SAVE_DATA.CONTACTS) {
            contactsRaw = await this.prismaRepository.$transaction(
              deltas.map(({ data }, index) =>
                this.prismaRepository.contact.upsert({
                  where: { remoteJid_instanceId: { remoteJid: data.remoteJid, instanceId: this.instanceId } },
                  create: contactsRaw[index],
                  update: data,
                  select: { remoteJid: true, pushName: true, username: true, profilePicUrl: true, instanceId: true },
                }),
              ),
            );
          }
          this.sendDataWebhook(Events.CONTACTS_UPSERT, contactsRaw);

          const usersContacts = contactsRaw.filter((c) => c.remoteJid.includes('@s.whatsapp'));
          if (usersContacts.length) {
            await saveOnWhatsappCache(
              usersContacts.map((c) => ({ remoteJid: c.remoteJid })),
              this.instanceId,
            );
          }
        }

        if (
          this.configService.get<Chatwoot>('CHATWOOT').ENABLED &&
          this.localChatwoot?.enabled &&
          this.localChatwoot.importContacts &&
          contactsRaw.length
        ) {
          this.chatwootService.addHistoryContacts(
            { instanceName: this.instance.name, instanceId: this.instance.id },
            contactsRaw,
          );
          chatwootImport.importHistoryContacts(
            { instanceName: this.instance.name, instanceId: this.instance.id },
            this.localChatwoot,
          );
        }

        await localReadService.invalidate(this.instanceId, [
          'chat.fetchProfilePictureUrl',
          'chat.fetchProfile',
          'chat.fetchBusinessProfile',
          'fetchStatus',
          'getBusinessProfile',
        ]);
      } catch (error) {
        console.error(error);
        this.logger.error(`Error: ${error.message}`);
      }
    },

    'contacts.update': async (contacts: Partial<Contact>[]) => {
      const deltas = contacts.map((contact) => contactDelta(contact, this.instanceId)).filter(Boolean);
      this.sendDataWebhook(
        Events.CONTACTS_UPDATE,
        deltas.map((delta) => ({
          ...delta.data,
          ...(delta.pictureChanged ? { profilePictureChanged: true } : {}),
        })),
      );

      // An absent imgUrl is not a deletion. 'changed' invalidates cached reads;
      // an explicit null or Baileys 'removed' sentinel clears the persisted photo URL.
      if (this.configService.get<Database>('DATABASE').SAVE_DATA.CONTACTS && deltas.length) {
        const operations = deltas.map(({ data }) =>
          this.prismaRepository.contact.upsert({
            where: { remoteJid_instanceId: { remoteJid: data.remoteJid, instanceId: this.instanceId } },
            create: data,
            update: data,
          }),
        );
        await this.prismaRepository.$transaction(operations);
      }
      await localReadService.invalidate(this.instanceId, [
        'chat.fetchProfilePictureUrl',
        'chat.fetchProfile',
        'chat.fetchBusinessProfile',
        'fetchStatus',
        'getBusinessProfile',
      ]);

      //const usersContacts = contactsRaw.filter((c) => c.remoteJid.includes('@s.whatsapp'));
    },
  };

  private async persistArchivedMessage(
    messageRaw: any,
    archiveOrigin: 'LOCAL_OUTBOUND' | 'WHATSAPP_EVENT' | 'HISTORY_SYNC',
  ) {
    const waMessageId = messageRaw?.key?.id as string | undefined;
    const observedRemoteJid = messageRaw?.key?.remoteJid as string | undefined;
    const observedRemoteJidAlt = messageRaw?.key?.remoteJidAlt as string | undefined;
    const incomingState = messageArchiveStateFromStatus(
      messageRaw?.status,
      Boolean(messageRaw?.key?.fromMe),
      archiveOrigin,
    );

    if (!waMessageId) {
      return this.prismaRepository.message.create({
        data: {
          ...messageRaw,
          remoteJid: observedRemoteJid,
          remoteJidAlt: observedRemoteJidAlt,
          archiveOrigin,
          archiveState: incomingState,
          ...acknowledgementTimestamps(incomingState),
        },
      });
    }

    const where = { instanceId_waMessageId: { instanceId: this.instanceId, waMessageId } };
    // Do not upsert an unseen ID blindly: another observation can create the
    // canonical row between lookup and write. Re-read on a unique collision.
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await this.prismaRepository.message.findUnique({ where });
      const archivedKey = existing ? reconcileArchivedKey(existing, messageRaw.key) : messageRaw.key;
      if (!archivedKey) throw new Error('Conflicting archived message identity');
      if (isArchivedMessageDeleted(existing)) return existing;
      const remoteJid = archivedKey.remoteJid ?? observedRemoteJid;
      const remoteJidAlt = archivedKey.remoteJidAlt;
      const archiveState = mergeMessageArchiveState(existing?.archiveState, incomingState);
      // A replay without stanza metadata must not turn a status into ordinary chat content.
      const publicationKind = statusKind(existing) ?? statusKind(messageRaw);
      const incomingTimestamps = acknowledgementTimestamps(incomingState);
      const key = {
        ...archivedKey,
        ...(remoteJid ? { remoteJid } : {}),
        ...(remoteJidAlt ? { remoteJidAlt } : {}),
      };
      const commonData = {
        ...messageRaw,
        key,
        status: !existing || archiveState === incomingState ? messageRaw.status : existing.status,
        waMessageId,
        remoteJid,
        remoteJidAlt,
        archiveState,
        ...(publicationKind ? { statusKind: publicationKind } : {}),
        ...incomingTimestamps,
        serverAcceptedAt: existing?.serverAcceptedAt ?? incomingTimestamps.serverAcceptedAt,
        deliveredAt: existing?.deliveredAt ?? incomingTimestamps.deliveredAt,
        readAt: existing?.readAt ?? incomingTimestamps.readAt,
      };

      const { messageTimestamp: originalSendTimestamp, ...updateData } = commonData;
      if (!existing) {
        try {
          return await this.prismaRepository.message.create({
            data: { ...updateData, messageTimestamp: originalSendTimestamp, archiveOrigin },
          });
        } catch (error) {
          if (error?.code !== 'P2002') throw error;
          continue;
        }
      }
      // Preserve stronger receipt state if it changed while processing.
      const changed = await this.prismaRepository.message.updateMany({
        where: {
          id: existing.id,
          instanceId: this.instanceId,
          archiveState: existing.archiveState,
          statusKind: existing.statusKind,
          key: { equals: existing.key as any },
          status: existing.status,
          serverAcceptedAt: existing.serverAcceptedAt,
          deliveredAt: existing.deliveredAt,
          readAt: existing.readAt,
          playedAt: existing.playedAt,
        },
        data: updateData,
      });
      if (changed.count) return this.prismaRepository.message.findUniqueOrThrow({ where });
    }
    throw new Error('Archived message changed concurrently');
  }

  private readonly messageHandle = {
    'messaging-history.set': async (
      {
        messages,
        chats,
        contacts,
        isLatest,
        progress,
        syncType,
        lidPnMappings,
      }: {
        chats: Chat[];
        contacts: Contact[];
        messages: WAMessage[];
        isLatest?: boolean;
        progress?: number;
        syncType?: proto.HistorySync.HistorySyncType;
        lidPnMappings?: { pn: string; lid: string }[];
      },
      onFailure?: () => void,
    ) => {
      try {
        if (lidPnMappings?.length) {
          await saveOnWhatsappCache(
            lidPnMappings.map((mapping) => ({
              remoteJid: mapping.pn,
              remoteJidAlt: mapping.lid,
              lid: mapping.lid,
              exists: true,
            })),
            this.instanceId,
          );
          await localReadService.invalidate(this.instanceId, [
            'onWhatsapp',
            'chat.whatsappNumbers',
            'chat.fetchProfile',
          ]);
        }

        console.log(
          `recv ${chats.length} chats, ${contacts.length} contacts, ${messages.length} msgs (is latest: ${isLatest}, progress: ${progress}%), type: ${syncType}`,
        );

        const instance: InstanceDto = { instanceName: this.instance.name };

        let timestampLimitToImport = null;

        if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED) {
          const daysLimitToImport = this.localChatwoot?.enabled ? this.localChatwoot.daysLimitImportMessages : 1000;

          const date = new Date();
          timestampLimitToImport = new Date(date.setDate(date.getDate() - daysLimitToImport)).getTime() / 1000;

          // Resumed history may report chats/contacts without any messages.
          // Keep the existing message-age cutoff for nonempty message batches.
          if (messages.length > 0) {
            const maxBatchTimestamp = Math.max(...messages.map((message) => message.messageTimestamp as number));
            const processBatch = maxBatchTimestamp >= timestampLimitToImport;
            if (!processBatch) return;
          }
        }

        const contactsMap = new Map();

        for (const contact of contacts) {
          if (contact.id && (contact.notify || contact.name)) {
            contactsMap.set(contact.id, { name: contact.name ?? contact.notify, jid: contact.id });
          }
        }

        const chatsRaw: { remoteJid: string; instanceId: string; name?: string }[] = [];
        const chatsRepository = new Set(
          (await this.prismaRepository.chat.findMany({ where: { instanceId: this.instanceId } })).map(
            (chat) => chat.remoteJid,
          ),
        );

        for (const chat of chats) {
          if (chatsRepository?.has(chat.id)) {
            continue;
          }

          chatsRaw.push({ remoteJid: chat.id, instanceId: this.instanceId, name: chat.name });
        }

        this.sendDataWebhook(Events.CHATS_SET, chatsRaw);

        if (this.configService.get<Database>('DATABASE').SAVE_DATA.HISTORIC) {
          await this.prismaRepository.chat.createMany({ data: chatsRaw, skipDuplicates: true });
        }

        const messagesRaw: any[] = [];
        const batchIds = new Set<string>();

        const messagesRepository: Set<string> = new Set(
          chatwootImport.getRepositoryMessagesCache(instance) ??
            (
              await this.prismaRepository.message.findMany({
                select: { key: true },
                where: { instanceId: this.instanceId },
              })
            ).map((message) => {
              const key = message.key as { id: string };

              return key.id;
            }),
        );

        if (chatwootImport.getRepositoryMessagesCache(instance) === null) {
          chatwootImport.setRepositoryMessagesCache(instance, messagesRepository);
        }

        for (const m of messages) {
          if (!m.message || !m.key?.id || !m.key.remoteJid || !m.messageTimestamp) {
            continue;
          }

          if (Long.isLong(m?.messageTimestamp)) {
            m.messageTimestamp = m.messageTimestamp?.toNumber();
          }

          if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED) {
            if (m.messageTimestamp <= timestampLimitToImport) {
              continue;
            }
          }

          if (messagesRepository?.has(m.key.id) || batchIds.has(m.key.id)) {
            continue;
          }

          if (!m.pushName && !m.key.fromMe) {
            const participantJid = m.participant || m.key.participant || m.key.remoteJid;
            if (participantJid && contactsMap.has(participantJid)) {
              m.pushName = contactsMap.get(participantJid).name;
            } else if (participantJid) {
              m.pushName = participantJid.split('@')[0];
            }
          }

          messagesRaw.push(this.prepareMessage(m));
          batchIds.add(m.key.id);
        }

        this.sendDataWebhook(Events.MESSAGES_SET, [...messagesRaw], true, undefined, {
          isLatest,
          progress,
        });

        if (this.configService.get<Database>('DATABASE').SAVE_DATA.HISTORIC) {
          const archivedMessages = messagesRaw.map((messageRaw: any) => ({
            ...messageRaw,
            waMessageId: messageRaw.key?.id,
            remoteJid: messageRaw.key?.remoteJid,
            remoteJidAlt: messageRaw.key?.remoteJidAlt,
            archiveOrigin: 'HISTORY_SYNC',
            archiveState: messageArchiveStateFromStatus(
              messageRaw.status,
              Boolean(messageRaw.key?.fromMe),
              'HISTORY_SYNC',
            ),
          }));
          await this.prismaRepository.message.createMany({ data: archivedMessages, skipDuplicates: true });
          for (const id of batchIds) messagesRepository.add(id);
        }

        if (
          this.configService.get<Chatwoot>('CHATWOOT').ENABLED &&
          this.localChatwoot?.enabled &&
          this.localChatwoot.importMessages &&
          messagesRaw.length > 0
        ) {
          this.chatwootService.addHistoryMessages(
            instance,
            messagesRaw.filter((msg) => !chatwootImport.isIgnorePhoneNumber(msg.key?.remoteJid)),
          );
        }

        await this.contactHandle['contacts.upsert'](
          contacts.filter((c) => !!c.notify || !!c.name).map((c) => ({ id: c.id, name: c.name ?? c.notify })),
        );

        contacts = undefined;
        messages = undefined;
        chats = undefined;
      } catch (error) {
        if (onFailure) {
          onFailure();
          this.logger.warn('WhatsApp history batch failed');
        } else this.logger.error(error);
      }
    },

    'messages.upsert': async (
      { messages, type }: { messages: WAMessage[]; type: MessageUpsertType; requestId?: string },
      settings: any,
      onFailure?: () => void,
      observeReceipt?: (row: StoredPollVoteRow, observedMessage: WAMessage) => void,
    ) => {
      try {
        for (const received of messages) {
          try {
            if (!received?.key?.id || !received.key.remoteJid) continue;
            // Copy actual native identity before any integration/prepare
            // handler awaits or mutates the shared raw message object.
            const messageKeyEvidence = projectObservedMessageKey(received.key);
            const replayKey = inboundReplayKey(received);
            if (replayKey && this.inboundReplay.has(replayKey)) continue;
            if (
              received?.messageStubParameters?.some?.((param) =>
                [
                  'No matching sessions found for message',
                  'Bad MAC',
                  'failed to decrypt message',
                  'SessionError',
                  'Invalid PreKey ID',
                  'No session record',
                  'No session found to decrypt message',
                  'Message absent from node',
                ].some((err) => param?.includes?.(err)),
              )
            ) {
              this.logger.warn('Message ignored due to decryption or session failure');
              continue;
            }
            const protocol =
              received?.message?.protocolMessage || received?.message?.editedMessage?.message?.protocolMessage;

            if (protocol) {
              // A native revoke update may carry the admin's outer key, not
              // the original author's key. Resolve the raw target in this chat.
              if (protocol.type === proto.Message.ProtocolMessage.Type.REVOKE) {
                const lookup = revokeArchiveLookup(received.key, protocol.key);
                const row = lookup && ((await this.getMessage(lookup, true)) as any);
                if (row?.key && typeof row.key.fromMe === 'boolean') {
                  await this.messageHandle['messages.update'](
                    [{ key: row.key, update: { message: null, key: received.key }, protocol }],
                    settings,
                    onFailure,
                  );
                }
              } else if (protocol.key?.id && protocol.editedMessage) {
                const protocolTimestampMs = Number(protocol.timestampMs);
                const editTimestampMs =
                  Number.isSafeInteger(protocolTimestampMs) && protocolTimestampMs > 0
                    ? protocolTimestampMs
                    : undefined;
                const timestamp =
                  editTimestampMs === undefined ? received.messageTimestamp : Math.floor(editTimestampMs / 1000);
                await this.baileysCache.set(
                  `protocol_${this.instanceId}_${received.key.id}`,
                  protocol.key.id,
                  60 * 60 * 24,
                );
                await this.messageHandle['messages.update'](
                  [
                    {
                      key: { ...received.key, id: protocol.key.id },
                      update: {
                        message: { editedMessage: { message: protocol.editedMessage } },
                        messageTimestamp: timestamp,
                        // Baileys 7.4 emits the same exact timestamp on its native
                        // edit update. Older native updates only carry seconds.
                        ...(BAILEYS_VERSION === '7.4.0' && editTimestampMs !== undefined ? { editTimestampMs } : {}),
                      },
                      protocol,
                    },
                  ],
                  settings,
                  onFailure,
                );
              }
              continue;
            }

            if ((type !== 'notify' && type !== 'append') || !received?.message) continue;

            if (Long.isLong(received.messageTimestamp)) {
              received.messageTimestamp = received.messageTimestamp?.toNumber();
            }

            if (settings?.groupsIgnore && received.key.remoteJid.includes('@g.us')) {
              continue;
            }

            const publicationKind = statusKind(received);
            if (!publicationKind) {
              const activityTimestamp = Number(received.messageTimestamp);
              let engagementRecipient = received.key.remoteJid;
              if (engagementRecipient?.endsWith('@lid')) {
                engagementRecipient =
                  (await this.client.signalRepository.lidMapping.getPNForLID(engagementRecipient).catch(() => null)) ??
                  engagementRecipient;
              }
              await this.outboundSafety.recordActivity(
                this.instanceId,
                engagementRecipient ?? '',
                Boolean(received.key.fromMe),
                Number.isFinite(activityTimestamp) ? new Date(activityTimestamp * 1000) : new Date(),
              );

              const existingChat = await this.prismaRepository.chat.findFirst({
                where: { instanceId: this.instanceId, remoteJid: received.key.remoteJid },
                select: { id: true, name: true },
              });

              if (
                existingChat &&
                received.pushName &&
                existingChat.name !== received.pushName &&
                received.pushName.trim().length > 0 &&
                !received.key.fromMe &&
                !received.key.remoteJid.includes('@g.us')
              ) {
                this.sendDataWebhook(Events.CHATS_UPSERT, [{ ...existingChat, name: received.pushName }]);
                if (this.configService.get<Database>('DATABASE').SAVE_DATA.CHATS) {
                  try {
                    await this.prismaRepository.chat.update({
                      where: { id: existingChat.id },
                      data: { name: received.pushName },
                    });
                  } catch {
                    console.log(`Chat insert record ignored: ${received.key.remoteJid} - ${this.instanceId}`);
                  }
                }
              }
            }

            const messageRaw = this.prepareMessage(received);

            const originalPollMessage = await this.projectIncomingPollVote(received, messageRaw);

            const isMedia =
              received?.message?.imageMessage ||
              received?.message?.videoMessage ||
              received?.message?.stickerMessage ||
              received?.message?.audioStickerMessage?.message?.stickerMessage ||
              received?.message?.documentMessage ||
              received?.message?.documentWithCaptionMessage ||
              received?.message?.ptvMessage ||
              received?.message?.audioMessage;

            const isVideo = received?.message?.videoMessage;

            if (statusReadEnabled(received, this.localSettings)) {
              await this.client.readMessages([received.key]);
            }

            if (
              this.configService.get<Chatwoot>('CHATWOOT').ENABLED &&
              this.localChatwoot?.enabled &&
              !publicationKind &&
              !received.key.remoteJid?.includes('@broadcast')
            ) {
              const chatwootSentMessage = await this.chatwootService.eventWhatsapp(
                Events.MESSAGES_UPSERT,
                { instanceName: this.instance.name, instanceId: this.instanceId },
                messageRaw,
              );

              if (chatwootSentMessage?.id) {
                messageRaw.chatwootMessageId = chatwootSentMessage.id;
                messageRaw.chatwootInboxId = chatwootSentMessage.inbox_id;
                messageRaw.chatwootConversationId = chatwootSentMessage.conversation_id;
              }
            }

            if (this.configService.get<Openai>('OPENAI').ENABLED && received?.message?.audioMessage) {
              const openAiDefaultSettings = await this.prismaRepository.openaiSetting.findFirst({
                where: { instanceId: this.instanceId },
                include: { OpenaiCreds: true },
              });

              if (openAiDefaultSettings && openAiDefaultSettings.openaiCredsId && openAiDefaultSettings.speechToText) {
                messageRaw.message.speechToText = `[audio] ${await this.openaiService.speechToText(received, this)}`;
              }
            }

            if (this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE) {
              // eslint-disable-next-line @typescript-eslint/no-unused-vars
              const { pollUpdates, ...messageData } = messageRaw;
              const msg = await this.persistArchivedMessage(
                originalPollMessage ? { ...messageData, message: originalPollMessage } : messageData,
                'WHATSAPP_EVENT',
              );

              if (isArchivedMessageDeleted(msg)) continue;
              if (type === 'notify' && messageKeyEvidence?.fromMe === false) observeReceipt?.(msg, received);
              if (!publicationKind) {
                const { remoteJid } = received.key;
                const timestamp = msg.messageTimestamp;
                const fromMe = received.key.fromMe.toString();
                const messageKey = `${remoteJid}_${timestamp}_${fromMe}`;

                const cachedTimestamp = await this.baileysCache.get(messageKey);

                if (!cachedTimestamp) {
                  if (!received.key.fromMe) {
                    if (msg.status === status[3]) {
                      this.logger.log(`Update not read messages ${remoteJid}`);
                      await this.updateChatUnreadMessages(remoteJid);
                    } else if (msg.status === status[4]) {
                      this.logger.log(`Update readed messages ${remoteJid} - ${timestamp}`);
                      await this.updateMessagesReadedByTimestamp(remoteJid, timestamp);
                    }
                  } else {
                    // is send message by me
                    this.logger.log(`Update readed messages ${remoteJid} - ${timestamp}`);
                    await this.updateMessagesReadedByTimestamp(remoteJid, timestamp);
                  }

                  await this.baileysCache.set(messageKey, true, this.MESSAGE_CACHE_TTL_SECONDS);
                } else {
                  this.logger.info(`Update readed messages duplicated ignored [avoid deadlock]: ${messageKey}`);
                }
              }

              if (isMedia) {
                if (this.configService.get<S3>('S3').ENABLE) {
                  try {
                    if (isVideo && !this.configService.get<S3>('S3').SAVE_VIDEO) {
                      this.logger.warn('Video upload is disabled. Skipping video upload.');
                    } else {
                      const message: any = received;

                      // Confirm that the message contains actual media content.
                      const hasRealMedia = this.hasValidMediaContent(message);

                      if (!hasRealMedia) {
                        this.logger.warn('Message detected as media but contains no valid media content');
                      } else {
                        const media = await this.getBase64FromMediaMessage({ message }, true);

                        if (!media) {
                          this.logger.verbose('No valid media to upload (messageContextInfo only), skipping MinIO');
                        } else {
                          const { buffer, mediaType, fileName, size } = media;
                          const mimetype = mimeTypes.lookup(fileName).toString();
                          const fullName = join(
                            `${this.instance.id}`,
                            received.key.remoteJid,
                            mediaType,
                            `${Date.now()}_${fileName}`,
                          );
                          await s3Service.uploadFile(fullName, buffer, size.fileLength?.low, {
                            'Content-Type': mimetype,
                          });

                          await this.prismaRepository.media.create({
                            data: {
                              messageId: msg.id,
                              instanceId: this.instanceId,
                              type: mediaType,
                              fileName: fullName,
                              mimetype,
                            },
                          });

                          const mediaUrl = await s3Service.getObjectUrl(fullName);

                          messageRaw.message.mediaUrl = mediaUrl;

                          await this.prismaRepository.message.update({ where: { id: msg.id }, data: messageRaw });
                        }
                      }
                    }
                  } catch (error) {
                    this.logger.error(['Error on upload file to minio', error?.message, error?.stack]);
                  }
                }
              }
            }

            if (this.localWebhook.enabled) {
              if (isMedia && this.localWebhook.webhookBase64) {
                try {
                  const buffer = await downloadMediaMessage(
                    { key: received.key, message: received?.message },
                    'buffer',
                    {},
                    { logger: P({ level: 'error' }) as any, reuploadRequest: this.client.updateMediaMessage },
                  );

                  if (buffer) {
                    messageRaw.message.base64 = buffer.toString('base64');
                  } else {
                    // retry to download media
                    const buffer = await downloadMediaMessage(
                      { key: received.key, message: received?.message },
                      'buffer',
                      {},
                      { logger: P({ level: 'error' }) as any, reuploadRequest: this.client.updateMediaMessage },
                    );

                    if (buffer) {
                      messageRaw.message.base64 = buffer.toString('base64');
                    }
                  }
                } catch (error) {
                  this.logger.error(['Error converting media to base64', error?.message]);
                }
              }
            }

            this.logger.verbose(`Received message type=${messageRaw.messageType ?? 'unknown'}`);

            sendTelemetry(`received.message.${messageRaw.messageType ?? 'unknown'}`);
            if (messageRaw.key.remoteJid?.includes('@lid') && messageRaw.key.remoteJidAlt) {
              messageRaw.key.remoteJid = messageRaw.key.remoteJidAlt;
            }

            const nativeResponse = getInteractiveResponse(received);
            const interactiveResponse = nativeResponse && legacyInteractiveResponse(nativeResponse);
            const interactiveResponseEvidence =
              messageKeyEvidence?.fromMe === false && nativeResponse
                ? projectInteractiveResponse(nativeResponse)
                : null;
            await this.sendDataWebhook(Events.MESSAGES_UPSERT, {
              ...messageRaw,
              ...(publicationKind ? { statusKind: publicationKind, isGroupStatus: publicationKind === 'group' } : {}),
              ...(messageKeyEvidence ? { messageKeyEvidence } : {}),
              ...(interactiveResponse ? { interactiveResponse } : {}),
              ...(interactiveResponseEvidence ? { interactiveResponseEvidence } : {}),
            });
            if (replayKey) this.inboundReplay.remember(replayKey);
            if (publicationKind) continue;

            await chatbotController.emit({
              instance: { instanceName: this.instance.name, instanceId: this.instanceId },
              remoteJid: messageRaw.key.remoteJid,
              msg: messageRaw,
              pushName: messageRaw.pushName,
            });

            const contact = await this.prismaRepository.contact.findFirst({
              where: { remoteJid: received.key.remoteJid, instanceId: this.instanceId },
            });

            const contactRaw: {
              remoteJid: string;
              pushName: string;
              profilePicUrl?: string;
              instanceId: string;
            } = {
              remoteJid: received.key.remoteJid,
              pushName: received.key.fromMe ? '' : received.key.fromMe == null ? '' : received.pushName,
              instanceId: this.instanceId,
            };

            if (contactRaw.remoteJid === 'status@broadcast') {
              continue;
            }

            if (contactRaw.remoteJid.includes('@s.whatsapp') || contactRaw.remoteJid.includes('@lid')) {
              await saveOnWhatsappCache(
                [
                  {
                    remoteJid:
                      messageRaw.key.addressingMode === 'lid' ? messageRaw.key.remoteJidAlt : messageRaw.key.remoteJid,
                    remoteJidAlt: messageRaw.key.remoteJidAlt,
                    lid:
                      messageRaw.key.addressingMode === 'lid'
                        ? messageRaw.key.remoteJid
                        : messageRaw.key.remoteJidAlt?.endsWith('@lid')
                          ? messageRaw.key.remoteJidAlt
                          : null,
                  },
                ],
                this.instanceId,
              );
            }

            if (contact) {
              this.sendDataWebhook(Events.CONTACTS_UPDATE, contactRaw);

              if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
                await this.chatwootService.eventWhatsapp(
                  Events.CONTACTS_UPDATE,
                  { instanceName: this.instance.name, instanceId: this.instanceId },
                  contactRaw,
                );
              }

              if (this.configService.get<Database>('DATABASE').SAVE_DATA.CONTACTS)
                await this.prismaRepository.contact.upsert({
                  where: {
                    remoteJid_instanceId: { remoteJid: contactRaw.remoteJid, instanceId: contactRaw.instanceId },
                  },
                  create: contactRaw,
                  update: contactRaw,
                });

              continue;
            }

            this.sendDataWebhook(Events.CONTACTS_UPSERT, contactRaw);

            if (this.configService.get<Database>('DATABASE').SAVE_DATA.CONTACTS)
              await this.prismaRepository.contact.upsert({
                where: { remoteJid_instanceId: { remoteJid: contactRaw.remoteJid, instanceId: contactRaw.instanceId } },
                update: contactRaw,
                create: contactRaw,
              });
          } catch {
            // A malformed/failed item must not suppress the rest of an offline batch.
            onFailure?.();
            this.logger.warn('WhatsApp inbound item failed; continuing remaining batch');
          }
        }
      } catch (error) {
        if (onFailure) {
          onFailure();
          this.logger.warn('WhatsApp inbound batch failed');
        } else this.logger.error(error);
      }
    },

    'messages.update': async (
      args: {
        update: Partial<WAMessage> & { editTimestampMs?: number };
        key: WAMessageKey;
        protocol?: proto.Message.IProtocolMessage;
      }[],
      settings: any,
      onFailure?: () => void,
    ) => {
      this.logger.verbose(`Update message batch: ${args.length} items`);

      const readChatToUpdate: Record<string, true> = {}; // {remoteJid: true}

      for await (const { key, update, protocol } of args) {
        try {
          if (settings?.groupsIgnore && key.remoteJid?.includes('@g.us')) continue;
          if (!key.id || !key.remoteJid || typeof key.fromMe !== 'boolean') continue;

          // 7.4 can emit a content-only poll option update. It is not a
          // transport acknowledgement; option projection is not enabled here.
          if (
            'pollAddOption' in update &&
            (typeof update.status !== 'number' || status[update.status] === undefined) &&
            update.message === undefined &&
            !update.pollUpdates &&
            !update.eventResponses
          ) {
            continue;
          }

          if (!protocol && this.pendingLinkedParentAcks?.defer(this.client, key, update)) continue;
          const configDatabaseData = this.configService.get<Database>('DATABASE').SAVE_DATA;
          let findMessage: any;
          if (configDatabaseData.HISTORIC || configDatabaseData.NEW_MESSAGE) {
            const originalMessageId = (await this.baileysCache.get(`protocol_${this.instanceId}_${key.id}`)) as string;
            findMessage = await this.getMessage({ ...key, id: originalMessageId || key.id }, true, true);
            if (!findMessage?.id) {
              this.logger.warn('Original message not found for update; skipping');
              continue;
            }
          }
          if (isArchivedMessageDeleted(findMessage)) continue;
          const canonical = (findMessage?.key ?? key) as WAMessageKey;
          const publicationKind = statusKind(findMessage) ?? statusKind({ ...update, key: canonical });
          const edited = update.message?.editedMessage?.message;
          const editTimestampMs =
            edited &&
            typeof update.editTimestampMs === 'number' &&
            Number.isSafeInteger(update.editTimestampMs) &&
            update.editTimestampMs > 0
              ? update.editTimestampMs
              : undefined;
          const deleted = update.message === null && update.status === undefined;
          const contentUpdate = Boolean(edited || update.pollUpdates || update.eventResponses || update.message);
          const resolvedStatus = deleted ? 'DELETED' : edited ? 'EDITED' : (status[update.status] ?? 'SERVER_ACK');
          const newsletterAck =
            resolvedStatus === 'SERVER_ACK' ? mergeNewsletterAckKey(canonical, update.key) : undefined;
          const replayKey = inboundEventReplayKey(
            canonical,
            'message-update',
            deleted
              ? ['delete']
              : [
                  resolvedStatus,
                  // Keep legacy seconds-only identity unchanged; an exact edit
                  // observation must distinguish multiple edits in one second.
                  editTimestampMs === undefined ? update.messageTimestamp : ['edit-ms', editTimestampMs],
                  update.message,
                  update.pollUpdates,
                  update.eventResponses,
                  newsletterAck?.server_id,
                ],
          );
          if (replayKey && this.inboundReplay.has(replayKey)) continue;

          if (!publicationKind && status[update.status] === 'READ' && key.fromMe) {
            if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
              this.chatwootService.eventWhatsapp(
                'messages.read',
                { instanceName: this.instance.name, instanceId: this.instanceId },
                { key: canonical },
              );
            }
          }

          let pollUpdates: any;

          if (update.pollUpdates) {
            pollUpdates = await this.projectPollAggregate(canonical, update.pollUpdates);
          }

          const identity = messageUpdateIdentity(
            canonical.id,
            resolvedStatus,
            canonical.remoteJid,
            canonical.participant,
          );
          const message: any = {
            keyId: canonical.id,
            remoteJid: canonical.remoteJid,
            fromMe: canonical.fromMe,
            participant: canonical.participant,
            status: resolvedStatus,
            pollUpdates,
            instanceId: this.instanceId,
            updateIdentity: contentUpdate && replayKey ? identity + ':' + replayKey : identity,
            ...(findMessage?.id ? { messageId: findMessage.id } : {}),
            ...(update.message ? { message: update.message } : {}),
            ...(update.eventResponses ? { eventResponses: update.eventResponses } : {}),
          };

          if (edited && findMessage) {
            const prepared = this.prepareMessage({
              key: canonical,
              message: edited,
              messageTimestamp: findMessage.messageTimestamp,
            });
            // An edit does not replace the original send timestamp or erase
            // the archived parent secret if the edit has no context secret.
            const originalContext = findMessage.message?.messageContextInfo;
            const editedContent = originalContext
              ? {
                  ...prepared.message,
                  messageContextInfo: { ...originalContext, ...prepared.message.messageContextInfo },
                }
              : prepared.message;
            await this.prismaRepository.message.update({
              where: { id: findMessage.id },
              data: {
                message: editedContent,
                messageType: prepared.messageType,
                contextInfo: prepared.contextInfo,
                status: 'EDITED',
              },
            });
          }

          if (deleted) {
            if (findMessage?.id) {
              // Single conditional transition; later delivery/edit/replay cannot
              // restore the visible status or resend the retained payload.
              const changed = await this.prismaRepository.message.updateMany({
                where: {
                  id: findMessage.id,
                  instanceId: this.instanceId,
                  status: findMessage.status,
                  key: { equals: findMessage.key },
                },
                data: { key: { ...canonical, deleted: true, deletionScope: 'EVERYONE' }, status: 'DELETED' },
              });
              if (changed.count !== 1) continue;
            }
            if (findMessage?.id && configDatabaseData.MESSAGE_UPDATE)
              await this.prismaRepository.messageUpdate.upsert({
                where: {
                  instanceId_updateIdentity: {
                    instanceId: this.instanceId,
                    updateIdentity: message.updateIdentity,
                  },
                },
                create: message,
                update: { pollUpdates: message.pollUpdates },
              });

            await this.sendDataWebhook(Events.MESSAGES_DELETE, {
              ...canonical,
              status: 'DELETED',
              ...(publicationKind ? { statusKind: publicationKind, isGroupStatus: publicationKind === 'group' } : {}),
            });
            if (replayKey) this.inboundReplay.remember(replayKey);

            if (
              !publicationKind &&
              this.configService.get<Chatwoot>('CHATWOOT').ENABLED &&
              this.localChatwoot?.enabled
            ) {
              this.chatwootService.eventWhatsapp(
                Events.MESSAGES_DELETE,
                { instanceName: this.instance.name, instanceId: this.instanceId },
                { key: key },
              );
            }

            continue;
          }

          if (findMessage && update.status !== undefined) {
            if (!publicationKind && !key.fromMe && key.remoteJid) {
              readChatToUpdate[key.remoteJid] = true;

              const { remoteJid } = key;
              const timestamp = findMessage.messageTimestamp;
              const fromMe = key.fromMe.toString();
              const messageKey = `${remoteJid}_${timestamp}_${fromMe}`;

              const cachedTimestamp = await this.baileysCache.get(messageKey);

              if (!cachedTimestamp) {
                if (status[update.status] === status[4]) {
                  this.logger.log(`Update as read in message.update ${remoteJid} - ${timestamp}`);
                  await this.updateMessagesReadedByTimestamp(remoteJid, timestamp);
                  await this.baileysCache.set(messageKey, true, this.MESSAGE_CACHE_TTL_SECONDS);
                }
              } else {
                this.logger.info(
                  `Update readed messages duplicated ignored in message.update [avoid deadlock]: ${messageKey}`,
                );
              }
            }

            const observedStatus = status[update.status] ?? 'SERVER_ACK';
            const incomingArchiveState = messageArchiveStateFromStatus(
              observedStatus,
              Boolean(key.fromMe),
              'WHATSAPP_EVENT',
            );
            const archiveState = mergeMessageArchiveState(findMessage.archiveState, incomingArchiveState);
            const originalRemoteJid =
              findMessage.remoteJid ?? (findMessage.key as Record<string, unknown>)?.remoteJid?.toString();
            const remoteJidAlt = findMessage.remoteJidAlt ?? alternateJid(originalRemoteJid, key.remoteJid);
            const incomingTimestamps = acknowledgementTimestamps(incomingArchiveState);

            await this.prismaRepository.message.update({
              where: { id: findMessage.id },
              data: {
                status: archiveState === incomingArchiveState ? observedStatus : findMessage.status,
                archiveState,
                ...(remoteJidAlt ? { remoteJidAlt } : {}),
                ...(newsletterAck ? { key: newsletterAck } : {}),
                serverAcceptedAt: findMessage.serverAcceptedAt ?? incomingTimestamps.serverAcceptedAt,
                deliveredAt: findMessage.deliveredAt ?? incomingTimestamps.deliveredAt,
                readAt: findMessage.readAt ?? incomingTimestamps.readAt,
              },
            });

            const pnJid = [originalRemoteJid, key.remoteJid].find((jid) => jid?.endsWith('@s.whatsapp.net'));
            const lidJid = [originalRemoteJid, key.remoteJid].find((jid) => jid?.endsWith('@lid'));
            if (!publicationKind && pnJid && lidJid) {
              await saveOnWhatsappCache(
                [{ remoteJid: pnJid, remoteJidAlt: lidJid, lid: lidJid, exists: true }],
                this.instanceId,
              );
            }
          }

          if (findMessage?.id && configDatabaseData.MESSAGE_UPDATE) {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { message: _msg, eventResponses: _events, ...messageData } = message;
            await this.prismaRepository.messageUpdate.upsert({
              where: {
                instanceId_updateIdentity: {
                  instanceId: this.instanceId,
                  updateIdentity: messageData.updateIdentity,
                },
              },
              create: messageData,
              update: { pollUpdates: messageData.pollUpdates },
            });
          }

          if (edited) {
            const timestampMs = editTimestampMs ?? Number(update.messageTimestamp) * 1000;
            const editEvent = protocol ?? {
              key: canonical,
              editedMessage: edited,
              type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
              ...(Number.isSafeInteger(timestampMs) && timestampMs > 0 ? { timestampMs } : {}),
            };
            await this.sendDataWebhook(Events.MESSAGES_EDITED, editEvent);
            if (
              !publicationKind &&
              this.configService.get<Chatwoot>('CHATWOOT').ENABLED &&
              this.localChatwoot?.enabled
            ) {
              this.chatwootService.eventWhatsapp(
                'messages.edit',
                { instanceName: this.instance.name, instanceId: this.instanceId },
                editEvent,
              );
            }
          }
          const messageKeyEvidence = projectObservedMessageKey(canonical);
          await this.sendDataWebhook(Events.MESSAGES_UPDATE, {
            ...message,
            ...(publicationKind ? { statusKind: publicationKind, isGroupStatus: publicationKind === 'group' } : {}),
            ...(messageKeyEvidence ? { messageKeyEvidence } : {}),
            ...(editTimestampMs !== undefined ? { editTimestampMs } : {}),
          });
          if (replayKey) this.inboundReplay.remember(replayKey);
          if (publicationKind) continue;

          const existingChat = await this.prismaRepository.chat.findFirst({
            where: { instanceId: this.instanceId, remoteJid: message.remoteJid },
          });

          if (existingChat) {
            const chatToInsert = { remoteJid: message.remoteJid, instanceId: this.instanceId, unreadMessages: 0 };

            this.sendDataWebhook(Events.CHATS_UPSERT, [chatToInsert]);
            if (this.configService.get<Database>('DATABASE').SAVE_DATA.CHATS) {
              try {
                await this.prismaRepository.chat.update({ where: { id: existingChat.id }, data: chatToInsert });
              } catch {
                console.log(`Chat insert record ignored: ${chatToInsert.remoteJid} - ${chatToInsert.instanceId}`);
              }
            }
          }
        } catch {
          onFailure?.();
          this.logger.warn('WhatsApp message update failed; continuing remaining batch');
        }
      }

      await Promise.all(Object.keys(readChatToUpdate).map((remoteJid) => this.updateChatUnreadMessages(remoteJid)));
    },
  };

  private readonly groupHandler = {
    'groups.upsert': async (groupMetadata: GroupMetadata[]) => {
      this.sendDataWebhook(Events.GROUPS_UPSERT, groupMetadata);
      await Promise.all(
        groupMetadata.map((group) =>
          localReadService.store(this.instanceId, 'groupMetadata', [group.id], {
            method: 'groupMetadata',
            result: this.clarifyGroupParticipantIdentifiers(group),
          }),
        ),
      );
      await localReadService.invalidate(this.instanceId, [
        'groupFetchAllParticipating',
        'communityFetchAllParticipating',
        'communityFetchLinkedGroups',
        'group.fetchAllGroups',
      ]);
    },

    'groups.update': async (groupMetadataUpdate: Partial<GroupMetadata>[]) => {
      this.sendDataWebhook(Events.GROUPS_UPDATE, groupMetadataUpdate);
      await localReadService.invalidate(this.instanceId, [
        'groupMetadata',
        'communityMetadata',
        'groupFetchAllParticipating',
        'communityFetchAllParticipating',
        'communityFetchLinkedGroups',
        'group.findGroupInfos',
        'group.fetchAllGroups',
        'group.participants',
      ]);

      groupMetadataUpdate.forEach((group) => {
        if (isJidGroup(group.id)) {
          this.updateGroupMetadataCache(group.id);
        }
      });
    },

    'group-participants.update': async (participantsUpdate: {
      id: string;
      participants: unknown[];
      action: ParticipantAction;
    }) => {
      // Preserve the established webhook JID array even when the installed
      // socket emits objects. A failed enrichment must not discard native PN/LID.
      let metadata: unknown[] = [];
      try {
        const resolved = (await this.findParticipants({ groupJid: participantsUpdate.id }))?.participants;
        metadata = Array.isArray(resolved) ? resolved : [];
      } catch {
        this.logger.warn('Group participant metadata unavailable; preserving socket-observed identities');
      }
      const projection = projectGroupParticipantEvent(participantsUpdate.participants, metadata);
      this.sendDataWebhook(Events.GROUP_PARTICIPANTS_UPDATE, { ...participantsUpdate, ...projection });

      this.updateGroupMetadataCache(participantsUpdate.id);
      await localReadService.invalidate(this.instanceId, [
        'groupMetadata',
        'communityMetadata',
        'groupRequestParticipantsList',
        'communityRequestParticipantsList',
        'groupFetchAllParticipating',
        'communityFetchAllParticipating',
        'communityFetchLinkedGroups',
        'group.findGroupInfos',
        'group.fetchAllGroups',
        'group.participants',
      ]);
    },
  };

  private readonly labelHandle = {
    [Events.LABELS_EDIT]: async (label: Label) => {
      this.sendDataWebhook(Events.LABELS_EDIT, { ...label, instance: this.instance.name });

      const labelsRepository = await this.prismaRepository.label.findMany({ where: { instanceId: this.instanceId } });

      const savedLabel = labelsRepository.find((l) => l.labelId === label.id);
      if (label.deleted && savedLabel) {
        await this.prismaRepository.label.delete({
          where: { labelId_instanceId: { instanceId: this.instanceId, labelId: label.id } },
        });
        this.sendDataWebhook(Events.LABELS_EDIT, { ...label, instance: this.instance.name });
        return;
      }

      const labelName = label.name.replace(/[^\x20-\x7E]/g, '');
      if (!savedLabel || savedLabel.color !== `${label.color}` || savedLabel.name !== labelName) {
        if (this.configService.get<Database>('DATABASE').SAVE_DATA.LABELS) {
          const labelData = {
            color: `${label.color}`,
            name: labelName,
            labelId: label.id,
            predefinedId: label.predefinedId,
            instanceId: this.instanceId,
          };
          await this.prismaRepository.label.upsert({
            where: { labelId_instanceId: { instanceId: labelData.instanceId, labelId: labelData.labelId } },
            update: labelData,
            create: labelData,
          });
        }
      }
    },

    [Events.LABELS_ASSOCIATION]: async (
      data: { association: LabelAssociation; type: 'remove' | 'add' },
      database: Database,
    ) => {
      this.logger.info(
        `labels association - ${data?.association?.chatId} (${data.type}-${data?.association?.type}): ${data?.association?.labelId}`,
      );
      if (database.SAVE_DATA.CHATS) {
        const instanceId = this.instanceId;
        const chatId = data.association.chatId;
        const labelId = data.association.labelId;

        if (data.type === 'add') {
          await this.addLabel(labelId, instanceId, chatId);
        } else if (data.type === 'remove') {
          await this.removeLabel(labelId, instanceId, chatId);
        }
      }

      this.sendDataWebhook(Events.LABELS_ASSOCIATION, {
        instance: this.instance.name,
        type: data.type,
        chatId: data.association.chatId,
        labelId: data.association.labelId,
      });
    },
  };

  private eventHandler() {
    const socket = this.client;
    const socketInstanceId = this.instanceId;
    const authState = this.instance.authState;
    socket.ev.process(async (events) => {
      const connection = events['connection.update'];
      const catchupGate = BAILEYS_VERSION === '7.4.0';
      // Fence immediately, before this batch waits behind an earlier listener.
      if (
        connection &&
        catchupGate &&
        socket === this.client &&
        (connection.connection === 'connecting' ||
          connection.connection === 'close' ||
          connection.receivedPendingNotifications === false)
      ) {
        this.invalidateSendReadiness();
      }
      const readinessGeneration = this.sendReadinessGeneration;
      if (catchupGate) this.observeStatusMuteAtEventEntry?.(socket, socketInstanceId, readinessGeneration, events);
      const observedEvidence =
        catchupGate && connection && socketInstanceId === this.instanceId
          ? this.observeProviderConnection(socket, connection)
          : undefined;
      // Bind receipt eligibility to the actual event-entry owner, before the
      // batch can await settings, history or archive persistence.
      const receiptScope =
        catchupGate && events['messages.upsert']?.type === 'notify' && socketInstanceId === this.instanceId
          ? this.storedReceiptScope(socket, readinessGeneration)
          : undefined;
      // The raw message/key object is also shared with integrations. Retain
      // only a copied identity of this physical incoming event, not a mutable
      // key that an awaited handler could redirect. The WeakMap is batch-local.
      const locationScope = receiptScope ? this.statusMuteObservationScope?.(socket, readinessGeneration) : undefined;
      const receiptKeys = receiptScope
        ? new WeakMap<
            WAMessage,
            {
              key: ReturnType<typeof projectObservedMessageKey>;
              pollDigest?: string;
              locationObservation?: StoredLocationInboundObservation;
            }
          >()
        : undefined;
      if (receiptKeys) {
        for (const received of events['messages.upsert'].messages) {
          const key = projectObservedMessageKey(received?.key);
          if (key?.fromMe === false)
            receiptKeys.set(received, {
              key: Object.freeze(key),
              // Compare the actual direct standard poll content before mutable
              // integrations, not a digest manufactured from an archived row.
              pollDigest: this.captureStoredPollContentDigest?.(received.message),
              // Compare the actual current incoming PN key, raw self LID
              // and provider time before archive/integration awaits.
              locationObservation: locationScope
                ? this.captureStoredLocationInboundObservation?.(received, locationScope.selfLid)
                : undefined,
            });
        }
      }
      const noteCatchupFailure = () => {
        if (
          catchupGate &&
          socket === this.client &&
          readinessGeneration === this.sendReadinessGeneration &&
          this.pendingNotificationsSocket !== socket
        )
          this.failedCatchupGeneration = readinessGeneration;
      };
      this.eventProcessingQueue = this.eventProcessingQueue.then(async () => {
        try {
          if (!this.endSession) {
            const database = this.configService.get<Database>('DATABASE');
            const settings = await this.findSettings();
            if (socket !== this.client || this.endSession) return;

            if (events.call) {
              for (const call of events.call) {
                if (socket !== this.client || this.endSession) break;
                try {
                  await this.sendDataWebhook(Events.CALL, { ...call });
                } catch {
                  this.logger.warn('WhatsApp call webhook dispatch failed');
                }
                if (!this.callOffers.take(call) || this.nativeVoiceRequested()) continue;
                if (settings?.rejectCall) {
                  try {
                    await socket.rejectCall(call.id, call.from);
                  } catch {
                    this.logger.warn('WhatsApp call rejection failed');
                  }
                }
                const recipient = callReplyRecipient(call);
                if (recipient && settings?.msgCall?.trim() && socket === this.client && !this.endSession) {
                  try {
                    await this.textMessage({ number: recipient, text: settings.msgCall });
                  } catch {
                    this.logger.warn('WhatsApp call auto-reply failed or was blocked');
                  }
                }
              }
            }

            if (connection) {
              if (catchupGate) {
                try {
                  await this.connectionUpdate(connection, observedEvidence);
                } catch {
                  noteCatchupFailure();
                  this.logger.warn('WhatsApp connection update handler failed');
                }
              } else if (this.nativeLifecycleEnabled()) await this.connectionUpdate(connection);
              else this.connectionUpdate(connection);
            }

            if (socket !== this.client || this.endSession) return;

            if (events['creds.update']) {
              if (catchupGate) {
                try {
                  await authState.saveCreds();
                  if (socket === this.client && !this.endSession)
                    await this.sendDataWebhook(Events.CREDS_UPDATE, { instance: this.instance.name });
                } catch {
                  noteCatchupFailure();
                  this.logger.warn('WhatsApp credentials update handler failed');
                }
              } else {
                if (this.nativeLifecycleEnabled()) await authState.saveCreds();
                else this.instance.authState.saveCreds();
                this.sendDataWebhook(Events.CREDS_UPDATE, { instance: this.instance.name });
              }
            }
            if (socket !== this.client || this.endSession) return;

            if (events['messaging-history.set']) {
              const payload = events['messaging-history.set'];
              this.sendDataWebhook(Events.MESSAGING_HISTORY_SET, payload);
              await this.messageHandle['messaging-history.set'](payload, catchupGate ? noteCatchupFailure : undefined);
            }

            if (events['messaging-history.status']) {
              this.sendDataWebhook(Events.MESSAGING_HISTORY_STATUS, events['messaging-history.status']);
            }

            if (events['lid-mapping.update']) {
              const mapping = events['lid-mapping.update'];
              this.sendDataWebhook(Events.LID_MAPPING_UPDATE, mapping);
              await saveOnWhatsappCache(
                [{ remoteJid: mapping.pn, remoteJidAlt: mapping.lid, lid: mapping.lid, exists: true }],
                this.instanceId,
              );
              await localReadService.invalidate(this.instanceId, [
                'onWhatsapp',
                'chat.whatsappNumbers',
                'chat.fetchProfile',
              ]);
            }

            if (events['messages.upsert']) {
              const payload = events['messages.upsert'];

              // this.messageProcessor.processMessage(payload, settings);
              await this.messageHandle['messages.upsert'](
                payload,
                settings,
                catchupGate ? noteCatchupFailure : undefined,
                receiptScope
                  ? (row, received) => {
                      const observation = receiptKeys?.get(received);
                      if (
                        !observation ||
                        !sameStoredReceiptScope(receiptScope, this.storedReceiptScope(socket, readinessGeneration))
                      )
                        return;
                      try {
                        const persistedDigest = this.captureStoredPollContentDigest?.(row.message, row.messageType);
                        const pollDigest =
                          observation.pollDigest && observation.pollDigest === persistedDigest
                            ? observation.pollDigest
                            : undefined;
                        const currentLocationScope = observation.locationObservation
                          ? this.statusMuteObservationScope?.(socket, readinessGeneration)
                          : undefined;
                        if (
                          observation.locationObservation &&
                          sameStoredReceiptScope(locationScope, currentLocationScope) &&
                          currentLocationScope?.selfLid === locationScope?.selfLid
                        )
                          this.storedReceiptEvidence.remember(
                            receiptScope,
                            row,
                            observation.key,
                            pollDigest,
                            observation.locationObservation,
                          );
                        else this.storedReceiptEvidence.remember(receiptScope, row, observation.key, pollDigest);
                      } catch {
                        this.logger.warn('Stored receipt owner proof unavailable');
                      }
                    }
                  : undefined,
              );
            }

            if (events['messages.update']) {
              const payload = events['messages.update'];
              await this.messageHandle['messages.update'](
                payload,
                settings,
                catchupGate ? noteCatchupFailure : undefined,
              );
            }

            if (events['messages.media-update']) {
              this.sendDataWebhook(Events.MESSAGES_MEDIA_UPDATE, events['messages.media-update']);
            }

            if (events['messages.reaction']) {
              for (const event of events['messages.reaction']) {
                if (settings?.groupsIgnore && event.key.remoteJid?.includes('@g.us')) continue;
                try {
                  const row = (await this.getMessage(event.key, true, true)) as any;
                  const canonical = row?.key ?? event.key;
                  const replayKey = inboundEventReplayKey(canonical, 'message-reaction', event.reaction);
                  if (replayKey && this.inboundReplay.has(replayKey)) continue;
                  await this.sendDataWebhook(Events.MESSAGES_REACTION, [{ ...event, key: canonical }]);
                  if (replayKey) this.inboundReplay.remember(replayKey);
                } catch {
                  noteCatchupFailure();
                  this.logger.warn('WhatsApp reaction webhook failed; continuing remaining batch');
                }
              }
            }

            if (events['message-receipt.update']) {
              const payload = events['message-receipt.update'] as MessageUserReceiptUpdate[];
              this.sendDataWebhook(Events.MESSAGE_RECEIPT_UPDATE, payload);
              for (const event of payload) {
                await this.persistDirectReceipt(event);
              }
            }

            if (events['presence.update']) {
              const payload = events['presence.update'];

              if (!(settings?.groupsIgnore && payload.id.includes('@g.us'))) {
                this.sendDataWebhook(Events.PRESENCE_UPDATE, payload);
              }
            }

            if (!settings?.groupsIgnore) {
              if (events['groups.upsert']) {
                const payload = events['groups.upsert'];
                await this.groupHandler['groups.upsert'](payload);
              }

              if (events['groups.update']) {
                const payload = events['groups.update'];
                await this.groupHandler['groups.update'](payload);
              }

              if (events['group-participants.update']) {
                const payload = events['group-participants.update'] as any;
                await this.groupHandler['group-participants.update'](payload);
              }

              if (events['group.join-request']) {
                this.sendDataWebhook(Events.GROUP_JOIN_REQUEST, events['group.join-request']);
              }

              if (events['group.member-tag.update']) {
                const tag = events['group.member-tag.update'];
                this.sendDataWebhook(Events.GROUP_MEMBER_TAG_UPDATE, tag);
                // An empty label explicitly removes the tag. Invalidate instead of retaining old metadata.
                if (tag.groupId && isJidGroup(tag.groupId)) {
                  await groupMetadataCache.delete(scopedGroupCacheKey(this.instanceId, tag.groupId));
                  await localReadService.invalidate(this.instanceId, [
                    'groupMetadata',
                    'communityMetadata',
                    'groupFetchAllParticipating',
                    'communityFetchAllParticipating',
                    'group.findGroupInfos',
                    'group.fetchAllGroups',
                    'group.participants',
                  ]);
                }
              }
            }

            if (events['chats.upsert']) {
              const payload = events['chats.upsert'];
              this.chatHandle['chats.upsert'](payload);
            }

            if (events['chats.update']) {
              const payload = events['chats.update'];
              this.chatHandle['chats.update'](payload);
            }

            if (events['chats.delete']) {
              const payload = events['chats.delete'];
              this.chatHandle['chats.delete'](payload);
            }

            if (events['contacts.upsert']) {
              const payload = events['contacts.upsert'];
              await this.contactHandle['contacts.upsert'](payload);
            }

            if (events['contacts.update']) {
              const payload = events['contacts.update'];
              await this.contactHandle['contacts.update'](payload);
            }

            if (events['blocklist.set']) {
              this.sendDataWebhook(Events.BLOCKLIST_SET, events['blocklist.set']);
              await localReadService.store(this.instanceId, 'fetchBlocklist', [], {
                method: 'fetchBlocklist',
                result: events['blocklist.set'].blocklist,
              });
            }

            if (events['blocklist.update']) {
              this.sendDataWebhook(Events.BLOCKLIST_UPDATE, events['blocklist.update']);
              await localReadService.invalidate(this.instanceId, ['fetchBlocklist']);
            }

            if (events['newsletter.reaction']) {
              this.sendDataWebhook(Events.NEWSLETTER_REACTION, events['newsletter.reaction']);
            }

            if (events['newsletter.view']) {
              this.sendDataWebhook(Events.NEWSLETTER_VIEW, events['newsletter.view']);
            }

            if (events['newsletter-participants.update']) {
              this.sendDataWebhook(Events.NEWSLETTER_PARTICIPANTS_UPDATE, events['newsletter-participants.update']);
              await localReadService.invalidate(this.instanceId, [
                'newsletterSubscribers',
                'newsletterMetadata',
                'newsletterAdminCount',
              ]);
            }

            if (events['newsletter-settings.update']) {
              this.sendDataWebhook(Events.NEWSLETTER_SETTINGS_UPDATE, events['newsletter-settings.update']);
              await localReadService.invalidate(this.instanceId, ['newsletterMetadata']);
            }

            if (events['message-capping.update']) {
              this.sendDataWebhook(Events.MESSAGE_CAPPING_UPDATE, events['message-capping.update']);
              await localReadService.invalidate(this.instanceId, ['fetchNewChatMessageCap']);
            }

            if (events['chats.lock']) {
              this.sendDataWebhook(Events.CHATS_LOCK, events['chats.lock']);
            }

            if (events['settings.update']) {
              this.sendDataWebhook(Events.SETTINGS_UPDATE, events['settings.update']);
              await localReadService.invalidate(this.instanceId, [
                'fetchPrivacySettings',
                'fetchDisappearingDuration',
                'chat.fetchPrivacySettings',
              ]);
            }

            // The offline catch-up signal can share a buffered batch with
            // inbound opt-outs/receipts. Finish their awaited handlers first.
            if (connection && catchupGate) this.observeSendReadiness(socket, readinessGeneration, connection);

            if (events[Events.LABELS_ASSOCIATION]) {
              const payload = events[Events.LABELS_ASSOCIATION];
              this.labelHandle[Events.LABELS_ASSOCIATION](payload, database);
              return;
            }

            if (events[Events.LABELS_EDIT]) {
              const payload = events[Events.LABELS_EDIT];
              this.labelHandle[Events.LABELS_EDIT](payload);
              return;
            }
          }
        } catch (error) {
          if (catchupGate) {
            noteCatchupFailure();
            this.logger.warn('WhatsApp event batch failed; continuing remaining batches');
          } else this.logger.error(error);
        }
      });
    });
  }

  private historySyncNotification(msg: proto.Message.IHistorySyncNotification) {
    const instance: InstanceDto = { instanceName: this.instance.name };

    if (
      this.configService.get<Chatwoot>('CHATWOOT').ENABLED &&
      this.localChatwoot?.enabled &&
      this.localChatwoot.importMessages &&
      this.isSyncNotificationFromUsedSyncType(msg)
    ) {
      if (msg.chunkOrder === 1) {
        this.chatwootService.startImportHistoryMessages(instance);
      }

      if (msg.progress === 100) {
        setTimeout(() => {
          this.chatwootService.importHistoryMessages(instance);
        }, 10000);
      }
    }

    return true;
  }

  private isSyncNotificationFromUsedSyncType(msg: proto.Message.IHistorySyncNotification) {
    return (
      (this.localSettings.syncFullHistory && msg?.syncType === 2) ||
      (!this.localSettings.syncFullHistory && msg?.syncType === 3)
    );
  }

  public async profilePicture(number: string) {
    const jid = createJid(number);

    try {
      const profilePictureUrl = await this.client.profilePictureUrl(jid, 'image');

      return { wuid: jid, profilePictureUrl };
    } catch (error) {
      const statusCode = error?.output?.statusCode ?? error?.statusCode ?? error?.status;
      if (statusCode === 404) return { wuid: jid, profilePictureUrl: null };
      throw new InternalServerErrorException('Error fetching profile picture', error?.message ?? error?.toString());
    }
  }

  public async getStatus(number: string) {
    const jid = createJid(number);

    try {
      return { wuid: jid, status: (await this.client.fetchStatus(jid))[0]?.status };
    } catch {
      return { wuid: jid, status: null };
    }
  }

  public async fetchProfile(instanceName: string, number?: string, forceLive = false) {
    const jid = number ? createJid(number) : this.client?.user?.id;

    const onWhatsapp = (await this.whatsappNumber({ numbers: [jid] }, forceLive))?.shift();

    if (!onWhatsapp.exists) {
      throw new BadRequestException(onWhatsapp);
    }

    try {
      if (number) {
        const info = (await this.whatsappNumber({ numbers: [jid] }, forceLive))?.shift();
        const picture = await this.profilePicture(info?.jid);
        const status = await this.getStatus(info?.jid);
        const business = await this.fetchBusinessProfile(info?.jid, forceLive);

        return {
          wuid: info?.jid || jid,
          name: info?.name,
          numberExists: info?.exists,
          picture: picture?.profilePictureUrl,
          status: status?.status,
          isBusiness: business.isBusiness,
          email: business?.email,
          description: business?.description,
          website: business?.website?.shift(),
        };
      } else {
        const instanceNames = instanceName ? [instanceName] : null;
        const info: Instance = await waMonitor.instanceInfo(instanceNames);
        const business = await this.fetchBusinessProfile(jid, forceLive);

        return {
          wuid: jid,
          name: info?.profileName,
          numberExists: true,
          picture: info?.profilePicUrl,
          status: info?.connectionStatus,
          isBusiness: business.isBusiness,
          email: business?.email,
          description: business?.description,
          website: business?.website?.shift(),
        };
      }
    } catch (error) {
      throw new InternalServerErrorException('Error fetching profile', error?.message ?? error?.toString());
    }
  }

  private async requireNativeVoice() {
    const socket = this.client;
    const owner = this.nativeVoiceOwner;
    if (
      !this.nativeVoiceRequested() ||
      !this.nativeLifecycleEnabled() ||
      !owner ||
      !socket ||
      this.endSession ||
      this.nativeStopping
    )
      throw new BadRequestException('Native voice unavailable for this instance');
    try {
      assertNativeVoicePolicy((await this.findSettings()) ?? {});
      if (socket !== this.client || this.nativeStopping || this.endSession) throw new Error('Voice connection changed');
      return owner.get(socket);
    } catch {
      throw new BadRequestException('Native voice unavailable for this instance');
    }
  }

  public async nativeVoiceControl(data: NativeVoiceCommandDto) {
    let command: ReturnType<typeof voiceCommand>;
    try {
      command = voiceCommand(data);
    } catch (error) {
      throw new BadRequestException(error.message);
    }
    const adapter = await this.requireNativeVoice();
    try {
      switch (command.action) {
        case 'offers':
          return { offers: adapter.listOffers() };
        case 'answer':
          return { ...(await adapter.answer(command.id)), active: true };
        case 'reject':
          await adapter.reject(command.id);
          return { accepted: true, remoteStateVerified: false };
        case 'hangup':
          await adapter.hangup(command.id);
          return { accepted: true, remoteStateVerified: false };
        case 'playPcm':
          adapter.playPcm(command.id, Readable.from([command.pcm]));
          return { accepted: true, playbackCompleted: false };
      }
    } catch {
      throw new BadRequestException('Native call operation failed or call is unavailable');
    }
  }

  public async nativeVoiceReceive(data: NativeVoiceReceiveDto) {
    try {
      const id = voiceCallId(data.id);
      if (data.consent !== true) throw new Error('Explicit media consent required');
      return (await this.requireNativeVoice()).receivePcm(id, data.consent);
    } catch {
      throw new BadRequestException('Native audio unavailable or consent missing');
    }
  }

  public async offerCall({ number, isVideo, callDuration }: OfferCallDto) {
    if (this.nativeVoiceRequested()) throw new BadRequestException('Outbound native voice calls are not supported');
    const jid = createJid(number);

    try {
      // const call = await this.client.offerCall(jid, isVideo);
      // setTimeout(() => this.client.terminateCall(call.id, call.to), callDuration * 1000);

      // return call;
      return { id: '123', jid, isVideo, callDuration };
    } catch (error) {
      return error;
    }
  }

  private readonly nativeSendGate = new NativeSendGate();

  private sendDeadlineMs(): number {
    const value = Number(process.env.EVOLUTION_SEND_TIMEOUT_MS);
    return Number.isFinite(value) && value > 0 ? Math.min(value, 300_000) : 60_000;
  }

  private instanceMinimumGapMs(): number {
    const value = Number(process.env.EVOLUTION_INSTANCE_MINIMUM_INTERVAL_MS ?? '750');
    return Number.isFinite(value) && value >= 0 ? Math.min(value, 300_000) : 750;
  }

  private runNativeTransport<T>(
    socket: WASocket,
    operation: () => Promise<T>,
    beforeOperation?: (signal: AbortSignal) => Promise<void>,
    readinessGeneration?: number,
    assertBeforeOperation?: () => void,
  ) {
    return this.nativeSendGate.run(
      () => {
        // This is the last synchronous check after the existing async policy,
        // campaign window/suppression and native cooldown checks; no bytes sent.
        if (readinessGeneration !== undefined) this.assertSendReady(socket, readinessGeneration);
        assertBeforeOperation?.();
        if (!socket || socket !== this.client || this.endSession || this.nativeStopping)
          throw new Error('Socket changed or stopping before send');
        return operation();
      },
      this.sendDeadlineMs(),
      this.instanceMinimumGapMs(),
      undefined,
      beforeOperation,
    );
  }

  private sendBaileysMessage(...args: Parameters<WASocket['sendMessage']>) {
    return this.sendBaileysMessageAfterCheck(undefined, ...args);
  }

  private sendBaileysMessageAfterCheck(
    check:
      | ((signal: AbortSignal) => Promise<void>)
      | { beforeOperation?: (signal: AbortSignal) => Promise<void>; assertNativeInvocation: () => void }
      | undefined,
    ...args: Parameters<WASocket['sendMessage']>
  ) {
    const beforeOperation = typeof check === 'function' ? check : check?.beforeOperation;
    const assertNativeInvocation = typeof check === 'object' ? check?.assertNativeInvocation : undefined;
    return this.sendBaileysMessageAfterChecks(beforeOperation, assertNativeInvocation, ...args);
  }

  private sendBaileysMessageAfterChecks(
    beforeOperation: ((signal: AbortSignal) => Promise<void>) | undefined,
    assertBeforeOperation: (() => void) | undefined,
    ...args: Parameters<WASocket['sendMessage']>
  ) {
    const socket = this.client;
    return this.runNativeTransport(
      socket,
      () => socket.sendMessage(...args),
      beforeOperation,
      BAILEYS_VERSION === '7.4.0' ? (this.sendReadinessGeneration ?? -1) : undefined,
      assertBeforeOperation,
    );
  }

  private relayBaileysMessage(...args: Parameters<WASocket['relayMessage']>) {
    return this.relayBaileysMessageAfterCheck(undefined, ...args);
  }

  private relayBaileysMessageAfterCheck(
    beforeOperation: ((signal: AbortSignal) => Promise<void>) | undefined,
    ...args: Parameters<WASocket['relayMessage']>
  ) {
    const socket = this.client;
    return this.runNativeTransport(
      socket,
      () => socket.relayMessage(...args),
      beforeOperation,
      BAILEYS_VERSION === '7.4.0' ? (this.sendReadinessGeneration ?? -1) : undefined,
    );
  }

  private async sendMessage(
    sender: string,
    message: any,
    mentions: any,
    linkPreview: any,
    quoted: any,
    messageId?: string,
    ephemeralExpiration?: number,
    contextInfo?: any,
    beforeTransport?: (signal: AbortSignal) => Promise<void>,
    assertNativeInvocation?: () => void,
    storedLocationMarker?: typeof CHECKED_STORED_LOCATION_REQUEST,
    assertBeforeTransport?: () => void,
    // participants?: GroupParticipant[],
  ) {
    sender = sender.toLowerCase();
    if (
      assertBeforeTransport &&
      (!beforeTransport ||
        isJidGroup(sender) ||
        sender === 'status@broadcast' ||
        message.interactive ||
        message.list ||
        message.viewOnceMessage ||
        message.interactiveMessage ||
        message.reactionMessage ||
        message.audio ||
        message.poll ||
        message.sticker ||
        message.conversation ||
        [message.imageMessage, message.videoMessage, message.documentMessage].filter(Boolean).length !== 1)
    )
      throw new CampaignQueueWindowError({ kind: 'hold' });

    const option: any = { quoted };

    if (isJidGroup(sender)) {
      option.useCachedGroupMetadata = true;
      // if (participants)
      //   option.cachedGroupMetadata = async () => {
      //     return { participants: participants as GroupParticipant[] };
      //   };
    }

    if (ephemeralExpiration) option.ephemeralExpiration = ephemeralExpiration;

    // Do not generate messageId here. Use it only when supplied by the caller; generating it here prevents WhatsApp from identifying the source.
    if (messageId) option.messageId = messageId;
    const typedNativeCheck = assertNativeInvocation
      ? { beforeOperation: beforeTransport, assertNativeInvocation }
      : beforeTransport;

    if (storedLocationMarker !== undefined && storedLocationMarker === CHECKED_STORED_LOCATION_REQUEST) {
      // Both native versions treat even a non-nullish false property as a
      // request. Only this verified private lane emits the literal true,
      // never a forwarded raw protobuf, caller location or invented text.
      if (
        BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION ||
        !assertNativeInvocation ||
        !/^[1-9][0-9]{1,14}@s\.whatsapp\.net$/.test(sender) ||
        message?.requestLocation !== true ||
        Reflect.ownKeys(message).length !== 1
      )
        return this.failStoredLocationRequest('stored_location_request_unavailable');
      return this.sendBaileysMessageAfterCheck(typedNativeCheck, sender, { requestLocation: true }, {});
    }
    if (message.event) {
      // A high-level event is native content, not a received protobuf to
      // forward. It reaches the same final transport guard as other messages.
      if (BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION)
        throw new BadRequestException('Native event requires the reviewed Baileys version');
      return this.sendBaileysMessageAfterCheck(
        typedNativeCheck,
        sender,
        message as AnyMessageContent,
        option as MiscMessageGenerationOptions,
      );
    }
    if (message.interactive || message.list) {
      if (BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION)
        throw new BadRequestException('Native interactive requires the reviewed Baileys version');
      return this.sendBaileysMessageAfterCheck(
        beforeTransport,
        sender,
        { ...message, ...(mentions?.length ? { mentions } : {}) },
        { ...option, linkPreview },
      );
    }
    if (message['viewOnceMessage'] || message.interactiveMessage) {
      const m = generateWAMessageFromContent(sender, message, {
        timestamp: new Date(),
        userJid: this.instance.wuid,
        messageId,
        quoted,
      });
      const bizNode = getBizNodeForMessage(m.message);
      const id = await this.relayBaileysMessageAfterCheck(beforeTransport, sender, m.message, {
        messageId: m.key.id,
        ...(bizNode ? { additionalNodes: [bizNode] } : {}),
      });
      m.key = { id: id, remoteJid: sender, participant: isPnUser(sender) ? sender : undefined, fromMe: true };
      for (const [key, value] of Object.entries(m)) {
        if (!value || (isArray(value) && value.length) === 0) {
          delete m[key];
        }
      }
      return m;
    }

    if (
      !message['audio'] &&
      !message['poll'] &&
      !message['sticker'] &&
      !message['conversation'] &&
      sender !== 'status@broadcast'
    ) {
      if (message['reactionMessage']) {
        return await this.sendBaileysMessageAfterCheck(
          beforeTransport,
          sender,
          {
            react: {
              text: message['reactionMessage']['text'],
              key: preserveMessageKey(message['reactionMessage']['key']),
            },
          } as unknown as AnyMessageContent,
          option as unknown as MiscMessageGenerationOptions,
        );
      }
    }

    if (contextInfo) {
      message['contextInfo'] = contextInfo;
    }

    if (message['conversation']) {
      return await this.sendBaileysMessageAfterCheck(
        beforeTransport,
        sender,
        {
          text: message['conversation'],
          mentions,
          linkPreview: linkPreview,
          contextInfo: message['contextInfo'],
        } as unknown as AnyMessageContent,
        option as unknown as MiscMessageGenerationOptions,
      );
    }

    if (!message['audio'] && !message['poll'] && !message['sticker'] && sender != 'status@broadcast') {
      // The existing prepared-media forward path is also a native transport.
      // Ordinary callers still supply no callback; campaign media must recheck.
      return await this.sendBaileysMessageAfterChecks(
        beforeTransport,
        assertBeforeTransport,
        sender,
        {
          forward: { key: { remoteJid: this.instance.wuid, fromMe: true }, message },
          mentions,
          contextInfo: message['contextInfo'],
        },
        option as unknown as MiscMessageGenerationOptions,
      );
    }

    if (sender === 'status@broadcast') {
      let jidList;
      if (message['status'].option.allContacts) {
        const contacts = await this.prismaRepository.contact.findMany({
          where: { instanceId: this.instanceId, remoteJid: { not: { endsWith: '@g.us' } } },
        });

        jidList = contacts.map((contact) => contact.remoteJid);
      } else {
        jidList = message['status'].option.statusJidList;
      }

      const batchSize = 10;

      const batches = Array.from({ length: Math.ceil(jidList.length / batchSize) }, (_, i) =>
        jidList.slice(i * batchSize, i * batchSize + batchSize),
      );

      let msgId: string | null = null;

      let firstMessage: WAMessage;

      const firstBatch = batches.shift();

      if (firstBatch) {
        firstMessage = await this.sendBaileysMessageAfterCheck(
          beforeTransport,
          sender,
          message['status'].content as unknown as AnyMessageContent,
          {
            backgroundColor: message['status'].option.backgroundColor,
            font: message['status'].option.font,
            statusJidList: firstBatch,
          } as unknown as MiscMessageGenerationOptions,
        );

        msgId = firstMessage.key.id;
      }

      if (batches.length === 0) return firstMessage;

      for (const batch of batches) {
        try {
          await this.sendBaileysMessageAfterCheck(
            beforeTransport,
            sender,
            message['status'].content as unknown as AnyMessageContent,
            {
              backgroundColor: message['status'].option.backgroundColor,
              font: message['status'].option.font,
              statusJidList: batch,
              messageId: msgId,
            } as unknown as MiscMessageGenerationOptions,
          );
        } catch {
          throw new DeliveryUnknownError();
        }
      }

      return firstMessage;
    }

    return await this.sendBaileysMessageAfterCheck(
      typedNativeCheck,
      sender,
      message as unknown as AnyMessageContent,
      option as unknown as MiscMessageGenerationOptions,
    );
  }

  private async sendMessageWithTyping<T = proto.IMessage>(
    number: string,
    message: T,
    options?: Options,
    isIntegration = false,
    settingsTemplateId?: string,
    campaignDailyCap?: number,
    beforeTransport?: (signal: AbortSignal) => Promise<void>,
    protectedSuffix?: string,
    campaignHourlyCap?: number,
    manualCampaignReply?: typeof CHECKED_MANUAL_CAMPAIGN_REPLY,
    checkedTextPoll?: typeof CHECKED_TYPED_TEXT_POLL,
    storedLocation?: CheckedStoredLocationExecution,
    requireExactCampaignRecipient = false,
    prepareCampaignMedia?: () => Promise<T>,
    campaignMediaAdmission?: CampaignMediaAdmissionIdentity,
    assertCampaignMediaCurrent?: () => void,
  ) {
    if (
      (prepareCampaignMedia &&
        (checkedTextPoll ||
          storedLocation ||
          !requireExactCampaignRecipient ||
          campaignDailyCap === undefined ||
          manualCampaignReply ||
          !beforeTransport ||
          !campaignMediaAdmission ||
          !assertCampaignMediaCurrent)) ||
      (!prepareCampaignMedia && (campaignMediaAdmission || assertCampaignMediaCurrent))
    )
      throw new CampaignQueueWindowError({ kind: 'hold' });
    const content = message as { event?: unknown; poll?: { allowAddOption?: boolean } };
    const checkedPoll = checkedTextPoll !== undefined && checkedTextPoll === CHECKED_TYPED_TEXT_POLL;
    const checkedLocation =
      storedLocation !== undefined && storedLocation.admission?.marker === CHECKED_STORED_LOCATION_REQUEST;
    if (storedLocation && !checkedLocation)
      return this.failStoredLocationRequest('stored_location_request_unavailable');
    const exactTypedRecipient =
      !!content?.event || content?.poll?.allowAddOption === true || checkedPoll || checkedLocation;
    const typedSocket = exactTypedRecipient ? this.client : undefined;
    const typedGeneration = this.sendReadinessGeneration;
    const typedScope = exactTypedRecipient ? this.storedReceiptScope(typedSocket, typedGeneration) : undefined;
    const typedInstanceId = typedScope?.instanceId;
    const typedSelfLid = exactTypedRecipient ? (typedSocket?.user as { lid?: string } | undefined)?.lid : undefined;
    const assertTypedScope = () => {
      this.assertSendReady(typedSocket, typedGeneration);
      if (
        !sameStoredReceiptScope(typedScope, this.storedReceiptScope(typedSocket, typedGeneration)) ||
        (typedSocket?.user as { lid?: string } | undefined)?.lid !== typedSelfLid
      )
        throw new CampaignQueueWindowError({ kind: 'hold' });
    };
    const readTypedGroup = async (target: string) => {
      try {
        return await boundedRead(
          async (signal) => {
            assertTypedScope();
            signal.throwIfAborted();
            const group = await typedSocket.groupMetadata(target);
            signal.throwIfAborted();
            assertTypedScope();
            if (
              group?.id !== target ||
              group.isCommunity !== false ||
              group.isCommunityAnnounce !== false ||
              group.joinRequestPending === true ||
              group.groupJoinContext === true
            )
              throw new Error('Ordinary group required');
            const self = [typedScope.ownerJid, typedSelfLid].filter(Boolean);
            const admitted = (group.participants ?? []).filter(
              (participant) => participant?.id && !participant.error && participant.joinRequestPending !== true,
            );
            requireHistoryMembership(admitted, self, false);
            return group;
          },
          60_000,
          'Typed group membership read deadline exceeded',
        );
      } catch (error) {
        if (error instanceof CampaignQueueWindowError) throw error;
        throw new BadRequestException({
          code: 'typed_group_unverified',
          message: 'Current ordinary group membership could not be verified. No message was sent.',
          retryable: false,
        });
      }
    };
    if (checkedLocation && (number !== storedLocation.recipient || !/^[1-9][0-9]{1,14}@s\.whatsapp\.net$/.test(number)))
      return this.failStoredLocationRequest('stored_location_request_target_unverified');
    if (exactTypedRecipient && !isTypedOrdinaryRecipient(number))
      throw new BadRequestException({
        code: 'typed_recipient_unverified',
        message: 'A new typed poll/event requires a full canonical ordinary recipient JID.',
        retryable: false,
      });
    const identifierValidation = validateOutboundIdentifier(number);
    if (identifierValidation.valid === false) {
      throw new BadRequestException({
        code: identifierValidation.code,
        message: identifierValidation.message,
        identifier: number,
      });
    }
    if (BAILEYS_VERSION === '7.4.0') {
      const socket = this.client;
      const generation = this.sendReadinessGeneration;
      this.assertSendReady(socket, generation);
      if (exactTypedRecipient) assertTypedScope();
      const existingGuard = beforeTransport;
      beforeTransport = async (signal) => {
        this.assertSendReady(socket, generation);
        if (exactTypedRecipient) assertTypedScope();
        await existingGuard?.(signal);
        this.assertSendReady(socket, generation);
        if (exactTypedRecipient) assertTypedScope();
      };
    }
    const checkedManual = manualCampaignReply === CHECKED_MANUAL_CAMPAIGN_REPLY;
    // Campaign media reuses the exact PN/LID identity proof, NOT the checked
    // manual-reply capability. Its number/sender-protection admission remains.
    const checkedRecipient = checkedManual || requireExactCampaignRecipient;
    if (checkedRecipient && !/^[1-9][0-9]{1,14}$/.test(number)) throw new ManualCampaignReplyIdentityError();
    // The checked original phone is already canonical; createJid can rewrite
    // country-specific digits. Never resolve a different contact's policy.
    const requestedRecipient = checkedRecipient
      ? number + '@s.whatsapp.net'
      : exactTypedRecipient
        ? number
        : createJid(number).toLowerCase();
    const templateSettings = await this.settingsTemplates.resolve(
      typedInstanceId ?? this.instanceId,
      requestedRecipient,
      settingsTemplateId ?? options?.settingsTemplateId,
    );
    const effectiveSafety = templateSettings?.automationSafety ?? this.localSettings.automationSafety;
    const effectiveMistakes = templateSettings?.mistakesGenerator ?? this.localSettings.mistakesGenerator;
    const mediaMistakesFingerprint = prepareCampaignMedia
      ? campaignMediaPolicyFingerprint(effectiveMistakes)
      : undefined;
    // The safe caption placeholder is replaced by the prepared media only after
    // this admission. Keep the exact original for a read-only pre-native check.
    const mediaAdmissionMessage = prepareCampaignMedia ? structuredClone(message) : undefined;
    let revalidateMediaSafety: ((signal: AbortSignal) => Promise<void>) | undefined;
    if (exactTypedRecipient) assertTypedScope();
    const beginSafety = (target: string) => {
      const args = [
        typedInstanceId ?? this.instanceId,
        target,
        message,
        effectiveSafety,
        campaignDailyCap,
        campaignHourlyCap,
        manualCampaignReply,
      ] as const;
      return this.outboundSafety.begin(
        ...args,
        checkedLocation ? storedLocation.admission : undefined,
        campaignMediaAdmission,
      );
    };
    const preflightBlockCode = this.outboundSafety.preflightBlockCode(requestedRecipient, effectiveSafety);
    if (preflightBlockCode) {
      const preflight = await beginSafety(requestedRecipient);
      if (preflight.allowed === false) {
        if (checkedLocation) this.checkStoredLocationAdmissionFailure(preflight.code);
        if (
          campaignDailyCap !== undefined &&
          ['campaign_number_not_ready', 'campaign_safety_disabled', 'sender_protection_hold'].includes(preflight.code)
        )
          throw new CampaignQueueWindowError({ kind: 'hold' });
        throw new TooManyRequestsException({
          code: preflight.code,
          retryAfterSeconds: preflight.retryAfterSeconds,
          message: 'Outbound message blocked by the instance automation safety policy.',
        });
      }
      if (checkedLocation) {
        // A preflight block may become allowed during the awaited admission.
        // This lane cannot leave the first PENDING reservation and begin again.
        try {
          await this.outboundSafety.failed(
            typedInstanceId,
            preflight.auditId,
            'Stored location request stopped before native transport',
            true,
          );
        } catch {
          this.logger.warn('Stored location request reservation remains unresolved');
        }
        return this.failStoredLocationRequest('stored_location_request_unavailable');
      }
      if (prepareCampaignMedia) {
        // If a preflight restriction changed before this admission, do not
        // orphan the now-allowed audit or admit media a second time.
        try {
          await this.outboundSafety.failed(this.instanceId, preflight.auditId, undefined, true);
        } catch {
          this.logger.warn('Campaign media preflight audit requires reconciliation');
        }
        throw new CampaignQueueWindowError({ kind: 'hold' });
      }
    }

    const resolutionSocket = checkedRecipient ? this.client : undefined;
    let isWA: OnWhatsAppDto | undefined;
    if (exactTypedRecipient) {
      // No legacy contact cache or inferred LID/PN remapping in this lane.
      // LID creation is deliberately not admitted until a current-owner
      // authoritative mapping read is available.
      assertTypedScope();
      if (checkedLocation) storedLocation.assertParent();
      if (isJidGroup(requestedRecipient)) {
        await readTypedGroup(requestedRecipient);
        isWA = { exists: true, jid: requestedRecipient } as OnWhatsAppDto;
      } else {
        try {
          isWA = await boundedRead(
            async (signal) => {
              assertTypedScope();
              signal.throwIfAborted();
              const verified = await typedSocket.onWhatsApp(requestedRecipient);
              signal.throwIfAborted();
              assertTypedScope();
              if (
                !Array.isArray(verified) ||
                verified.length !== 1 ||
                verified[0].exists !== true ||
                verified[0].jid !== requestedRecipient
              )
                throw new Error('Exact PN proof unavailable');
              return { exists: true, jid: verified[0].jid } as OnWhatsAppDto;
            },
            60_000,
            'Typed recipient proof deadline exceeded',
          );
        } catch (error) {
          if (error instanceof CampaignQueueWindowError) throw error;
          throw new BadRequestException({
            code: 'typed_recipient_unverified',
            message: 'The exact selected recipient could not be verified. No message was sent.',
            retryable: false,
          });
        }
      }
      assertTypedScope();
    } else {
      try {
        const verified = await this.whatsappNumber({ numbers: [checkedRecipient ? requestedRecipient : number] });
        if (checkedRecipient && (!Array.isArray(verified) || verified.length !== 1))
          throw new ManualCampaignReplyIdentityError();
        isWA = verified?.shift();
      } catch (error) {
        if (checkedRecipient) throw new ManualCampaignReplyIdentityError();
        throw error;
      }
    }

    if (!checkedRecipient && !isWA.exists && !isJidGroup(isWA.jid) && !isWA.jid.includes('@broadcast')) {
      throw new BadRequestException(isWA);
    }

    const sender = checkedRecipient
      ? await this.verifiedManualCampaignRecipient(number, isWA, resolutionSocket)
      : isWA.jid.toLowerCase();
    if (checkedRecipient) {
      const suppressionGuard = beforeTransport;
      if (!suppressionGuard) throw new ManualCampaignReplyIdentityError();
      beforeTransport = async (signal) => {
        // Recheck the original socket and any LID -> PN proof first. The
        // recipient suppression read must be the final asynchronous check.
        await this.verifiedManualCampaignRecipient(number, isWA, resolutionSocket);
        if (prepareCampaignMedia) {
          if (!revalidateMediaSafety) throw new CampaignQueueWindowError({ kind: 'hold' });
          await revalidateMediaSafety(signal);
        }
        await suppressionGuard(signal);
        if (resolutionSocket !== this.client || this.endSession || this.nativeStopping)
          throw new ManualCampaignReplyIdentityError();
      };
    }

    if (exactTypedRecipient) assertTypedScope();
    if (checkedLocation) storedLocation.assertParent();
    const safety = await beginSafety(sender);
    if (safety.allowed === false) {
      if (checkedLocation) this.checkStoredLocationAdmissionFailure(safety.code);
      if (
        campaignDailyCap !== undefined &&
        ['campaign_number_not_ready', 'campaign_safety_disabled', 'sender_protection_hold'].includes(safety.code)
      )
        throw new CampaignQueueWindowError({ kind: 'hold' });
      throw new TooManyRequestsException({
        code: safety.code,
        retryAfterSeconds: safety.retryAfterSeconds,
        message: 'Outbound message blocked by the instance automation safety policy.',
      });
    }
    if (prepareCampaignMedia) {
      revalidateMediaSafety = async (signal) => {
        if (campaignDailyCap === undefined || !safety.mediaPolicyFingerprint || !campaignMediaAdmission)
          throw new CampaignQueueWindowError({ kind: 'hold' });
        const allowed = await this.outboundSafety.revalidateCampaignMediaAdmission({
          instanceId: this.instanceId,
          recipient: sender,
          admissionMessage: mediaAdmissionMessage,
          auditId: safety.auditId,
          admittedPolicyFingerprint: safety.mediaPolicyFingerprint,
          campaignMediaAdmission,
          campaignCap: campaignDailyCap,
          campaignHourlyCap,
          signal,
          timeoutMs: this.sendDeadlineMs(),
          resolveCurrentPolicy: async (repository) => {
            // Use the existing exact-contact resolver against the current
            // transaction, not the policy captured before the media upload.
            const current = await new SettingsTemplateService(repository).resolve(
              this.instanceId,
              requestedRecipient,
              settingsTemplateId ?? options?.settingsTemplateId,
            );
            if (
              campaignMediaPolicyFingerprint(current?.mistakesGenerator ?? this.localSettings.mistakesGenerator) !==
              mediaMistakesFingerprint
            )
              throw new CampaignQueueWindowError({ kind: 'hold' });
            return current?.automationSafety ?? this.localSettings.automationSafety;
          },
        });
        if (!allowed) throw new CampaignQueueWindowError({ kind: 'hold' });
      };
    }
    const pacingDelay = Math.max(options?.delay ?? 0, safety.delayMs);
    const pacingPresence = options?.presence ?? safety.presence;
    let deliveryRecorded = false;
    let transportStarted = false;
    let locationNativeInvoked = false;
    let locationFinalizeAttempted = false;
    let locationDeadline = safety.storedLocationEngagementDeadline;
    let assertTypedInvocation = exactTypedRecipient ? assertTypedScope : undefined;
    let mistakeReservation: { token: string } | undefined;
    const cumulativeMistakes = new CumulativeMistakesService(this.prismaRepository as any);

    this.logger.verbose(exactTypedRecipient ? 'Sending typed native publication' : `Sending message to ${sender}`);

    try {
      if (checkedLocation) {
        if (
          !Number.isSafeInteger(locationDeadline) ||
          typeof this.outboundSafety.finalizeStoredLocationRequest !== 'function'
        )
          return this.failStoredLocationRequest('stored_location_request_unavailable');
        storedLocation.assertParent();
        const existingGuard = beforeTransport;
        beforeTransport = async (signal) => {
          await existingGuard?.(signal);
          signal.throwIfAborted();
          assertTypedScope();
          // Re-resolve the existing effective scoped template, then use the
          // authoritative common safety owner to tighten the actual deadline.
          const latestTemplate = await this.settingsTemplates.resolve(typedInstanceId, sender, undefined);
          signal.throwIfAborted();
          assertTypedScope();
          const latestDeadline = await this.outboundSafety.verifyStoredLocationRequestEngagement(
            typedInstanceId,
            sender,
            storedLocation.admission,
            locationDeadline,
            latestTemplate?.automationSafety ?? this.localSettings.automationSafety,
          );
          signal.throwIfAborted();
          assertTypedScope();
          if (!Number.isSafeInteger(latestDeadline))
            return this.failStoredLocationRequest('stored_location_request_engagement_unproven');
          locationDeadline = latestDeadline;
          // Re-read and prove the same stored parent as the last awaited
          // operation before the existing synchronous native owner fence.
          await storedLocation.verifyParent(signal);
          signal.throwIfAborted();
          assertTypedScope();
          storedLocation.assertParent();
        };
        assertTypedInvocation = () => {
          assertTypedScope();
          storedLocation.assertParent();
          if (!Number.isSafeInteger(locationDeadline) || locationDeadline < Date.now())
            return this.failStoredLocationRequest('stored_location_request_engagement_unproven');
          // This callback runs in the actual native operation, immediately
          // before socket.sendMessage. Error class alone never proves no send.
          locationNativeInvoked = true;
          storedLocation.onNativeInvocation();
        };
      }
      // Media uses the exact same caption/type for safety admission. Only
      // after that single admission may the campaign resolve/upload the
      // immutable asset using the existing individual media preparation.
      if (prepareCampaignMedia) {
        if (!safety.mediaPolicyFingerprint) throw new CampaignQueueWindowError({ kind: 'hold' });
        message = await prepareCampaignMedia();
      }
      if (!checkedLocation && effectiveMistakes?.enabled && effectiveMistakes.mode === 'cumulative') {
        if ((process.env.DATABASE_PROVIDER ?? 'postgresql') !== 'postgresql')
          throw new Error('Cumulative mistakes require PostgreSQL');
        const prepared = await cumulativeMistakes.prepare(
          typedInstanceId ?? this.instanceId,
          sender,
          message,
          effectiveMistakes.charactersPerMistake!,
          protectedSuffix,
        );
        message = prepared.message;
        mistakeReservation = prepared;
      } else if (!checkedLocation) {
        message = applyMistakesToMessage(message, effectiveMistakes, protectedSuffix);
      }
      if (prepareCampaignMedia) {
        const media = message as proto.IMessage;
        const components = [media.imageMessage, media.videoMessage, media.documentMessage].filter(Boolean);
        const caption = components.length === 1 ? components[0]?.caption : undefined;
        const canonical = canonicalQueuedOptOutText(caption, protectedSuffix);
        // Keep the entire required footer and caption limit through the
        // existing per-message/cumulative natural-mistakes pipeline.
        if (!canonical || canonical.text !== caption || !validRenderedCampaignMediaCaption(caption))
          throw new CampaignQueueWindowError({ kind: 'hold' });
      }
      await this.applyOutboundPresence(
        sender,
        pacingDelay,
        pacingPresence as WAPresence,
        exactTypedRecipient ? { socket: typedSocket, assertCurrent: assertTypedScope } : undefined,
      );

      const linkPreview = protectedSuffix
        ? await resolveCampaignLinkPreview(String((message as any)?.conversation ?? ''), options?.linkPreview !== false)
        : options?.linkPreview !== false
          ? undefined
          : false;

      let quoted: WAMessage;

      if (options?.quoted) {
        const m = { ...options.quoted, key: preserveMessageKey(options.quoted.key) };

        const msg = m?.message ? m : ((await this.getMessage(m.key, true)) as WAMessage);

        if (msg) {
          quoted = msg;
        }
      }

      let messageSent: WAMessage;

      let mentions: string[];
      let contextInfo: any;

      if (isJidGroup(sender)) {
        let group;
        // Reconfirm the same current-owner group after pacing. Ordinary
        // legacy sends keep their established cache path.
        if (exactTypedRecipient) group = await readTypedGroup(sender);
        else {
          try {
            const cache = this.configService.get<CacheConf>('CACHE');
            if (!cache.REDIS.ENABLED && !cache.LOCAL.ENABLED)
              group = await this.findGroup({ groupJid: sender }, 'inner');
            else group = await this.getGroupMetadataCache(sender);
          } catch {
            throw new NotFoundException('Group not found');
          }
        }

        if (!group) throw new NotFoundException('Group not found');

        if (options?.mentionsEveryOne) {
          mentions = group.participants.map((participant) => participant.id);
        } else if (options?.mentioned?.length) {
          mentions = options.mentioned.map((mention) => {
            const jid = createJid(mention);
            if (isJidGroup(jid)) {
              return null;
            }
            return jid;
          });
        }

        transportStarted = true;
        messageSent = await this.sendMessage(
          sender,
          message,
          mentions,
          linkPreview,
          quoted,
          null,
          group?.ephemeralDuration,
          undefined,
          beforeTransport,
          assertTypedInvocation,
          undefined,
          assertCampaignMediaCurrent,
          // group?.participants,
        );
      } else {
        contextInfo = {
          mentionedJid: [],
          groupMentions: [],
          //expiration: 7776000,
          ephemeralSettingTimestamp: {
            low: Math.floor(Date.now() / 1000) - 172800,
            high: 0,
            unsigned: false,
          },
          disappearingMode: { initiator: 0 },
        };
        transportStarted = true;
        messageSent = await this.sendMessage(
          sender,
          message,
          mentions,
          linkPreview,
          quoted,
          null,
          undefined,
          contextInfo,
          beforeTransport,
          assertTypedInvocation,
          checkedLocation ? CHECKED_STORED_LOCATION_REQUEST : undefined,
          assertCampaignMediaCurrent,
        );
      }

      let typedAcceptance: TypedMessageAcceptance | undefined;
      if (exactTypedRecipient) {
        try {
          assertTypedScope();
          const receipt = this.typedPublicationReceipt(messageSent, sender);
          if (
            receipt.key.id.length > 100 ||
            /\s/.test(receipt.key.id) ||
            ![
              proto.WebMessageInfo.Status.PENDING,
              proto.WebMessageInfo.Status.SERVER_ACK,
              proto.WebMessageInfo.Status.DELIVERY_ACK,
              proto.WebMessageInfo.Status.READ,
              proto.WebMessageInfo.Status.PLAYED,
            ].includes(messageSent?.status)
          )
            throw new DeliveryUnknownError();
          if (checkedLocation) {
            storedLocation.assertParent();
            const nativeContent = messageSent?.message;
            const nativeKey = messageSent?.key;
            if (
              !locationNativeInvoked ||
              !isStoredLocationNativeMessageId(receipt.key.id) ||
              receipt.key.id === storedLocation.nativeParentId ||
              nativeKey?.participant != null ||
              nativeKey?.participantAlt != null ||
              (nativeKey?.addressingMode != null && nativeKey.addressingMode !== 'pn') ||
              !nativeContent ||
              !Object.prototype.hasOwnProperty.call(nativeContent, 'requestLocationMessage') ||
              !nativeContent.requestLocationMessage ||
              typeof nativeContent.requestLocationMessage !== 'object' ||
              Array.isArray(nativeContent.requestLocationMessage) ||
              Object.entries(nativeContent).some(
                ([key, value]) => value != null && key !== 'requestLocationMessage' && key !== 'messageContextInfo',
              )
            )
              throw new DeliveryUnknownError();
          }
          // The exact native key is copied before mutable archive/integration
          // processing and before an ambiguous result can be counted as SENT.
          typedAcceptance = receipt;
        } catch {
          throw new DeliveryUnknownError();
        }
      }
      if (!checkedLocation) deliveryRecorded = true;
      let mediaAuditSettlementFailed = false;
      try {
        if (mistakeReservation)
          await cumulativeMistakes.finish(typedInstanceId ?? this.instanceId, sender, mistakeReservation.token, true);
      } finally {
        if (!checkedLocation) {
          try {
            await this.outboundSafety.sent(
              typedInstanceId ?? this.instanceId,
              safety.auditId,
              typedAcceptance?.key.id ?? messageSent?.key?.id,
              ...(campaignMediaAdmission ? ([campaignMediaAdmission] as const) : []),
            );
          } catch (auditError) {
            mediaAuditSettlementFailed = Boolean(campaignMediaAdmission);
            if (exactTypedRecipient) this.logger.warn('Could not update typed native publication audit');
            else this.logger.warn(['Could not update outbound delivery audit', auditError?.message]);
          }
        }
      }
      if (mediaAuditSettlementFailed)
        throw new Error('Campaign media accepted; audit settlement requires reconciliation');

      if (exactTypedRecipient) assertTypedScope();
      if (Long.isLong(messageSent?.messageTimestamp)) {
        messageSent.messageTimestamp = messageSent.messageTimestamp?.toNumber();
      }

      const messageRaw = this.prepareMessage(messageSent);

      const isMedia =
        messageSent?.message?.imageMessage ||
        messageSent?.message?.videoMessage ||
        messageSent?.message?.stickerMessage ||
        messageSent?.message?.audioStickerMessage?.message?.stickerMessage ||
        messageSent?.message?.ptvMessage ||
        messageSent?.message?.documentMessage ||
        messageSent?.message?.documentWithCaptionMessage ||
        messageSent?.message?.ptvMessage ||
        messageSent?.message?.audioMessage;

      const isVideo = messageSent?.message?.videoMessage;

      if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled && !isIntegration) {
        this.chatwootService.eventWhatsapp(
          Events.SEND_MESSAGE,
          { instanceName: this.instance.name, instanceId: this.instanceId },
          messageRaw,
        );
      }

      if (this.configService.get<Openai>('OPENAI').ENABLED && messageRaw?.message?.audioMessage) {
        const openAiDefaultSettings = await this.prismaRepository.openaiSetting.findFirst({
          where: { instanceId: this.instanceId },
          include: { OpenaiCreds: true },
        });

        if (openAiDefaultSettings && openAiDefaultSettings.openaiCredsId && openAiDefaultSettings.speechToText) {
          messageRaw.message.speechToText = `[audio] ${await this.openaiService.speechToText(messageRaw, this)}`;
        }
      }

      if (this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE) {
        const msg = await this.persistArchivedMessage(messageRaw, 'LOCAL_OUTBOUND');

        if (isMedia && this.configService.get<S3>('S3').ENABLE) {
          try {
            if (isVideo && !this.configService.get<S3>('S3').SAVE_VIDEO) {
              throw new Error('Video upload is disabled.');
            }

            const message: any = messageRaw;

            // Confirm that the message contains actual media content.
            const hasRealMedia = this.hasValidMediaContent(message);

            if (!hasRealMedia) {
              this.logger.warn('Message detected as media but contains no valid media content');
            } else {
              const media = await this.getBase64FromMediaMessage({ message }, true);

              if (!media) {
                this.logger.verbose('No valid media to upload (messageContextInfo only), skipping MinIO');
                return;
              }

              const { buffer, mediaType, fileName, size } = media;

              const mimetype = mimeTypes.lookup(fileName).toString();

              const fullName = join(
                `${this.instance.id}`,
                messageRaw.key.remoteJid,
                `${messageRaw.key.id}`,
                mediaType,
                fileName,
              );

              await s3Service.uploadFile(fullName, buffer, size.fileLength?.low, { 'Content-Type': mimetype });

              await this.prismaRepository.media.create({
                data: { messageId: msg.id, instanceId: this.instanceId, type: mediaType, fileName: fullName, mimetype },
              });

              const mediaUrl = await s3Service.getObjectUrl(fullName);

              messageRaw.message.mediaUrl = mediaUrl;

              await this.prismaRepository.message.update({ where: { id: msg.id }, data: messageRaw });
            }
          } catch (error) {
            this.logger.error(['Error on upload file to minio', error?.message, error?.stack]);
          }
        }
      }

      if (exactTypedRecipient) assertTypedScope();
      if (this.localWebhook.enabled) {
        if (isMedia && this.localWebhook.webhookBase64) {
          try {
            const buffer = await downloadMediaMessage(
              { key: messageRaw.key, message: messageRaw?.message },
              'buffer',
              {},
              { logger: P({ level: 'error' }) as any, reuploadRequest: this.client.updateMediaMessage },
            );

            if (buffer) {
              messageRaw.message.base64 = buffer.toString('base64');
            } else {
              // retry to download media
              const buffer = await downloadMediaMessage(
                { key: messageRaw.key, message: messageRaw?.message },
                'buffer',
                {},
                { logger: P({ level: 'error' }) as any, reuploadRequest: this.client.updateMediaMessage },
              );

              if (buffer) {
                messageRaw.message.base64 = buffer.toString('base64');
              }
            }
          } catch (error) {
            this.logger.error(['Error converting media to base64', error?.message]);
          }
        }
      }

      this.logger.verbose(exactTypedRecipient ? 'Typed native publication accepted' : messageSent);

      this.sendDataWebhook(Events.SEND_MESSAGE, messageRaw);

      if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled && isIntegration) {
        await chatbotController.emit({
          instance: { instanceName: this.instance.name, instanceId: this.instanceId },
          remoteJid: messageRaw.key.remoteJid,
          msg: messageRaw,
          pushName: messageRaw.pushName,
          isIntegration,
        });
      }

      if (checkedLocation) {
        // Keep the durable semantic PENDING reservation through all awaited
        // local processing, then finalize once under its existing PG lock.
        assertTypedScope();
        storedLocation.assertParent();
        if (!typedAcceptance || typeof this.outboundSafety.finalizeStoredLocationRequest !== 'function')
          throw new DeliveryUnknownError();
        locationFinalizeAttempted = true;
        await this.outboundSafety.finalizeStoredLocationRequest(
          typedInstanceId,
          sender,
          safety.auditId,
          typedAcceptance.key.id,
          () => {
            assertTypedScope();
            storedLocation.assertParent();
          },
        );
        deliveryRecorded = true;
      }
      if (exactTypedRecipient) assertTypedScope();
      return typedAcceptance ?? messageRaw;
    } catch (caughtError) {
      let error = caughtError;
      // A queue guard rejects before socket.sendMessage, even if the native gate was entered.
      if (error instanceof PreTransportTimeoutError) error = new CampaignQueueWindowError({ kind: 'hold' });
      if (checkedLocation) transportStarted = locationNativeInvoked;
      else if (
        (error instanceof CampaignQueueWindowError && (!exactTypedRecipient || !deliveryRecorded)) ||
        (exactTypedRecipient && error instanceof SendBusyError && !deliveryRecorded)
      )
        transportStarted = false;
      if (mistakeReservation && !transportStarted) {
        try {
          await cumulativeMistakes.finish(typedInstanceId ?? this.instanceId, sender, mistakeReservation.token, false);
        } catch {
          this.logger.warn('Cumulative mistake stream requires reconciliation');
        }
      }
      if (!deliveryRecorded && !(checkedLocation && locationFinalizeAttempted)) {
        try {
          if (transportStarted || (!checkedLocation && error instanceof DeliveryUnknownError))
            await this.outboundSafety.uncertain(
              typedInstanceId ?? this.instanceId,
              safety.auditId,
              ...(campaignMediaAdmission ? ([campaignMediaAdmission] as const) : []),
            );
          else
            await this.outboundSafety.failed(
              typedInstanceId ?? this.instanceId,
              safety.auditId,
              exactTypedRecipient
                ? 'Typed native publication stopped before transport'
                : (error?.message ?? error?.toString()),
              true,
            );
        } catch (auditError) {
          if (exactTypedRecipient) this.logger.warn('Could not update failed typed native publication audit');
          else this.logger.warn(['Could not update failed outbound delivery audit', auditError?.message]);
        }
      }
      if (deliveryRecorded) {
        this.logger.warn('WhatsApp send accepted, but local result processing failed; do not retry automatically');
        throw new BadRequestException({
          code: 'post_acceptance_failed',
          message: 'WhatsApp send accepted, but local processing failed. Reconcile before any retry.',
          retryable: false,
        });
      }
      if (transportStarted || (!checkedLocation && error instanceof DeliveryUnknownError))
        throw new BadRequestException({
          code: DELIVERY_UNKNOWN,
          message: new DeliveryUnknownError().message,
          retryable: false,
        });
      if (checkedLocation) {
        if (error instanceof StoredLocationRequestProofError) throw error;
        const code = error?.message?.[0]?.code;
        if (
          (error?.status === 400 && code === 'stored_location_request_unavailable') ||
          (error?.status === 409 && code === 'stored_location_request_engagement_unproven')
        )
          throw error;
      }
      if (error instanceof CampaignQueueWindowError) throw error;
      if (error instanceof SendBusyError)
        throw new TooManyRequestsException({ code: error.code, retryAfterSeconds: 1, message: error.message });
      if (exactTypedRecipient && error?.status === 400 && error?.message?.[0]?.code === 'typed_group_unverified')
        throw error; // failed audit above, known stopped before transport
      if (exactTypedRecipient) {
        this.logger.warn('Typed native publication refused before transport');
        throw new BadRequestException('Typed native publication refused');
      }
      this.logger.error(error);
      throw new BadRequestException(error.toString());
    }
  }

  private async applyOutboundPresence(
    sender: string,
    durationMs: number,
    presence: WAPresence,
    typed?: { socket: WASocket; assertCurrent: () => void },
  ) {
    if (!durationMs) return;
    this.logger.verbose(
      typed ? 'Applying typed native publication pacing' : `Applying outbound pacing for ${durationMs}ms to ${sender}`,
    );
    let remaining = boundedTypingDuration(durationMs);
    const silentRemainder = Math.max(0, durationMs - remaining);
    while (remaining > 0) {
      const segment = Math.min(remaining, 20000);
      typed?.assertCurrent();
      await (typed?.socket ?? this.client).presenceSubscribe(sender);
      typed?.assertCurrent();
      await (typed?.socket ?? this.client).sendPresenceUpdate(presence, sender);
      await delay(segment);
      typed?.assertCurrent();
      await (typed?.socket ?? this.client).sendPresenceUpdate('paused', sender);
      remaining -= segment;
    }
    if (silentRemainder > 0) await delay(silentRemainder);
  }

  private async sendRawBaileysMessageWithSafety(
    sender: string,
    message: AnyMessageContent,
    options?: any,
    legacyRequest?: {
      settingsTemplateId?: string;
      delay?: number;
      queueLinked?: boolean;
      expectedOwner?: string;
      typedPublication?: boolean;
      acceptNativeResult?: (result: WAMessage | undefined) => boolean;
      assertNativeInvocation?: () => void;
    },
    beforeTransport?: (signal: AbortSignal) => Promise<void>,
  ) {
    if (typeof sender !== 'string' || sender.length === 0) throw new BadRequestException('A recipient JID is required');
    const recipient = sender.toLowerCase();
    const socket = this.client;
    const generation = this.sendReadinessGeneration;
    const owner = socket?.user?.id ? jidNormalizedUser(socket.user.id) : '';
    const assertCurrentSocket = () => {
      if (BAILEYS_VERSION === '7.4.0') this.assertSendReady(socket, generation);
      if (!socket || socket !== this.client || this.endSession || this.nativeStopping)
        throw new BadRequestException('Socket changed or stopping before native publication');
      if (
        legacyRequest?.expectedOwner &&
        (!socket.user?.id || jidNormalizedUser(socket.user.id) !== legacyRequest.expectedOwner)
      ) {
        if (legacyRequest.typedPublication) throw new CampaignQueueWindowError({ kind: 'hold' });
        throw new BadRequestException('Queued linked publication belongs to a different account');
      }
    };
    assertCurrentSocket();
    if (BAILEYS_VERSION === '7.4.0') {
      const existingGuard = beforeTransport;
      beforeTransport = async (signal) => {
        this.assertSendReady(socket, generation);
        await existingGuard?.(signal);
        this.assertSendReady(socket, generation);
      };
    }
    validateStatusOptions(
      recipient,
      message,
      options,
      process.env.EVOLUTION_NATIVE_STATUS === 'true' && BAILEYS_VERSION === TARGET_NATIVE_BAILEYS_VERSION,
    );
    const groupStatus = options?.groupStatus === true;
    if (groupStatus) {
      const raw = message as any;
      const canonical = async (key: MessageKeyLike) => {
        if (!key?.id || typeof key.fromMe !== 'boolean')
          throw new BadRequestException('Original group status key required');
        const row = await this.prismaRepository.message.findUnique({
          where: { instanceId_waMessageId: { instanceId: this.instanceId, waMessageId: key.id } },
        });
        const canonicalKey = canonicalGroupStatusTarget(row, this.instanceId, recipient, key);
        return { key: canonicalKey, message: row.message, messageTimestamp: row.messageTimestamp };
      };
      if (raw.delete) message = { ...raw, delete: (await canonical(raw.delete)).key };
      if (raw.edit) message = { ...raw, edit: (await canonical(raw.edit)).key };
      if (raw.react?.key) message = { ...raw, react: { ...raw.react, key: (await canonical(raw.react.key)).key } };
      if (options?.quoted?.key) options = { ...options, quoted: await canonical(options.quoted.key) };
    }
    const linked = isLinkedMedia(message);
    const newsletter = isJidNewsletter(recipient);
    let channelMutation = false;
    let part: ReturnType<typeof linkedMediaPart>;
    if (linked) {
      if (process.env.EVOLUTION_NATIVE_LINKED_MEDIA !== 'true' || BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION)
        throw new BadRequestException('Experimental linked media disabled');
      if (!this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE)
        throw new BadRequestException('Local message archive required for linked media');
      message = normalizeLinkedMedia(message);
      const association = validateLinkedMedia(recipient, message);
      if (association) {
        const row = await this.prismaRepository.message.findUnique({
          where: { instanceId_waMessageId: { instanceId: this.instanceId, waMessageId: association.id } },
        });
        message = {
          ...message,
          association: canonicalMediaParent(row, this.instanceId, recipient, association, message),
        } as AnyMessageContent;
        part = linkedMediaPart(this.instanceId, recipient, message, row, options?.messageId);
      } else {
        part = linkedMediaParentPart(this.instanceId, options?.messageId);
      }
      if (options?.messageId) {
        if (!legacyRequest?.expectedOwner) {
          try {
            await this.outboundMessageQueue.assertLinkedNotQueued(this.instanceId, options.messageId);
          } catch (error) {
            if (error instanceof OutboundQueueDuplicateError)
              throw new BadRequestException({
                code: 'linked_publication_already_queued',
                queueId: error.queueId,
                message: error.message,
              });
            throw error;
          }
        }
        const existing = await this.prismaRepository.message.findUnique({
          where: { instanceId_waMessageId: { instanceId: this.instanceId, waMessageId: options.messageId } },
        });
        if (existing?.key && (existing.key as MessageKeyLike).id === options.messageId)
          throw new BadRequestException('Message ID already exists in this instance; inspect the original message');
      }
    }
    if (newsletter) {
      if (process.env.EVOLUTION_NATIVE_NEWSLETTER !== 'true' || BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION)
        throw new BadRequestException('Experimental native channel sending disabled');
      validateNewsletterPublication(message, options);
      const metadata: any = await socket.newsletterMetadata('jid', recipient);
      assertCurrentSocket();
      const role = metadata?.viewer_metadata?.role;
      const self = [socket.user?.id, (socket.user as any)?.lid].filter(Boolean).map(jidNormalizedUser);
      if (
        metadata?.id !== recipient ||
        (!['OWNER', 'ADMIN'].includes(role) && !(metadata.owner && self.includes(jidNormalizedUser(metadata.owner))))
      )
        throw new BadRequestException('Channel publishing authority could not be verified');
      const mutation = newsletterMutationKey(recipient, message);
      if (mutation) {
        const row = await this.prismaRepository.message.findUnique({
          where: { instanceId_waMessageId: { instanceId: this.instanceId, waMessageId: mutation.id } },
        });
        const key = canonicalNewsletterKey(row, this.instanceId, recipient, mutation.id);
        message = { ...message, ...((message as any).delete ? { delete: key } : { edit: key }) } as AnyMessageContent;
        channelMutation = true;
      }
    }
    const templateSettings = await this.settingsTemplates.resolve(
      this.instanceId,
      recipient,
      legacyRequest?.settingsTemplateId,
    );
    const effectiveSafety = templateSettings?.automationSafety ?? this.localSettings.automationSafety;
    assertCurrentSocket();
    const safety = await this.outboundSafety.begin(this.instanceId, recipient, message, effectiveSafety);
    if (safety.allowed === false) {
      if (linked && legacyRequest?.queueLinked && QUEUEABLE_OUTBOUND_SAFETY_CODES.has(safety.code)) {
        assertCurrentSocket();
        if (!owner || !socket.user?.id || jidNormalizedUser(socket.user.id) !== owner)
          throw new BadRequestException('Connected account changed before queue admission');
        let payload;
        try {
          payload = buildLinkedQueuePayload(
            recipient,
            owner,
            {
              messageId: options?.messageId,
              settingsTemplateId: legacyRequest.settingsTemplateId,
              delay: legacyRequest.delay,
            },
            message,
            (value) => this.serializeBaileysApiValue(value),
          );
        } catch (error) {
          throw new TooManyRequestsException({
            code: 'linked_queue_unsupported',
            retryAfterSeconds: safety.retryAfterSeconds,
            message: error.message,
          });
        }
        try {
          const queued = await this.outboundMessageQueue.enqueueLinked(
            this.instanceId,
            payload,
            safety.code,
            safety.retryAfterSeconds,
            effectiveSafety,
          );
          this.startOutboundQueueWorker();
          return queued;
        } catch (queueError) {
          if (queueError instanceof OutboundQueueDuplicateError)
            throw new BadRequestException({
              code: 'linked_publication_already_queued',
              queueId: queueError.queueId,
              message: queueError.message,
            });
          if (queueError instanceof OutboundQueueCapacityError || queueError instanceof OutboundQueueWaitTooLongError)
            throw new TooManyRequestsException({
              code: queueError.code,
              retryAfterSeconds: queueError.retryAfterSeconds,
              message: queueError.message,
              ...queueError.details,
            });
          throw queueError;
        }
      }
      throw new TooManyRequestsException({
        code: safety.code,
        retryAfterSeconds: safety.retryAfterSeconds,
        message: 'Outbound message blocked by the instance automation safety policy.',
      });
    }

    let delivered = false;
    let transportStarted = false;
    let claim: LinkedMediaClaim | undefined;
    let pendingParent: ReturnType<PendingLinkedParentAcks['begin']> | undefined;
    const ledger = part ? linkedMediaLedger(this.prismaRepository) : undefined;
    try {
      assertCurrentSocket();
      const pacingDelay = Math.max(safety.delayMs, legacyRequest?.delay ?? 0);
      if (newsletter || groupStatus || recipient === 'status@broadcast') {
        if (pacingDelay > 0) await delay(pacingDelay);
      } else
        await this.applyOutboundPresence(
          recipient,
          pacingDelay,
          safety.presence,
          legacyRequest?.typedPublication ? { socket, assertCurrent: assertCurrentSocket } : undefined,
        );
      assertCurrentSocket();
      if (part && ledger) claim = await claimLinkedMediaPart(ledger, part);
      // A claim is durable; if ownership changed while inserting it, do not
      // dispatch on the replacement socket or reclaim the slot automatically.
      assertCurrentSocket();
      if (linked && !(message as any).association && options?.messageId) {
        pendingParent = this.pendingLinkedParentAcks.begin(socket, recipient, options.messageId);
      }
      transportStarted = true;
      const transportOptions = newsletter ? { ...options, awaitServerAck: true } : options;
      const nativeCheck = legacyRequest?.assertNativeInvocation
        ? { beforeOperation: beforeTransport, assertNativeInvocation: legacyRequest.assertNativeInvocation }
        : beforeTransport;
      const result = await this.sendBaileysMessageAfterCheck(nativeCheck, recipient, message, transportOptions);
      if (claim && (!result?.key?.id || (options?.messageId && result.key.id !== options.messageId)))
        throw new DeliveryUnknownError();
      // The dedicated stored vote must verify its actual new native key and
      // owner before the common audit can mark a submission as sent.
      if (legacyRequest?.acceptNativeResult && !legacyRequest.acceptNativeResult(result))
        throw new DeliveryUnknownError();
      delivered = true;
      if (claim && ledger) {
        try {
          await ledger.finish(claim, 'DISPATCHED', result.key.id);
        } catch {
          this.logger.warn('Linked media was dispatched but ledger update failed; reconcile without retrying');
        }
      }
      try {
        await this.outboundSafety.sent(this.instanceId, safety.auditId, result?.key?.id);
      } catch (auditError) {
        if (legacyRequest?.typedPublication) this.logger.warn('Could not update typed native publication audit');
        else this.logger.warn(['Could not update raw Baileys delivery audit', auditError?.message]);
      }
      let legacyProjection: any;
      if (
        (linked || groupStatus || recipient === 'status@broadcast' || (newsletter && !channelMutation)) &&
        result?.key?.id
      ) {
        let archived = false;
        try {
          const raw = this.prepareMessage(result);
          legacyProjection = raw;
          if (groupStatus) raw.statusKind = 'group';
          if (this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE) {
            try {
              await this.persistArchivedMessage(raw, 'LOCAL_OUTBOUND');
              archived = true;
            } catch {
              this.logger.warn('Native publication sent but archive write failed; do not retry automatically');
            }
          }
          await this.sendDataWebhook(Events.SEND_MESSAGE, raw);
        } catch {
          // The provider already accepted this publication. A local projection
          // or webhook failure must not turn it into a retryable send failure.
          this.logger.warn(
            'Native publication sent but local projection or webhook failed; do not retry automatically',
          );
        } finally {
          if (pendingParent && archived) {
            const parent = pendingParent;
            const deferred = this.pendingLinkedParentAcks.finish(parent);
            pendingParent = undefined;
            if (deferred.length && parent.socket === this.client) {
              try {
                const settings = await this.findSettings();
                if (parent.socket === this.client) await this.messageHandle['messages.update'](deferred, settings);
              } catch {
                this.logger.warn('Early linked parent ACK could not be archived; inspect before sending children');
              }
            }
          }
        }
      }
      return legacyRequest ? (legacyProjection ?? result) : result;
    } catch (error) {
      // A channel publication waits for the real ACK. A timeout or lost
      // connection can follow a successful wire dispatch; never replay it.
      let failure = newsletter && [408, 428].includes(error?.output?.statusCode) ? new DeliveryUnknownError() : error;
      if (failure instanceof PreTransportTimeoutError) failure = new CampaignQueueWindowError({ kind: 'hold' });
      if (
        failure instanceof CampaignQueueWindowError ||
        (legacyRequest?.typedPublication && failure instanceof SendBusyError)
      )
        transportStarted = false;
      if (!delivered && claim && ledger) {
        // The native send may have dispatched before throwing. Never free a
        // claimed slot, even if the process restarts before recording failure.
        await ledger.finish(claim, 'UNCERTAIN', null).catch(() => undefined);
        failure = new DeliveryUnknownError();
      }
      if (!delivered) {
        try {
          if (failure instanceof DeliveryUnknownError || transportStarted)
            await this.outboundSafety.uncertain(this.instanceId, safety.auditId);
          else
            await this.outboundSafety.failed(
              this.instanceId,
              safety.auditId,
              legacyRequest?.typedPublication
                ? 'Typed native publication stopped before transport'
                : (failure?.message ?? failure?.toString()),
              true,
            );
        } catch (auditError) {
          if (legacyRequest?.typedPublication)
            this.logger.warn('Could not update failed typed native publication audit');
          else this.logger.warn(['Could not update failed raw Baileys delivery audit', auditError?.message]);
        }
      }
      if (!delivered && transportStarted && !(failure instanceof DeliveryUnknownError))
        throw new DeliveryUnknownError();
      throw failure;
    } finally {
      if (pendingParent) this.pendingLinkedParentAcks.finish(pendingParent);
    }
  }

  // Instance Controller
  public async sendPresence(data: SendPresenceDto) {
    try {
      const { number } = data;

      const isWA = (await this.whatsappNumber({ numbers: [number] }))?.shift();

      if (!isWA.exists && !isJidGroup(isWA.jid) && !isWA.jid.includes('@broadcast')) {
        throw new BadRequestException(isWA);
      }

      const sender = isWA.jid;

      if (data.delay > 0) {
        await this.applyOutboundPresence(sender, data.delay, (data.presence as WAPresence) ?? 'composing');
      } else {
        await this.client.presenceSubscribe(sender);
        await this.client.sendPresenceUpdate((data.presence as WAPresence) ?? 'composing', sender);
        await this.client.sendPresenceUpdate('paused', sender);
      }

      return { presence: data.presence };
    } catch (error) {
      this.logger.error(error);
      throw new BadRequestException(error.toString());
    }
  }

  // Presence Controller
  public async setPresence(data: SetPresenceDto) {
    try {
      await this.client.sendPresenceUpdate(data.presence);

      return { presence: data.presence };
    } catch (error) {
      this.logger.error(error);
      throw new BadRequestException(error.toString());
    }
  }

  /** Campaign transport retains core safety checks and correlates queued text atomically. */
  public async sendCampaignMessage(
    phone: string,
    template: CampaignTemplate,
    sendId: string,
    campaignDailyCap: number,
    campaignHourlyCap?: number,
    transportFence?: () => Promise<void>,
  ) {
    if (!template.optOutLine || !template.text.endsWith(template.optOutLine))
      throw new CampaignQueueWindowError({ kind: 'hold' });
    if (template.list !== undefined && !validCampaignQuickReplies(template))
      throw new CampaignQueueWindowError({ kind: 'hold' });
    if (template.media !== undefined || (template.type !== undefined && template.type !== 'text')) {
      // The first media slice is explicitly not enabled for real dispatch.
      // Neither a malformed/stored draft nor a missing worker fence falls back
      // to text or enters a provider preparation/upload.
      if (!campaignMediaDispatchEnabled() || !transportFence || !validCampaignMediaReference(template.media))
        throw new CampaignQueueWindowError({ kind: 'hold' });
      const reference = Object.freeze({ ...template.media });
      const mediaTemplate = { ...template, media: reference };
      const mediaBeforeTransport = async (signal: AbortSignal) => {
        try {
          if (!campaignMediaDispatchEnabled()) throw new CampaignQueueWindowError({ kind: 'hold' });
          // The worker still owns its exact advisory-lock connection. Recheck
          // before the final current recipient/number/window/asset reads.
          await transportFence();
          const decision = await withCampaignEligibilityDeadline(
            this.prismaRepository,
            this.sendDeadlineMs(),
            signal,
            async (db) => {
              const storage = new PostgresCampaignStorage(db);
              if (
                (await storage.directSendProtection(this.instanceId, sendId, campaignDailyCap, campaignHourlyCap)) !==
                'allowed'
              )
                return 'hold';
              return storage.directCampaignMediaProtection(this.instanceId, sendId, phone, reference);
            },
          );
          if (decision !== 'allowed') throw new CampaignQueueWindowError({ kind: 'hold' });
        } catch {
          throw new CampaignQueueWindowError({ kind: 'hold' });
        }
      };
      return this.sendCampaignMediaMessage(
        phone,
        mediaTemplate,
        sendId,
        campaignDailyCap,
        mediaBeforeTransport,
        campaignHourlyCap,
      );
    }
    const beforeTransport = async (signal: AbortSignal) => {
      try {
        const decision = await withCampaignEligibilityDeadline(
          this.prismaRepository,
          this.sendDeadlineMs(),
          signal,
          (db) =>
            new PostgresCampaignStorage(db).directSendProtection(
              this.instanceId,
              sendId,
              campaignDailyCap,
              campaignHourlyCap,
            ),
        );
        if (decision !== 'allowed') throw new CampaignQueueWindowError({ kind: 'hold' });
      } catch (error) {
        if (error instanceof CampaignQueueWindowError) throw error;
        throw new CampaignQueueWindowError({ kind: 'hold' });
      }
    };
    if (template.list) {
      const result = await this.listMessage(
        {
          number: phone.slice(1),
          title: template.list.title,
          buttonText: template.list.buttonText,
          description: template.text,
          sections: template.list.sections.map((section) => ({
            ...section,
            rows: section.rows.map((row) => ({ rowId: row.id, title: row.title, description: row.description })),
          })),
        },
        campaignDailyCap,
        beforeTransport,
        template.optOutLine,
        campaignHourlyCap,
      );
      const messageId = result?.key?.id;
      if (!messageId) throw new Error('Campaign list acknowledgement missing');
      return { messageId };
    }
    if (template.buttons?.length) {
      const result = await this.buttonMessage(
        {
          number: phone.slice(1),
          title: template.text,
          buttons: template.buttons.map((button) => ({ type: 'reply', id: button.id, displayText: button.label })),
        },
        campaignDailyCap,
        beforeTransport,
        template.optOutLine,
        campaignHourlyCap,
      );
      const messageId = result?.key?.id;
      if (!messageId) throw new Error('Campaign button acknowledgement missing');
      return { messageId };
    }
    const result = await this.textMessage(
      {
        number: phone.slice(1),
        text: template.text,
        campaignOptOutLine: template.optOutLine,
        linkPreview: template.linkPreview ?? true,
      } as SendTextDto,
      false,
      false,
      sendId,
      campaignDailyCap,
      beforeTransport,
      campaignHourlyCap,
    );
    if ('queued' in result && result.queued === true) {
      if (!result.queueId) throw new Error('Campaign queue ID missing');
      return { queued: true as const, correlated: true as const, queueId: result.queueId };
    }
    const messageId = result?.key?.id;
    if (!messageId) throw new Error('Campaign message acknowledgement missing');
    return { messageId };
  }

  /** Bind a checked manual reply to its exact, confirmed phone identity. */
  private async verifiedManualCampaignRecipient(
    number: string,
    verification: OnWhatsAppDto | undefined,
    socket: WASocket | undefined,
  ): Promise<string> {
    if (
      !/^[1-9][0-9]{1,14}$/.test(number) ||
      verification?.exists !== true ||
      typeof verification.jid !== 'string' ||
      !socket ||
      socket !== this.client ||
      this.endSession ||
      this.nativeStopping
    )
      throw new ManualCampaignReplyIdentityError();
    const expected = number + '@s.whatsapp.net';
    const resolved = verification.jid.toLowerCase();
    if (resolved === expected) return expected;
    // A cached LID or country-rewritten PN alone is not evidence of this
    // phone. Use Baileys' existing authoritative, socket-scoped reverse mapping.
    if (!resolved.endsWith('@lid') || !validateMessageKeyRemoteJid(resolved).valid)
      throw new ManualCampaignReplyIdentityError();
    try {
      const mapped = await socket.signalRepository.lidMapping.getPNForLID(resolved);
      if (mapped !== expected || socket !== this.client || this.endSession || this.nativeStopping)
        throw new ManualCampaignReplyIdentityError();
    } catch {
      throw new ManualCampaignReplyIdentityError();
    }
    // A verified LID is the same recipient, not a second accounting identity.
    // Send and apply hard per-recipient safety against the confirmed PN.
    return expected;
  }

  /** Explicit checked direct transport for manual campaign replies; no implicit ordinary queue. */
  public async sendManualCampaignReply(phone: string, text: string) {
    if (typeof phone !== 'string' || !/^\+[1-9][0-9]{1,14}$/.test(phone) || typeof text !== 'string' || !text.trim())
      throw new CampaignReplyTransportError(400, 'campaign_reply_invalid', 'Invalid reply', false);
    // The campaign router has verified the unique confirmed original sender and
    // recipient. Recheck global suppression after typing/native cooldown, just
    // before transport; a manual reply may not bypass a recipient's own opt-out.
    const beforeTransport = async (signal: AbortSignal) => {
      let optedOut: boolean;
      try {
        optedOut = await withCampaignEligibilityDeadline(
          this.prismaRepository,
          this.sendDeadlineMs(),
          signal,
          async (db) => Boolean(await new PostgresCampaignStorage(db).getOptOut(phone)),
        );
      } catch {
        throw new CampaignQueueWindowError({ kind: 'hold' });
      }
      if (optedOut) throw new ManualCampaignReplyOptOutError();
    };
    try {
      return await this.sendCheckedText(
        { number: phone.slice(1), text },
        { fromQueue: true, beforeTransport, manualCampaignReply: CHECKED_MANUAL_CAMPAIGN_REPLY },
      );
    } catch (error) {
      // The existing pre-transport guard is classified as known-not-sent and
      // releases only the normal admission/audit lease, never a campaign state.
      if (error instanceof ManualCampaignReplyOptOutError)
        throw new CampaignReplyTransportError(409, 'campaign_reply_opted_out', 'Recipient opted out', false);
      if (error instanceof ManualCampaignReplyIdentityError)
        throw new CampaignReplyTransportError(
          409,
          'campaign_reply_recipient_unverified',
          'Original campaign recipient identity could not be verified before sending',
          false,
        );
      if (error instanceof CampaignQueueWindowError)
        throw new CampaignReplyTransportError(
          503,
          'campaign_reply_transport_unavailable',
          'Recipient suppression could not be verified before sending',
          true,
        );
      throw error;
    }
  }

  // Send Message Controller
  public async textMessage(
    data: SendTextDto,
    isIntegration = false,
    fromQueue = false,
    campaignSendId?: string,
    campaignDailyCap?: number,
    beforeTransport?: (signal: AbortSignal) => Promise<void>,
    campaignHourlyCap?: number,
  ) {
    // Public text data never carries the internal manual-reply capability.
    return this.sendCheckedText(data, {
      isIntegration,
      fromQueue,
      campaignSendId,
      campaignDailyCap,
      beforeTransport,
      campaignHourlyCap,
    });
  }

  private async sendCheckedText(
    data: SendTextDto,
    {
      isIntegration = false,
      fromQueue = false,
      campaignSendId,
      campaignDailyCap,
      beforeTransport,
      campaignHourlyCap,
      manualCampaignReply,
    }: {
      isIntegration?: boolean;
      fromQueue?: boolean;
      campaignSendId?: string;
      campaignDailyCap?: number;
      beforeTransport?: (signal: AbortSignal) => Promise<void>;
      campaignHourlyCap?: number;
      manualCampaignReply?: typeof CHECKED_MANUAL_CAMPAIGN_REPLY;
    },
  ) {
    const text = data.text;

    if (!text || text.trim().length === 0) {
      throw new BadRequestException('Text is required');
    }

    try {
      return await this.sendMessageWithTyping(
        data.number,
        { conversation: data.text },
        {
          delay: data?.delay,
          presence: 'composing',
          quoted: data?.quoted,
          linkPreview: data?.linkPreview,
          mentionsEveryOne: data?.mentionsEveryOne,
          mentioned: data?.mentioned,
          settingsTemplateId: data?.settingsTemplateId,
        },
        isIntegration,
        data.settingsTemplateId,
        campaignDailyCap,
        beforeTransport,
        (data as SendTextDto & { campaignOptOutLine?: string }).campaignOptOutLine,
        campaignHourlyCap,
        manualCampaignReply === CHECKED_MANUAL_CAMPAIGN_REPLY ? CHECKED_MANUAL_CAMPAIGN_REPLY : undefined,
      );
    } catch (error) {
      const safetyError = this.parseOutboundSafetyError(error);
      if (
        manualCampaignReply === CHECKED_MANUAL_CAMPAIGN_REPLY ||
        fromQueue ||
        !safetyError ||
        !QUEUEABLE_OUTBOUND_SAFETY_CODES.has(safetyError.code)
      )
        throw error;

      const recipient = createJid(data.number).toLowerCase();
      const templateSettings = await this.settingsTemplates.resolve(
        this.instanceId,
        recipient,
        data.settingsTemplateId,
      );
      const effectiveSafety = templateSettings?.automationSafety ?? this.localSettings.automationSafety;
      try {
        const queued = await this.outboundMessageQueue.enqueueText(
          this.instanceId,
          recipient,
          data,
          safetyError.code,
          safetyError.retryAfterSeconds,
          effectiveSafety,
          isIntegration,
          campaignSendId ? campaignQueueAdmission(campaignSendId) : undefined,
          campaignDailyCap,
          campaignHourlyCap,
        );
        this.startOutboundQueueWorker();
        return queued;
      } catch (queueError) {
        if (queueError instanceof OutboundQueueCapacityError || queueError instanceof OutboundQueueWaitTooLongError) {
          throw new TooManyRequestsException({
            code: queueError.code,
            retryAfterSeconds: queueError.retryAfterSeconds,
            message: queueError.message,
            ...queueError.details,
          });
        }
        throw queueError;
      }
    }
  }

  public async outboundQueueStatus(limit = 100) {
    return this.outboundMessageQueue.snapshot(this.instanceId, limit);
  }

  public async clearOutboundQueue() {
    return this.outboundMessageQueue.clear(this.instanceId);
  }

  private parseOutboundSafetyError(error: any): { code: string; retryAfterSeconds: number } | null {
    if (Number(error?.status) !== 429) return null;
    const details = Array.isArray(error?.message) ? error.message[0] : error?.message;
    if (!details?.code) return null;
    return {
      code: String(details.code),
      retryAfterSeconds: Math.max(1, Number(details.retryAfterSeconds) || 1),
    };
  }

  private startOutboundQueueWorker() {
    if (BAILEYS_VERSION === '7.4.0' && !this.isSendReady()) return;
    if (this.outboundQueueTimer) clearTimeout(this.outboundQueueTimer);
    this.outboundQueueTimer = setTimeout(() => {
      this.outboundQueueTimer = undefined;
      void this.processOutboundQueue();
    }, 0);
    this.outboundQueueTimer.unref?.();
  }

  private stopOutboundQueueWorker() {
    if (this.outboundQueueTimer) clearTimeout(this.outboundQueueTimer);
    this.outboundQueueTimer = undefined;
  }

  private scheduleNextOutboundQueueRun(nextSendAt: Date | null) {
    if (!nextSendAt || this.stateConnection.state !== 'open' || (BAILEYS_VERSION === '7.4.0' && !this.isSendReady()))
      return;
    const delayMs = Math.min(60_000, Math.max(1000, nextSendAt.getTime() - Date.now()));
    if (this.outboundQueueTimer) clearTimeout(this.outboundQueueTimer);
    this.outboundQueueTimer = setTimeout(() => {
      this.outboundQueueTimer = undefined;
      void this.processOutboundQueue();
    }, delayMs);
    this.outboundQueueTimer.unref?.();
  }

  private campaignQueueFinalizer(queueId: string, outcome: QueueOutcome) {
    if ((process.env.DATABASE_PROVIDER ?? 'postgresql') !== 'postgresql') return undefined;
    return async (tx: import('@prisma/client').Prisma.TransactionClient) => {
      await reconcileCampaignQueue(
        new PostgresCampaignStorage(tx),
        this.instanceId,
        queueId,
        outcome,
        new Date().toISOString(),
      );
    };
  }

  private async processOutboundQueue() {
    if (
      this.outboundQueueProcessing ||
      this.stateConnection.state !== 'open' ||
      (BAILEYS_VERSION === '7.4.0' && !this.isSendReady())
    )
      return;
    const queueSocket = this.client;
    const queueGeneration = this.sendReadinessGeneration;
    this.outboundQueueProcessing = true;
    try {
      const queued = await this.outboundMessageQueue.claimNext(this.instanceId);
      if (!queued) return;
      this.logger.info(`Processing outbound queue item ${queued.id} (attempt ${queued.attempts})`);
      try {
        const payload = queued.payload as unknown as {
          kind?: string;
          data?: SendTextDto;
          isIntegration?: boolean;
          campaignDailyCap?: number;
          campaignHourlyCap?: number;
        } & SendTextDto;
        if (
          (process.env.DATABASE_PROVIDER ?? 'postgresql') === 'postgresql' &&
          (await queuedCampaignOptOut(new PostgresCampaignStorage(this.prismaRepository), this.instanceId, queued.id))
        ) {
          await this.outboundMessageQueue.fail(
            queued.id,
            'Campaign recipient opted out',
            'recipient_suppressed',
            queued,
            this.campaignQueueFinalizer(queued.id, { kind: 'rejected' }),
          );
          return;
        }
        const windowDecision =
          (process.env.DATABASE_PROVIDER ?? 'postgresql') === 'postgresql'
            ? await queuedCampaignWindowDecision(
                new PostgresCampaignStorage(this.prismaRepository),
                this.instanceId,
                queued.id,
              )
            : { kind: 'ordinary' as const };
        if (windowDecision.kind === 'terminal') {
          await this.outboundMessageQueue.fail(
            queued.id,
            'Campaign is no longer eligible',
            windowDecision.reason,
            queued,
            this.campaignQueueFinalizer(queued.id, { kind: 'rejected' }),
          );
          return;
        }
        if (windowDecision.kind === 'hold') {
          await this.outboundMessageQueue.defer(queued.id, queued, 60000);
          return;
        }
        const cap =
          (process.env.DATABASE_PROVIDER ?? 'postgresql') === 'postgresql'
            ? await queuedCampaignLimit(
                new PostgresCampaignStorage(this.prismaRepository),
                this.instanceId,
                queued.id,
                payload.campaignDailyCap,
                payload.campaignHourlyCap,
              )
            : { kind: 'ordinary' as const };
        if (cap.kind === 'hold' || payload.kind === 'campaign-media') {
          // No campaign-media queue transport exists in this bounded slice.
          // An unexpected media queue kind must not fall through to text.
          await this.outboundMessageQueue.defer(queued.id, queued, 60000);
          return;
        }
        let messageId: string | undefined;
        if (cap.kind === 'campaign' && payload?.kind === 'linked-publication')
          throw new Error('Campaign queue payload is not a text message');
        let textPayload: SendTextDto = payload.data ?? payload;
        if (cap.kind === 'campaign') {
          // Work on a delivery copy. Never rewrite an admitted/uncertain queue row.
          const data = { ...textPayload } as SendTextDto & { campaignOptOutLine?: string };
          if (!data.campaignOptOutLine) {
            // Old queue entries predate opt-out metadata. Only a static configured line can be recovered safely.
            const storage = new PostgresCampaignStorage(this.prismaRepository);
            const send = await storage.findQueuedSend(this.instanceId, queued.id);
            const currentDefinition = send && (await storage.getCampaign(send.campaignId));
            const historical =
              currentDefinition && send
                ? campaignFooterAtRevision(currentDefinition, send.contentRevision ?? null, send.language)
                : undefined;
            const line = historical?.line.trim() ?? '';
            if (
              !line ||
              !historical ||
              !send ||
              !validOptOutCopy(historical.definition, send.language, line) ||
              /\{\{/.test(line) ||
              typeof data.text !== 'string' ||
              // A pre-revision packaged default is unproven unless the exact
              // static suffix is present in the admitted payload. A frozen
              // selected line or old explicit line can be restored safely.
              (!historical.proven && !data.text.endsWith(line))
            ) {
              await this.outboundMessageQueue.defer(queued.id, queued, 60000);
              return;
            }
            data.text = appendOptOutLine(data.text, line);
            data.campaignOptOutLine = line;
          }
          const canonical = canonicalQueuedOptOutText(data.text, data.campaignOptOutLine);
          if (!canonical) {
            await this.outboundMessageQueue.defer(queued.id, queued, 60000);
            return;
          }
          // The admitted footer (not the currently edited definition) is the
          // only allowed dedup source; keep its mandatory protected suffix.
          textPayload = { ...data, text: canonical.text, campaignOptOutLine: canonical.line } as SendTextDto;
        }
        const queuePolicyGuard =
          (process.env.DATABASE_PROVIDER ?? 'postgresql') === 'postgresql'
            ? async (signal: AbortSignal) => {
                try {
                  const decision = await withCampaignEligibilityDeadline(
                    this.prismaRepository,
                    this.sendDeadlineMs(),
                    signal,
                    async (db) => {
                      const storage = new PostgresCampaignStorage(db);
                      const current = await queuedCampaignLimit(
                        storage,
                        this.instanceId,
                        queued.id,
                        payload.campaignDailyCap,
                        payload.campaignHourlyCap,
                      );
                      if (
                        cap.kind === 'campaign' &&
                        (current.kind !== 'campaign' ||
                          current.cap < cap.cap ||
                          (current.hourlyCap !== undefined &&
                            (cap.hourlyCap === undefined || current.hourlyCap < cap.hourlyCap)))
                      )
                        return { kind: 'hold' as const };
                      const window = await queuedCampaignWindowDecision(storage, this.instanceId, queued.id);
                      if (window.kind === 'ordinary')
                        return (await storage.senderProtection(this.instanceId)) === 'allowed'
                          ? { kind: 'allowed' as const }
                          : { kind: 'hold' as const };
                      return window;
                    },
                  );
                  if (decision.kind !== 'allowed') throw new CampaignQueueWindowError(decision);
                } catch (error) {
                  if (error instanceof CampaignQueueWindowError) throw error;
                  throw new CampaignQueueWindowError({ kind: 'hold' });
                }
              }
            : undefined;
        const beforeQueuedTransport =
          BAILEYS_VERSION === '7.4.0'
            ? async (signal: AbortSignal) => {
                this.assertSendReady(queueSocket, queueGeneration);
                await queuePolicyGuard?.(signal);
                this.assertSendReady(queueSocket, queueGeneration);
              }
            : queuePolicyGuard;
        if (BAILEYS_VERSION === '7.4.0') this.assertSendReady(queueSocket, queueGeneration);
        if (payload?.kind === 'linked-publication') {
          const owner = this.client?.user?.id ? jidNormalizedUser(this.client.user.id) : '';
          const linked = readLinkedQueuePayload(payload, {
            recipient: queued.recipient,
            owner,
            settingsTemplateId: queued.settingsTemplateId,
          });
          const content = this.deserializeBaileysApiValue(linked.content) as AnyMessageContent;
          if (!isLinkedMedia(content)) throw new Error('Queued linked publication is missing its association');
          await this.sendRawBaileysMessageWithSafety(
            linked.recipient,
            content,
            { messageId: linked.messageId },
            {
              settingsTemplateId: linked.settingsTemplateId,
              delay: linked.delay,
              expectedOwner: linked.owner,
            },
            beforeQueuedTransport,
          );
        } else {
          const result = await this.textMessage(
            textPayload,
            payload.isIntegration ?? false,
            true,
            undefined,
            cap.kind === 'campaign' ? cap.cap : payload.campaignDailyCap,
            beforeQueuedTransport,
            cap.kind === 'campaign' ? cap.hourlyCap : payload.campaignHourlyCap,
          );
          messageId = result?.key?.id;
        }
        const completed = await this.outboundMessageQueue.complete(
          queued.id,
          queued,
          messageId ? this.campaignQueueFinalizer(queued.id, { kind: 'sent', messageId }) : undefined,
        );
        if (completed) {
          this.logger.info(`Accepted outbound queue item ${queued.id}`);
        } else
          this.logger.warn(`Outbound queue item ${queued.id} lost its claim before completion; no automatic replay`);
      } catch (error) {
        if (error instanceof CampaignQueueWindowError) {
          if (error.decision.kind === 'terminal') {
            await this.outboundMessageQueue.fail(
              queued.id,
              error.message,
              error.decision.reason,
              queued,
              this.campaignQueueFinalizer(queued.id, { kind: 'rejected' }),
            );
          } else {
            await this.outboundMessageQueue.defer(queued.id, queued, 60000);
          }
          return;
        }
        const safetyError = this.parseOutboundSafetyError(error);
        if (safetyError?.code === 'sender_protection_hold') {
          // A pause may arrive between the queue window check and safety admission.
          await this.outboundMessageQueue.defer(queued.id, queued, 60000);
          return;
        }
        if (safetyError && QUEUEABLE_OUTBOUND_SAFETY_CODES.has(safetyError.code)) {
          const retry = await this.outboundMessageQueue.rescheduleOrReject(
            queued.id,
            safetyError.code,
            safetyError.retryAfterSeconds,
            JSON.stringify(error),
            queued,
            this.campaignQueueFinalizer(queued.id, { kind: 'rejected' }),
          );
          if (retry.rescheduled) {
            this.logger.info(
              `Rescheduled outbound queue item ${queued.id} after ${safetyError.code} for ${safetyError.retryAfterSeconds}s`,
            );
          } else if (retry.claimLost) {
            this.logger.warn(`Outbound queue item ${queued.id} lost its claim; no automatic replay`);
          } else {
            this.logger.warn(
              `Rejected outbound queue item ${queued.id} after policy recheck: ${retry.rejection?.message}`,
            );
          }
        } else {
          await this.outboundMessageQueue.fail(
            queued.id,
            typeof error?.message === 'string' ? error.message : JSON.stringify(error?.message ?? String(error)),
            error instanceof DeliveryUnknownError ||
              (Array.isArray(error?.message) && error.message[0]?.code === DELIVERY_UNKNOWN)
              ? DELIVERY_UNKNOWN
              : (safetyError?.code ?? 'delivery_failed'),
            queued,
          );
          this.logger.error([`Outbound queue item ${queued.id} failed`, error?.message ?? error]);
        }
      }
    } catch (error) {
      this.logger.error(['Outbound queue worker failed', error?.message ?? error]);
    } finally {
      this.outboundQueueProcessing = false;
      try {
        const snapshot = await this.outboundMessageQueue.snapshot(this.instanceId, 1);
        this.scheduleNextOutboundQueueRun(snapshot.nextSendAt);
      } catch (error) {
        this.logger.warn(['Could not schedule the next outbound queue run', error?.message ?? error]);
      }
    }
  }

  /** A typed operation reports only the exact returned native key. It is
   * not a delivery/read receipt, and never returns a generated event/poll
   * message secret or a guessed archive primary ID.
   */
  private typedPublicationReceipt(result: unknown, recipient: string): TypedMessageAcceptance {
    const key = projectObservedMessageKey((result as { key?: unknown } | undefined)?.key);
    if (!key || key.fromMe !== true || key.remoteJid !== recipient)
      throw new BadRequestException({
        code: 'post_acceptance_failed',
        message: 'Native publication returned without a verifiable selected message key. Reconcile before any retry.',
        retryable: false,
      });
    return { key, accepted: true as const, deliveryVerified: false as const };
  }

  private rejectTypedPublication(error: unknown): never {
    if (error instanceof DeliveryUnknownError)
      throw new BadRequestException({ code: DELIVERY_UNKNOWN, message: error.message, retryable: false });
    if (error instanceof SendBusyError)
      throw new TooManyRequestsException({ code: error.code, retryAfterSeconds: 1, message: error.message });
    if (error instanceof CampaignQueueWindowError)
      throw new BadRequestException({
        code: 'baileys_connection_unavailable',
        message: 'The current connection is not eligible for native publication. No message was sent.',
        retryable: false,
      });
    const http = error as { status?: number; error?: string; message?: unknown[] } | null;
    const detail = Array.isArray(http?.message)
      ? (http.message[0] as { code?: string; retryAfterSeconds?: number } | undefined)
      : undefined;
    // Keep established hard-policy codes and retry delay without echoing
    // arbitrary provider messages or raw response payloads.
    if (
      http?.status === 429 &&
      http.error === 'Too Many Requests' &&
      typeof detail?.code === 'string' &&
      /^[a-z0-9_]{1,80}$/.test(detail.code)
    )
      throw new TooManyRequestsException({
        code: detail.code,
        ...(Number.isFinite(detail.retryAfterSeconds) && detail.retryAfterSeconds >= 0
          ? { retryAfterSeconds: detail.retryAfterSeconds }
          : {}),
        message: 'Outbound message blocked by the instance automation safety policy.',
      });
    if (http?.status === 400 && http.error === 'Bad Request') {
      if (detail?.code === DELIVERY_UNKNOWN)
        throw new BadRequestException({
          code: DELIVERY_UNKNOWN,
          message: new DeliveryUnknownError().message,
          retryable: false,
        });
      if (detail?.code === 'post_acceptance_failed')
        throw new BadRequestException({
          code: detail.code,
          message: 'Native publication returned without a verifiable selected result. Reconcile before any retry.',
          retryable: false,
        });
      if (detail?.code === 'typed_recipient_unverified' || detail?.code === 'typed_group_unverified')
        throw new BadRequestException({
          code: detail.code,
          message:
            'The exact selected recipient or ordinary group membership could not be verified. No message was sent.',
          retryable: false,
        });
    }
    throw new BadRequestException({
      code: 'baileys_operation_failed',
      message:
        'Typed publication refused or unavailable. Verify the selected recipient, account and policy before any retry.',
      retryable: false,
    });
  }

  private failStoredLocationRequest(code: BaileysStoredLocationRequestErrorCode): never {
    const status =
      code === 'stored_location_request_target_unverified'
        ? 404
        : [
              'stored_owner_unproven',
              'stored_location_request_parent_changed',
              'stored_location_request_engagement_unproven',
              'stored_location_request_reconciliation_required',
            ].includes(code)
          ? 409
          : 400;
    throw {
      status,
      error: status === 404 ? 'Not Found' : status === 409 ? 'Conflict' : 'Bad Request',
      message: [baileysStoredLocationRequestErrorDetail(code)],
    };
  }

  private checkStoredLocationAdmissionFailure(code: string): void {
    if (
      code === 'stored_location_request_unavailable' ||
      code === 'stored_location_request_engagement_unproven' ||
      code === 'stored_location_request_reconciliation_required'
    )
      this.failStoredLocationRequest(code);
  }

  /** An individual voluntary-share request, never a coordinate pin or
   * location lookup. The exact current incoming parent derives the PN;
   * neither a caller address nor a retained historical contact can grant it. */
  public async requestLocationMessage(data: SendRequestLocationDto): Promise<StoredLocationRequestAcceptance> {
    let nativeInvoked = false;
    const socket = this.client;
    const generation = this.sendReadinessGeneration;
    const scope = this.statusMuteObservationScope(socket, generation);
    const currentScope = (): StoredLocationRequestScope | undefined => {
      const current = this.statusMuteObservationScope(socket, generation);
      return sameStoredReceiptScope(scope, current) &&
        scope?.selfLid === current?.selfLid &&
        this.isSendReady(socket, generation)
        ? current
        : undefined;
    };
    const requireCurrent = (final = false) => {
      const current = currentScope();
      if (!current)
        throw new StoredLocationRequestProofError(
          final ? 'stored_location_request_parent_changed' : 'stored_owner_unproven',
        );
      return current;
    };
    const readPrimary = async (id: string, signal: AbortSignal, final = false) => {
      signal.throwIfAborted();
      requireCurrent(final);
      const row = await this.prismaRepository.message.findFirst({
        where: { id, instanceId: scope.instanceId },
        select: {
          id: true,
          instanceId: true,
          key: true,
          waMessageId: true,
          status: true,
          archiveOrigin: true,
          archiveState: true,
          statusKind: true,
          remoteJid: true,
          remoteJidAlt: true,
          messageTimestamp: true,
        },
      });
      signal.throwIfAborted();
      requireCurrent(final);
      return row ?? undefined;
    };
    try {
      const request = parseBaileysStoredLocationRequest(data);
      // A PN-only owner also permits an exact nonself check without guessing
      // any LID/PN equivalence. There is no lookup or fallback for another owner.
      if (
        BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION ||
        !scope ||
        !/^[1-9][0-9]{1,14}@s\.whatsapp\.net$/.test(scope.ownerJid) ||
        typeof socket?.sendMessage !== 'function' ||
        typeof this.outboundSafety.finalizeStoredLocationRequest !== 'function'
      )
        return this.failStoredLocationRequest('stored_location_request_unavailable');
      requireCurrent();
      const initial = await boundedRead(
        async (signal) => {
          const row = await readPrimary(request.messageId, signal);
          const proof = prepareStoredLocationRequestProof(request, requireCurrent(), row, this.storedReceiptEvidence);
          if (proof.recipient === scope.ownerJid)
            throw new StoredLocationRequestProofError('stored_location_request_target_unverified');
          return { row, proof };
        },
        Math.min(this.sendDeadlineMs(), 60_000),
        'Stored location parent proof deadline exceeded',
      );
      const original = initial.proof;
      let latestRow: StoredReceiptRow | undefined = initial.row;
      const assertParent = () => {
        verifyStoredLocationRequestProof(original, requireCurrent(true), latestRow, this.storedReceiptEvidence);
      };
      const execution: CheckedStoredLocationExecution = {
        admission: Object.freeze({
          marker: CHECKED_STORED_LOCATION_REQUEST,
          inboundTimestamp: original.inboundTimestamp,
        }),
        recipient: original.recipient,
        nativeParentId: original.nativeParentId,
        assertParent,
        verifyParent: async (signal) => {
          const row = await readPrimary(request.messageId, signal, true);
          verifyStoredLocationRequestProof(original, requireCurrent(true), row, this.storedReceiptEvidence);
          latestRow = row;
          signal.throwIfAborted();
          assertParent();
        },
        onNativeInvocation: () => {
          nativeInvoked = true;
        },
      };
      assertParent();
      const result = await this.sendMessageWithTyping(
        original.recipient,
        { requestLocation: true },
        { presence: 'composing' },
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        execution,
      );
      // The exact native acceptance was already checked before the location
      // audit finalized. Never return the recipient, native key or location.
      assertParent();
      const receipt = this.typedPublicationReceipt(result, original.recipient);
      if (
        !nativeInvoked ||
        !isStoredLocationNativeMessageId(receipt.key.id) ||
        receipt.key.id === original.nativeParentId
      )
        return this.failStoredLocationRequest('stored_location_request_outcome_unknown');
      return { nativeMessageId: receipt.key.id, submitted: true, deliveryVerified: false };
    } catch (error) {
      // Only a private synchronous invocation boundary can establish no
      // native operation. No post-invocation error/status is a retry hint.
      if (nativeInvoked) return this.failStoredLocationRequest('stored_location_request_outcome_unknown');
      if (error instanceof StoredLocationRequestProofError) return this.failStoredLocationRequest(error.code);
      if (error instanceof CampaignQueueWindowError)
        return this.failStoredLocationRequest('stored_location_request_parent_changed');
      const detail = error?.message?.[0];
      if (error?.status === 400 && detail?.code === 'typed_recipient_unverified')
        return this.failStoredLocationRequest('stored_location_request_target_unverified');
      if (
        (error?.status === 400 &&
          ['stored_location_request_invalid_request', 'stored_location_request_unavailable'].includes(detail?.code)) ||
        (error?.status === 404 && detail?.code === 'stored_location_request_target_unverified') ||
        (error?.status === 409 &&
          [
            'stored_owner_unproven',
            'stored_location_request_parent_changed',
            'stored_location_request_engagement_unproven',
            'stored_location_request_reconciliation_required',
          ].includes(detail?.code))
      )
        return this.failStoredLocationRequest(detail.code);
      if (error?.status === 429 && detail?.code !== 'send_busy' && detail?.code !== 'baileys_send_busy') throw error;
      return this.failStoredLocationRequest('stored_location_request_unavailable');
    }
  }

  public async eventMessage(data: SendEventDto): Promise<TypedMessageAcceptance> {
    if (BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION)
      throw new BadRequestException('Native event requires the reviewed Baileys version');
    let request;
    let message;
    try {
      request = parseTypedEventRequest(data);
      message = buildTypedEventContent(request);
      if (validateEvent(message.event).length) throw new Error('Unsupported native event content');
    } catch {
      throw new BadRequestException('Invalid typed event. Use a canonical ordinary recipient and explicit-zone dates.');
    }
    try {
      const result = await this.sendMessageWithTyping(request.number, message, {
        delay: request.delay,
        presence: 'composing',
        settingsTemplateId: request.settingsTemplateId,
      });
      return this.typedPublicationReceipt(result, request.number);
    } catch (error) {
      return this.rejectTypedPublication(error);
    }
  }

  /** Closed, checked text poll even when allowAddOption is omitted or false.
   * The private marker selects the same exact-owner PN/group typed lane;
   * native poll semantics are not changed just to obtain that safety path.
   */
  public async typedPollMessage(data: SendTypedPollDto): Promise<TypedMessageAcceptance> {
    if (BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION)
      throw new BadRequestException('Native checked text poll requires the reviewed Baileys version');
    let request;
    let message;
    try {
      request = parseTypedTextPollRequest(data);
      message = buildTypedTextPollContent(request);
      if (validatePoll(message.poll).length) throw new Error('Unsupported native poll content');
    } catch {
      throw new BadRequestException(
        'Invalid checked text poll. Use the documented ordinary recipient and poll fields.',
      );
    }
    try {
      const result = await this.sendMessageWithTyping(
        request.number,
        message,
        { delay: request.delay, presence: 'composing', settingsTemplateId: request.settingsTemplateId },
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        CHECKED_TYPED_TEXT_POLL,
      );
      return this.typedPublicationReceipt(result, request.number);
    } catch (error) {
      return this.rejectTypedPublication(error);
    }
  }

  public async pollMessage(data: SendPollDto) {
    // Omitted/false new flags retain the legacy path, including established
    // image handling. Explicit malformed/unsupported new flags cannot be
    // silently discarded by that older path.
    const typedOptionsSupplied =
      Object.prototype.hasOwnProperty.call(data, 'allowAddOption') ||
      Object.prototype.hasOwnProperty.call(data, 'correctAnswer');
    if (typedOptionsSupplied) {
      try {
        validateTypedPollRequest(data);
      } catch {
        throw new BadRequestException(
          'Invalid typed poll options. Use the documented text poll or channel quiz fields.',
        );
      }
    }
    if (typedOptionsSupplied && hasTypedPollOptions(data)) {
      if (BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION)
        throw new BadRequestException('Typed poll options require the reviewed Baileys version');
      let message;
      try {
        message = buildTypedPollContent(data);
        if (validatePoll(message.poll).length) throw new Error('Unsupported native poll content');
      } catch {
        throw new BadRequestException('Invalid typed poll options');
      }
      const recipient = data.number;
      const delay = data.delay;
      const template = data.settingsTemplateId;
      try {
        let result;
        if (data.correctAnswer !== undefined) {
          const socket = this.client;
          const generation = this.sendReadinessGeneration;
          const scope = this.storedReceiptScope(socket, generation);
          const selfLid = (socket?.user as { lid?: string } | undefined)?.lid;
          const assertOwner = () => {
            this.assertSendReady(socket, generation);
            if (
              !sameStoredReceiptScope(scope, this.storedReceiptScope(socket, generation)) ||
              (socket?.user as { lid?: string } | undefined)?.lid !== selfLid
            )
              throw new CampaignQueueWindowError({ kind: 'hold' });
          };
          assertOwner();
          result = await this.sendRawBaileysMessageWithSafety(
            recipient,
            message,
            {},
            {
              settingsTemplateId: template,
              delay,
              expectedOwner: scope.ownerJid,
              typedPublication: true,
              assertNativeInvocation: assertOwner,
            },
            async (signal) => {
              signal.throwIfAborted();
              assertOwner();
            },
          );
        } else {
          result = await this.sendMessageWithTyping(recipient, message, {
            delay,
            presence: 'composing',
            settingsTemplateId: template,
          });
        }
        return this.typedPublicationReceipt(result, recipient);
      } catch (error) {
        return this.rejectTypedPublication(error);
      }
    }
    if (hasLegacyImagePoll(data)) {
      let content: AnyMessageContent;
      try {
        content = legacyImagePollContent(data) as AnyMessageContent;
      } catch (error) {
        throw new BadRequestException(error.message);
      }
      return this.sendLegacyLinkedPublication(data, content);
    }
    return await this.sendMessageWithTyping(
      data.number,
      { poll: { name: data.name, selectableCount: data.selectableCount, values: data.values } },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        linkPreview: data?.linkPreview,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
        settingsTemplateId: data?.settingsTemplateId,
      },
    );
  }

  private async formatStatusMessage(status: StatusMessage) {
    if (!status.type) {
      throw new BadRequestException('Type is required');
    }

    if (!status.content) {
      throw new BadRequestException('Content is required');
    }

    if (status.allContacts) {
      const contacts = await this.prismaRepository.contact.findMany({ where: { instanceId: this.instanceId } });

      if (!contacts.length) {
        throw new BadRequestException('Contacts not found');
      }

      status.statusJidList = contacts.filter((contact) => contact.pushName).map((contact) => contact.remoteJid);
    }

    if (!status.statusJidList?.length && !status.allContacts) {
      throw new BadRequestException('StatusJidList is required');
    }

    if (status.type === 'text') {
      if (!status.backgroundColor) {
        throw new BadRequestException('Background color is required');
      }

      if (!status.font) {
        throw new BadRequestException('Font is required');
      }

      return {
        content: { text: status.content },
        option: { backgroundColor: status.backgroundColor, font: status.font, statusJidList: status.statusJidList },
      };
    }
    if (status.type === 'image') {
      return {
        content: { image: { url: status.content }, caption: status.caption },
        option: { statusJidList: status.statusJidList },
      };
    }

    if (status.type === 'video') {
      return {
        content: { video: { url: status.content }, caption: status.caption },
        option: { statusJidList: status.statusJidList },
      };
    }

    if (status.type === 'audio') {
      const convert = await this.processAudioMp4(status.content);
      if (Buffer.isBuffer(convert)) {
        const result = {
          content: { audio: convert, ptt: true, mimetype: 'audio/ogg; codecs=opus' },
          option: { statusJidList: status.statusJidList },
        };

        return result;
      } else {
        throw new InternalServerErrorException(convert);
      }
    }

    throw new BadRequestException('Type not found');
  }

  public async statusMessage(data: SendStatusDto, file?: any) {
    const mediaData: SendStatusDto = { ...data };

    if (file) mediaData.content = file.buffer.toString('base64');

    const status = await this.formatStatusMessage(mediaData);

    const statusSent = await this.sendMessageWithTyping('status@broadcast', { status });

    return statusSent;
  }

  // Preparation uploads media but cannot dispatch a WhatsApp message. Keep its
  // lease until the native work settles, even when the caller's deadline expires.
  private readonly mediaPreparationGate = new NativeSendGate();
  private readonly campaignPreparedMedia = new CampaignPreparedMediaCache();
  // Native Baileys can reconnect the same WASocket object. Its physical
  // connection epoch, not just the JS client identity, owns prepared media.
  private readonly campaignMediaConnections = new WeakMap<WASocket, { epoch?: object; destroyed: boolean }>();

  private campaignMediaSocketOpen(socket: WASocket): boolean {
    try {
      return Boolean(
        socket &&
          socket === this.client &&
          !this.endSession &&
          !this.nativeStopping &&
          !this.nativeRetired &&
          this.stateConnection.state === 'open' &&
          typeof socket.getStatus === 'function' &&
          socket.getStatus() === 'open' &&
          socket.ws?.isOpen === true,
      );
    } catch {
      return false;
    }
  }

  private currentCampaignMediaEpoch(socket: WASocket): object | undefined {
    if (!this.campaignMediaSocketOpen(socket)) return undefined;
    let owner = this.campaignMediaConnections.get(socket);
    if (!owner) {
      // The exact reviewed Baileys lifecycle hooks fire on each physical
      // connection close and on permanent socket destruction, respectively.
      if (
        typeof socket.registerConnectionEndHandler !== 'function' ||
        typeof socket.registerSocketEndHandler !== 'function'
      )
        return undefined;
      const record: { epoch?: object; destroyed: boolean } = { destroyed: false };
      const retire = () => {
        if (record.epoch) this.campaignPreparedMedia.retireSocket(record.epoch);
        record.epoch = undefined;
      };
      this.campaignMediaConnections.set(socket, record);
      try {
        socket.registerConnectionEndHandler(retire);
        socket.registerSocketEndHandler(() => {
          retire();
          record.destroyed = true;
        });
      } catch {
        retire();
        record.destroyed = true;
        return undefined;
      }
      owner = record;
    }
    if (owner.destroyed || !this.campaignMediaSocketOpen(socket)) return undefined;
    // Only a new eligible attempt on an actually open connection may mint a
    // fresh epoch. A stale in-flight attempt can never replace its own epoch.
    owner.epoch ??= {};
    return owner.epoch;
  }

  /**
   * Future direct-only campaign media seam. Called solely after the disabled
   * media lifecycle gate and exact current worker fence in sendCampaignMessage.
   * Reuses individual media preparation and shared admission/typing/native
   * transport; never creates a media queue or a recipient-specific upload.
   */
  private async sendCampaignMediaMessage(
    phone: string,
    template: CampaignTemplate,
    sendId: string,
    campaignDailyCap: number,
    beforeTransport: (signal: AbortSignal) => Promise<void>,
    campaignHourlyCap?: number,
  ) {
    const reference = template.media;
    const type = template.type;
    const canonical = canonicalQueuedOptOutText(template.text, template.optOutLine);
    if (
      !/^\+[1-9][0-9]{1,14}$/.test(phone) ||
      (type !== 'image' && type !== 'video' && type !== 'document') ||
      !validCampaignMediaReference(reference) ||
      reference.type !== type ||
      template.buttons !== undefined ||
      template.linkPreview !== undefined ||
      !canonical ||
      canonical.text !== template.text ||
      canonical.line !== template.optOutLine ||
      !validRenderedCampaignMediaCaption(template.text)
    )
      throw new CampaignQueueWindowError({ kind: 'hold' });
    const mediaKey = `${type}Message` as 'imageMessage' | 'videoMessage' | 'documentMessage';
    const caption = template.text;
    const campaignMediaAdmission: CampaignMediaAdmissionIdentity = Object.freeze({
      sendId,
      mediaReferenceId: reference.id,
      mediaSha256: reference.sha256,
    });
    const socket = this.client;
    const epoch = this.currentCampaignMediaEpoch(socket);
    if (!epoch) throw new CampaignQueueWindowError({ kind: 'hold' });
    const scope: CampaignMediaSocketScope = {
      socket: epoch,
      instanceId: this.instanceId,
      socketAccount: socket?.user?.id ? jidNormalizedUser(socket.user.id) : '',
      instanceAccount: this.instance?.wuid ? jidNormalizedUser(this.instance.wuid) : '',
    };
    const assertMediaSocket = () => {
      const current = this.campaignMediaConnections.get(socket);
      if (
        !this.campaignMediaSocketOpen(socket) ||
        !current ||
        current.destroyed ||
        current.epoch !== epoch ||
        !scope.socketAccount ||
        !scope.instanceAccount ||
        scope.socketAccount !== scope.instanceAccount ||
        !socket.user?.id ||
        !this.instance?.wuid ||
        jidNormalizedUser(socket.user.id) !== scope.socketAccount ||
        jidNormalizedUser(this.instance.wuid) !== scope.instanceAccount ||
        this.instanceId !== scope.instanceId
      ) {
        this.campaignPreparedMedia.retireSocket(epoch);
        throw new CampaignQueueWindowError({ kind: 'hold' });
      }
    };
    let preparedForAttempt: Uint8Array | undefined;
    const assertPreparation = (required: boolean) => {
      if (!preparedForAttempt) {
        if (required) throw new CampaignQueueWindowError({ kind: 'hold' });
        return;
      }
      if (!this.campaignPreparedMedia.isCurrent(scope, reference, preparedForAttempt))
        throw new CampaignQueueWindowError({ kind: 'hold' });
    };
    const checkedMediaGuard = async (signal: AbortSignal, requirePrepared = false) => {
      assertMediaSocket();
      assertPreparation(requirePrepared);
      await beforeTransport(signal);
      assertMediaSocket();
      // Last synchronous exact epoch/lease proof, after the awaited campaign
      // guard and before the existing native gate can invoke the provider.
      assertPreparation(requirePrepared);
    };
    const preparedComponent = (message: proto.IMessage) => {
      const component = message?.[mediaKey];
      const mimeType = type === 'image' ? 'image/jpeg' : reference.mimeType;
      if (
        !component ||
        component.mimetype !== mimeType ||
        (type === 'document' && message.documentMessage?.fileName !== reference.fileName) ||
        !(component.mediaKey instanceof Uint8Array) ||
        component.mediaKey.byteLength !== 32 ||
        !(component.fileSha256 instanceof Uint8Array) ||
        component.fileSha256.byteLength !== 32 ||
        !(component.fileEncSha256 instanceof Uint8Array) ||
        component.fileEncSha256.byteLength !== 32 ||
        (!component.directPath && !component.url)
      )
        throw new CampaignQueueWindowError({ kind: 'hold' });
      return component;
    };
    const prepare = async (): Promise<proto.IMessage> => {
      try {
        await checkedMediaGuard(new AbortController().signal);
        const prepared = await this.campaignPreparedMedia.prepare(scope, reference, async () => {
          assertMediaSocket();
          const asset = await new PostgresCampaignStorage(this.prismaRepository).getCampaignMedia(reference.id);
          if (!asset || !sameCampaignMediaReference(reference, asset.reference) || !verifyCampaignMediaAsset(asset))
            throw new CampaignQueueWindowError({ kind: 'hold' });
          await checkedMediaGuard(new AbortController().signal);
          // The individual image path converts to JPEG. Use a matching
          // provider filename/mime so its extension lookup cannot restore PNG.
          const generated = await this.prepareMediaMessage({
            mediatype: type,
            media: asset.bytes.toString('base64'),
            fileName: type === 'image' ? 'campaign-image.jpg' : reference.fileName,
            mimetype: type === 'image' ? 'image/jpeg' : reference.mimeType,
          });
          assertMediaSocket();
          const component = preparedComponent(generated.message);
          // Cache only serialized provider media metadata, without a caption,
          // on the exact current socket/account/reference. Never persist it.
          return proto.Message.encode({ [mediaKey]: { ...component, caption: undefined } } as proto.IMessage).finish();
        });
        preparedForAttempt = prepared;
        assertMediaSocket();
        assertPreparation(true);
        const component = preparedComponent(proto.Message.decode(prepared));
        return { [mediaKey]: { ...component, caption } } as proto.IMessage;
      } catch {
        // Preparation/upload of a media asset is not a recipient send.
        // The shared audit knows transport has not started; never queue or
        // convert to text, and don't automatically re-upload a failed ref.
        throw new CampaignQueueWindowError({ kind: 'hold' });
      }
    };
    try {
      await checkedMediaGuard(new AbortController().signal);
      const result = await this.sendMessageWithTyping<proto.IMessage>(
        phone.slice(1),
        { [mediaKey]: { caption } } as proto.IMessage,
        { presence: 'composing', linkPreview: false },
        false,
        undefined,
        campaignDailyCap,
        (signal) => checkedMediaGuard(signal, true),
        canonical.line,
        campaignHourlyCap,
        undefined,
        undefined,
        undefined,
        true,
        prepare,
        campaignMediaAdmission,
        () => {
          assertMediaSocket();
          assertPreparation(true);
        },
      );
      const messageId = result?.key?.id;
      if (
        typeof messageId !== 'string' ||
        !messageId.length ||
        messageId.length > 100 ||
        messageId.trim() !== messageId
      )
        throw new Error('Campaign media acknowledgement missing or invalid');
      return { messageId };
    } catch (error) {
      // A typed safety refusal occurs before native recipient transport.
      // Existing individual plain media has no queue; release/hold it instead.
      if (error instanceof CampaignQueueWindowError || this.parseOutboundSafetyError(error))
        throw new CampaignQueueWindowError({ kind: 'hold' });
      // Generic/post-native failures remain uncertain in the campaign
      // dispatcher. Never turn unknown delivery into a replayable hold.
      throw error;
    }
  }

  private async prepareMediaMessage(mediaMessage: MediaMessage) {
    const socket = this.client;
    try {
      return await this.mediaPreparationGate.run(
        () => {
          if (!socket || socket !== this.client || this.endSession || this.nativeStopping)
            throw new BadRequestException('Socket changed or stopping before media preparation');
          return this.prepareMediaMessageInternal(mediaMessage);
        },
        this.sendDeadlineMs(),
        0,
        () => new MediaPreparationTimeoutError(),
      );
    } catch (error) {
      if (error instanceof MediaPreparationTimeoutError)
        throw new BadRequestException({ code: error.code, message: error.message, retryable: false });
      if (error instanceof SendBusyError)
        throw new TooManyRequestsException({
          code: 'media_preparation_busy',
          message: 'An earlier media preparation is still running',
          retryAfterSeconds: 1,
        });
      throw error;
    }
  }

  private async prepareMediaMessageInternal(mediaMessage: MediaMessage) {
    let gifOptions: ReturnType<typeof normalizeVideoGifOptions>;
    try {
      gifOptions = normalizeVideoGifOptions(mediaMessage);
    } catch (error) {
      throw new BadRequestException(error.message);
    }
    try {
      const type = mediaMessage.mediatype === 'ptv' ? 'video' : mediaMessage.mediatype;

      let mediaInput: any;
      if (mediaMessage.mediatype === 'image') {
        let imageBuffer: Buffer;
        if (isURL(mediaMessage.media)) {
          let config: any = { responseType: 'arraybuffer' };

          if (this.localProxy?.enabled) {
            config = {
              ...config,
              httpsAgent: makeProxyAgent({
                host: this.localProxy.host,
                port: this.localProxy.port,
                protocol: this.localProxy.protocol,
                username: this.localProxy.username,
                password: this.localProxy.password,
              }),
            };
          }

          const response = await axios.get(mediaMessage.media, config);
          imageBuffer = Buffer.from(response.data, 'binary');
        } else {
          imageBuffer = Buffer.from(mediaMessage.media, 'base64');
        }

        mediaInput = await sharp(imageBuffer).jpeg().toBuffer();
        mediaMessage.fileName ??= 'image.jpg';
        mediaMessage.mimetype = 'image/jpeg';
      } else {
        mediaInput = isURL(mediaMessage.media)
          ? { url: mediaMessage.media }
          : Buffer.from(mediaMessage.media, 'base64');
      }

      const prepareMedia = await prepareWAMessageMedia(
        {
          [type]: mediaInput,
        } as any,
        {
          upload: this.client.waUploadToServer,
          mediaUploadTimeoutMs: nativeMediaIdleTimeout(this.sendDeadlineMs()),
        } as any,
      );

      const mediaType = mediaMessage.mediatype + 'Message';

      if (mediaMessage.mediatype === 'document' && !mediaMessage.fileName) {
        const regex = new RegExp(/.*\/(.+?)\./);
        const arrayMatch = regex.exec(mediaMessage.media);
        mediaMessage.fileName = arrayMatch[1];
      }

      if (mediaMessage.mediatype === 'image' && !mediaMessage.fileName) {
        mediaMessage.fileName = 'image.jpg';
      }

      if (mediaMessage.mediatype === 'video' && !mediaMessage.fileName) {
        mediaMessage.fileName = 'video.mp4';
      }

      let mimetype: string | false;

      if (mediaMessage.mimetype) {
        mimetype = mediaMessage.mimetype;
      } else {
        mimetype = mimeTypes.lookup(mediaMessage.fileName);

        if (!mimetype && isURL(mediaMessage.media)) {
          let config: any = { responseType: 'arraybuffer' };

          if (this.localProxy?.enabled) {
            config = {
              ...config,
              httpsAgent: makeProxyAgent({
                host: this.localProxy.host,
                port: this.localProxy.port,
                protocol: this.localProxy.protocol,
                username: this.localProxy.username,
                password: this.localProxy.password,
              }),
            };
          }

          const response = await axios.get(mediaMessage.media, config);

          mimetype = httpContentType(response.headers['content-type']);
        }
      }

      if (mediaMessage.mediatype === 'ptv') {
        prepareMedia[mediaType] = prepareMedia[type + 'Message'];
        mimetype = 'video/mp4';

        if (!prepareMedia[mediaType]) {
          throw new Error('Failed to prepare video message');
        }

        try {
          let mediaInput;
          if (isURL(mediaMessage.media)) {
            mediaInput = mediaMessage.media;
          } else {
            const mediaBuffer = Buffer.from(mediaMessage.media, 'base64');
            if (!mediaBuffer || mediaBuffer.length === 0) {
              throw new Error('Invalid media buffer');
            }
            mediaInput = mediaBuffer;
          }

          const duration = await getVideoDuration(mediaInput);
          if (!duration || duration <= 0) {
            throw new Error('Invalid media duration');
          }

          this.logger.verbose(`Video duration: ${duration} seconds`);
          prepareMedia[mediaType].seconds = duration;
        } catch (error) {
          this.logger.error('Error getting video duration:');
          this.logger.error(error);
          throw new Error(`Failed to get video duration: ${error.message}`);
        }
      }

      if (mediaMessage?.fileName) {
        mimetype = mimeTypes.lookup(mediaMessage.fileName) || mimetype;
        if (mimetype === 'application/mp4') {
          mimetype = 'video/mp4';
        }
      }

      prepareMedia[mediaType].caption = mediaMessage?.caption;
      prepareMedia[mediaType].mimetype = mimetype || 'application/octet-stream';
      prepareMedia[mediaType].fileName = mediaMessage.fileName;

      if (gifOptions) Object.assign(prepareMedia[mediaType], gifOptions);

      return generateWAMessageFromContent(
        '',
        { [mediaType]: { ...prepareMedia[mediaType] } },
        { userJid: this.instance.wuid },
      );
    } catch (error) {
      this.logger.error(error);
      throw new InternalServerErrorException(error?.toString() || error);
    }
  }

  private async convertToWebP(image: string): Promise<Buffer> {
    try {
      let imageBuffer: Buffer;

      if (isBase64(image)) {
        const base64Data = image.replace(/^data:image\/(jpeg|png|gif);base64,/, '');
        imageBuffer = Buffer.from(base64Data, 'base64');
      } else {
        const timestamp = new Date().getTime();
        const parsedURL = new URL(image);
        parsedURL.searchParams.set('timestamp', timestamp.toString());
        const url = parsedURL.toString();

        let config: any = { responseType: 'arraybuffer' };

        if (this.localProxy?.enabled) {
          config = {
            ...config,
            httpsAgent: makeProxyAgent({
              host: this.localProxy.host,
              port: this.localProxy.port,
              protocol: this.localProxy.protocol,
              username: this.localProxy.username,
              password: this.localProxy.password,
            }),
          };
        }

        const response = await axios.get(url, config);
        imageBuffer = Buffer.from(response.data, 'binary');
      }

      const isAnimated = this.isAnimated(image, imageBuffer);

      if (isAnimated) {
        return await sharp(imageBuffer, { animated: true }).webp({ quality: 80 }).toBuffer();
      } else {
        return await sharp(imageBuffer).webp().toBuffer();
      }
    } catch (error) {
      console.error('Error converting the image to WebP:', error);
      throw error;
    }
  }

  private isAnimatedWebp(buffer: Buffer): boolean {
    if (buffer.length < 12) return false;

    return buffer.indexOf(Buffer.from('ANIM')) !== -1;
  }

  private isAnimated(image: string, buffer: Buffer): boolean {
    const lowerCaseImage = image.toLowerCase();

    if (lowerCaseImage.includes('.gif')) return true;

    if (lowerCaseImage.includes('.webp')) return this.isAnimatedWebp(buffer);

    return false;
  }

  public async mediaSticker(data: SendStickerDto, file?: any) {
    const mediaData: SendStickerDto = { ...data };

    if (file) mediaData.sticker = file.buffer.toString('base64');

    const convert = mediaData?.notConvertSticker
      ? Buffer.from(mediaData.sticker, 'base64')
      : await this.convertToWebP(mediaData.sticker);
    const gifPlayback = mediaData.sticker.includes('.gif');
    const result = await this.sendMessageWithTyping(
      data.number,
      { sticker: convert, gifPlayback },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
        settingsTemplateId: data?.settingsTemplateId,
      },
    );

    return result;
  }

  private async sendLegacyLinkedPublication(data: SendMediaDto | SendPollDto, content: AnyMessageContent) {
    // Associations are exact archived identities, not new phone-number lookups.
    if (!/^\d+(?:-\d+)?@(g\.us|lid|s\.whatsapp\.net)$/.test(data.number))
      throw new BadRequestException('Linked media requires a full canonical recipient JID');
    if (data.quoted || data.mentionsEveryOne || (data as any).everyOne || data.mentioned?.length)
      throw new BadRequestException('Quotes and mentions are not supported on experimental linked publications');
    if (data.delay !== undefined && (!Number.isSafeInteger(data.delay) || data.delay < 0))
      throw new BadRequestException('Invalid linked publication delay');
    return this.sendRawBaileysMessageWithSafety(
      data.number,
      content,
      { ...(data.messageId !== undefined ? { messageId: data.messageId } : {}) },
      { settingsTemplateId: data.settingsTemplateId, delay: data.delay, queueLinked: true },
    );
  }

  public async mediaMessage(data: SendMediaDto, file?: any, isIntegration = false) {
    if (hasLegacyLinkedMedia(data)) {
      let content: AnyMessageContent;
      try {
        content = legacyLinkedMediaContent(data, file) as AnyMessageContent;
      } catch (error) {
        throw new BadRequestException(error.message);
      }
      return this.sendLegacyLinkedPublication(data, content);
    }
    const mediaData: SendMediaDto = { ...data };

    if (file) mediaData.media = file.buffer.toString('base64');

    const generate = await this.prepareMediaMessage(mediaData);

    const mediaSent = await this.sendMessageWithTyping(
      data.number,
      { ...generate.message },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
        settingsTemplateId: data?.settingsTemplateId,
      },
      isIntegration,
      data.settingsTemplateId,
    );

    return mediaSent;
  }

  public async ptvMessage(data: SendPtvDto, file?: any, isIntegration = false) {
    const mediaData: SendMediaDto = {
      number: data.number,
      media: data.video,
      mediatype: 'ptv',
      delay: data?.delay,
      quoted: data?.quoted,
      mentionsEveryOne: data?.mentionsEveryOne,
      mentioned: data?.mentioned,
      settingsTemplateId: data?.settingsTemplateId,
    };

    if (file) mediaData.media = file.buffer.toString('base64');

    const generate = await this.prepareMediaMessage(mediaData);

    const mediaSent = await this.sendMessageWithTyping(
      data.number,
      { ...generate.message },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
        settingsTemplateId: data?.settingsTemplateId,
      },
      isIntegration,
      data.settingsTemplateId,
    );

    return mediaSent;
  }

  public async processAudioMp4(audio: string) {
    let inputStream: PassThrough;

    if (isURL(audio)) {
      const response = await axios.get(audio, { responseType: 'stream' });
      inputStream = response.data;
    } else {
      const audioBuffer = Buffer.from(audio, 'base64');
      inputStream = new PassThrough();
      inputStream.end(audioBuffer);
    }

    return new Promise<Buffer>((resolve, reject) => {
      const ffmpegProcess = spawn(ffmpegPath.path, [
        '-i',
        'pipe:0',
        '-vn',
        '-ab',
        '128k',
        '-ar',
        '44100',
        '-f',
        'mp4',
        '-movflags',
        'frag_keyframe+empty_moov',
        'pipe:1',
      ]);

      const outputChunks: Buffer[] = [];
      let stderrData = '';

      ffmpegProcess.stdout.on('data', (chunk) => {
        outputChunks.push(chunk);
      });

      ffmpegProcess.stderr.on('data', (data) => {
        stderrData += data.toString();
        this.logger.verbose(`ffmpeg stderr: ${data}`);
      });

      ffmpegProcess.on('error', (error) => {
        console.error('Error in ffmpeg process', error);
        reject(error);
      });

      ffmpegProcess.on('close', (code) => {
        if (code === 0) {
          this.logger.verbose('Audio converted to mp4');
          const outputBuffer = Buffer.concat(outputChunks);
          resolve(outputBuffer);
        } else {
          this.logger.error(`ffmpeg exited with code ${code}`);
          this.logger.error(`ffmpeg stderr: ${stderrData}`);
          reject(new Error(`ffmpeg exited with code ${code}: ${stderrData}`));
        }
      });

      inputStream.pipe(ffmpegProcess.stdin);

      inputStream.on('error', (err) => {
        console.error('Error in inputStream', err);
        ffmpegProcess.stdin.end();
        reject(err);
      });
    });
  }

  public async processAudio(audio: string): Promise<Buffer> {
    const audioConverterConfig = this.configService.get<AudioConverter>('AUDIO_CONVERTER');
    if (audioConverterConfig.API_URL) {
      this.logger.verbose('Using audio converter API');
      const formData = new FormData();

      if (isURL(audio)) {
        formData.append('url', audio);
      } else {
        formData.append('base64', audio);
      }

      const { data } = await axios.post(audioConverterConfig.API_URL, formData, {
        headers: { ...formData.getHeaders(), apikey: audioConverterConfig.API_KEY },
      });

      if (!data.audio) {
        throw new InternalServerErrorException('Failed to convert audio');
      }

      this.logger.verbose('Audio converted');
      return Buffer.from(data.audio, 'base64');
    } else {
      let inputAudioStream: PassThrough;

      if (isURL(audio)) {
        const timestamp = new Date().getTime();
        const parsedURL = new URL(audio);
        parsedURL.searchParams.set('timestamp', timestamp.toString());
        const url = parsedURL.toString();

        const config: any = { responseType: 'stream' };

        const response = await axios.get(url, config);
        inputAudioStream = response.data.pipe(new PassThrough());
      } else {
        const audioBuffer = Buffer.from(audio, 'base64');
        inputAudioStream = new PassThrough();
        inputAudioStream.end(audioBuffer);
      }

      const isLpcm = isURL(audio) && /\.lpcm($|\?)/i.test(audio);

      return new Promise((resolve, reject) => {
        const outputAudioStream = new PassThrough();
        const chunks: Buffer[] = [];

        outputAudioStream.on('data', (chunk) => chunks.push(chunk));
        outputAudioStream.on('end', () => {
          const outputBuffer = Buffer.concat(chunks);
          resolve(outputBuffer);
        });

        outputAudioStream.on('error', (error) => {
          console.log('error', error);
          reject(error);
        });

        ffmpeg.setFfmpegPath(ffmpegPath.path);

        let command = ffmpeg(inputAudioStream);

        if (isLpcm) {
          this.logger.verbose('Detected LPCM input – applying raw PCM settings');
          command = command.inputFormat('s16le').inputOptions(['-ar', '24000', '-ac', '1']);
        }

        command
          .outputFormat('ogg')
          .noVideo()
          .audioCodec('libopus')
          .addOutputOptions('-avoid_negative_ts make_zero')
          .audioBitrate('128k')
          .audioFrequency(48000)
          .audioChannels(1)
          .outputOptions([
            '-write_xing',
            '0',
            '-compression_level',
            '10',
            '-application',
            'voip',
            '-fflags',
            '+bitexact',
            '-flags',
            '+bitexact',
            '-id3v2_version',
            '0',
            '-map_metadata',
            '-1',
            '-map_chapters',
            '-1',
            '-write_bext',
            '0',
          ])
          .pipe(outputAudioStream, { end: true })
          .on('error', function (error) {
            console.log('error', error);
            reject(error);
          });
      });
    }
  }

  public async audioWhatsapp(data: SendAudioDto, file?: any, isIntegration = false) {
    const mediaData: SendAudioDto = { ...data };

    if (file?.buffer) {
      mediaData.audio = file.buffer.toString('base64');
    } else if (!isURL(data.audio) && !isBase64(data.audio)) {
      console.error('Invalid file or audio source');
      throw new BadRequestException('File buffer, URL, or base64 audio is required');
    }

    if (!data?.encoding && data?.encoding !== false) {
      data.encoding = true;
    }

    if (data?.encoding) {
      const convert = await this.processAudio(mediaData.audio);

      if (Buffer.isBuffer(convert)) {
        const result = this.sendMessageWithTyping<AnyMessageContent>(
          data.number,
          { audio: convert, ptt: true, mimetype: 'audio/ogg; codecs=opus' },
          { presence: 'recording', delay: data?.delay },
          isIntegration,
        );

        return result;
      } else {
        throw new InternalServerErrorException('Failed to convert audio');
      }
    }

    return await this.sendMessageWithTyping<AnyMessageContent>(
      data.number,
      {
        audio: isURL(data.audio) ? { url: data.audio } : Buffer.from(data.audio, 'base64'),
        ptt: true,
        mimetype: 'audio/ogg; codecs=opus',
      },
      { presence: 'recording', delay: data?.delay },
      isIntegration,
      data.settingsTemplateId,
    );
  }

  private generateRandomId(length = 11) {
    const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let result = '';
    for (let i = 0; i < length; i++) {
      result += characters.charAt(Math.floor(Math.random() * characters.length));
    }
    return result;
  }

  private toJSONString(button: Button): string {
    const toString = (obj: any) => JSON.stringify(obj);

    const json = {
      call: () => toString({ display_text: button.displayText, phone_number: button.phoneNumber }),
      reply: () => toString({ display_text: button.displayText, id: button.id }),
      copy: () => toString({ display_text: button.displayText, copy_code: button.copyCode }),
      url: () => toString({ display_text: button.displayText, url: button.url, merchant_url: button.url }),
      pix: () =>
        toString({
          currency: button.currency,
          total_amount: { value: 0, offset: 100 },
          reference_id: this.generateRandomId(),
          type: 'physical-goods',
          order: {
            status: 'pending',
            subtotal: { value: 0, offset: 100 },
            order_type: 'ORDER',
            items: [
              { name: '', amount: { value: 0, offset: 100 }, quantity: 0, sale_amount: { value: 0, offset: 100 } },
            ],
          },
          payment_settings: [
            {
              type: 'pix_static_code',
              pix_static_code: {
                merchant_name: button.name,
                key: button.key,
                key_type: this.mapKeyType.get(button.keyType),
              },
            },
          ],
          share_payment_status: false,
        }),
    };

    return json[button.type]?.() || '';
  }

  private readonly mapType = new Map<TypeButton, string>([
    ['reply', 'quick_reply'],
    ['copy', 'cta_copy'],
    ['url', 'cta_url'],
    ['call', 'cta_call'],
    ['pix', 'payment_info'],
  ]);

  private readonly mapKeyType = new Map<KeyType, string>([
    ['phone', 'PHONE'],
    ['email', 'EMAIL'],
    ['cpf', 'CPF'],
    ['cnpj', 'CNPJ'],
    ['random', 'EVP'],
  ]);

  public async buttonMessage(
    data: SendButtonsDto,
    campaignDailyCap?: number,
    beforeTransport?: (signal: AbortSignal) => Promise<void>,
    protectedSuffix?: string,
    campaignHourlyCap?: number,
  ) {
    if (
      process.env.EVOLUTION_NATIVE_INTERACTIVE === 'true' ||
      (!data.thumbnailUrl && !data.buttons?.some((button) => button.type === 'pix'))
    ) {
      return this.sendMessageWithTyping(
        data.number,
        nativeButtons(data) as any,
        {
          delay: data.delay,
          presence: 'composing',
          quoted: data.quoted,
          mentioned: data.mentioned,
          mentionsEveryOne: data.mentionsEveryOne,
          settingsTemplateId: data.settingsTemplateId,
        },
        false,
        data.settingsTemplateId,
        campaignDailyCap,
        beforeTransport,
        protectedSuffix,
        campaignHourlyCap,
      );
    }
    if (data.buttons.length === 0) {
      throw new BadRequestException('At least one button is required');
    }

    const hasReplyButtons = data.buttons.some((btn) => btn.type === 'reply');

    const hasPixButton = data.buttons.some((btn) => btn.type === 'pix');

    const hasOtherButtons = data.buttons.some((btn) => btn.type !== 'reply' && btn.type !== 'pix');

    if (hasReplyButtons) {
      if (data.buttons.length > 3) {
        throw new BadRequestException('Maximum of 3 reply buttons allowed');
      }
      if (hasOtherButtons) {
        throw new BadRequestException('Reply buttons cannot be mixed with other button types');
      }
    }

    if (hasPixButton) {
      if (data.buttons.length > 1) {
        throw new BadRequestException('Only one PIX button is allowed');
      }
      if (hasOtherButtons) {
        throw new BadRequestException('PIX button cannot be mixed with other button types');
      }

      const message: proto.IMessage = {
        interactiveMessage: {
          nativeFlowMessage: {
            buttons: [{ name: this.mapType.get('pix'), buttonParamsJson: this.toJSONString(data.buttons[0]) }],
            messageParamsJson: JSON.stringify({ from: 'api', templateId: v4() }),
            messageVersion: 1,
          },
        },
      };

      return await this.sendMessageWithTyping(
        data.number,
        message,
        {
          delay: data?.delay,
          presence: 'composing',
          quoted: data?.quoted,
          mentionsEveryOne: data?.mentionsEveryOne,
          mentioned: data?.mentioned,
          settingsTemplateId: data?.settingsTemplateId,
        },
        false,
        data.settingsTemplateId,
        campaignDailyCap,
        beforeTransport,
        protectedSuffix,
        campaignHourlyCap,
      );
    }

    const generate = await (async () => {
      if (data?.thumbnailUrl) {
        return await this.prepareMediaMessage({ mediatype: 'image', media: data.thumbnailUrl });
      }
    })();

    const buttons = data.buttons.map((value) => {
      return { name: this.mapType.get(value.type), buttonParamsJson: this.toJSONString(value) };
    });

    const message: proto.IMessage = {
      interactiveMessage: {
        body: {
          text: (() => {
            let t = '*' + data.title + '*';
            if (data?.description) {
              t += '\n\n';
              t += data.description;
              t += '\n';
            }
            return t;
          })(),
        },
        footer: { text: data?.footer },
        header: (() => {
          if (generate?.message?.imageMessage) {
            return {
              hasMediaAttachment: !!generate.message.imageMessage,
              imageMessage: generate.message.imageMessage,
            };
          }
        })(),
        nativeFlowMessage: {
          buttons: buttons,
          messageParamsJson: JSON.stringify({ from: 'api', templateId: v4() }),
          messageVersion: 1,
        },
      },
    };

    return await this.sendMessageWithTyping(
      data.number,
      message,
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
        settingsTemplateId: data?.settingsTemplateId,
      },
      false,
      data.settingsTemplateId,
      campaignDailyCap,
      beforeTransport,
      protectedSuffix,
      campaignHourlyCap,
    );
  }

  public async locationMessage(data: SendLocationDto) {
    return await this.sendMessageWithTyping(
      data.number,
      {
        locationMessage: {
          degreesLatitude: data.latitude,
          degreesLongitude: data.longitude,
          name: data?.name,
          address: data?.address,
        },
      },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
        settingsTemplateId: data?.settingsTemplateId,
      },
    );
  }

  public async listMessage(
    data: SendListDto,
    campaignDailyCap?: number,
    beforeTransport?: (signal: AbortSignal) => Promise<void>,
    protectedSuffix?: string,
    campaignHourlyCap?: number,
  ) {
    return this.sendMessageWithTyping(
      data.number,
      nativeList(data) as any,
      {
        delay: data.delay,
        presence: 'composing',
        quoted: data.quoted,
        mentioned: data.mentioned,
        mentionsEveryOne: data.mentionsEveryOne,
        settingsTemplateId: data.settingsTemplateId,
      },
      false,
      data.settingsTemplateId,
      campaignDailyCap,
      beforeTransport,
      protectedSuffix,
      campaignHourlyCap,
    );
  }

  public async contactMessage(data: SendContactDto) {
    const message: proto.IMessage = {};

    const vcard = (contact: ContactMessage) => {
      let result = 'BEGIN:VCARD\n' + 'VERSION:3.0\n' + `N:${contact.fullName}\n` + `FN:${contact.fullName}\n`;

      if (contact.organization) {
        result += `ORG:${contact.organization};\n`;
      }

      if (contact.email) {
        result += `EMAIL:${contact.email}\n`;
      }

      if (contact.url) {
        result += `URL:${contact.url}\n`;
      }

      if (!contact.wuid) {
        contact.wuid = createJid(contact.phoneNumber);
      }

      result += `item1.TEL;waid=${contact.wuid}:${contact.phoneNumber}\n` + 'item1.X-ABLabel:Celular\n' + 'END:VCARD';

      return result;
    };

    if (data.contact.length === 1) {
      message.contactMessage = { displayName: data.contact[0].fullName, vcard: vcard(data.contact[0]) };
    } else {
      message.contactsArrayMessage = {
        displayName: `${data.contact.length} contacts`,
        contacts: data.contact.map((contact) => {
          return { displayName: contact.fullName, vcard: vcard(contact) };
        }),
      };
    }

    return await this.sendMessageWithTyping(
      data.number,
      { ...message },
      { settingsTemplateId: data.settingsTemplateId },
    );
  }

  public async reactionMessage(data: SendReactionDto) {
    return await this.sendMessageWithTyping(data.key.remoteJid, {
      reactionMessage: { key: data.key, text: data.reaction },
    });
  }

  // Chat Controller
  private async isAuthoritativeLid(jid: string): Promise<boolean> {
    if (this.authoritativeLids.has(jid)) return true;

    // The local-read snapshot is server-originated evidence and survives process
    // restarts. It must never turn an arbitrary caller-supplied LID into success.
    const snapshots = await this.prismaRepository.localReadSnapshot.findMany({
      where: { instanceId: this.instanceId, method: 'groupRequestParticipantsList', complete: true },
      select: { result: true },
    });
    return snapshots.some((snapshot) => responseContainsAuthoritativeLid(snapshot.result, jid));
  }

  public async whatsappNumber(data: WhatsAppNumberDto, forceLive = false) {
    const jids: {
      groups: { number: string; jid: string }[];
      broadcast: { number: string; jid: string }[];
      users: { number: string; jid: string; name?: string }[];
    } = { groups: [], broadcast: [], users: [] };

    data.numbers.forEach((number) => {
      const jid = createJid(number);

      if (isJidGroup(jid)) {
        jids.groups.push({ number, jid });
      } else if (jid === 'status@broadcast') {
        jids.broadcast.push({ number, jid });
      } else {
        jids.users.push({ number, jid });
      }
    });

    const onWhatsapp: OnWhatsAppDto[] = [];

    // BROADCAST
    onWhatsapp.push(...jids.broadcast.map(({ jid, number }) => new OnWhatsAppDto(jid, false, number)));

    // GROUPS
    const groups = await Promise.all(
      jids.groups.map(async ({ jid, number }) => {
        const group = await this.findGroup({ groupJid: jid }, 'inner');

        if (!group) {
          return new OnWhatsAppDto(jid, false, number);
        }

        return new OnWhatsAppDto(group.id, true, number, group?.subject);
      }),
    );
    onWhatsapp.push(...groups);

    // USERS
    const contacts: any[] = await this.prismaRepository.contact.findMany({
      where: { instanceId: this.instanceId, remoteJid: { in: jids.users.map(({ jid }) => jid) } },
    });

    // Unified cache verification for all numbers (normal and LID)
    const numbersToVerify = jids.users.map(({ jid }) => jid.replace('+', ''));

    // Get all numbers from cache
    const cachedNumbers = forceLive ? [] : await getOnWhatsappCache(numbersToVerify, this.instanceId);

    // Separate numbers that are and are not in cache
    const cachedJids = new Set(cachedNumbers.flatMap((cached) => cached.jidOptions));
    const numbersNotInCache = numbersToVerify.filter((jid) => !cachedJids.has(jid));

    // Only call Baileys for normal numbers (@s.whatsapp.net) that are not in cache
    let verify: { jid: string; exists: boolean }[] = [];
    const normalNumbersNotInCache = numbersNotInCache.filter((jid) => !jid.includes('@lid'));

    if (normalNumbersNotInCache.length > 0) {
      this.logger.verbose(`Checking ${normalNumbersNotInCache.length} numbers via Baileys (not found in cache)`);
      verify = await this.client.onWhatsApp(...normalNumbersNotInCache);
    }

    const verifiedUsers = await Promise.all(
      jids.users.map(async (user) => {
        // Try to get from cache first (works for all: normal and LID)
        const cached = cachedNumbers.find((cached) => cached.jidOptions.includes(user.jid.replace('+', '')));

        if (cached) {
          this.logger.verbose(`Number ${user.number} found in cache`);
          return new OnWhatsAppDto(
            cached.remoteJid,
            cached.exists,
            user.number,
            contacts.find((c) => c.remoteJid === cached.remoteJid)?.pushName,
            cached.lid || (cached.remoteJid.includes('@lid') ? cached.remoteJid : undefined),
          );
        }

        if (user.jid.includes('@lid')) {
          // A join-request JID comes directly from WhatsApp and is actionable even
          // when WhatsApp intentionally withholds the phone-number identity.
          if (await this.isAuthoritativeLid(user.jid)) {
            return new OnWhatsAppDto(user.jid, true, user.number, undefined, user.jid);
          }
          throw new BadRequestException(
            `Unknown LID ${user.jid}`,
            'Use an authoritative LID returned by this instance (for example from groupRequestParticipantsList), or a phone-number JID.',
          );
        }

        // If not in cache and is a normal number, use Baileys verification
        let numberVerified: (typeof verify)[0] | null = null;

        // Brazilian numbers
        if (user.number.startsWith('55')) {
          const numberWithDigit =
            user.number.slice(4, 5) === '9' && user.number.length === 13
              ? user.number
              : `${user.number.slice(0, 4)}9${user.number.slice(4)}`;
          const numberWithoutDigit =
            user.number.length === 12 ? user.number : user.number.slice(0, 4) + user.number.slice(5);

          numberVerified = verify.find(
            (v) => v.jid === `${numberWithDigit}@s.whatsapp.net` || v.jid === `${numberWithoutDigit}@s.whatsapp.net`,
          );
        }

        // Mexican/Argentina numbers
        // Ref: https://faq.whatsapp.com/1294841057948784
        if (!numberVerified && (user.number.startsWith('52') || user.number.startsWith('54'))) {
          let prefix = '';
          if (user.number.startsWith('52')) {
            prefix = '1';
          }
          if (user.number.startsWith('54')) {
            prefix = '9';
          }

          const numberWithDigit =
            user.number.slice(2, 3) === prefix && user.number.length === 13
              ? user.number
              : `${user.number.slice(0, 2)}${prefix}${user.number.slice(2)}`;
          const numberWithoutDigit =
            user.number.length === 12 ? user.number : user.number.slice(0, 2) + user.number.slice(3);

          numberVerified = verify.find(
            (v) => v.jid === `${numberWithDigit}@s.whatsapp.net` || v.jid === `${numberWithoutDigit}@s.whatsapp.net`,
          );
        }

        if (!numberVerified) {
          numberVerified = verify.find((v) => v.jid === user.jid);
        }

        const numberJid = numberVerified?.jid || user.jid;

        return new OnWhatsAppDto(
          numberJid,
          !!numberVerified?.exists,
          user.number,
          contacts.find((c) => c.remoteJid === numberJid)?.pushName,
          undefined,
        );
      }),
    );

    // Combine results
    onWhatsapp.push(...verifiedUsers);

    // TODO: Save only numbers that were not already cached.
    const numbersToCache = onWhatsapp.filter((user) => {
      // Verifica se estava no cache usando jidOptions
      const cached = cachedNumbers?.find((cached) => cached.jidOptions.includes(user.jid.replace('+', '')));
      return !cached;
    });

    if (numbersToCache.length > 0) {
      this.logger.verbose(`Saving ${numbersToCache.length} numbers to the cache`);
      await saveOnWhatsappCache(
        numbersToCache.map((user) => ({
          remoteJid: user.jid,
          lid: user.lid?.endsWith('@lid') ? user.lid : undefined,
          exists: user.exists,
        })),
        this.instanceId,
      );
    }

    return onWhatsapp;
  }

  public async markMessageAsRead(data: ReadMessageDto) {
    try {
      const keys: proto.IMessageKey[] = [];
      data.readMessages.forEach((read) => {
        if (isJidGroup(read.remoteJid) || isPnUser(read.remoteJid)) {
          keys.push({ remoteJid: read.remoteJid, fromMe: read.fromMe, id: read.id });
        }
      });
      await this.client.readMessages(keys);
      return { message: 'Read messages', read: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Read messages fail', error.toString());
    }
  }

  public async getLastMessage(number: string) {
    const where: any = { key: { remoteJid: number }, instanceId: this.instance.id };

    const messages = await this.prismaRepository.message.findMany({
      where,
      orderBy: { messageTimestamp: 'desc' },
      take: 1,
    });

    if (messages.length === 0) {
      throw new NotFoundException('Messages not found');
    }

    let lastMessage = messages.pop();

    for (const message of messages) {
      if (message.messageTimestamp >= lastMessage.messageTimestamp) {
        lastMessage = message;
      }
    }

    return lastMessage as unknown as LastMessage;
  }

  public async archiveChat(data: ArchiveChatDto) {
    try {
      let last_message = data.lastMessage;
      let number = data.chat;

      if (!last_message && number) {
        last_message = await this.getLastMessage(number);
      } else {
        last_message = data.lastMessage;
        last_message.messageTimestamp = last_message?.messageTimestamp ?? Date.now();
        number = last_message?.key?.remoteJid;
      }

      if (!last_message || Object.keys(last_message).length === 0) {
        throw new NotFoundException('Last message not found');
      }

      await this.client.chatModify({ archive: data.archive, lastMessages: [last_message] }, createJid(number));

      return { chatId: number, archived: true };
    } catch (error) {
      throw new InternalServerErrorException({
        archived: false,
        message: ['An error occurred while archiving the chat. Open a calling.', error.toString()],
      });
    }
  }

  public async markChatUnread(data: MarkChatUnreadDto) {
    try {
      let last_message = data.lastMessage;
      let number = data.chat;

      if (!last_message && number) {
        last_message = await this.getLastMessage(number);
      } else {
        last_message = data.lastMessage;
        last_message.messageTimestamp = last_message?.messageTimestamp ?? Date.now();
        number = last_message?.key?.remoteJid;
      }

      if (!last_message || Object.keys(last_message).length === 0) {
        throw new NotFoundException('Last message not found');
      }

      await this.client.chatModify({ markRead: false, lastMessages: [last_message] }, createJid(number));

      return { chatId: number, markedChatUnread: true };
    } catch (error) {
      throw new InternalServerErrorException({
        markedChatUnread: false,
        message: ['An error occurred while marked unread the chat. Open a calling.', error.toString()],
      });
    }
  }

  public async deleteMessage(del: DeleteMessage) {
    try {
      const jidValidation = validateMessageKeyRemoteJid(del.remoteJid);
      if (jidValidation.valid === false) {
        throw new BadRequestException({
          code: jidValidation.code,
          message: jidValidation.message,
          remoteJid: del.remoteJid,
        });
      }
      const socket = this.client;
      const assertCurrentSocket = () => {
        if (this.client !== socket)
          throw new BadRequestException({
            code: 'SOCKET_REPLACED',
            message: 'Connection changed before deletion.',
            retryable: false,
          });
      };
      const jsonPath = this.configService.get<Database>('DATABASE').PROVIDER === 'mysql' ? '$.id' : ['id'];
      const candidates = await this.prismaRepository.message.findMany({
        where: {
          instanceId: this.instanceId,
          OR: [{ waMessageId: del.id }, { key: { path: jsonPath, equals: del.id } as any }],
        },
      });
      const exact = candidates.filter((row) => (row.key as MessageKeyLike)?.id === del.id);
      const storedMessage = selectArchivedMessage(exact, this.instanceId, {
        id: del.id,
        remoteJid: del.remoteJid,
        participant: del.participant,
      });
      if (exact.length && !storedMessage) {
        throw new BadRequestException({
          code: 'MESSAGE_IDENTITY_MISMATCH',
          message: 'The original message chat or participant is mismatched or ambiguous.',
          retryable: false,
        });
      }
      const storedKey = storedMessage?.key as MessageKeyLike | undefined;

      const ownership = resolveDeleteMessageOwnership(del, storedKey, storedMessage?.participant);
      const detectedFromMe = ownership.fromMe;
      const ownershipSource = ownership.source;
      const deleteKey = buildDeleteMessageKey(
        { ...del, fromMe: detectedFromMe },
        storedKey ? { ...storedKey, fromMe: detectedFromMe } : null,
        storedMessage?.participant,
      );
      if (!deleteKey.remoteJid) {
        throw new BadRequestException({
          code: 'DELETE_REMOTE_JID_REQUIRED',
          message: 'The original WhatsApp chat JID is required to delete a message.',
        });
      }
      const deletingAnotherUsersMessage = deleteKey.fromMe === false;
      const target = detectedFromMe ? 'CONNECTED_ACCOUNT_MESSAGE' : 'OTHER_PARTICIPANT_MESSAGE';

      const persistDeletedMessage = async (scope: 'EVERYONE' | 'ME', responseKey = deleteKey) => {
        if (!storedMessage) return;
        const isLogicalDeleted = configService.get<Database>('DATABASE').DELETE_DATA.LOGICAL_MESSAGE_DELETE;
        let message = storedMessage;
        if (isLogicalDeleted) {
          const existingKey = typeof message.key === 'object' && message.key !== null ? message.key : {};
          message = await this.prismaRepository.message.update({
            where: { id: message.id },
            data: { key: { ...existingKey, deleted: true, deletionScope: scope }, status: 'DELETED' },
          });
          if (this.configService.get<Database>('DATABASE').SAVE_DATA.MESSAGE_UPDATE) {
            const messageUpdate: any = {
              messageId: message.id,
              keyId: deleteKey.id,
              remoteJid: responseKey.remoteJid,
              fromMe: responseKey.fromMe,
              participant: responseKey.participant,
              status: 'DELETED',
              instanceId: this.instanceId,
            };
            await this.prismaRepository.messageUpdate.create({ data: messageUpdate });
          }
        } else {
          await this.prismaRepository.message.deleteMany({ where: { id: message.id } });
        }
        this.sendDataWebhook(Events.MESSAGES_DELETE, {
          id: message.id,
          instanceId: message.instanceId,
          key: message.key,
          messageType: message.messageType,
          status: 'DELETED',
          deletionScope: scope,
          source: message.source,
          messageTimestamp: message.messageTimestamp,
          pushName: message.pushName,
          participant: message.participant,
          message: message.message,
        });
      };

      const persistAcceptedDeletion = async (scope: 'EVERYONE' | 'ME') => {
        try {
          await persistDeletedMessage(scope);
          return undefined;
        } catch {
          this.logger.warn('Accepted deletion could not be persisted locally; reconcile before retrying');
          return 'Deletion accepted by WhatsApp; local archive update failed.';
        }
      };

      const deleteForMe = async (
        fallbackReason?:
          | 'INCOMING_DIRECT_MESSAGE'
          | 'GROUP_ADMIN_REQUIRED'
          | 'GROUP_PARTICIPANT_REQUIRED'
          | 'EVERYONE_NOT_CONFIRMED',
        everyoneAttempted = false,
      ) => {
        const rawTimestamp = del.messageTimestamp ?? storedMessage?.messageTimestamp;
        const numericTimestamp = Number(rawTimestamp);
        if (!Number.isFinite(numericTimestamp) || numericTimestamp <= 0) {
          throw new BadRequestException({
            code: 'DELETE_FOR_ME_TIMESTAMP_REQUIRED',
            message:
              'Delete for me requires the original messageTimestamp. Enable message storage or send messageTimestamp from the messages.upsert webhook.',
            id: del.id,
            remoteJid: del.remoteJid,
          });
        }
        const timestampSeconds = Math.floor(
          numericTimestamp > 10_000_000_000 ? numericTimestamp / 1000 : numericTimestamp,
        );
        assertCurrentSocket();
        await socket.chatModify(
          {
            deleteForMe: {
              deleteMedia: del.deleteMedia ?? true,
              key: deleteKey,
              timestamp: timestampSeconds,
            },
          },
          deleteKey.remoteJid,
        );
        const archiveWarning = await persistAcceptedDeletion('ME');
        return {
          key: deleteKey,
          status: 'APP_STATE_PATCH_ACCEPTED',
          deletion: {
            requestedMessageId: del.id,
            scope: 'ME',
            target,
            ownershipSource,
            ...(fallbackReason ? { fallbackReason } : {}),
            submitted: true,
            appStatePatchAccepted: true,
            serverAcknowledged: false,
            everyoneAttempted,
            everyoneConfirmed: false,
            status: 'APP_STATE_PATCH_ACCEPTED',
            ...(archiveWarning ? { archiveWarning } : {}),
          },
        };
      };

      let connectedAccountIsGroupAdmin: boolean | undefined;
      if (deletingAnotherUsersMessage && isJidGroup(deleteKey.remoteJid)) {
        try {
          const metadata = await socket.groupMetadata(deleteKey.remoteJid);
          const ownJids = [this.instance.wuid, socket.user?.id, socket.user?.lid]
            .filter(Boolean)
            .map((jid) => jidNormalizedUser(jid));
          const ownParticipant = metadata.participants.find((candidate) =>
            [candidate.id, candidate.lid, candidate.phoneNumber]
              .filter(Boolean)
              .map((jid) => jidNormalizedUser(jid))
              .some((jid) => ownJids.includes(jid)),
          );
          if (ownParticipant) {
            connectedAccountIsGroupAdmin = Boolean(
              ownParticipant.isAdmin || ownParticipant.isSuperAdmin || ownParticipant.admin,
            );
          }
        } catch (error) {
          this.logger.warn(
            `Could not verify group-admin permissions before deleting message ${del.id}: ${error?.message ?? error}`,
          );
        }
      }

      const scopeResolution = resolveMaximumDeleteScope(
        detectedFromMe,
        isJidGroup(deleteKey.remoteJid),
        connectedAccountIsGroupAdmin,
      );
      if (scopeResolution.scope === 'ME') return deleteForMe(scopeResolution.fallbackReason);
      if (deletingAnotherUsersMessage && !deleteKey.participant) {
        return deleteForMe('GROUP_PARTICIPANT_REQUIRED');
      }

      assertCurrentSocket();
      const revokeMessageId = generateMessageIDV2(socket.user?.id);
      const ackChats = [deleteKey.remoteJid];
      if (!isJidGroup(deleteKey.remoteJid) && storedMessage) {
        for (const jid of [storedKey?.remoteJidAlt, storedMessage.remoteJid, storedMessage.remoteJidAlt]) {
          if (jid && (isPnUser(jid) || jid.endsWith('@lid'))) ackChats.push(jid);
        }
      }
      let observer: ReturnType<typeof observeRevokeAck>;
      let response;
      let acknowledgement: RevokeAckOutcome;
      try {
        response = await this.runNativeTransport(socket, () => {
          observer = observeRevokeAck(
            socket,
            revokeMessageId,
            ackChats,
            deletingAnotherUsersMessage && isJidGroup(deleteKey.remoteJid) ? '8' : '7',
            { serverAck: WAMessageStatus.SERVER_ACK, deliveryAck: WAMessageStatus.DELIVERY_ACK },
          );
          return socket.sendMessage(deleteKey.remoteJid, { delete: deleteKey }, { messageId: revokeMessageId });
        });
        acknowledgement = await observer.wait(10_000);
      } catch (error) {
        if (error instanceof SendBusyError)
          throw new TooManyRequestsException({ code: error.code, retryAfterSeconds: 1 });
        observer?.cancel();
        acknowledgement = observer ? await observer.wait(0) : { kind: 'unknown' };
      } finally {
        observer?.cancel();
      }
      if (acknowledgement.kind === 'rejected') {
        throw new BadRequestException({
          code: 'revoke_rejected',
          message: 'WhatsApp rejected the revoke; inspect the original message before any retry.',
          retryable: false,
        });
      }
      if (acknowledgement.kind !== 'accepted') {
        throw new BadRequestException({
          code: DELIVERY_UNKNOWN,
          message: 'Revoke acknowledgement was not received; inspect the original message before retrying.',
          retryable: false,
        });
      }
      const acknowledgedStatus = acknowledgement.status;
      const archiveWarning = await persistAcceptedDeletion('EVERYONE');

      return {
        ...response,
        status: acknowledgedStatus ?? WAMessageStatus.SERVER_ACK,
        deletion: {
          requestedMessageId: del.id,
          scope: 'EVERYONE',
          target,
          ownershipSource,
          submitted: true,
          appStatePatchAccepted: false,
          serverAcknowledged: true,
          everyoneAttempted: true,
          everyoneConfirmed: true,
          status: status[acknowledgedStatus ?? WAMessageStatus.SERVER_ACK],
          ...(archiveWarning ? { archiveWarning } : {}),
        },
      };
    } catch (error) {
      if (error?.status) throw error;
      throw new InternalServerErrorException('Error while deleting message', error?.toString());
    }
  }

  public async mapMediaType(mediaType) {
    const map = {
      imageMessage: 'image',
      videoMessage: 'video',
      documentMessage: 'document',
      stickerMessage: 'sticker',
      audioMessage: 'audio',
      ptvMessage: 'video',
    };
    return map[mediaType] || null;
  }

  public async getBase64FromMediaMessage(data: getBase64FromMediaMessageDto, getBuffer = false) {
    const m = data?.message;
    if (!m?.key?.id) throw new BadRequestException('Message key is required');
    const archived = getBuffer ? undefined : ((await this.getMessage(m.key, true, true)) as proto.IWebMessageInfo);
    if (isArchivedMessageDeleted(archived as any)) throw new BadRequestException('Original message was deleted');
    try {
      const convertToMp4 = data?.convertToMp4 ?? false;
      const trusted = Boolean(getBuffer && m.message) || Boolean(archived);
      // Raw client payloads may still be downloaded but cannot request a peer reupload.
      const source = archived ?? (m.message ? m : undefined);
      const msg = source ? structuredClone(source) : undefined;

      if (!msg) {
        throw 'Message not found';
      }

      for (const subtype of MessageSubtype) {
        if (msg.message[subtype]) {
          msg.message = msg.message[subtype].message;
        }
      }

      if ('messageContextInfo' in msg.message && Object.keys(msg.message).length === 1) {
        this.logger.verbose('Message contains only messageContextInfo, skipping media processing');
        return null;
      }

      let mediaMessage: any;
      let mediaType: string;

      if (msg.message?.templateMessage) {
        const template =
          msg.message.templateMessage.hydratedTemplate || msg.message.templateMessage.hydratedFourRowTemplate;

        for (const type of TypeMediaMessage) {
          if (template[type]) {
            mediaMessage = template[type];
            mediaType = type;
            msg.message = { [type]: { ...template[type], url: template[type].staticUrl } };
            break;
          }
        }

        if (!mediaMessage) {
          throw 'Template message does not contain a supported media type';
        }
      } else {
        for (const type of TypeMediaMessage) {
          mediaMessage = msg.message[type];
          if (mediaMessage) {
            mediaType = type;
            break;
          }
        }

        if (!mediaMessage) {
          throw 'The message is not of the media type';
        }
      }

      const selectedMedia = msg.message[mediaType];
      if (selectedMedia?.mediaKey != null) selectedMedia.mediaKey = hydrateMediaBytes(selectedMedia.mediaKey);
      const socket = this.client;
      let requestedReupload = false;
      const buffer = await boundedMediaRead((signal) =>
        downloadMediaMessage(
          { key: msg.key, message: msg.message },
          'buffer',
          { options: { signal } },
          trusted
            ? {
                logger: P({ level: 'silent' }) as any,
                reuploadRequest: async (message) => {
                  if (signal.aborted || requestedReupload || socket !== this.client || this.endSession) {
                    throw new Error('Media reupload unavailable');
                  }
                  requestedReupload = true;
                  const result = await (archived
                    ? coalesceArchivedReupload(this, socket, msg.key, () => socket.updateMediaMessage(message))
                    : socket.updateMediaMessage(message));
                  if (signal.aborted || socket !== this.client || this.endSession) {
                    throw new Error('Media reupload unavailable');
                  }
                  return result;
                },
              }
            : undefined,
        ),
      );
      const typeMessage = getContentType(msg.message);

      const ext = mimeTypes.extension(mediaMessage?.['mimetype']);
      const fileName = mediaMessage?.['fileName'] || `${msg.key.id}.${ext}` || `${v4()}.${ext}`;

      if (convertToMp4 && typeMessage === 'audioMessage') {
        try {
          const convert = await this.processAudioMp4(buffer.toString('base64'));

          if (Buffer.isBuffer(convert)) {
            const result = {
              mediaType,
              fileName,
              caption: mediaMessage['caption'],
              size: {
                fileLength: mediaMessage['fileLength'],
                height: mediaMessage['height'],
                width: mediaMessage['width'],
              },
              mimetype: 'audio/mp4',
              base64: convert.toString('base64'),
              buffer: getBuffer ? convert : null,
            };

            return result;
          }
        } catch (error) {
          this.logger.error('Error converting audio to mp4:');
          this.logger.error(error);
          throw new BadRequestException('Failed to convert audio to MP4');
        }
      }

      return {
        mediaType,
        fileName,
        caption: mediaMessage['caption'],
        size: { fileLength: mediaMessage['fileLength'], height: mediaMessage['height'], width: mediaMessage['width'] },
        mimetype: mediaMessage['mimetype'],
        base64: buffer.toString('base64'),
        buffer: getBuffer ? buffer : null,
      };
    } catch {
      this.logger.warn('Media download or conversion failed');
      throw new BadRequestException('Media download or conversion failed');
    }
  }

  public async fetchPrivacySettings() {
    const privacy = await this.client.fetchPrivacySettings();

    return {
      readreceipts: privacy.readreceipts,
      profile: privacy.profile,
      status: privacy.status,
      online: privacy.online,
      last: privacy.last,
      groupadd: privacy.groupadd,
    };
  }

  public async updatePrivacySettings(settings: PrivacySettingDto) {
    try {
      await this.client.updateReadReceiptsPrivacy(settings.readreceipts);
      await this.client.updateProfilePicturePrivacy(settings.profile);
      await this.client.updateStatusPrivacy(settings.status);
      await this.client.updateOnlinePrivacy(settings.online);
      await this.client.updateLastSeenPrivacy(settings.last);
      await this.client.updateGroupsAddPrivacy(settings.groupadd);

      void this.reloadConnection().catch(() => this.logger.warn('Profile or privacy reload failed'));

      return {
        update: 'success',
        data: {
          readreceipts: settings.readreceipts,
          profile: settings.profile,
          status: settings.status,
          online: settings.online,
          last: settings.last,
          groupadd: settings.groupadd,
        },
      };
    } catch (error) {
      throw new InternalServerErrorException('Error updating privacy settings', error.toString());
    }
  }

  public async fetchBusinessProfile(
    number: string,
    forceLive = false,
    assertActive?: () => void,
  ): Promise<NumberBusiness> {
    try {
      const jid = number ? createJid(number) : this.instance.wuid;

      assertActive?.();
      const profile = await this.client.getBusinessProfile(jid);
      assertActive?.();

      if (!profile) {
        const info = await this.whatsappNumber({ numbers: [jid] }, forceLive);
        assertActive?.();

        return { isBusiness: false, message: 'Not is business profile', ...info?.shift() };
      }

      return { isBusiness: true, ...profile };
    } catch (error) {
      throw new InternalServerErrorException('Error updating profile name', error.toString());
    }
  }

  public async updateProfileName(name: string) {
    try {
      await this.client.updateProfileName(name);

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error updating profile name', error.toString());
    }
  }

  public async updateProfileStatus(status: string) {
    try {
      await this.client.updateProfileStatus(status);

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error updating profile status', error.toString());
    }
  }

  public async updateProfilePicture(picture: string) {
    try {
      let pic: WAMediaUpload;
      if (isURL(picture)) {
        const timestamp = new Date().getTime();
        const parsedURL = new URL(picture);
        parsedURL.searchParams.set('timestamp', timestamp.toString());
        const url = parsedURL.toString();

        let config: any = { responseType: 'arraybuffer' };

        if (this.localProxy?.enabled) {
          config = {
            ...config,
            httpsAgent: makeProxyAgent({
              host: this.localProxy.host,
              port: this.localProxy.port,
              protocol: this.localProxy.protocol,
              username: this.localProxy.username,
              password: this.localProxy.password,
            }),
          };
        }

        pic = (await axios.get(url, config)).data;
      } else if (isBase64(picture)) {
        pic = Buffer.from(picture, 'base64');
      } else {
        throw new BadRequestException('"profilePicture" must be a url or a base64');
      }

      await this.client.updateProfilePicture(this.instance.wuid, pic);

      void this.reloadConnection().catch(() => this.logger.warn('Profile or privacy reload failed'));

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error updating profile picture', error.toString());
    }
  }

  public async removeProfilePicture() {
    try {
      await this.client.removeProfilePicture(this.instance.wuid);

      void this.reloadConnection().catch(() => this.logger.warn('Profile or privacy reload failed'));

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error removing profile picture', error.toString());
    }
  }

  public async blockUser(data: BlockUserDto) {
    try {
      const { number } = data;

      const isWA = (await this.whatsappNumber({ numbers: [number] }))?.shift();

      if (!isWA.exists && !isJidGroup(isWA.jid) && !isWA.jid.includes('@broadcast')) {
        throw new BadRequestException(isWA);
      }

      const sender = isWA.jid;

      await this.client.updateBlockStatus(sender, data.status);

      return { block: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error blocking user', error.toString());
    }
  }

  private async formatUpdateMessage(data: UpdateMessageDto) {
    try {
      if (!this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE) {
        return data;
      }

      const msg: any = await this.getMessage(data.key, true);

      if (msg?.messageType === 'conversation' || msg?.messageType === 'extendedTextMessage') {
        return { text: data.text };
      }

      if (msg?.messageType === 'imageMessage') {
        return { image: msg?.message?.imageMessage, caption: data.text };
      }

      if (msg?.messageType === 'videoMessage') {
        return { video: msg?.message?.videoMessage, caption: data.text };
      }

      return null;
    } catch (error) {
      this.logger.error(error);
      throw new BadRequestException(error.toString());
    }
  }

  public async updateMessage(data: UpdateMessageDto) {
    const jid = createJid(data.number);

    const options = await this.formatUpdateMessage(data);

    if (!options) {
      this.logger.error('Message not compatible');
      throw new BadRequestException('Message not compatible');
    }

    try {
      const oldMessage: any = await this.getMessage(data.key, true);
      if (this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE) {
        if (!oldMessage) throw new NotFoundException('Message not found');
        if (oldMessage?.key?.remoteJid !== jid) {
          throw new BadRequestException('RemoteJid does not match');
        }
        if (oldMessage?.messageTimestamp > Date.now() + 900000) {
          // 15 minutes in milliseconds
          throw new BadRequestException('Message is older than 15 minutes');
        }
      }

      const messageSent = await this.sendBaileysMessage(jid, { ...(options as any), edit: data.key });
      if (messageSent) {
        const editedMessage =
          messageSent?.message?.protocolMessage || messageSent?.message?.editedMessage?.message?.protocolMessage;

        if (editedMessage) {
          this.sendDataWebhook(Events.SEND_MESSAGE_UPDATE, editedMessage);
          if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled)
            this.chatwootService.eventWhatsapp(
              'send.message.update',
              { instanceName: this.instance.name, instanceId: this.instance.id },
              editedMessage,
            );

          const messageId = messageSent.message?.protocolMessage?.key?.id;
          if (messageId && this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE) {
            let message = await this.prismaRepository.message.findFirst({
              where: await this.prismaRepository.messageKeyWhere(this.instanceId, 'id', messageId, { first: true }),
            });
            if (!message) throw new NotFoundException('Message not found');

            if (!(message.key.valueOf() as any).fromMe) {
              throw new BadRequestException('You cannot edit others messages');
            }
            if ((message.key.valueOf() as any)?.deleted) {
              throw new BadRequestException('You cannot edit deleted messages');
            }

            if (oldMessage.messageType === 'conversation' || oldMessage.messageType === 'extendedTextMessage') {
              oldMessage.message.conversation = data.text;
            } else {
              oldMessage.message[oldMessage.messageType].caption = data.text;
            }
            message = await this.prismaRepository.message.update({
              where: { id: message.id },
              data: {
                message: oldMessage.message,
                status: 'EDITED',
                messageTimestamp: Math.floor(Date.now() / 1000), // Convert to int32 by dividing by 1000 to get seconds
              },
            });

            if (this.configService.get<Database>('DATABASE').SAVE_DATA.MESSAGE_UPDATE) {
              const messageUpdate: any = {
                messageId: message.id,
                keyId: messageId,
                remoteJid: messageSent.key.remoteJid,
                fromMe: messageSent.key.fromMe,
                participant: messageSent.key?.participant,
                status: 'EDITED',
                instanceId: this.instanceId,
              };
              await this.prismaRepository.messageUpdate.create({ data: messageUpdate });
            }
          }
        }
      }

      return messageSent;
    } catch (error) {
      this.logger.error(error);
      throw error;
    }
  }

  public async fetchLabels(): Promise<LabelDto[]> {
    const labels = await this.prismaRepository.label.findMany({ where: { instanceId: this.instanceId } });

    return labels.map((label) => ({
      color: label.color,
      name: label.name,
      id: label.labelId,
      predefinedId: label.predefinedId,
    }));
  }

  public async handleLabel(data: HandleLabelDto) {
    const whatsappContact = await this.whatsappNumber({ numbers: [data.number] });
    if (whatsappContact.length === 0) {
      throw new NotFoundException('Number not found');
    }
    const contact = whatsappContact[0];
    if (!contact.exists) {
      throw new NotFoundException('Number is not on WhatsApp');
    }

    try {
      if (data.action === 'add') {
        await this.client.addChatLabel(contact.jid, data.labelId);
        await this.addLabel(data.labelId, this.instanceId, contact.jid);

        return { numberJid: contact.jid, labelId: data.labelId, add: true };
      }
      if (data.action === 'remove') {
        await this.client.removeChatLabel(contact.jid, data.labelId);
        await this.removeLabel(data.labelId, this.instanceId, contact.jid);

        return { numberJid: contact.jid, labelId: data.labelId, remove: true };
      }
    } catch (error) {
      throw new BadRequestException(`Unable to ${data.action} label to chat`, error.toString());
    }
  }

  // Group
  private async updateGroupMetadataCache(groupJid: string) {
    try {
      const socket = this.client;
      const owner = socket?.user?.id ? jidNormalizedUser(socket.user.id) : '';
      const generation = this.sendReadinessGeneration;
      const instanceId = this.instanceId;
      const lid = (socket?.user as { lid?: string } | undefined)?.lid;
      const reviewed = BAILEYS_VERSION === TARGET_NATIVE_BAILEYS_VERSION;
      const scope = reviewed ? this.storedReceiptScope(socket, generation) : undefined;
      const current = () =>
        socket === this.client &&
        !this.endSession &&
        !this.nativeStopping &&
        (!reviewed ||
          (generation === this.sendReadinessGeneration &&
            instanceId === this.instanceId &&
            (socket?.user?.id ? jidNormalizedUser(socket.user.id) : '') === owner &&
            (socket?.user as { lid?: string } | undefined)?.lid === lid));
      const meta = await socket.groupMetadata(groupJid);
      if (!current()) return null;

      const cacheConf = this.configService.get<CacheConf>('CACHE');

      if ((cacheConf?.REDIS?.ENABLED && cacheConf?.REDIS?.URI !== '') || cacheConf?.LOCAL?.ENABLED) {
        // Only a physically current reviewed owner observation may mint the
        // new marker. Older/unproven cache entries keep their existing data
        // shape but cannot authorize a community-counts parent query.
        if (!current()) return null;
        this.logger.verbose(`Updating cache for group: ${groupJid}`);
        if (!current()) return null;
        const verified =
          reviewed &&
          scope?.ownerJid === owner &&
          meta?.id === groupJid &&
          sameStoredReceiptScope(scope, this.storedReceiptScope(socket, generation)) &&
          typeof this.groupCacheAuthorityNonce === 'string' &&
          this.groupCacheAuthorityNonce.length > 0;
        await groupMetadataCache.set(scopedGroupCacheKey(this.instanceId, groupJid), {
          timestamp: Date.now(),
          owner,
          data: meta,
          ...(verified
            ? {
                nativeOwnerScope: {
                  nonce: this.groupCacheAuthorityNonce,
                  generation,
                  instanceId,
                  ownerJid: owner,
                  selfLid: typeof lid === 'string' ? lid : null,
                },
              }
            : {}),
        });
      }

      return meta;
    } catch (error) {
      this.logger.error(error);
      return null;
    }
  }

  private getGroupMetadataCache = async (groupJid: string) => {
    if (!isJidGroup(groupJid)) return null;

    const cacheConf = this.configService.get<CacheConf>('CACHE');

    if ((cacheConf?.REDIS?.ENABLED && cacheConf?.REDIS?.URI !== '') || cacheConf?.LOCAL?.ENABLED) {
      const cacheKey = scopedGroupCacheKey(this.instanceId, groupJid);
      if (await groupMetadataCache?.has(cacheKey)) {
        const meta = await groupMetadataCache.get(cacheKey);
        if (meta?.data && Date.now() - meta.timestamp <= 3600000) return meta.data;
        await groupMetadataCache.delete(cacheKey);
        return await this.updateGroupMetadataCache(groupJid);
      }

      console.log(`Cache request for group: ${groupJid} - not found`);
      return await this.updateGroupMetadataCache(groupJid);
    }

    return await this.findGroup({ groupJid }, 'inner');
  };

  public async createGroup(create: CreateGroupDto) {
    try {
      const participants = (await this.whatsappNumber({ numbers: create.participants }))
        .filter((participant) => participant.exists)
        .map((participant) => participant.jid);
      const { id } = await this.client.groupCreate(create.subject, participants);

      if (create?.description) {
        await this.client.groupUpdateDescription(id, create.description);
      }

      if (create?.promoteParticipants) {
        await this.updateGParticipant({ groupJid: id, action: 'promote', participants: participants });
      }

      const group = await this.client.groupMetadata(id);

      return group;
    } catch (error) {
      this.logger.error(error);
      throw new InternalServerErrorException('Error creating group', error.toString());
    }
  }

  public async updateGroupPicture(picture: GroupPictureDto) {
    try {
      let pic: WAMediaUpload;
      if (isURL(picture.image)) {
        const timestamp = new Date().getTime();
        const parsedURL = new URL(picture.image);
        parsedURL.searchParams.set('timestamp', timestamp.toString());
        const url = parsedURL.toString();

        let config: any = { responseType: 'arraybuffer' };

        if (this.localProxy?.enabled) {
          config = {
            ...config,
            httpsAgent: makeProxyAgent({
              host: this.localProxy.host,
              port: this.localProxy.port,
              protocol: this.localProxy.protocol,
              username: this.localProxy.username,
              password: this.localProxy.password,
            }),
          };
        }

        pic = (await axios.get(url, config)).data;
      } else if (isBase64(picture.image)) {
        pic = Buffer.from(picture.image, 'base64');
      } else {
        throw new BadRequestException('"profilePicture" must be a url or a base64');
      }
      await this.client.updateProfilePicture(picture.groupJid, pic);

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error update group picture', error.toString());
    }
  }

  public async updateGroupSubject(data: GroupSubjectDto) {
    try {
      await this.client.groupUpdateSubject(data.groupJid, data.subject);

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error updating group subject', error.toString());
    }
  }

  public async updateGroupDescription(data: GroupDescriptionDto) {
    try {
      await this.client.groupUpdateDescription(data.groupJid, data.description);

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error updating group description', error.toString());
    }
  }

  public async findGroup(id: GroupJid, reply: 'inner' | 'out' = 'out') {
    try {
      const group = await this.client.groupMetadata(id.groupJid);

      if (!group) {
        this.logger.error('Group not found');
        return null;
      }

      const picture = await this.profilePicture(group.id).catch(() => ({ profilePictureUrl: null }));

      return {
        id: group.id,
        subject: group.subject,
        subjectOwner: group.subjectOwner,
        subjectTime: group.subjectTime,
        pictureUrl: picture.profilePictureUrl,
        size: group.participants.length,
        creation: group.creation,
        owner: group.owner,
        desc: group.desc,
        descId: group.descId,
        restrict: group.restrict,
        announce: group.announce,
        participants: group.participants,
        isCommunity: group.isCommunity,
        isCommunityAnnounce: group.isCommunityAnnounce,
        linkedParent: group.linkedParent,
      };
    } catch (error) {
      if (reply === 'inner') {
        return;
      }
      throw new NotFoundException('Error fetching group', error.toString());
    }
  }

  public async fetchAllGroups(getParticipants: GetParticipant) {
    const fetch = Object.values(await this?.client?.groupFetchAllParticipating());

    let groups = [];
    for (const group of fetch) {
      const result = {
        id: group.id,
        subject: group.subject,
        subjectOwner: group.subjectOwner,
        subjectTime: group.subjectTime,
        // Group metadata has no picture URL. Avoid one extra WhatsApp request
        // per group; clients can request a picture explicitly when needed.
        pictureUrl: null,
        size: group.participants.length,
        creation: group.creation,
        owner: group.owner,
        desc: group.desc,
        descId: group.descId,
        restrict: group.restrict,
        announce: group.announce,
        isCommunity: group.isCommunity,
        isCommunityAnnounce: group.isCommunityAnnounce,
        linkedParent: group.linkedParent,
      };

      if (String(getParticipants.getParticipants) === 'true') {
        result['participants'] = group.participants;
      }

      groups = [...groups, result];
    }

    return groups;
  }

  public async inviteCode(id: GroupJid) {
    try {
      const code = await this.client.groupInviteCode(id.groupJid);
      return { inviteUrl: `https://chat.whatsapp.com/${code}`, inviteCode: code };
    } catch (error) {
      throw new NotFoundException('No invite code', error.toString());
    }
  }

  public async inviteInfo(id: GroupInvite) {
    try {
      return await this.client.groupGetInviteInfo(id.inviteCode);
    } catch {
      throw new NotFoundException('No invite info', id.inviteCode);
    }
  }

  public async sendInvite(id: GroupSendInvite) {
    try {
      const inviteCode = await this.inviteCode({ groupJid: id.groupJid });

      const inviteUrl = inviteCode.inviteUrl;

      const numbers = id.numbers.map((number) => createJid(number));
      const description = id.description ?? '';

      const msg = `${description}\n\n${inviteUrl}`;

      const message = { conversation: msg };

      for await (const number of numbers) {
        await this.sendMessageWithTyping(number, message);
      }

      return { send: true, inviteUrl };
    } catch {
      throw new NotFoundException('No send invite');
    }
  }

  public async acceptInviteCode(id: AcceptGroupInvite) {
    try {
      const groupJid = await this.client.groupAcceptInvite(id.inviteCode);
      return { accepted: true, groupJid: groupJid };
    } catch (error) {
      throw new NotFoundException('Accept invite error', error.toString());
    }
  }

  public async revokeInviteCode(id: GroupJid) {
    try {
      const inviteCode = await this.client.groupRevokeInvite(id.groupJid);
      return { revoked: true, inviteCode };
    } catch (error) {
      throw new NotFoundException('Revoke error', error.toString());
    }
  }

  public async findParticipants(id: GroupJid) {
    try {
      const participants = (await this.client.groupMetadata(id.groupJid)).participants;
      const contacts = await this.prismaRepository.contact.findMany({
        where: { instanceId: this.instanceId, remoteJid: { in: participants.map((p) => p.id) } },
      });
      const parsedParticipants = participants.map((participant) => {
        const contact = contacts.find((c) => c.remoteJid === participant.id);
        return {
          ...participant,
          name: participant.name ?? contact?.pushName,
          imgUrl: participant.imgUrl ?? contact?.profilePicUrl,
        };
      });

      const usersContacts = parsedParticipants.filter((c) => c.id.includes('@s.whatsapp'));
      if (usersContacts) {
        await saveOnWhatsappCache(
          usersContacts.map((c) => ({ remoteJid: c.id })),
          this.instanceId,
        );
      }

      return { participants: parsedParticipants };
    } catch (error) {
      console.error(error);
      throw new NotFoundException('No participants', error.toString());
    }
  }

  private async mutateGroupParticipants(
    socket: WASocket,
    method: 'groupParticipantsUpdate' | 'groupRequestParticipantsUpdate',
    groupJid: string,
    participants: string[],
    action: string,
  ) {
    const current = () => {
      if (!socket || socket !== this.client || this.endSession || this.nativeStopping)
        throw new Error('Socket changed or stopping during group participant resolution');
    };
    current();
    const owner = socket.user?.id ? jidNormalizedUser(socket.user.id) : '';
    if (!owner) throw new Error('Connected account required for group participant mutation');
    if (!isJidGroup(groupJid) || !Array.isArray(participants) || !participants.length)
      throw new Error('Group JID and participant list required');
    const actions =
      method === 'groupParticipantsUpdate' ? ['add', 'remove', 'promote', 'demote', 'modify'] : ['approve', 'reject'];
    if (!actions.includes(action)) throw new Error('Invalid group participant action');
    const cacheKey = scopedGroupCacheKey(this.instanceId, groupJid);
    const cached = await groupMetadataCache?.get(cacheKey).catch(() => undefined);
    current();
    const meta =
      cached?.data?.id === groupJid &&
      cached.owner === owner &&
      Date.now() - cached.timestamp <= 3600000 &&
      ['lid', 'pn'].includes(cached.data.addressingMode)
        ? cached.data
        : await socket.groupMetadata(groupJid);
    current();
    if (meta?.id !== groupJid) throw new Error('Group metadata identity mismatch');
    const mapped = await resolveGroupParticipantAddresses(
      participants,
      meta,
      async (jid, mode) => {
        current();
        const store = socket.signalRepository.lidMapping;
        const result = mode === 'lid' ? await store.getLIDForPN(jid) : await store.getPNForLID(jid);
        current();
        return result;
      },
      method === 'groupRequestParticipantsUpdate',
    );
    current();
    if (!socket.user?.id || jidNormalizedUser(socket.user.id) !== owner)
      throw new Error('Connected account changed during group participant resolution');
    const result =
      method === 'groupParticipantsUpdate'
        ? await socket.groupParticipantsUpdate(groupJid, mapped, action as ParticipantAction)
        : await socket.groupRequestParticipantsUpdate(groupJid, mapped, action as 'approve' | 'reject');
    try {
      await groupMetadataCache?.delete(cacheKey);
    } catch {
      this.logger.warn('Accepted group participant mutation; local metadata cache invalidation failed');
    }
    return result;
  }

  public async updateGParticipant(update: GroupUpdateParticipantDto) {
    try {
      const participants = update.participants.map((p) => createJid(p));
      const updateParticipants = await this.mutateGroupParticipants(
        this.client,
        'groupParticipantsUpdate',
        update.groupJid,
        participants,
        update.action,
      );
      return { updateParticipants: updateParticipants };
    } catch (error) {
      throw new BadRequestException('Error updating participants', error.toString());
    }
  }

  public async updateGSetting(update: GroupUpdateSettingDto) {
    try {
      const updateSetting = await this.client.groupSettingUpdate(update.groupJid, update.action);
      return { updateSetting: updateSetting };
    } catch (error) {
      throw new BadRequestException('Error updating setting', error.toString());
    }
  }

  public async toggleEphemeral(update: GroupToggleEphemeralDto) {
    try {
      await this.client.groupToggleEphemeral(update.groupJid, update.expiration);
      return { success: true };
    } catch (error) {
      throw new BadRequestException('Error updating setting', error.toString());
    }
  }

  public async leaveGroup(id: GroupJid) {
    try {
      await this.client.groupLeave(id.groupJid);
      return { groupJid: id.groupJid, leave: true };
    } catch (error) {
      throw new BadRequestException('Unable to leave the group', error.toString());
    }
  }

  public async templateMessage() {
    throw new Error('Method not available in the Baileys service');
  }

  private deserializeMessageBuffers(obj: any): any {
    if (obj === null || obj === undefined) {
      return obj;
    }

    if (typeof obj === 'object' && !Array.isArray(obj) && !Buffer.isBuffer(obj)) {
      const keys = Object.keys(obj);
      const isIndexedObject = keys.every((key) => !isNaN(Number(key)));

      if (isIndexedObject && keys.length > 0) {
        const values = keys.sort((a, b) => Number(a) - Number(b)).map((key) => obj[key]);
        return new Uint8Array(values);
      }
    }

    // Is Buffer?, converter to Uint8Array
    if (Buffer.isBuffer(obj)) {
      return new Uint8Array(obj);
    }

    // Process arrays recursively
    if (Array.isArray(obj)) {
      return obj.map((item) => this.deserializeMessageBuffers(item));
    }

    // Process objects recursively
    if (typeof obj === 'object') {
      const converted: any = {};
      for (const key in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, key)) {
          converted[key] = this.deserializeMessageBuffers(obj[key]);
        }
      }
      return converted;
    }

    return obj;
  }

  // Keep the original poll wire data in the archive. Hidden-participant polls
  // must not acquire a derived per-voter projection through either event path.
  private pollCreationForProjection(message?: proto.IMessage) {
    const variants = [
      message?.pollCreationMessage,
      message?.pollCreationMessageV2,
      message?.pollCreationMessageV3,
      message?.pollCreationMessageV5,
      message?.pollCreationMessageV6,
    ].filter(Boolean);
    return variants.length === 1 && !variants[0].hideParticipantName ? variants[0] : undefined;
  }

  private isPollVoter(jid?: string) {
    return typeof jid === 'string' && /^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/.test(jid);
  }

  private pollAuthorCandidates(key?: MessageKeyLike) {
    if (!key || typeof key.fromMe !== 'boolean' || !key.remoteJid) return [];
    const candidates = key.fromMe
      ? [this.instance.wuid, this.client.user?.lid]
      : key.remoteJid.endsWith('@g.us')
        ? [key.participant, key.participantAlt]
        : [key.remoteJid, key.remoteJidAlt];
    return [...new Set(candidates.filter((id) => this.isPollVoter(id)).map((id) => jidNormalizedUser(id)))];
  }

  private pollChatMatches(parent?: MessageKeyLike, vote?: MessageKeyLike) {
    if (!parent?.remoteJid || !vote?.remoteJid) return false;
    if (parent.remoteJid.endsWith('@g.us') || vote.remoteJid.endsWith('@g.us'))
      return parent.remoteJid === vote.remoteJid;
    const chat = [parent.remoteJid, parent.remoteJidAlt].filter((id) => this.isPollVoter(id));
    return [vote.remoteJid, vote.remoteJidAlt].some((id) => this.isPollVoter(id) && chat.includes(id));
  }

  private async projectIncomingPollVote(received: proto.IWebMessageInfo, messageRaw: any) {
    if (messageRaw.messageType !== 'pollUpdateMessage') return;
    const pollUpdate = messageRaw.message?.pollUpdateMessage;
    if (!pollUpdate?.vote) return;
    const pollMessage = (await this.getMessage(pollUpdate.pollCreationMessageKey, true, true)) as proto.IWebMessageInfo;
    if (isArchivedMessageDeleted(pollMessage as any)) return;
    const creation = this.pollCreationForProjection(pollMessage?.message);
    if (!creation || !this.pollChatMatches(pollMessage?.key, received.key)) return;

    const originalMessage = messageRaw.message;
    const pollOptions = creation.options || [];
    let pollVote = pollUpdate.vote;
    const voterCandidates = this.pollAuthorCandidates(received.key);
    if (!voterCandidates.length) return;
    let successfulVoterJid = voterCandidates[0];
    const pollEncKey = hydrateArchivedMessageSecret(pollMessage.message)?.messageContextInfo?.messageSecret;
    if (pollVote.encPayload) {
      if (!(pollEncKey instanceof Uint8Array) || pollEncKey.byteLength !== 32) return;
      const uniqueCreators = this.pollAuthorCandidates(pollMessage.key);
      const uniqueVoters = voterCandidates;
      let decryptedVote;
      for (const creator of uniqueCreators) {
        for (const voter of uniqueVoters) {
          try {
            decryptedVote = decryptPollVote(pollVote, {
              pollCreatorJid: creator,
              pollMsgId: pollMessage.key.id,
              pollEncKey,
              voterJid: voter,
            } as any);
            if (decryptedVote) {
              successfulVoterJid = voter;
              break;
            }
          } catch {
            // Continue trying the established PN/LID alternatives.
          }
        }
        if (decryptedVote) break;
      }
      if (!decryptedVote) return;
      pollVote = { ...pollVote, ...decryptedVote };
    }

    if (!this.isPollVoter(successfulVoterJid) || !Array.isArray(pollVote.selectedOptions)) return;
    const selectedOptionNames = pollOptions
      .filter((option) => {
        if (typeof option.optionName !== 'string') return false;
        const hash = createHash('sha256').update(option.optionName).digest();
        return pollVote.selectedOptions.some(
          (selected) => selected instanceof Uint8Array && Buffer.compare(selected, hash) === 0,
        );
      })
      .map((option) => option.optionName);

    // Keep the legacy webhook projection, but persist the original binary vote
    // and envelope in the archive for recovery and later native aggregation.
    messageRaw.message = {
      ...originalMessage,
      pollUpdateMessage: { ...pollUpdate, vote: { ...pollVote, selectedOptions: selectedOptionNames } },
    };
    messageRaw.pollUpdates = pollOptions.map((option) => ({
      name: option.optionName,
      voters: selectedOptionNames.includes(option.optionName) ? [successfulVoterJid] : [],
    }));
    return originalMessage;
  }

  private async projectPollAggregate(canonical: MessageKeyLike, updates: any) {
    const message = (await this.getMessage(canonical, false, true)) as proto.IMessage;
    const creation = this.pollCreationForProjection(message);
    if (!creation) return undefined;
    const validHashes = new Set(
      (creation.options ?? [])
        .filter((option) => typeof option.optionName === 'string')
        .map((option) => createHash('sha256').update(option.optionName).digest('hex')),
    );
    const verified = (Array.isArray(updates) ? updates : []).flatMap((update) => {
      const key = update?.pollUpdateMessageKey as MessageKeyLike;
      if (!this.pollChatMatches(canonical, key)) return [];
      const author = this.pollAuthorCandidates(key)[0];
      if (!author || !Array.isArray(update?.vote?.selectedOptions)) return [];
      // Baileys compares byte hashes via Buffer.toString(); Uint8Array.toString()
      // produces comma-separated numbers instead. Normalize before aggregation.
      const selectedOptions = update.vote.selectedOptions
        .filter((option) => option instanceof Uint8Array && validHashes.has(Buffer.from(option).toString('hex')))
        .map((option) => Buffer.from(option));
      if (update.vote.selectedOptions.length && !selectedOptions.length) return [];
      // The native aggregate prioritizes alternate identifiers. Use only the
      // validated direction-aware author instead of an unrelated alternate.
      return [
        {
          ...update,
          vote: { ...update.vote, selectedOptions },
          pollUpdateMessageKey: {
            ...key,
            participant: author,
            participantAlt: undefined,
            remoteJidAlt: undefined,
          },
        },
      ];
    });
    const latestByVoter = new Map<string, { update: (typeof verified)[number]; timestamp: number; index: number }>();
    verified.forEach((update, index) => {
      const voter = update.pollUpdateMessageKey.participant;
      const timestamp = Number(update.senderTimestampMs);
      const time = Number.isFinite(timestamp) ? timestamp : 0;
      const previous = latestByVoter.get(voter);
      if (!previous || time > previous.timestamp || (time === previous.timestamp && index > previous.index))
        latestByVoter.set(voter, { update, timestamp: time, index });
    });
    const latest = [...latestByVoter.values()].map(({ update }) => update);
    return getAggregateVotesInPollMessage({ message, pollUpdates: latest }, this.instance.wuid).map((option) => ({
      ...option,
      voters: [...new Set(option.voters.filter((voter) => this.isPollVoter(voter)))],
    }));
  }

  private prepareMessage(message: proto.IWebMessageInfo): any {
    const contentType = getContentType(message.message);
    const contentMsg = message?.message[contentType] as any;
    const publicationKind = statusKind(message);

    const messageRaw = {
      ...(publicationKind ? { statusKind: publicationKind } : {}),
      key: message.key, // Save key exactly as it comes from Baileys
      pushName:
        message.pushName ||
        (message.key.fromMe
          ? 'You'
          : message?.participant || (message.key?.participant ? message.key.participant.split('@')[0] : null)),
      status: status[message.status],
      message: this.deserializeMessageBuffers({ ...message.message }),
      contextInfo: this.deserializeMessageBuffers(contentMsg?.contextInfo),
      messageType: contentType || 'unknown',
      messageTimestamp: Long.isLong(message.messageTimestamp)
        ? message.messageTimestamp.toNumber()
        : (message.messageTimestamp as number),
      instanceId: this.instanceId,
      source: getDevice(message.key.id),
    };

    if (!messageRaw.status && message.key.fromMe === false) {
      messageRaw.status = status[3]; // DELIVERED MESSAGE
    }

    if (messageRaw.message.extendedTextMessage) {
      messageRaw.messageType = 'conversation';
      messageRaw.message.conversation = messageRaw.message.extendedTextMessage.text;
      delete messageRaw.message.extendedTextMessage;
    }

    if (messageRaw.message.documentWithCaptionMessage) {
      messageRaw.messageType = 'documentMessage';
      messageRaw.message.documentMessage = messageRaw.message.documentWithCaptionMessage.message.documentMessage;
      delete messageRaw.message.documentWithCaptionMessage;
    }

    const quotedMessage = messageRaw?.contextInfo?.quotedMessage;
    if (quotedMessage) {
      if (quotedMessage.extendedTextMessage) {
        quotedMessage.conversation = quotedMessage.extendedTextMessage.text;
        delete quotedMessage.extendedTextMessage;
      }

      if (quotedMessage.documentWithCaptionMessage) {
        quotedMessage.documentMessage = quotedMessage.documentWithCaptionMessage.message.documentMessage;
        delete quotedMessage.documentWithCaptionMessage;
      }
    }

    return messageRaw;
  }

  private async syncChatwootLostMessages() {
    if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
      const chatwootConfig = await this.findChatwoot();
      const prepare = (message: any) => this.prepareMessage(message);
      this.chatwootService.syncLostMessages({ instanceName: this.instance.name }, chatwootConfig, prepare);

      // Generate ID for this cron task and store in cache
      const cronId = cuid();
      const cronKey = `chatwoot:syncLostMessages`;
      await this.chatwootService.getCache()?.hSet(cronKey, this.instance.name, cronId);

      const task = cron.schedule('0,30 * * * *', async () => {
        // Check ID before executing (only if cache is available)
        const cache = this.chatwootService.getCache();
        if (cache) {
          const storedId = await cache.hGet(cronKey, this.instance.name);
          if (storedId && storedId !== cronId) {
            this.logger.info(`Stopping syncChatwootLostMessages cron - ID mismatch: ${cronId} vs ${storedId}`);
            task.stop();
            return;
          }
        }
        this.chatwootService.syncLostMessages({ instanceName: this.instance.name }, chatwootConfig, prepare);
      });
      task.start();
    }
  }

  private async persistDirectReceipt(event: MessageUserReceiptUpdate): Promise<void> {
    // Group/status receipts describe a recipient, not aggregate message evidence.
    if (!/^[^@]+@(s\.whatsapp\.net|lid)$/.test(event.key.remoteJid ?? '') || typeof event.key.fromMe !== 'boolean')
      return;
    if (!this.configService.get<Database>('DATABASE').SAVE_DATA.MESSAGE_UPDATE) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      const row = (await this.getMessage(event.key, true, true)) as any;
      if (!row?.id || isArchivedMessageDeleted(row)) return;
      const evidence = directReceiptEvidence(event.key, event.receipt, row, Number(row.messageTimestamp));
      if (!evidence) return;
      const result = await this.prismaRepository.message.updateMany({
        where: {
          id: row.id,
          instanceId: this.instanceId,
          archiveState: row.archiveState,
          status: row.status,
          deliveredAt: row.deliveredAt ?? null,
          readAt: row.readAt ?? null,
          playedAt: row.playedAt ?? null,
        },
        data: evidence,
      });
      if (result.count > 0) return;
    }
    this.logger.warn('Direct receipt could not be persisted after concurrent archive updates');
  }

  private async updateMessagesReadedByTimestamp(remoteJid: string, timestamp?: number): Promise<number> {
    if (timestamp === undefined || timestamp === null) return 0;

    // Use raw SQL to avoid JSON path issues
    const mysql = this.configService.get<Database>('DATABASE').PROVIDER === 'mysql';
    const result = mysql
      ? await this.prismaRepository.$executeRaw`
          UPDATE \`Message\`
          SET \`status\` = ${status[4]}
          WHERE \`instanceId\` = ${this.instanceId}
            AND \`statusKind\` IS NULL
            AND BINARY JSON_UNQUOTE(JSON_EXTRACT(\`key\`, '$.remoteJid')) = BINARY ${remoteJid}
            AND JSON_TYPE(JSON_EXTRACT(\`key\`, '$.fromMe')) = 'BOOLEAN'
            AND JSON_UNQUOTE(JSON_EXTRACT(\`key\`, '$.fromMe')) = 'false'
            AND \`messageTimestamp\` <= ${timestamp}
            AND (\`status\` IS NULL OR \`status\` = ${status[3]})
        `
      : await this.prismaRepository.$executeRaw`
      UPDATE "Message"
      SET "status" = ${status[4]}
      WHERE "instanceId" = ${this.instanceId}
      AND "statusKind" IS NULL
      AND "key"->>'remoteJid' = ${remoteJid}
      AND ("key"->>'fromMe')::boolean = false
      AND "messageTimestamp" <= ${timestamp}
      AND ("status" IS NULL OR "status" = ${status[3]})
    `;

    if (result) {
      if (result > 0) {
        this.updateChatUnreadMessages(remoteJid);
      }

      return result;
    }

    return 0;
  }

  private async updateChatUnreadMessages(remoteJid: string): Promise<number> {
    const mysql = this.configService.get<Database>('DATABASE').PROVIDER === 'mysql';
    const [chat, unreadRows] = await Promise.all([
      this.prismaRepository.chat.findFirst({ where: { remoteJid, instanceId: this.instanceId } }),
      mysql
        ? this.prismaRepository.$queryRaw<{ count: bigint }[]>`
            SELECT COUNT(*) AS count FROM \`Message\`
            WHERE \`instanceId\` = ${this.instanceId}
              AND \`statusKind\` IS NULL
              AND BINARY JSON_UNQUOTE(JSON_EXTRACT(\`key\`, '$.remoteJid')) = BINARY ${remoteJid}
              AND JSON_TYPE(JSON_EXTRACT(\`key\`, '$.fromMe')) = 'BOOLEAN'
              AND JSON_UNQUOTE(JSON_EXTRACT(\`key\`, '$.fromMe')) = 'false'
              AND \`status\` = ${status[3]}
          `
        : this.prismaRepository.$queryRaw<{ count: number }[]>`
        SELECT COUNT(*)::int as count FROM "Message"
        WHERE "instanceId" = ${this.instanceId}
        AND "statusKind" IS NULL
        AND "key"->>'remoteJid' = ${remoteJid}
        AND ("key"->>'fromMe')::boolean = false
        AND "status" = ${status[3]}
      `,
    ]);
    const unreadMessages = Number(unreadRows[0]?.count ?? 0);

    if (chat && chat.unreadMessages !== unreadMessages) {
      await this.prismaRepository.chat.update({ where: { id: chat.id }, data: { unreadMessages } });
    }

    return unreadMessages;
  }

  private async updateMysqlLabel(labelId: string, instanceId: string, chatId: string, add: boolean) {
    await this.prismaRepository.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO \`Chat\` (\`id\`, \`instanceId\`, \`remoteJid\`, \`labels\`, \`createdAt\`, \`updatedAt\`)
        VALUES (${cuid()}, ${instanceId}, ${chatId}, JSON_ARRAY(), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        ON DUPLICATE KEY UPDATE \`id\` = \`id\`
      `;
      const rows = await tx.$queryRaw<{ id: string; labels: unknown }[]>`
        SELECT \`id\`, \`labels\` FROM \`Chat\`
        WHERE \`instanceId\` = ${instanceId} AND \`remoteJid\` = ${chatId} FOR UPDATE
      `;
      if (rows.length !== 1) throw new Error('Expected one instance-scoped chat for label update');
      const raw = rows[0].labels;
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (parsed !== null && (!Array.isArray(parsed) || parsed.some((v) => typeof v !== 'string')))
        throw new Error('Invalid stored chat labels');
      const labels = new Set<string>(parsed ?? []);
      if (add) labels.add(labelId);
      else labels.delete(labelId);
      await tx.chat.update({ where: { id: rows[0].id }, data: { labels: [...labels] } });
    });
  }

  private async addLabel(labelId: string, instanceId: string, chatId: string) {
    if (this.configService.get<Database>('DATABASE').PROVIDER === 'mysql')
      return this.updateMysqlLabel(labelId, instanceId, chatId, true);
    const id = cuid();

    await this.prismaRepository.$executeRawUnsafe(
      `INSERT INTO "Chat" ("id", "instanceId", "remoteJid", "labels", "createdAt", "updatedAt")
       VALUES ($4, $2, $3, to_jsonb(ARRAY[$1]::text[]), NOW(), NOW()) ON CONFLICT ("instanceId", "remoteJid")
     DO
      UPDATE
          SET "labels" = (
          SELECT to_jsonb(array_agg(DISTINCT elem))
          FROM (
          SELECT jsonb_array_elements_text("Chat"."labels") AS elem
          UNION
          SELECT $1::text AS elem
          ) sub
          ),
          "updatedAt" = NOW();`,
      labelId,
      instanceId,
      chatId,
      id,
    );
  }

  private async removeLabel(labelId: string, instanceId: string, chatId: string) {
    if (this.configService.get<Database>('DATABASE').PROVIDER === 'mysql')
      return this.updateMysqlLabel(labelId, instanceId, chatId, false);
    const id = cuid();

    await this.prismaRepository.$executeRawUnsafe(
      `INSERT INTO "Chat" ("id", "instanceId", "remoteJid", "labels", "createdAt", "updatedAt")
       VALUES ($4, $2, $3, '[]'::jsonb, NOW(), NOW()) ON CONFLICT ("instanceId", "remoteJid")
     DO
      UPDATE
          SET "labels" = COALESCE (
          (
          SELECT jsonb_agg(elem)
          FROM jsonb_array_elements_text("Chat"."labels") AS elem
          WHERE elem <> $1
          ),
          '[]'::jsonb
          ),
          "updatedAt" = NOW();`,
      labelId,
      instanceId,
      chatId,
      id,
    );
  }

  public async baileysOnWhatsapp(jid: string) {
    const response = await this.client.onWhatsApp(jid);

    return response;
  }

  public async baileysProfilePictureUrl(jid: string, type: 'image' | 'preview', timeoutMs: number) {
    const response = await this.client.profilePictureUrl(jid, type, timeoutMs);

    return response;
  }

  public async baileysAssertSessions(jids: string[]) {
    const response = await this.client.assertSessions(jids);

    return response;
  }

  public async baileysCreateParticipantNodes(jids: string[], message: proto.IMessage, extraAttrs: any) {
    const response = await this.client.createParticipantNodes(jids, message, extraAttrs);

    const convertedResponse = {
      ...response,
      nodes: response.nodes.map((node: any) => ({
        ...node,
        content: node.content?.map((c: any) => ({
          ...c,
          content: c.content instanceof Uint8Array ? Buffer.from(c.content).toString('base64') : c.content,
        })),
      })),
    };

    return convertedResponse;
  }

  public async baileysSendNode(stanza: any) {
    const socket = this.client;
    try {
      return await this.runNativeTransport(socket, () => socket.sendNode(stanza));
    } catch (error) {
      if (error instanceof DeliveryUnknownError)
        throw new BadRequestException({ code: DELIVERY_UNKNOWN, message: error.message, retryable: false });
      if (error instanceof SendBusyError)
        throw new TooManyRequestsException({ code: error.code, retryAfterSeconds: 1, message: error.message });
      throw error;
    }
  }

  public async baileysGetUSyncDevices(jids: string[], useCache: boolean, ignoreZeroDevices: boolean) {
    const response = await this.client.getUSyncDevices(jids, useCache, ignoreZeroDevices);

    return response;
  }

  public async baileysGenerateMessageTag() {
    const response = await this.client.generateMessageTag();

    return response;
  }

  public async baileysSignalRepositoryDecryptMessage(jid: string, type: 'pkmsg' | 'msg', ciphertext: string) {
    try {
      const ciphertextBuffer = Buffer.from(ciphertext, 'base64');

      const response = await this.client.signalRepository.decryptMessage({ jid, type, ciphertext: ciphertextBuffer });

      return response instanceof Uint8Array ? Buffer.from(response).toString('base64') : response;
    } catch (error) {
      this.logger.error('Error decrypting message:');
      this.logger.error(error);
      throw error;
    }
  }

  public async baileysGetAuthState() {
    const response = { me: this.client.authState.creds.me, account: this.client.authState.creds.account };

    return response;
  }

  private deserializeBaileysApiValue(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => this.deserializeBaileysApiValue(item));
    }

    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      if (Object.keys(record).length === 1 && typeof record.$base64 === 'string') {
        return Buffer.from(record.$base64, 'base64');
      }

      return Object.fromEntries(
        Object.entries(record).map(([key, item]) => [key, this.deserializeBaileysApiValue(item)]),
      );
    }

    return value;
  }

  private serializeBaileysApiValue(value: unknown, seen = new WeakSet<object>()): unknown {
    if (value === undefined) return null;
    if (typeof value === 'bigint') return value.toString();
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
      return { $base64: Buffer.from(value).toString('base64') };
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.serializeBaileysApiValue(item, seen));
    }
    if (value instanceof Date) return value.toISOString();

    if (value && typeof value === 'object') {
      if (seen.has(value)) return '[Circular]';
      seen.add(value);

      const result = Object.fromEntries(
        Object.entries(value)
          .filter(([, item]) => typeof item !== 'function')
          .map(([key, item]) => [key, this.serializeBaileysApiValue(item, seen)]),
      );
      seen.delete(value);
      return result;
    }

    return value;
  }

  private clarifyGroupParticipantIdentifiers(value: unknown): unknown {
    const clarifyParticipant = (participant: any) => {
      const identity = normalizeParticipantIdentity(participant);
      return {
        ...participant,
        username: identity.username,
        lid: identity.lid,
        phoneNumber: identity.phoneNumber,
        phoneNumberDigits: identity.phoneNumberDigits,
        canonicalJid: identity.canonicalJid,
        identifierType: identity.identifierType,
        identityResolved: identity.identityResolved,
        resolutionReason: identity.resolutionReason,
      };
    };
    const clarifyMetadata = (metadata: any) =>
      metadata && Array.isArray(metadata.participants)
        ? { ...metadata, participants: metadata.participants.map(clarifyParticipant) }
        : metadata;

    if (Array.isArray(value)) return value.map(clarifyMetadata);
    if (value && typeof value === 'object' && Array.isArray((value as any).participants)) return clarifyMetadata(value);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, clarifyMetadata(item)]),
      );
    }
    return value;
  }

  private checkHistoryControlEnabled() {
    if (
      process.env.EVOLUTION_NATIVE_GROUP_HISTORY !== 'true' ||
      process.env.EVOLUTION_NATIVE_GROUP_HISTORY_CONTROL !== 'true' ||
      BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION
    )
      throw new BadRequestException('Experimental group history control disabled');
  }

  private async historyMembership(socket: WASocket, groupJid: string, adminRequired: boolean, recipient?: string) {
    const current = () =>
      !!socket?.user?.id &&
      socket === this.client &&
      !this.endSession &&
      !this.nativeStopping &&
      socket.getStatus() === 'open';
    if (!current()) throw new Error('Current connected account required');
    const group = await socket.groupMetadata(groupJid);
    if (!current() || group.id !== groupJid) throw new Error('Group or connection changed');
    return requireHistoryMembership(
      group.participants ?? [],
      [socket.user.id, (socket.user as { lid?: string }).lid].filter(Boolean),
      adminRequired,
      recipient,
    );
  }

  public async importSelectedGroupHistory(data: unknown) {
    this.checkHistoryControlEnabled();
    if (!this.configService.get<Database>('DATABASE').SAVE_DATA.HISTORIC || this.localSettings.groupsIgnore)
      throw new BadRequestException('Group history storage must be enabled');
    const socket = this.client;
    if (typeof socket?.importGroupHistoryBundle !== 'function')
      throw new BadRequestException('Native history import unavailable');
    try {
      const selection = validateHistoryImport(data);
      const self = await this.historyMembership(socket, selection.groupJid, false);
      const row = await this.prismaRepository.message.findFirst({
        where: { instanceId: this.instanceId, id: selection.messageId },
      });
      const prepared = prepareHistoryImport(row, selection, this.instanceId, self, hydrateMediaBytes);
      const key = { instanceId: this.instanceId, groupJid: selection.groupJid, bundleId: prepared.bundleId };
      return await dispatchHistoryOnce(groupHistoryImportLedger(this.prismaRepository), key, async () => {
        const currentRow = await this.prismaRepository.message.findFirst({
          where: { instanceId: this.instanceId, id: selection.messageId },
        });
        if (!this.configService.get<Database>('DATABASE').SAVE_DATA.HISTORIC || this.localSettings.groupsIgnore)
          throw new Error('Group history storage disabled');
        const current = await this.historyMembership(socket, selection.groupJid, false);
        const currentBundle = prepareHistoryImport(currentRow, selection, this.instanceId, current, hydrateMediaBytes);
        if (currentBundle.bundleId !== prepared.bundleId) throw new Error('Stored history bundle changed');
        // Keep the original received message identity; native Baileys validates its recipient and hashes again.
        const message = proto.WebMessageInfo.fromObject(currentBundle.message) as WAMessage;
        const imported = await boundedMediaRead(() => socket.importGroupHistoryBundle(message), this.sendDeadlineMs());
        return imported.length;
      });
    } catch {
      throw new BadRequestException('History import refused or outcome unknown; reconcile before retry');
    }
  }

  public async setGroupHistoryPolicy(data: unknown) {
    this.checkHistoryControlEnabled();
    const socket = this.client;
    try {
      const policy = validateHistoryPolicy(data);
      await this.historyMembership(socket, policy.groupJid, true);
      await this.nativeSendGate.run(
        async () => {
          const started = performance.now();
          await this.historyMembership(socket, policy.groupJid, true);
          if (performance.now() - started >= this.sendDeadlineMs()) throw new Error('Policy deadline expired');
          if (policy.kind === 'member-share-mode') {
            if (typeof socket.groupMemberShareHistoryMode !== 'function') throw new Error('Policy unavailable');
            await socket.groupMemberShareHistoryMode(policy.groupJid, policy.mode);
          } else {
            await socket.chatModify({ groupHistoryToggle: policy.enabled }, policy.groupJid);
          }
        },
        this.sendDeadlineMs(),
        this.instanceMinimumGapMs(),
      );
      return { accepted: true, remoteStateVerified: false };
    } catch {
      throw new BadRequestException('History policy change refused or outcome unknown; reconcile before retry');
    }
  }

  public async shareSelectedGroupHistory(data: unknown) {
    if (process.env.EVOLUTION_NATIVE_GROUP_HISTORY !== 'true' || BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION)
      throw new BadRequestException('Experimental group history disabled');
    const selection = validateHistorySelection(data);
    const socket = this.client;
    const method = socket?.sendGroupHistory;
    if (typeof method !== 'function' || this.localSettings.groupsIgnore)
      throw new BadRequestException('Group history unavailable');
    await this.historyMembership(socket, selection.groupJid, true, selection.recipient);
    const rows = await this.prismaRepository.message.findMany({
      where: { instanceId: this.instanceId, id: { in: selection.messageIds } },
    });
    selectGroupHistoryRows(rows, selection, this.instanceId);
    const settings = await this.settingsTemplates.resolve(this.instanceId, selection.recipient);
    const safety = await this.outboundSafety.begin(
      this.instanceId,
      selection.recipient,
      { groupHistory: selection.messageIds },
      settings?.automationSafety ?? this.localSettings.automationSafety,
    );
    if (safety.allowed === false)
      throw new TooManyRequestsException({
        code: safety.code,
        retryAfterSeconds: safety.retryAfterSeconds,
        message: 'History sharing blocked by safety policy',
      });
    try {
      if (socket !== this.client) throw new Error('Socket changed before history share');
      await this.applyOutboundPresence(selection.recipient, safety.delayMs, safety.presence);
      const result = await this.nativeSendGate.run(
        async () => {
          const started = performance.now();
          // Re-read after the pacing delay: deleted/expired messages must not leave the archive.
          const currentRows = await this.prismaRepository.message.findMany({
            where: { instanceId: this.instanceId, id: { in: selection.messageIds } },
          });
          const messages = selectGroupHistoryRows(currentRows, selection, this.instanceId);
          await this.historyMembership(socket, selection.groupJid, true, selection.recipient);
          if (this.localSettings.groupsIgnore || performance.now() - started >= this.sendDeadlineMs())
            throw new Error('History sharing disabled or deadline expired');
          return method.call(socket, selection.groupJid, [selection.recipient], messages, {
            sendNotice: false,
            limit: messages.length,
          });
        },
        this.sendDeadlineMs(),
        this.instanceMinimumGapMs(),
      );
      await this.outboundSafety.sent(this.instanceId, safety.auditId);
      return this.serializeBaileysApiValue(result);
    } catch {
      // No automatic resend: an accepted bundle might have been sent.
      await this.outboundSafety
        .uncertain(this.instanceId, safety.auditId)
        .catch(() => this.logger.warn('History share audit reconciliation failed'));
      throw new BadRequestException('History share failed or has unknown delivery; reconcile before retry');
    }
  }

  private failBaileysAccountDiagnostic(
    code:
      | 'account_self_diagnostic_unavailable'
      | 'account_self_diagnostic_unverified'
      | 'account_self_diagnostic_owner_changed',
  ): never {
    const status = code === 'account_self_diagnostic_owner_changed' ? 409 : 400;
    throw {
      status,
      error: status === 409 ? 'Conflict' : 'Bad Request',
      message: [baileysAccountSelfDiagnosticErrorDetail(code)],
    };
  }

  /** Exact current account self-read, never a cached or inferred quota/policy.
   * Open native transport suffices for a read: do not require or imply
   * send readiness. No native setter, fallback or repeat query.
   */
  private async readBaileysAccountDiagnostic<
    Method extends 'fetchDefaultDisappearingMode' | 'fetchNewChatThreadCap',
    Result,
  >(method: Method, project: (value: unknown) => Result | undefined): Promise<{ method: Method; result: Result }> {
    const socket = this.client;
    const generation = this.sendReadinessGeneration;
    const scope = this.storedReceiptScope(socket, generation);
    const lid = (socket?.user as { lid?: string } | undefined)?.lid;
    const ownerIdentity = (value: unknown) => {
      if (typeof value !== 'string' || /\s/.test(value)) return undefined;
      const normalized = value.replace(/:\d+@/, '@');
      return /^\d{1,80}@(s\.whatsapp\.net|lid)$/.test(normalized) ? normalized : undefined;
    };
    if (BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION || !scope || ownerIdentity(scope.ownerJid) !== scope.ownerJid)
      return this.failBaileysAccountDiagnostic('account_self_diagnostic_unavailable');

    // Distinguish an actually different account/scope from a same-account
    // disconnect, generation change, or temporarily unavailable observation.
    const currentFailure = () => {
      try {
        const observedOwner = ownerIdentity(this.client?.user?.id);
        const recordedOwner = ownerIdentity(this.instance?.wuid);
        const observedLid = ownerIdentity((this.client?.user as { lid?: string } | undefined)?.lid);
        const originalLid = ownerIdentity(lid);
        if (
          (typeof this.instanceId === 'string' && this.instanceId.length > 0 && this.instanceId !== scope.instanceId) ||
          (observedOwner && observedOwner !== scope.ownerJid) ||
          (recordedOwner && recordedOwner !== scope.ownerJid) ||
          (originalLid && observedLid && originalLid !== observedLid)
        )
          return 'account_self_diagnostic_owner_changed' as const;
        if (
          !sameStoredReceiptScope(scope, this.storedReceiptScope(socket, generation)) ||
          (socket?.user as { lid?: string } | undefined)?.lid !== lid
        )
          return 'account_self_diagnostic_unavailable' as const;
        return undefined;
      } catch {
        return 'account_self_diagnostic_unavailable' as const;
      }
    };
    let scopeFailure: ReturnType<typeof currentFailure>;
    const requireCurrent = () => {
      scopeFailure ??= currentFailure();
      if (scopeFailure) throw new Error('Current account self-diagnostic scope unavailable');
    };
    let observed: unknown;
    try {
      requireCurrent();
      const query = socket[method];
      if (typeof query !== 'function') throw new Error('Current account self-diagnostic method unavailable');
      observed = await boundedRead(
        async (signal) => {
          signal.throwIfAborted();
          requireCurrent();
          const response = await query.call(socket);
          signal.throwIfAborted();
          requireCurrent();
          return response;
        },
        60_000,
        'Current account self-diagnostic read deadline exceeded',
      );
      requireCurrent();
    } catch (error) {
      const failure = scopeFailure ?? currentFailure();
      if (failure) return this.failBaileysAccountDiagnostic(failure);
      // The exact reviewed native methods reject absent parsed evidence with
      // these 502 errors, rather than treating absence as off or unlimited.
      // No server error text or arbitrary provider body is returned.
      const nativeError = error as { message?: unknown; output?: { statusCode?: number } } | undefined;
      if (
        nativeError?.output?.statusCode === 502 &&
        ((method === 'fetchDefaultDisappearingMode' &&
          nativeError.message === 'missing the disappearing mode in query response') ||
          (method === 'fetchNewChatThreadCap' && nativeError.message === 'WhatsApp gave no limit of new chats'))
      )
        return this.failBaileysAccountDiagnostic('account_self_diagnostic_unverified');
      return this.failBaileysAccountDiagnostic('account_self_diagnostic_unavailable');
    }

    let result: Result | undefined;
    try {
      result = project(observed);
    } catch {
      // Invalid/unknown native result is not positive account evidence.
    }
    const failure = currentFailure();
    if (failure) return this.failBaileysAccountDiagnostic(failure);
    if (!result) return this.failBaileysAccountDiagnostic('account_self_diagnostic_unverified');
    return { method, result };
  }

  /** Native fetch may synchronize its existing local creds.update account
   * timer observation. This route never changes a provider setting.
   */
  public async baileysFetchDefaultDisappearingMode(): Promise<BaileysDefaultDisappearingModeResponse> {
    return this.readBaileysAccountDiagnostic('fetchDefaultDisappearingMode', projectBaileysDefaultDisappearingMode);
  }

  public async baileysFetchNewChatThreadCap(): Promise<BaileysNewChatThreadCapResponse> {
    return this.readBaileysAccountDiagnostic('fetchNewChatThreadCap', projectBaileysNewChatThreadCap);
  }

  private failBaileysPrivacyExceptionRead(
    code:
      | 'privacy_exception_read_unavailable'
      | 'privacy_exception_read_unverified'
      | 'privacy_exception_read_owner_changed',
  ): never {
    const status = code === 'privacy_exception_read_owner_changed' ? 409 : 400;
    throw {
      status,
      error: status === 409 ? 'Conflict' : 'Bad Request',
      message: [baileysPrivacyExceptionReadErrorDetail(code)],
    };
  }

  /** Current self-account exception observations only. The exact reviewed
   * native callable must support our private synchronous scope fence and
   * no-learning branch; the unpatched one-argument method is unavailable.
   * Do not change global logging: raw native transport errors/XML can expose
   * this list, so only the actual selected fatal/silent logger is eligible.
   */
  public async baileysFetchPrivacyExceptions(data: unknown): Promise<BaileysPrivacyExceptionsResponse> {
    const { category } = parseBaileysPrivacyExceptions(data);
    const socket = this.client;
    const generation = this.sendReadinessGeneration;
    const scope = this.storedReceiptScope(socket, generation);
    const selfLid = (socket?.user as { lid?: string } | undefined)?.lid;
    const selection = this.selectedProviderSocket;
    const nativeLogger = selection?.nativeLogger;
    const query = socket?.fetchPrivacyExceptions;
    const ownerIdentity = (value: unknown) => {
      if (typeof value !== 'string' || /\s/.test(value)) return undefined;
      const normalized = value.replace(/:\d+@/, '@');
      return /^\d{1,80}@(s\.whatsapp\.net|lid)$/.test(normalized) ? normalized : undefined;
    };
    const safeLogger = () => nativeLogger?.level === 'fatal' || nativeLogger?.level === 'silent';
    if (
      BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION ||
      !scope ||
      ownerIdentity(scope.ownerJid) !== scope.ownerJid ||
      selection?.socket !== socket ||
      selection.instanceId !== scope.instanceId ||
      !safeLogger() ||
      !isReviewedNativePrivacyExceptionReader(query)
    )
      return this.failBaileysPrivacyExceptionRead('privacy_exception_read_unavailable');

    // Only the exact attested private native implementation accepts this
    // closure. It is not a caller-controlled argument or generic method.
    const checkedQuery = query as unknown as (
      selected: BaileysPrivacyExceptionCategory,
      requireCurrent: () => void,
    ) => Promise<unknown>;
    const currentFailure = () => {
      try {
        const observedOwner = ownerIdentity(this.client?.user?.id);
        const recordedOwner = ownerIdentity(this.instance?.wuid);
        const originalLid = ownerIdentity(selfLid);
        const observedLid = ownerIdentity((this.client?.user as { lid?: string } | undefined)?.lid);
        if (
          (typeof this.instanceId === 'string' && this.instanceId.length > 0 && this.instanceId !== scope.instanceId) ||
          (observedOwner && observedOwner !== scope.ownerJid) ||
          (recordedOwner && recordedOwner !== scope.ownerJid) ||
          (originalLid && observedLid && originalLid !== observedLid)
        )
          return 'privacy_exception_read_owner_changed' as const;
        if (
          !sameStoredReceiptScope(scope, this.storedReceiptScope(socket, generation)) ||
          (socket?.user as { lid?: string } | undefined)?.lid !== selfLid ||
          this.selectedProviderSocket !== selection ||
          selection.nativeLogger !== nativeLogger ||
          socket.fetchPrivacyExceptions !== query ||
          !safeLogger()
        )
          return 'privacy_exception_read_unavailable' as const;
        return undefined;
      } catch {
        return 'privacy_exception_read_unavailable' as const;
      }
    };
    let scopeFailure: ReturnType<typeof currentFailure>;
    const requireCurrent = (signal?: AbortSignal) => {
      signal?.throwIfAborted();
      scopeFailure ??= currentFailure();
      if (scopeFailure) throw new Error('Current privacy exception read scope unavailable');
    };
    let observed: unknown;
    try {
      observed = await boundedRead(
        async (signal) => {
          requireCurrent(signal);
          const response = await checkedQuery.call(socket, category, () => requireCurrent(signal));
          requireCurrent(signal);
          return response;
        },
        60_000,
        'Current privacy exceptions read deadline exceeded',
      );
      requireCurrent();
    } catch (error) {
      const failure = scopeFailure ?? currentFailure();
      if (failure) return this.failBaileysPrivacyExceptionRead(failure);
      const nativeError = error as { message?: unknown; output?: { statusCode?: number } } | undefined;
      if (
        nativeError?.output?.statusCode === 502 &&
        (nativeError.message === 'Invalid verified privacy exceptions response' ||
          nativeError.message === 'missing privacy exceptions in query response')
      )
        return this.failBaileysPrivacyExceptionRead('privacy_exception_read_unverified');
      return this.failBaileysPrivacyExceptionRead('privacy_exception_read_unavailable');
    }

    const result = projectBaileysPrivacyExceptions(category, observed);
    const failure = currentFailure();
    if (failure) return this.failBaileysPrivacyExceptionRead(failure);
    if (!result) return this.failBaileysPrivacyExceptionRead('privacy_exception_read_unverified');
    return { method: 'fetchPrivacyExceptions', result };
  }

  private failBaileysStatusMuteObservation(
    code: 'status_mute_observation_unavailable' | 'status_mute_observation_owner_changed',
  ): never {
    const status = code === 'status_mute_observation_owner_changed' ? 409 : 400;
    throw {
      status,
      error: status === 409 ? 'Conflict' : 'Bad Request',
      message: [baileysStatusMuteObservationErrorDetail(code)],
    };
  }

  /** Current account's bounded native event observations only. This is a
   * synchronous local snapshot, not an authoritative mute list or a provider
   * query. No missing/evicted event is interpreted as unmuted. */
  public baileysGetObservedStatusMutes(data: unknown): BaileysObservedStatusMutesResponse {
    parseBaileysObservedStatusMutes(data);
    const socket = this.client;
    const generation = this.sendReadinessGeneration;
    const scope = this.statusMuteObservationScope(socket, generation);
    const result = this.observedStatusMutes.project(scope);
    if (!scope || !result) return this.failBaileysStatusMuteObservation('status_mute_observation_unavailable');
    const current = this.statusMuteObservationScope(socket, generation);
    if (!sameStoredReceiptScope(scope, current) || current?.selfLid !== scope.selfLid) {
      this.observedStatusMutes.clear();
      const observedOwner = this.statusMuteOwnerJid(this.client?.user?.id);
      const recordedOwner = this.statusMuteOwnerJid(this.instance?.wuid);
      if (
        (typeof this.instanceId === 'string' && this.instanceId.length > 0 && this.instanceId !== scope.instanceId) ||
        (observedOwner && observedOwner !== scope.ownerJid) ||
        (recordedOwner && recordedOwner !== scope.ownerJid)
      )
        return this.failBaileysStatusMuteObservation('status_mute_observation_owner_changed');
      return this.failBaileysStatusMuteObservation('status_mute_observation_unavailable');
    }
    return { method: 'getObservedStatusMutes', result };
  }

  private failBaileysCommunityAdminRead(
    code: 'community_admin_read_unavailable' | 'community_admin_read_unverified' | 'community_admin_authority_unproven',
  ): never {
    const status = code === 'community_admin_authority_unproven' ? 409 : 400;
    throw {
      status,
      error: status === 409 ? 'Conflict' : 'Bad Request',
      message: [baileysCommunityAdminReadErrorDetail(code)],
    };
  }

  /** Only a previously observed current community parent/admin may be
   * queried. The cache is a preadmission boundary, never sufficient authority
   * or a source of returned counts. Fresh native admin proof before and after
   * the single count operation is required, without any hint or fallback.
   */
  public async baileysCommunitySubgroupCounts(data: unknown): Promise<BaileysCommunitySubgroupCountsResponse> {
    const { parentJid } = parseBaileysCommunitySubgroupCounts(data);
    const socket = this.client;
    const generation = this.sendReadinessGeneration;
    const scope = this.storedReceiptScope(socket, generation);
    const lid = (socket?.user as { lid?: string } | undefined)?.lid;
    if (
      BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION ||
      !scope ||
      /\s/.test(scope.ownerJid) ||
      !/^\d+@(s\.whatsapp\.net|lid)$/.test(scope.ownerJid) ||
      typeof socket?.communityMetadata !== 'function' ||
      typeof socket?.communitySubgroupCounts !== 'function'
    )
      return this.failBaileysCommunityAdminRead('community_admin_read_unavailable');

    const owner = scope.ownerJid;
    const selfIds = [
      owner,
      ...(typeof lid === 'string' && !/\s/.test(lid) && /^\d+(?::\d+)?@lid$/.test(lid) ? [lid] : []),
    ];
    const expected = {
      nonce: this.groupCacheAuthorityNonce,
      generation,
      instanceId: scope.instanceId,
      ownerJid: owner,
      selfLid: typeof lid === 'string' ? lid : null,
    };
    const current = () => {
      try {
        return (
          sameStoredReceiptScope(scope, this.storedReceiptScope(socket, generation)) &&
          (socket?.user as { lid?: string } | undefined)?.lid === lid &&
          this.groupCacheAuthorityNonce === expected.nonce
        );
      } catch {
        return false;
      }
    };
    let authorityFailed = false;
    let resultInvalid = false;
    const requireCurrent = (signal?: AbortSignal) => {
      signal?.throwIfAborted();
      if (!current()) {
        authorityFailed = true;
        throw new Error('Current community admin scope unavailable');
      }
    };
    const requireAdmin = (metadata: unknown) => {
      if (!hasCurrentCommunityAdmin(metadata, parentJid, selfIds)) {
        authorityFailed = true;
        throw new Error('Current community admin authority unavailable');
      }
    };

    let result: BaileysCommunitySubgroupCountsResponse['result'];
    try {
      const readMetadata = socket.communityMetadata;
      const readCounts = socket.communitySubgroupCounts;
      result = await boundedRead(
        async (signal) => {
          requireCurrent(signal);
          const cached = await groupMetadataCache?.get(scopedGroupCacheKey(scope.instanceId, parentJid));
          requireCurrent(signal);
          if (!hasScopedCachedCommunityAdmin(cached, parentJid, owner, selfIds, expected)) {
            authorityFailed = true;
            throw new Error('Verified previous community admin observation unavailable');
          }

          const before = await readMetadata.call(socket, parentJid);
          requireCurrent(signal);
          requireAdmin(before);
          requireCurrent(signal);
          const observed = await readCounts.call(socket, parentJid);
          requireCurrent(signal);
          const projected = projectBaileysCommunitySubgroupCounts(parentJid, observed);
          if (!projected) {
            resultInvalid = true;
            throw new Error('Current community count response unavailable');
          }
          // Only reported subgroup IDs/counts are returned, never individual
          // participant/owner identities or names. A second parent metadata
          // observation prevents release after an observed loss of admin.
          requireCurrent(signal);
          const after = await readMetadata.call(socket, parentJid);
          requireCurrent(signal);
          requireAdmin(after);
          return projected;
        },
        60_000,
        'Current community subgroup counts read deadline exceeded',
      );
      requireCurrent();
    } catch (error) {
      if (authorityFailed || !current())
        return this.failBaileysCommunityAdminRead('community_admin_authority_unproven');
      const nativeError = error as { message?: unknown; output?: { statusCode?: number } } | undefined;
      if (
        resultInvalid ||
        (nativeError?.output?.statusCode === 502 && nativeError.message === 'Invalid community response')
      )
        return this.failBaileysCommunityAdminRead('community_admin_read_unverified');
      return this.failBaileysCommunityAdminRead('community_admin_read_unavailable');
    }
    return { method: 'communitySubgroupCounts', result };
  }

  public async baileysGroupMetadataBatch(data: unknown) {
    const socket = this.client;
    const generation = this.sendReadinessGeneration;
    const scope = this.storedReceiptScope(socket, generation);
    const ownerJid = scope?.ownerJid;
    const lid = (socket?.user as { lid?: string } | undefined)?.lid;
    const selfIds = ownerJid
      ? [ownerJid, ...(typeof lid === 'string' && !/\s/.test(lid) && /^\d+(?::\d+)?@lid$/.test(lid) ? [lid] : [])]
      : [];

    try {
      return await boundedRead(
        (signal) =>
          executeScopedGroupMetadataBatch(data, {
            ownerJid,
            selfIds,
            current: () =>
              !signal.aborted &&
              typeof socket?.groupMetadataBatch === 'function' &&
              sameStoredReceiptScope(scope, this.storedReceiptScope(socket, generation)) &&
              (socket?.user as { lid?: string } | undefined)?.lid === lid,
            readCache: async (jid) => {
              if (!scope) throw new Error('Current group metadata scope unavailable');
              return groupMetadataCache?.get(scopedGroupCacheKey(scope.instanceId, jid));
            },
            fetch: (jids) => socket.groupMetadataBatch(jids),
          }),
        60_000,
        'Selected group metadata read deadline exceeded',
      );
    } catch (error) {
      throw scopedGroupBatchPublicError(error);
    }
  }

  public async baileysMarkPlayedStored(data: unknown) {
    return this.storedReceiptAction('markPlayed', data);
  }

  public async baileysReadStoredMessages(data: unknown) {
    return this.storedReceiptAction('readMessages', data);
  }

  private async storedReceiptAction(method: StoredReceiptMethod, data: unknown) {
    const socket = this.client;
    const generation = this.sendReadinessGeneration;
    const scope = this.storedReceiptScope(socket, generation);
    try {
      return await executeStoredMessageReceipt(method, data, {
        scope,
        current: () =>
          (method === 'markPlayed'
            ? typeof socket?.markPlayed === 'function'
            : typeof socket?.readMessages === 'function') &&
          sameStoredReceiptScope(scope, this.storedReceiptScope(socket, generation)) &&
          this.isSendReady(socket, generation),
        evidence: this.storedReceiptEvidence,
        findRows: async (ids) => {
          if (!scope) throw new Error('Stored receipt scope unavailable');
          return this.prismaRepository.message.findMany({
            where: { instanceId: scope.instanceId, id: { in: ids } },
            select: {
              id: true,
              instanceId: true,
              key: true,
              waMessageId: true,
              status: true,
              archiveOrigin: true,
              archiveState: true,
            },
          });
        },
        read: (keys, options) => socket.readMessages(keys, options),
        played: (key) => socket.markPlayed(key),
      });
    } catch (error) {
      throw storedReceiptPublicError(error);
    }
  }

  private captureStoredLocationInboundObservation(message: WAMessage, selfLid: string | null) {
    const raw = message?.messageTimestamp;
    const timestamp = typeof raw === 'number' ? raw : Long.isLong(raw) ? raw.toNumber() : undefined;
    return captureStoredLocationInboundEvidence(message?.key, timestamp, selfLid);
  }

  /** Capture only a digest of the physical standard poll, before any await. */
  private captureStoredPollContentDigest(message: unknown, messageType?: string) {
    return observeStoredPollContentDigest(message, messageType);
  }

  private failStoredPollVote(
    code:
      | StoredPollVoteProofErrorCode
      | 'stored_poll_vote_unavailable'
      | 'stored_poll_vote_safety_blocked'
      | 'stored_poll_vote_outcome_unknown',
  ): never {
    const failures = {
      stored_poll_vote_invalid_request: {
        status: 400,
        message:
          'Select exact option names from the original stored poll. An empty array explicitly removes your vote.',
      },
      stored_poll_vote_target_unverified: {
        status: 404,
        message: 'The exact stored incoming standard text poll or its native parent lookup could not be verified.',
      },
      stored_owner_unproven: {
        status: 409,
        message: 'The original message was not verified from the current connected account and connection generation.',
      },
      stored_poll_vote_parent_changed: {
        status: 409,
        message: 'The verified poll or connected account changed before native submission. No vote was attempted.',
      },
      stored_poll_vote_unavailable: {
        status: 400,
        message: 'The current connection or stored-poll lookup is unavailable. No vote was attempted.',
      },
      stored_poll_vote_safety_blocked: {
        status: 429,
        message: 'Existing outbound safety policy blocked this vote before submission.',
      },
      stored_poll_vote_outcome_unknown: {
        status: 400,
        message: 'The native vote submission outcome is unknown. Reconcile before any retry.',
      },
    } as const;
    const failure = failures[code];
    throw {
      status: failure.status,
      error:
        failure.status === 404
          ? 'Not Found'
          : failure.status === 409
            ? 'Conflict'
            : failure.status === 429
              ? 'Too Many Requests'
              : 'Bad Request',
      message: [{ code, message: failure.message, retryable: false }],
    };
  }

  /** Dedicated incoming ordinary text-poll vote. The caller supplies only an
   * archive PK and exact option names, never a native key, recipient or secret.
   * Keep the existing guarded native send; no queue, schedule or automatic retry.
   */
  public async baileysPollVoteStored(data: unknown): Promise<BaileysPollVoteStoredResponse> {
    const socket = this.client;
    const generation = this.sendReadinessGeneration;
    const scope = this.storedReceiptScope(socket, generation);
    const selfLid = (socket?.user as { lid?: string } | undefined)?.lid;
    const currentScope = () => {
      const current = this.storedReceiptScope(socket, generation);
      return sameStoredReceiptScope(scope, current) &&
        this.isSendReady(socket, generation) &&
        (socket?.user as { lid?: string } | undefined)?.lid === selfLid
        ? current
        : undefined;
    };
    const requireCurrent = () => {
      const current = currentScope();
      if (!current) throw new StoredPollVoteProofError('stored_owner_unproven');
      return current;
    };
    const readPrimary = async (id: string, signal: AbortSignal) => {
      signal.throwIfAborted();
      requireCurrent();
      const row = await this.prismaRepository.message.findFirst({
        where: { id, instanceId: scope.instanceId },
        select: {
          id: true,
          instanceId: true,
          key: true,
          waMessageId: true,
          status: true,
          archiveOrigin: true,
          archiveState: true,
          statusKind: true,
          messageType: true,
          messageTimestamp: true,
          message: true,
        },
      });
      signal.throwIfAborted();
      requireCurrent();
      return row ?? undefined;
    };
    const verifyParent = async (proof: StoredPollVoteProof, signal: AbortSignal, primary?: StoredPollVoteRow) => {
      const row = primary ?? (await readPrimary(proof.request.messageId, signal));
      signal.throwIfAborted();
      requireCurrent();
      const nativeRow = (await this.getMessage(proof.key, true, true)) as unknown as StoredPollVoteRow | undefined;
      signal.throwIfAborted();
      if (!nativeRow) throw new StoredPollVoteProofError('stored_poll_vote_target_unverified');
      const verified = verifyStoredPollVoteProof(proof, requireCurrent(), row, nativeRow, this.storedReceiptEvidence);
      return { proof: verified, nativeRow };
    };
    const verifyOrdinaryGroup = async (proof: StoredPollVoteProof, signal: AbortSignal) => {
      signal.throwIfAborted();
      requireCurrent();
      if (!isTypedOrdinaryRecipient(proof.recipient))
        throw new StoredPollVoteProofError('stored_poll_vote_target_unverified');
      if (!isJidGroup(proof.recipient)) {
        if (proof.recipient === scope.ownerJid)
          throw new StoredPollVoteProofError('stored_poll_vote_target_unverified');
        return;
      }
      if (typeof proof.key.participant !== 'string')
        throw new StoredPollVoteProofError('stored_poll_vote_target_unverified');
      const group = await socket.groupMetadata(proof.recipient);
      signal.throwIfAborted();
      requireCurrent();
      if (
        group?.id !== proof.recipient ||
        group.isCommunity !== false ||
        group.isCommunityAnnounce !== false ||
        group.joinRequestPending === true ||
        group.groupJoinContext === true
      )
        throw new StoredPollVoteProofError('stored_poll_vote_target_unverified');
      const admitted = (group.participants ?? []).filter(
        (participant) => participant?.id && !participant.error && participant.joinRequestPending !== true,
      );
      try {
        requireHistoryMembership(admitted, [scope.ownerJid, selfLid].filter(Boolean), false, proof.key.participant);
      } catch {
        throw new StoredPollVoteProofError('stored_poll_vote_target_unverified');
      }
    };
    try {
      const request = validateStoredPollVoteRequest(data);
      if (BAILEYS_VERSION !== TARGET_NATIVE_BAILEYS_VERSION || !scope || typeof socket?.sendMessage !== 'function')
        return this.failStoredPollVote('stored_poll_vote_unavailable');
      requireCurrent();
      const original = await boundedRead(
        async (signal) => {
          const row = await readPrimary(request.messageId, signal);
          const proof = prepareStoredPollVoteProof(request, requireCurrent(), row, this.storedReceiptEvidence);
          await verifyOrdinaryGroup(proof, signal);
          return (await verifyParent(proof, signal, row)).proof;
        },
        Math.min(this.sendDeadlineMs(), 60_000),
        'Stored poll parent proof deadline exceeded',
      );

      const pollVote: {
        key: typeof original.key;
        selectedOptions: string[];
        messageSecret?: Uint8Array;
      } = {
        key: { ...original.key },
        selectedOptions: [...original.request.selectedOptions],
      };
      // The safety service receives no secret. A private copy is supplied only
      // after the exact final parent proof, because native add-on lookup otherwise
      // prefers its secret cache and may consult an alternate identity.
      let nativeMessageId: string | undefined;
      let verifiedSecret: Uint8Array | undefined;
      const acceptNativeResult = (result: WAMessage | undefined) => {
        if (!currentScope()) return false;
        const key = projectObservedMessageKey(result?.key);
        const parent = result?.message?.pollUpdateMessage?.pollCreationMessageKey;
        const nativeStatus = result?.status;
        if (
          !key ||
          !key.fromMe ||
          key.remoteJid !== original.recipient ||
          key.id === original.key.id ||
          key.id.length > 100 ||
          /\s/.test(key.id) ||
          ![
            proto.WebMessageInfo.Status.PENDING,
            proto.WebMessageInfo.Status.SERVER_ACK,
            proto.WebMessageInfo.Status.DELIVERY_ACK,
            proto.WebMessageInfo.Status.READ,
            proto.WebMessageInfo.Status.PLAYED,
          ].includes(nativeStatus) ||
          !parent ||
          parent.id !== original.key.id ||
          parent.remoteJid !== original.key.remoteJid ||
          parent.fromMe !== false ||
          (parent.participant ?? null) !== (original.key.participant ?? null)
        )
          return false;
        nativeMessageId = key.id;
        return true;
      };
      requireCurrent();
      await this.sendRawBaileysMessageWithSafety(
        original.recipient,
        { pollVote },
        undefined,
        {
          expectedOwner: scope.ownerJid,
          typedPublication: true,
          acceptNativeResult,
          assertNativeInvocation: () => {
            if (!currentScope() || !(verifiedSecret instanceof Uint8Array) || verifiedSecret.byteLength !== 32)
              throw new CampaignQueueWindowError({ kind: 'hold' });
            pollVote.messageSecret = verifiedSecret;
          },
        },
        async (signal) => {
          try {
            await verifyOrdinaryGroup(original, signal);
            const { proof, nativeRow } = await verifyParent(original, signal);
            const secret = verifiedStoredPollVoteSecret(proof, nativeRow, this.storedReceiptEvidence);
            signal.throwIfAborted();
            requireCurrent();
            verifiedSecret = secret;
          } catch {
            // The common native gate recognizes this as known not sent and
            // releases only its normal admission/audit lease.
            throw new CampaignQueueWindowError({ kind: 'hold' });
          }
        },
      );
      if (!currentScope() || !nativeMessageId) throw new DeliveryUnknownError();
      return {
        method: 'pollVoteStored',
        result: { nativeMessageId, submitted: true, deliveryVerified: false },
      };
    } catch (error) {
      if (error instanceof StoredPollVoteProofError) return this.failStoredPollVote(error.code);
      if (error instanceof CampaignQueueWindowError) return this.failStoredPollVote('stored_poll_vote_parent_changed');
      if (error instanceof DeliveryUnknownError) return this.failStoredPollVote('stored_poll_vote_outcome_unknown');
      if (error instanceof SendBusyError || (error as { status?: number } | null)?.status === 429)
        return this.failStoredPollVote('stored_poll_vote_safety_blocked');
      return this.failStoredPollVote('stored_poll_vote_unavailable');
    }
  }

  public async baileysInvoke(method: BaileysApiMethod, args: unknown[] = []) {
    if (!isBaileysApiMethod(method)) {
      throw new BadRequestException(`Unsupported Baileys API method: ${method}`);
    }

    if (method === 'rejectCall' && this.nativeVoiceRequested())
      throw new BadRequestException('Native voice owns call rejection for this instance');
    // Reject deprecated/unadmitted outbound content before socket access,
    // safety admission or provider work. Historical quote options are separate.
    if (method === 'sendMessage' || method === 'relayMessage') {
      const migrationError = outgoingInteractiveError(method, args[1]);
      if (migrationError) throw new BadRequestException(migrationError);
    }
    // These two ChatModification branches did not exist in 7.3.1. Do not
    // let the frozen generic object metadata silently activate a new status
    // preference mutation or full audience replacement in reviewed 7.4.
    if (
      BAILEYS_VERSION === TARGET_NATIVE_BAILEYS_VERSION &&
      method === 'chatModify' &&
      args[0] &&
      typeof args[0] === 'object' &&
      ('statusMute' in args[0] || 'statusAudience' in args[0])
    )
      throw new BadRequestException('Status mute and audience changes require a dedicated checked operation');
    const socket = this.client;
    const socketMethod = socket?.[method] as unknown;
    if (typeof socketMethod !== 'function') {
      throw new BadRequestException(`Baileys method is unavailable on this connection: ${method}`);
    }

    const normalizedArgs = args.map((argument) => this.deserializeBaileysApiValue(argument));
    if (
      method === 'sendMessage' &&
      normalizedArgs[2] &&
      typeof normalizedArgs[2] === 'object' &&
      'scheduledTimestamp' in normalizedArgs[2]
    )
      throw new BadRequestException('WhatsApp scheduled messages require a separate Evolution scheduling lifecycle');
    const assertCurrentSocket = () => {
      if (socket !== this.client || this.endSession || this.nativeStopping)
        throw new Error('Socket changed or stopping during Baileys operation');
    };
    let newsletterCreateStarted = false;

    try {
      assertCurrentSocket();
      let result: unknown;
      if (method === 'groupParticipantsUpdate' || method === 'groupRequestParticipantsUpdate') {
        const [jid, participants, action] = normalizedArgs;
        if (typeof jid !== 'string' || !Array.isArray(participants) || typeof action !== 'string')
          throw new Error('Group JID, participant list and action required');
        result = await this.mutateGroupParticipants(socket, method, jid, participants, action);
      } else if (method === 'communityMetadata') {
        const jid = normalizedArgs[0];
        if (typeof jid !== 'string' || !jid.endsWith('@g.us')) {
          throw new Error('Community JID must end with @g.us');
        }

        // 7.2.1 handles both community and group response nodes natively.
        // Retain the RC14 compatibility fallback only for the older artifact.
        const metadata =
          BAILEYS_VERSION === TARGET_NATIVE_BAILEYS_VERSION
            ? await socket.communityMetadata(jid)
            : await socket.groupMetadata(jid);
        assertCurrentSocket();
        if (!metadata.isCommunity) {
          if (metadata.linkedParent) {
            throw new Error(
              `${jid} is a community subgroup. Use its parent community JID ${metadata.linkedParent}, or use communityFetchLinkedGroups with the subgroup JID.`,
            );
          }
          throw new Error(`${jid} is a regular group, not a community. Use groupMetadata instead.`);
        }
        result = metadata;
      } else if (method === 'communityUpdateDescription') {
        const [jid, description] = normalizedArgs;
        if (typeof jid !== 'string' || !jid.endsWith('@g.us')) {
          throw new Error('Community JID must end with @g.us');
        }
        const metadata = await socket.groupMetadata(jid);
        assertCurrentSocket();
        if (!metadata.isCommunity) {
          throw new Error(
            metadata.linkedParent
              ? `${jid} is a subgroup. Use the parent community JID ${metadata.linkedParent}.`
              : `${jid} is a regular group. Use groupUpdateDescription instead.`,
          );
        }
        result = await socket.groupUpdateDescription(jid, description as string | undefined);
      } else if (method === 'groupFetchAllParticipating') {
        const includeParticipants = normalizedArgs[0] !== false;
        const groups = await socket.groupFetchAllParticipating();
        assertCurrentSocket();
        result = includeParticipants
          ? groups
          : Object.fromEntries(
              Object.entries(groups).map(([groupJid, metadata]) => {
                const compact = { ...metadata } as Record<string, unknown>;
                delete compact.participants;
                return [groupJid, compact];
              }),
            );
      } else if (method === 'communityFetchLinkedGroups') {
        const linked = await socket.communityFetchLinkedGroups(normalizedArgs[0] as string);
        assertCurrentSocket();
        result = {
          ...linked,
          linkedGroups: await Promise.all(
            linked.linkedGroups.map(async (partial) => {
              if (!partial.id || (partial.creation !== undefined && partial.owner !== undefined)) return partial;
              try {
                const metadata = await socket.groupMetadata(partial.id);
                const details = { ...metadata } as Record<string, unknown>;
                delete details.participants;
                return { ...partial, ...details, metadataComplete: true };
              } catch {
                return { ...partial, metadataComplete: false };
              }
            }),
          ),
        };
        assertCurrentSocket();
      } else if (method === 'sendMessage') {
        result = await this.sendRawBaileysMessageWithSafety(
          normalizedArgs[0] as string,
          normalizedArgs[1] as AnyMessageContent,
          normalizedArgs[2],
        );
      } else if (isGatedApiTransport(method)) {
        result = await this.runNativeTransport(socket, () => socketMethod.apply(socket, normalizedArgs));
      } else {
        newsletterCreateStarted = method === 'newsletterCreate';
        result = await socketMethod.apply(socket, normalizedArgs);
      }

      if (method === 'groupRequestParticipantsList' && Array.isArray(result)) {
        assertCurrentSocket();
        this.authoritativeLids.observeJoinRequests(result);
        result = result.map((request) => normalizeGroupJoinRequestIdentity(request as Record<string, unknown>));
      }

      if (
        method === 'groupMetadata' ||
        method === 'communityMetadata' ||
        method === 'groupFetchAllParticipating' ||
        method === 'communityFetchAllParticipating'
      ) {
        assertCurrentSocket();
        result = this.clarifyGroupParticipantIdentifiers(result);
      }

      let serialized: unknown;
      let projectionWarning: string | undefined;
      if (method === 'newsletterCreate') {
        const id = (result as { id?: unknown } | null)?.id;
        if (typeof id !== 'string' || !isJidNewsletter(id)) throw new DeliveryUnknownError();
        try {
          serialized = this.serializeBaileysApiValue(result);
        } catch {
          // A provider-accepted channel ID is sufficient to reconcile creation.
          // Do not turn a local projection failure into an apparent rejection.
          serialized = { id };
          projectionWarning =
            'Channel created; response projection incomplete. Fetch channel metadata before another mutation.';
          this.logger.warn('Accepted newsletter creation could not be fully projected');
        }
      } else serialized = this.serializeBaileysApiValue(result);
      const response: Record<string, unknown> = {
        method,
        result: serialized,
        ...(projectionWarning ? { projectionWarning } : {}),
      };
      if (
        (method === 'getCatalog' &&
          Array.isArray((result as any)?.products) &&
          (result as any).products.length === 0) ||
        (method === 'getCollections' &&
          Array.isArray((result as any)?.collections) &&
          (result as any).collections.length === 0)
      ) {
        const suppliedJid =
          method === 'getCatalog' ? (normalizedArgs[0] as Record<string, unknown> | undefined)?.jid : normalizedArgs[0];
        response.diagnostics = {
          empty: true,
          queriedJidType:
            typeof suppliedJid !== 'string'
              ? 'connected-account'
              : suppliedJid.endsWith('@lid')
                ? 'lid'
                : suppliedJid.endsWith('@s.whatsapp.net')
                  ? 'phone-number'
                  : suppliedJid.endsWith('@g.us')
                    ? 'group'
                    : 'unknown',
          explanation:
            'WhatsApp returned an empty catalog or collection. Catalog methods require a business profile owner JID, not a group JID. Query failures are returned separately.',
        };
      }
      return response;
    } catch (error) {
      if (error && typeof error === 'object' && (error as any).status === 429) throw error;
      if (error instanceof DeliveryUnknownError)
        throw new BadRequestException({ code: DELIVERY_UNKNOWN, message: error.message, retryable: false });
      if (error instanceof SendBusyError)
        throw new TooManyRequestsException({ code: error.code, retryAfterSeconds: 1, message: error.message });
      const queryCode = queryFailureCode(error);
      const message = error instanceof Error ? error.message : String(error);
      const isConnectionFailure = /connection closed|timed? ?out|socket|disconnected/i.test(message);
      if (
        newsletterCreateStarted &&
        (queryCode === 'baileys_query_timeout' || isConnectionFailure || error?.output?.statusCode === 428)
      )
        throw new BadRequestException({
          code: DELIVERY_UNKNOWN,
          method,
          retryable: false,
          message:
            'Channel creation outcome is unknown. Inspect the connected account before another creation request.',
        });
      const catalogMethod = [
        'getCatalog',
        'getCollections',
        'productCreate',
        'productUpdate',
        'productDelete',
      ].includes(method);
      const graphqlError = catalogMethod ? safeCatalogGraphQLError(error) : undefined;
      if (queryCode && !graphqlError)
        throw new BadRequestException({
          code: queryCode,
          method,
          retryable: false,
          message: 'WhatsApp query did not complete successfully; verify before retrying.',
        });
      // Business GraphQL failures can include account details or signed image URLs.
      // Do not surface raw provider messages or invite automatic mutation replay.
      if (catalogMethod) {
        const providerStatus = error?.output?.statusCode;
        const recoveryRequired = message === 'Business access token recovery is required on the primary device';
        throw new BadRequestException({
          code: recoveryRequired ? 'baileys_catalog_recovery_required' : 'baileys_operation_failed',
          method,
          retryable: false,
          ...(Number.isInteger(providerStatus) ? { providerStatus } : {}),
          ...(graphqlError ? { graphqlError } : {}),
          message: recoveryRequired
            ? 'Business access token recovery is required on the primary device.'
            : graphqlError
              ? 'WhatsApp Business catalog GraphQL error: ' + graphqlError.message + '.'
              : 'WhatsApp Business catalog operation failed; verify account permissions and operation outcome.',
          remediation: 'Use a live catalog read before retrying a mutation; do not automatically replay it.',
        });
      }
      const methodMetadata = BAILEYS_METHOD_METADATA[method] as unknown as { parameters?: { name: string }[] };
      const hasJidParameter = ['jid', 'to', 'toJid', 'participants'].some((name) =>
        methodMetadata.parameters?.some((parameter) => parameter.name === name),
      );
      throw new BadRequestException({
        code: isConnectionFailure ? 'baileys_connection_unavailable' : 'baileys_operation_failed',
        method,
        message,
        ...(method === 'newsletterCreate' ? { retryable: false } : {}),
        remediation: isConnectionFailure
          ? 'Reconnect the WhatsApp instance and verify the operation outcome before retrying.'
          : hasJidParameter
            ? 'Verify that the JID belongs to the selected resource and that the connected account has permission.'
            : 'Verify that the connected WhatsApp account supports and has permission for this operation.',
      });
    }
  }

  // Business controller compatibility methods. Native 7.2.1 catalog reads
  // use MEX and an opaque cursor; never decode or rewrite the server cursor.
  private async resolveCatalogOwner(number?: string) {
    const connected = this.client?.user?.id ? createJid(this.client.user.id) : undefined;
    if (!connected) throw new BadRequestException('WhatsApp account is not connected');

    if (number && !/^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/.test(number) && !/^\+?[\d\s()-]+$/.test(number))
      throw new BadRequestException('Catalog owner must be a user PN or LID');
    const supplied = number ? createJid(number) : connected;
    const validOwner = (jid: string) => /^\d+@(s\.whatsapp\.net|lid)$/.test(jid);
    if (!validOwner(supplied)) throw new BadRequestException('Catalog owner must be a user PN or LID');
    const ownLid = this.client.authState.creds.me?.lid;
    if (!number || supplied === connected || (ownLid && supplied === createJid(ownLid))) {
      // Omitting the native owner lets Baileys choose the connected account LID.
      return { wuid: supplied, queryJid: undefined, name: this.client.user?.name };
    }

    const info = (await this.whatsappNumber({ numbers: [supplied] }))?.[0];
    if (!info?.exists || !info.jid) throw new BadRequestException('Catalog owner was not found');
    const wuid = createJid(info.jid);
    const lid = info.lid ? createJid(info.lid) : undefined;
    const queryJid = lid && /^\d+@lid$/.test(lid) ? lid : wuid;
    if (!validOwner(wuid) || !validOwner(queryJid)) throw new BadRequestException('Invalid catalog owner identity');
    return { wuid, queryJid, name: info.name };
  }

  private runCatalogRead<T>(operation: (assertActive: () => void) => Promise<T>): Promise<T> {
    const socket = this.client;
    return boundedRead(
      (signal) => {
        const assertActive = () => {
          signal.throwIfAborted();
          if (this.client !== socket) throw new BadRequestException('WhatsApp connection changed during catalog read');
        };
        assertActive();
        return operation(assertActive);
      },
      60_000,
      'Business catalog read deadline exceeded',
    );
  }

  public async fetchCatalog(instanceName: string, data: getCatalogDto) {
    return this.runCatalogRead(async (assertActive) => {
      const limit = data.limit ?? 10;
      if (!Number.isSafeInteger(limit) || limit < 1)
        throw new BadRequestException('Catalog limit must be a positive integer');
      const owner = await this.resolveCatalogOwner(data.number);
      assertActive();
      const business = await this.fetchBusinessProfile(owner.wuid, false, assertActive);
      assertActive();
      const products: Product[] = [];
      const seen = new Set<string>();
      let cursor = data.cursor || undefined;

      // Preserve the historical maximum of five pages per compatibility request.
      // The returned cursor allows callers to continue a larger catalog.
      for (let page = 0; page < 5; page++) {
        if (cursor) {
          if (seen.has(cursor)) throw new BadRequestException('Catalog pagination cursor repeated');
          seen.add(cursor);
        }
        assertActive();
        const result = await this.getCatalog({ jid: owner.queryJid, limit, cursor });
        assertActive();
        products.push(...result.products);
        cursor = result.nextPageCursor;
        if (!cursor) break;
      }
      if (cursor && seen.has(cursor)) throw new BadRequestException('Catalog pagination cursor repeated');

      return {
        wuid: owner.wuid,
        numberExists: true,
        isBusiness: business.isBusiness,
        catalogLength: products.length,
        catalog: products,
        catalogComplete: !cursor,
        nextPageCursor: cursor,
      };
    });
  }

  public async getCatalog({
    jid,
    limit,
    cursor,
  }: GetCatalogOptions): Promise<{ products: Product[]; nextPageCursor: string | undefined }> {
    const catalog = await this.client.getCatalog({ jid: jid ? createJid(jid) : undefined, limit, cursor });
    if (
      !Array.isArray(catalog?.products) ||
      (catalog.nextPageCursor != null && typeof catalog.nextPageCursor !== 'string')
    ) {
      throw new InternalServerErrorException('Invalid WhatsApp catalog response');
    }
    return { products: catalog.products, nextPageCursor: catalog.nextPageCursor || undefined };
  }

  public async fetchCollections(instanceName: string, data: getCollectionsDto) {
    return this.runCatalogRead(async (assertActive) => {
      const requested = data.limit ?? 20;
      if (!Number.isSafeInteger(requested) || requested < 1) {
        throw new BadRequestException('Collection limit must be a positive integer');
      }
      // Preserve the existing compatibility cap.
      const limit = Math.min(requested, 20);
      const owner = await this.resolveCatalogOwner(data.number);
      assertActive();
      const business = await this.fetchBusinessProfile(owner.wuid, false, assertActive);
      assertActive();
      const collections = await this.getCollections(owner.queryJid, limit);
      assertActive();

      return {
        wuid: owner.wuid,
        name: owner.name,
        numberExists: true,
        isBusiness: business.isBusiness,
        collectionsLength: collections.length,
        collections,
      };
    });
  }

  public async getCollections(jid?: string, limit?: number): Promise<CatalogCollection[]> {
    const result = await this.client.getCollections(jid ? createJid(jid) : undefined, limit);
    if (!Array.isArray(result?.collections))
      throw new InternalServerErrorException('Invalid WhatsApp collections response');
    return result.collections;
  }
}
