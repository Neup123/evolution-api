import { getCollectionsDto } from '@api/dto/business.dto';
import { OfferCallDto } from '@api/dto/call.dto';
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
  SendListDto,
  SendLocationDto,
  SendMediaDto,
  SendPollDto,
  SendPtvDto,
  SendReactionDto,
  SendStatusDto,
  SendStickerDto,
  SendTextDto,
  StatusMessage,
  TypeButton,
} from '@api/dto/sendMessage.dto';
import { BAILEYS_METHOD_METADATA } from '@api/integrations/channel/whatsapp/baileys.generated';
import { chatwootImport } from '@api/integrations/chatbot/chatwoot/utils/chatwoot-import-helper';
import * as s3Service from '@api/integrations/storage/s3/libs/minio.server';
import { ProviderFiles } from '@api/provider/sessions';
import { PrismaRepository } from '@api/repository/repository.service';
import { chatbotController, localReadService, waMonitor } from '@api/server.module';
import { CacheService } from '@api/services/cache.service';
import { ChannelStartupService } from '@api/services/channel.service';
import {
  acknowledgementTimestamps,
  alternateJid,
  directReceiptEvidence,
  mergeMessageArchiveState,
  messageArchiveStateFromStatus,
  messageUpdateIdentity,
} from '@api/services/message-archive.service';
import {
  buildDeleteMessageKey,
  hydrateArchivedMessageSecret,
  MessageKeyLike,
  preserveMessageKey,
  resolveDeleteMessageOwnership,
  resolveMaximumDeleteScope,
  selectArchivedMessage,
} from '@api/services/message-key.service';
import { applyMistakesToMessage } from '@api/services/mistakes-generator.service';
import {
  OutboundMessageQueueService,
  OutboundQueueCapacityError,
  OutboundQueueWaitTooLongError,
  QUEUEABLE_OUTBOUND_SAFETY_CODES,
} from '@api/services/outbound-message-queue.service';
import { OutboundSafetyService } from '@api/services/outbound-safety.service';
import { SettingsTemplateService } from '@api/services/settings-template.service';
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
import { Instance, Prisma } from '@prisma/client';
import { contactDelta, scopedGroupCacheKey } from '@utils/app-state-cache-delta';
import { boundedMediaRead, hydrateMediaBytes } from '@utils/archive-media-recovery';
import { statusKind, statusReadEnabled, validateStatusOptions } from '@utils/baileys-status';
import { CallOfferDeduplicator, callReplyRecipient } from '@utils/call-event-context';
import { createJid } from '@utils/createJid';
import { selectGroupHistoryRows, validateHistorySelection } from '@utils/group-history-selection';
import { inboundReplayKey, RecentInboundReplayGuard } from '@utils/inbound-replay-guard';
import { canonicalMediaParent, isLinkedMedia, validateLinkedMedia } from '@utils/linked-media';
import { makeProxyAgent, makeProxyAgentUndici } from '@utils/makeProxyAgent';
import { normalizeVideoGifOptions } from '@utils/media-gif-options';
import { nativeButtons, nativeList } from '@utils/native-interactive';
import {
  DELIVERY_UNKNOWN,
  DeliveryUnknownError,
  nativeMediaIdleTimeout,
  NativeSendGate,
  queryFailureCode,
  SendBusyError,
} from '@utils/native-send-gate';
import { asNativeLifecycle, canReuseNativeSocket, nativeLifecycleConfig } from '@utils/native-socket-lifecycle';
import { canonicalNewsletterKey, newsletterMutationKey, validateNewsletterPublication } from '@utils/newsletter-send';
import { getOnWhatsappCache, saveOnWhatsappCache } from '@utils/onWhatsappCache';
import { status } from '@utils/renderStatus';
import { sendTelemetry } from '@utils/sendTelemetry';
import useMultiFileAuthStatePrisma from '@utils/use-multi-file-auth-state-prisma';
import { AuthStateProvider } from '@utils/use-multi-file-auth-state-provider-files';
import { useMultiFileAuthStateRedisDb } from '@utils/use-multi-file-auth-state-redis-db';
import { resolveWaWebVersion } from '@utils/wa-web-version';
import {
  AuthoritativeLidRegistry,
  normalizeGroupJoinRequestIdentity,
  normalizeParticipantIdentity,
  responseContainsAuthoritativeLid,
  validateMessageKeyRemoteJid,
  validateOutboundIdentifier,
} from '@utils/whatsappIdentity';
import axios from 'axios';
import makeWASocket, {
  AnyMessageContent,
  bindWaitForEvent,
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
  fetchLatestWaWebVersion,
  generateMessageIDV2,
  generateWAMessageFromContent,
  getAggregateVotesInPollMessage,
  GetCatalogOptions,
  getContentType,
  getDevice,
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
import { join } from 'path';
import P from 'pino';
import qrcode, { QRCodeToDataURLOptions } from 'qrcode';
import sharp from 'sharp';
import { PassThrough, Readable } from 'stream';
import { v4 } from 'uuid';

import { retryCacheOptions } from '../../../../utils/baileys-retry-cache';
import { BaileysApiMethod, isBaileysApiMethod } from './baileys.methods';
import { BaileysMessageProcessor } from './baileysMessage.processor';
import { useVoiceCallsBaileys } from './voiceCalls/useVoiceCallsBaileys';

const groupMetadataCache = new CacheService(new CacheEngine(configService, 'groups').getEngine());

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

export class BaileysStartupService extends ChannelStartupService {
  private readonly authoritativeLids = new AuthoritativeLidRegistry();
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
    this.outboundSafety = new OutboundSafetyService(prismaRepository);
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
  private readonly msgRetryCounterCache: CacheStore = new NodeCache();
  private readonly userDevicesCache: CacheStore = new NodeCache({ stdTTL: 300000, useClones: false });
  private endSession = false;
  private logBaileys = this.configService.get<Log>('LOG').BAILEYS;
  private eventProcessingQueue: Promise<void> = Promise.resolve();
  private readonly callOffers = new CallOfferDeduplicator();
  private nativeLifecycleActive = false;
  private socketDisposal?: Promise<void>;
  private readonly inboundReplay = new RecentInboundReplayGuard();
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

  private readonly nativeSendGate = new NativeSendGate();

  private sendDeadlineMs(): number {
    const parsed = Number(process.env.EVOLUTION_SEND_TIMEOUT_MS);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 60_000;
  }

  private async withSendTimeout<T>(operation: () => Promise<T>): Promise<T> {
    return this.nativeSendGate.run(operation, this.sendDeadlineMs());
  }

  private sendBaileysMessage(...args: Parameters<WASocket['sendMessage']>) {
    const socket = this.client;
    return this.withSendTimeout(() => socket.sendMessage(...args));
  }

  private relayBaileysMessage(...args: Parameters<WASocket['relayMessage']>) {
    const socket = this.client;
    return this.withSendTimeout(() => socket.relayMessage(...args));
  }

  public async logoutInstance() {
    clearInterval(this.connectionSupervisor);
    clearInterval(this.socketWatchdog);
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.stopOutboundQueueWorker();
    this.messageProcessor.onDestroy();
    await this.client?.logout('Log out instance: ' + this.instanceName);

    this.client?.ws?.close();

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

  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnectAttempts = 0;
  // A 515 restart handshake may produce a trailing 401 on the same session.
  private lastStream515At = 0;
  private readonly stream515GraceMs = 30_000;
  private reconnectInFlight = false;
  private readonly reconnectAttemptTimeoutMs = 30_000;
  private readonly reconnectBackoffBaseMs = 1_000;
  private pendingReconnect?: {
    settle: (kind: 'opened' | 'closed' | 'terminal', code?: number) => void;
  };
  private connectionRevision = 0;
  private statusWriteQueue: Promise<void> = Promise.resolve();
  private socketBuildRevision = 0;
  private activeSocketBuildRevision = 0;
  private socketWatchdog?: ReturnType<typeof setInterval>;
  private connectionSupervisor?: ReturnType<typeof setInterval>;
  private openObservedAt = 0;
  private socketClosedObservedAt = 0;
  private readonly openReconcileDelayMs = 120_000;

  // Independent of Baileys events and reconnect attempt promises. An orphaned
  // open or a lost reconnect timer must never leave an HTTP-healthy process idle.
  private startConnectionSupervisor() {
    clearInterval(this.connectionSupervisor);
    this.connectionSupervisor = setInterval(() => {
      void this.superviseConnection().catch((error) =>
        this.logger.error(`Connection supervisor failed instance=${this.instanceName}: ${String(error)}`),
      );
    }, 60_000);
    this.connectionSupervisor.unref?.();
  }

  private async superviseConnection(): Promise<void> {
    if (this.endSession || !this.client) return;
    const socket = this.client;
    if (this.stateConnection.state === 'close') {
      const code = this.stateConnection.statusReason;
      if (!this.reconnectTimer && !this.reconnectInFlight && this.shouldReconnectAfterClose(code)) {
        this.logger.warn(`Connection supervisor instance=${this.instanceName} result=rearm-reconnect code=${code}`);
        this.scheduleReconnect(code);
      }
      return;
    }
    if (this.stateConnection.state !== 'open') return;

    if ((socket.ws as any)?.isOpen === false) {
      if (!this.socketClosedObservedAt) this.socketClosedObservedAt = Date.now();
      // Two independent observations are required; a transient WS transition
      // must not be treated as evidence that a paired session is lost.
      if (Date.now() - this.socketClosedObservedAt >= 60_000) {
        this.logger.warn(`Connection supervisor instance=${this.instanceName} result=socket-closed`);
        await this.connectionUpdate(
          {
            connection: 'close',
            lastDisconnect: {
              error: new Boom('WhatsApp WebSocket stayed closed', { statusCode: DisconnectReason.connectionLost }),
              date: new Date(),
            },
          },
          socket,
        );
      }
      return;
    }
    this.socketClosedObservedAt = 0;
    if (
      (socket.ws as any)?.isOpen !== true ||
      !this.openObservedAt ||
      Date.now() - this.openObservedAt < this.openReconcileDelayMs
    )
      return;

    const stored = await this.prismaRepository.instance.findUnique({
      where: { id: this.instanceId },
      select: { connectionStatus: true },
    });
    if (socket !== this.client || this.stateConnection.state !== 'open') return;
    if (stored?.connectionStatus !== 'open') {
      this.logger.warn(
        `Connection supervisor instance=${this.instanceName} result=orphan-open db=${stored?.connectionStatus ?? 'missing'}; reconciling`,
      );
      await this.completeOpenConnection(
        socket,
        (socket.user?.name ?? socket.user?.verifiedName ?? this.instance.name) as string,
      );
    }
  }

  // Serialize status writes and reject stale transitions before they enter the database.
  // A close queued behind an in-flight open write is always applied last.
  private async persistConnectionTransition(revision: number, data: Prisma.InstanceUpdateInput): Promise<boolean> {
    // A service wrapping an existing socket may not have a queued write yet.
    const previousWrite = this.statusWriteQueue ?? Promise.resolve();
    const write = previousWrite
      .catch(() => undefined)
      .then(async () => {
        if (revision !== this.connectionRevision) return false;
        await this.prismaRepository.instance.update({ where: { id: this.instanceId }, data });
        return true;
      });
    this.statusWriteQueue = write.then(
      () => undefined,
      (error) => this.logger.error(error),
    );
    return await write;
  }

  private watchdogRecoveryInFlight = false;
  private readonly socketProbeIntervalMs = 60_000;
  private readonly socketProbeTimeoutMs = 10_000;

  // Detection is bounded by one 60-second interval plus a 10-second probe.
  // The first reconnect is scheduled within a further 1 second; issue #42's
  // 30-second attempt deadline bounds that attempt, not total recovery when
  // WhatsApp remains unavailable.
  private watchSocket(socket: WASocket) {
    clearInterval(this.socketWatchdog);
    let checking = false;
    this.socketWatchdog = setInterval(async () => {
      if (checking || socket !== this.client || this.stateConnection.state !== 'open') return;
      checking = true;
      try {
        await this.checkSocketHealth(socket);
      } catch (error) {
        this.logger.error(`Socket watchdog unexpected failure: ${String(error)}`);
      } finally {
        checking = false;
      }
    }, this.socketProbeIntervalMs);
    this.socketWatchdog.unref?.();
  }

  private async checkSocketHealth(socket: WASocket): Promise<void> {
    if (
      socket !== this.client ||
      this.stateConnection.state !== 'open' ||
      this.reconnectTimer ||
      this.watchdogRecoveryInFlight
    )
      return;

    // Only probe instances that are genuinely exposed as 'open' to API consumers.
    const stored = await this.prismaRepository.instance.findUnique({
      where: { id: this.instanceId },
      select: { connectionStatus: true },
    });
    if (stored?.connectionStatus !== 'open' || socket !== this.client || this.stateConnection.state !== 'open') return;

    const started = Date.now();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        socket.query(
          {
            tag: 'iq',
            attrs: { to: 's.whatsapp.net', type: 'get', xmlns: 'w:p' },
            content: [{ tag: 'ping', attrs: {} }],
          },
          this.socketProbeTimeoutMs,
        ),
        new Promise<never>((_, reject) => {
          deadline = setTimeout(() => reject(new Error('Baileys ping timed out')), this.socketProbeTimeoutMs);
          deadline.unref?.();
        }),
      ]);
      this.logger.info(
        `Socket watchdog instance=${this.instanceName} result=healthy durationMs=${Date.now() - started}`,
      );
    } catch (error) {
      if (
        socket !== this.client ||
        this.stateConnection.state !== 'open' ||
        this.reconnectTimer ||
        this.watchdogRecoveryInFlight
      )
        return;
      this.watchdogRecoveryInFlight = true;
      const reason = error instanceof Error ? error.message : String(error);
      // A failed IQ ping is not proof of a dead transport: delayed WA replies
      // and server-side throttling must not terminate an otherwise open socket.
      if ((socket.ws as any)?.isOpen !== false) {
        this.watchdogRecoveryInFlight = false;
        this.logger.warn(
          `Socket watchdog instance=${this.instanceName} result=degraded durationMs=${Date.now() - started} reason=${reason}; socket retained`,
        );
        return;
      }
      this.logger.warn(
        `Socket watchdog instance=${this.instanceName} result=socket-closed durationMs=${Date.now() - started} reason=${reason}; reconnect triggered`,
      );

      const disconnectError = new Boom('WhatsApp socket health probe failed', {
        statusCode: DisconnectReason.connectionLost,
      });
      try {
        // Use the ordinary close transition, even if Baileys never emits close.
        // It persists a truthful non-open state and schedules the same backoff path.
        await this.connectionUpdate({
          connection: 'close',
          lastDisconnect: { error: disconnectError, date: new Date() },
        });
      } catch (transitionError) {
        this.logger.error(`Socket watchdog close transition failed: ${String(transitionError)}`);
        this.stateConnection = { state: 'close', statusReason: DisconnectReason.connectionLost };
        this.scheduleReconnect(DisconnectReason.connectionLost);
      } finally {
        try {
          await socket.end(disconnectError);
        } catch (endError) {
          this.logger.error(`Socket watchdog socket end failed: ${String(endError)}`);
        }
        this.watchdogRecoveryInFlight = false;
      }
    } finally {
      if (deadline) clearTimeout(deadline);
    }
  }

  private shouldReconnectAfterClose(statusCode?: number): boolean {
    // Baileys 7.0.0-rc14 has exactly one confirmed non-retryable session
    // close: loggedOut (401), which requires re-pairing. In particular, 408
    // (connectionLost/timedOut), 403, 411, 440, 500 and unknown status codes
    // must not be interpreted as proof of logout or gated on possibly stale
    // authState.creds.registered. Retry them using capped backoff.
    if (statusCode !== DisconnectReason.loggedOut) return true;
    // A 515 restart handshake can be followed by a stale 401 emitted by the
    // old socket. Preserve the existing short guard against false logout.
    return this.lastStream515At > 0 && Date.now() - this.lastStream515At <= this.stream515GraceMs;
  }

  private scheduleReconnect(statusCode?: number) {
    if (this.reconnectTimer || this.reconnectInFlight || this.stateConnection.state !== 'close') return;
    const ceilingMs = Math.min(60_000, this.reconnectBackoffBaseMs * 2 ** Math.min(this.reconnectAttempts, 16));
    // Full jitter spreads 428 storms across accounts; restartRequired (515)
    // must reconnect immediately instead of using the backoff window.
    const delay = statusCode === 515 ? 0 : Math.floor(Math.random() * ceilingMs);
    this.logger.warn(
      `Reconnect attempt ${this.reconnectAttempts + 1} scheduled instance=${this.instanceName} ` +
        `code=${statusCode ?? 'unknown'} nextRetrySeconds=${(delay / 1000).toFixed(3)} ` +
        `backoffCeilingSeconds=${(ceilingMs / 1000).toFixed(3)}`,
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.runReconnectAttempt(statusCode).catch((error) => {
        this.logger.error(`Reconnect supervisor unexpected failure instance=${this.instanceName}: ${String(error)}`);
        // An exception outside the normal outcome path must never strand
        // reconnectInFlight=true and permanently suppress later attempts.
        this.reconnectInFlight = false;
        if (this.stateConnection.state === 'close') this.scheduleReconnect(statusCode);
      });
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private async runReconnectAttempt(statusCode?: number): Promise<void> {
    if (this.reconnectInFlight || this.stateConnection.state !== 'close') return;
    this.reconnectInFlight = true;
    const attempt = ++this.reconnectAttempts;
    this.logger.info(
      `Reconnect attempt ${attempt} started after close code ${statusCode ?? 'unknown'} instance=${this.instanceName}`,
    );

    // connectToWhatsapp resolves when a socket is constructed, not when it opens.
    // The attempt succeeds only on an actual 'open' event, with a 30-second deadline.
    const outcome = await new Promise<{
      kind: 'opened' | 'closed' | 'terminal' | 'threw' | 'timed_out';
      code?: number;
      error?: unknown;
    }>((resolve) => {
      let completed = false;
      const finish = (result: {
        kind: 'opened' | 'closed' | 'terminal' | 'threw' | 'timed_out';
        code?: number;
        error?: unknown;
      }) => {
        if (completed) return;
        completed = true;
        clearTimeout(deadline);
        this.pendingReconnect = undefined;
        resolve(result);
      };
      this.pendingReconnect = { settle: (kind, code) => finish({ kind, code }) };
      const deadline = setTimeout(() => finish({ kind: 'timed_out' }), this.reconnectAttemptTimeoutMs);
      deadline.unref?.();
      const reusable = canReuseNativeSocket(
        this.client,
        this.nativeLifecycleActive,
        Boolean(this.instance?.authState?.state?.creds?.registered),
        this.activeSocketBuildRevision,
        this.socketBuildRevision,
      );
      const attemptConnection = reusable
        ? asNativeLifecycle(this.client)!.connect()
        : this.connectToWhatsapp(this.phoneNumber);
      void attemptConnection.catch((error) => finish({ kind: 'threw', error }));
    });

    this.logger.info(
      `Reconnect attempt ${attempt} outcome=${outcome.kind} code=${outcome.code ?? statusCode ?? 'unknown'}`,
    );
    if (outcome.kind === 'threw') this.logger.error(outcome.error);

    // A live WS may have delivered open while a profile lookup was blocked.
    // Reconcile it before treating the 30-second deadline as socket death.
    // The connectionUpdate callback can switch state across the await above.
    // Read it through the getter so TS does not retain the earlier 'close' narrowing.
    if (
      outcome.kind === 'timed_out' &&
      this.connectionStatus.state === 'open' &&
      (this.client?.ws as any)?.isOpen === true
    ) {
      const liveSocket = this.client;
      this.logger.warn(`Reconnect attempt ${attempt} outcome=timeout-with-open-socket; attempting DB reconciliation`);
      const reconciled = await this.completeOpenConnection(
        liveSocket,
        (liveSocket.user?.name ?? liveSocket.user?.verifiedName ?? this.instance.name) as string,
      );
      if (reconciled) {
        this.logger.info(`Reconnect attempt ${attempt} outcome=late_open_reconciled`);
        this.reconnectInFlight = false;
        return;
      }
    }

    if (outcome.kind === 'timed_out' || outcome.kind === 'threw') {
      // Invalidate late events and socket construction from the failed attempt.
      // A thrown initialization may already have emitted 'connecting'.
      this.socketBuildRevision++;
      this.stateConnection = { state: 'close', statusReason: DisconnectReason.connectionLost };
      const revision = ++this.connectionRevision;
      try {
        await this.persistConnectionTransition(revision, { connectionStatus: 'close' });
      } catch (error) {
        this.logger.error(error);
      }
      try {
        await this.client?.end(
          new Boom('WhatsApp reconnect attempt failed', { statusCode: DisconnectReason.connectionLost }),
        );
      } catch (error) {
        this.logger.error(error);
      }
    }

    this.reconnectInFlight = false;
    if (outcome.kind === 'opened') {
      this.logger.info(
        `Reconnect loop stopped instance=${this.instanceName} reason=recovered code=${outcome.code ?? statusCode ?? 'unknown'} attempts=${attempt}`,
      );
    } else if (outcome.kind !== 'terminal' && this.stateConnection.state === 'close') {
      // The close handler may already have tried to schedule while
      // reconnectInFlight was true. Always re-arm after releasing that latch.
      this.scheduleReconnect(outcome.code ?? statusCode);
    } else if (outcome.kind !== 'terminal') {
      this.logger.warn(
        `Reconnect loop paused instance=${this.instanceName} state=${this.stateConnection.state} code=${outcome.code ?? statusCode ?? 'unknown'} attempt=${attempt}; supervisor will re-evaluate`,
      );
    }
    // The terminal close handler emits the single explicit stopped line.
  }

  // The only successful open completion path: status write, settle, watchdog
  // and background worker are committed together. A skipped stale write is
  // never acknowledged; the independent supervisor can repair it later.
  private async completeOpenConnection(socket: WASocket, profileName: string): Promise<boolean> {
    if (
      socket !== this.client ||
      this.stateConnection.state !== 'open' ||
      (socket.ws as any)?.isOpen !== true ||
      (this.activeSocketBuildRevision !== undefined && this.activeSocketBuildRevision !== this.socketBuildRevision)
    ) {
      this.logger.warn(
        `Open completion ignored instance=${this.instanceName} guard=socket-state-transport-or-generation`,
      );
      return false;
    }
    const revision = this.connectionRevision;
    let persisted = false;
    try {
      persisted = await this.persistConnectionTransition(revision, {
        ownerJid: this.instance.wuid,
        profileName,
        profilePicUrl: this.instance.profilePictureUrl,
        connectionStatus: 'open',
        disconnectionAt: null,
        disconnectionReasonCode: null,
        disconnectionObject: null,
      });
    } catch (error) {
      this.logger.error(`Could not persist WhatsApp open transition: ${String(error)}`);
      if (revision === this.connectionRevision && socket === this.client) {
        this.stateConnection = { state: 'close', statusReason: DisconnectReason.connectionLost };
        clearInterval(this.socketWatchdog);
        this.stopOutboundQueueWorker();
        this.pendingReconnect?.settle('closed', DisconnectReason.connectionLost);
        this.scheduleReconnect(DisconnectReason.connectionLost);
      }
      return false;
    }
    if (!persisted) {
      this.logger.warn(
        `Open completion ignored instance=${this.instanceName} guard=queued-write-stale revision=${revision} current=${this.connectionRevision}`,
      );
      return false;
    }
    if (this.stateConnection.state !== 'open' || revision !== this.connectionRevision || socket !== this.client) {
      this.logger.warn(
        `Open completion after persist instance=${this.instanceName} guard=state-revision-or-socket revision=${revision} current=${this.connectionRevision}`,
      );
      return false;
    }

    this.pendingReconnect?.settle('opened');
    this.watchSocket(socket);
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.reconnectAttempts = 0;
    this.startOutboundQueueWorker();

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
    });
    return true;
  }

  private async connectionUpdate(
    { qr, connection, lastDisconnect }: Partial<ConnectionState>,
    socket: WASocket = this.client,
  ) {
    if (socket !== this.client) {
      this.logger.warn(
        `Connection update ignored instance=${this.instanceName} guard=stale-socket connection=${connection ?? 'none'}`,
      );
      return;
    }
    // Built sockets must match the active generation. An adopted socket without
    // a generation marker is still the current socket and must report transitions.
    if (this.activeSocketBuildRevision !== undefined && this.activeSocketBuildRevision !== this.socketBuildRevision) {
      this.logger.warn(
        `Connection update ignored instance=${this.instanceName} guard=build-revision active=${this.activeSocketBuildRevision} current=${this.socketBuildRevision} connection=${connection ?? 'none'}`,
      );
      return;
    }
    // A delayed 'connecting' or QR-only event is not allowed to demote a
    // socket which is already demonstrably open. Otherwise the subsequent
    // profile await can leave in-memory 'connecting' and DB 'close' forever.
    if (
      this.stateConnection.state === 'open' &&
      (socket.ws as any)?.isOpen === true &&
      (connection === 'connecting' || (qr && !connection))
    ) {
      this.logger.warn(`Connection update ignored instance=${this.instanceName} guard=late-connecting-on-open`);
      return;
    }
    const revision =
      qr || connection
        ? (this.connectionRevision = (this.connectionRevision ?? 0) + 1)
        : (this.connectionRevision ??= 0);
    if (connection) {
      this.stateConnection = {
        state: connection,
        statusReason: (lastDisconnect?.error as Boom)?.output?.statusCode ?? 200,
      };
    }
    if (connection === 'close') {
      const code = (lastDisconnect?.error as Boom)?.output?.statusCode;
      const terminal = !this.shouldReconnectAfterClose(code);
      this.pendingReconnect?.settle(terminal ? 'terminal' : 'closed', code);
    }

    if (qr) {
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
        });

        this.endSession = true;

        return this.eventEmitter.emit('no.connection', this.instance.name);
      }

      this.instance.qrcode.count++;

      const color = this.configService.get<QrCode>('QRCODE').COLOR;

      const optsQrcode: QRCodeToDataURLOptions = {
        margin: 3,
        scale: 4,
        errorCorrectionLevel: 'H',
        color: { light: '#ffffff', dark: color },
      };

      const qrGeneration = this.instance.qrcode.count;
      if (this.phoneNumber) {
        this.instance.qrcode.pairingCode = null;
        try {
          await delay(1000);
          if (
            socket !== this.client ||
            qrGeneration !== this.instance.qrcode.count ||
            revision !== this.connectionRevision
          )
            return;
          const accepted = await socket.requestPairingCode(this.phoneNumber);
          if (
            socket !== this.client ||
            qrGeneration !== this.instance.qrcode.count ||
            revision !== this.connectionRevision
          )
            return;
          this.instance.qrcode.pairingCode = accepted;
        } catch {
          if (
            socket !== this.client ||
            qrGeneration !== this.instance.qrcode.count ||
            revision !== this.connectionRevision
          )
            return;
          // Stable Baileys throws on server refusal. Never advertise an old
          // or unaccepted pairing code; the current QR remains available.
          this.instance.qrcode.pairingCode = null;
          this.logger.warn('WhatsApp pairing-code request refused or timed out; use current QR or retry later');
        }
      } else {
        this.instance.qrcode.pairingCode = null;
      }

      qrcode.toDataURL(qr, optsQrcode, (error, base64) => {
        if (
          socket !== this.client ||
          qrGeneration !== this.instance.qrcode.count ||
          revision !== this.connectionRevision
        )
          return;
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

      this.logger.info(`WhatsApp pairing QR refreshed instance=${this.instance.name} count=${qrGeneration}`);

      await this.persistConnectionTransition(revision, { connectionStatus: 'connecting' });
    }

    if (connection === 'close') {
      this.openObservedAt = 0;
      this.socketClosedObservedAt = 0;
      clearInterval(this.socketWatchdog);
      this.stopOutboundQueueWorker();
      const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
      const shouldReconnect = this.shouldReconnectAfterClose(statusCode);
      // Invalidate generation-managed sockets after terminal closes. An
      // externally supplied socket has no build generation to invalidate.
      if (!shouldReconnect && this.activeSocketBuildRevision !== undefined) this.socketBuildRevision++;
      // Persist only the diagnostic fields, not the raw Boom/socket object.
      const disconnectionObject = lastDisconnect
        ? JSON.stringify({
            statusCode: statusCode ?? null,
            message: (lastDisconnect.error as Error)?.message ?? 'Unknown disconnect',
          })
        : null;
      try {
        await this.persistConnectionTransition(revision, {
          connectionStatus: 'close',
          disconnectionAt: new Date(),
          disconnectionReasonCode: statusCode ?? null,
          disconnectionObject,
        });
      } catch (error) {
        // Database errors must not swallow the native close's reconnect.
        this.logger.error(`Could not persist WhatsApp close transition: ${String(error)}`);
      }
      if (shouldReconnect) {
        this.scheduleReconnect(statusCode);
        this.sendDataWebhook(Events.CONNECTION_UPDATE, { instance: this.instance.name, ...this.stateConnection });
      } else {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = undefined;
        this.logger.warn(
          `Reconnect loop stopped instance=${this.instanceName} reason=logged-out code=${statusCode ?? 'unknown'} attempt=${this.reconnectAttempts}; re-pairing required`,
        );
        this.sendDataWebhook(Events.STATUS_INSTANCE, {
          instance: this.instance.name,
          status: 'closed',
          disconnectionAt: new Date(),
          disconnectionReasonCode: statusCode,
          disconnectionObject,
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

        this.sendDataWebhook(Events.CONNECTION_UPDATE, { instance: this.instance.name, ...this.stateConnection });
      }
    }

    if (connection === 'open') {
      this.openObservedAt = Date.now();
      this.socketClosedObservedAt = 0;
      this.instance.wuid = this.client.user.id.replace(/:\d+/, '');
      try {
        const profilePic = await this.profilePicture(this.instance.wuid);
        this.instance.profilePictureUrl = profilePic.profilePictureUrl;
      } catch {
        this.instance.profilePictureUrl = null;
      }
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

      const profileName = (await this.getProfileName()) as string;
      if (this.stateConnection.state !== 'open' || socket !== this.client) {
        this.logger.warn(
          `Connection open ignored instance=${this.instanceName} guard=state-or-socket revision=${revision} current=${this.connectionRevision}`,
        );
        return;
      }
      if (revision !== this.connectionRevision) {
        this.logger.warn(
          `Connection open revision advanced instance=${this.instanceName} guard=profile-await old=${revision} current=${this.connectionRevision}; reconciling`,
        );
      }
      await this.completeOpenConnection(socket, profileName);
    }

    if (connection === 'connecting') {
      await this.persistConnectionTransition(revision, { connectionStatus: 'connecting' });
      this.sendDataWebhook(Events.CONNECTION_UPDATE, { instance: this.instance.name, ...this.stateConnection });
    }
  }

  private async getMessage(key: MessageKeyLike, full = false, requireCompleteIdentity = false) {
    if (!key?.id || (requireCompleteIdentity && (!key.remoteJid || typeof key.fromMe !== 'boolean'))) {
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
      return hydrateArchivedMessageSecret(stored.message as unknown as proto.IMessage);
    } catch {
      return undefined;
    }
  }

  private async defineAuthState() {
    const db = this.configService.get<Database>('DATABASE');
    const cache = this.configService.get<CacheConf>('CACHE');

    const provider = this.configService.get<ProviderSession>('PROVIDER');

    if (provider?.ENABLED) {
      return await this.authStateProvider.authStateProvider(this.instance.id);
    }

    if (cache?.REDIS.ENABLED && cache?.REDIS.SAVE_INSTANCES) {
      this.logger.info('Redis enabled');
      return await useMultiFileAuthStateRedisDb(this.instance.id, this.cache);
    }

    if (db.SAVE_DATA.INSTANCE) {
      return await useMultiFileAuthStatePrisma(this.instance.id, this.cache);
    }
  }

  private async disposeClientForRebuild(): Promise<void> {
    if (this.socketDisposal) return this.socketDisposal;
    const previous = this.client;
    if (!previous) return;
    this.activeSocketBuildRevision = undefined;
    this.client = undefined;
    const native = this.nativeLifecycleActive && asNativeLifecycle(previous);
    const disposal = (async () => {
      try {
        if (native) await native.destroy(new Error('Superseded WhatsApp socket'));
        else {
          (previous.ev as any)?.removeAllListeners?.();
          await previous.end(new Error('Superseded WhatsApp socket'));
          previous.ws?.close();
        }
      } catch {
        this.client = previous;
        throw new Error('Could not dispose superseded WhatsApp socket');
      }
    })();
    this.socketDisposal = disposal;
    try {
      await disposal;
    } finally {
      if (this.socketDisposal === disposal) this.socketDisposal = undefined;
    }
  }

  private async createClient(number?: string, buildRevision = this.socketBuildRevision): Promise<WASocket> {
    const lifecycle = nativeLifecycleConfig(
      process.env.EVOLUTION_BAILEYS_NATIVE_LIFECYCLE,
      process.env.EVOLUTION_BAILEYS_NATIVE_LIFECYCLE === 'true' ? require('baileys/package.json').version : '',
    );
    if (buildRevision !== this.socketBuildRevision) throw new Error('Superseded WhatsApp socket build');
    await this.disposeClientForRebuild();
    if (buildRevision !== this.socketBuildRevision) throw new Error('Superseded WhatsApp socket build');
    const authState = await this.defineAuthState();
    if (buildRevision !== this.socketBuildRevision) throw new Error('Superseded WhatsApp socket build');
    this.instance.authState = authState;

    const session = this.configService.get<ConfigSessionPhone>('CONFIG_SESSION_PHONE');

    let browserOptions = {};

    if (number || this.phoneNumber) {
      this.phoneNumber = number;

      this.logger.info(`Phone number: ${number}`);
    } else {
      const browser: WABrowserDescription = [session.CLIENT, session.NAME, session.VERSION];
      browserOptions = { browser };

      this.logger.info(`Browser: ${browser}`);
    }

    // #2777: persist the last good WA Web revision on the existing
    // /evolution/instances Docker volume, not in a disposable process cache.
    const baileysVersion = await resolveWaWebVersion({
      cachePath: process.env.EVOLUTION_WA_VERSION_CACHE_PATH || join(process.cwd(), 'instances', 'wa-web-version.json'),
      fetchVersion: ({ signal }) => fetchLatestWaWebVersion({ signal }),
    });
    if (buildRevision !== this.socketBuildRevision) throw new Error('Superseded WhatsApp socket build');
    const version = baileysVersion.version;
    const log = `Baileys version: ${version.join('.')}`;

    this.logger.info(`${log} (source=${baileysVersion.source})`);
    if (baileysVersion.error) this.logger.warn(`WA version resolution: ${baileysVersion.error}`);
    if (baileysVersion.cacheWriteFailed) this.logger.warn('WA version cache could not be persisted');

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
      ...lifecycle,
      version,
      logger: P({ level: this.logBaileys }),
      printQRInTerminal: false,
      auth: {
        creds: this.instance.authState.state.creds,
        keys: makeCacheableSignalKeyStore(this.instance.authState.state.keys, P({ level: 'error' }) as any),
      },
      msgRetryCounterCache: this.msgRetryCounterCache,
      ...{ recentMessageCache: retryCacheOptions() },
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
      ...{ autoImportGroupHistory: false },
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

    // A slow proxy lookup may have been superseded after the earlier revision check.
    if (buildRevision !== this.socketBuildRevision) throw new Error('Superseded WhatsApp socket build');
    this.endSession = false;

    // Never allow two sockets to use the same credential state. Do not call
    // logout(): this is a reconnect, and logout would revoke paired creds.
    this.client = makeWASocket(socketConfig);
    this.nativeLifecycleActive = Boolean(lifecycle);
    if (lifecycle && !asNativeLifecycle(this.client)) {
      await this.client.end(new Error('Native lifecycle unavailable'));
      throw new Error('Native Baileys lifecycle methods unavailable');
    }
    this.startConnectionSupervisor();
    this.client.ws.on('CB:stream:error', (node: { attrs?: { code?: string | number } }) => {
      if (String(node?.attrs?.code) === '515') this.lastStream515At = Date.now();
    });
    this.activeSocketBuildRevision = buildRevision;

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

    if (this.nativeLifecycleActive) {
      const socket = this.client;
      // connect() resolves on login, not construction. Preserve Evolution's
      // existing open-event/DB acceptance gate and avoid a second reconnect loop.
      void asNativeLifecycle(socket)!
        .connect()
        .catch(() => {
          if (socket === this.client) this.logger.warn('Native WhatsApp connection attempt ended before open');
        });
    }
    return this.client;
  }

  public async connectToWhatsapp(number?: string): Promise<WASocket> {
    const buildRevision = ++this.socketBuildRevision;
    try {
      this.loadChatwoot();
      this.loadSettings();
      await this.loadWebhook();
      this.loadProxy();

      // Recreate the message processor so it is active after reconnection.
      this.messageProcessor.mount({
        onMessageReceive: this.messageHandle['messages.upsert'].bind(this),
      });

      if (buildRevision !== this.socketBuildRevision) throw new Error('Superseded WhatsApp socket build');
      return await this.createClient(number, buildRevision);
    } catch (error) {
      this.logger.error(error);
      throw new InternalServerErrorException(error?.toString());
    }
  }

  public async reloadConnection(): Promise<WASocket> {
    try {
      return await this.createClient(this.phoneNumber, ++this.socketBuildRevision);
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
        const contactsRaw: any = contacts.map((contact) => ({
          remoteJid: contact.id,
          pushName: contact?.name || contact?.verifiedName || contact.id.split('@')[0],
          profilePicUrl: null,
          instanceId: this.instanceId,
        }));

        if (contactsRaw.length > 0) {
          this.sendDataWebhook(Events.CONTACTS_UPSERT, contactsRaw);

          if (this.configService.get<Database>('DATABASE').SAVE_DATA.CONTACTS)
            await this.prismaRepository.contact.createMany({ data: contactsRaw, skipDuplicates: true });

          const usersContacts = contactsRaw.filter((c) => c.remoteJid.includes('@s.whatsapp'));
          if (usersContacts) {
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
      // only an explicit null clears the persisted photo URL.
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

    const existing = await this.prismaRepository.message.findUnique({
      where: { instanceId_waMessageId: { instanceId: this.instanceId, waMessageId } },
    });
    const remoteJid = existing?.remoteJid ?? observedRemoteJid;
    const remoteJidAlt = existing?.remoteJidAlt ?? observedRemoteJidAlt ?? alternateJid(remoteJid, observedRemoteJid);
    const archiveState = mergeMessageArchiveState(existing?.archiveState, incomingState);
    const incomingTimestamps = acknowledgementTimestamps(incomingState);
    const key = {
      ...messageRaw.key,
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
      ...incomingTimestamps,
      serverAcceptedAt: existing?.serverAcceptedAt ?? incomingTimestamps.serverAcceptedAt,
      deliveredAt: existing?.deliveredAt ?? incomingTimestamps.deliveredAt,
      readAt: existing?.readAt ?? incomingTimestamps.readAt,
    };

    const { messageTimestamp: originalSendTimestamp, ...updateData } = commonData;
    return this.prismaRepository.message.upsert({
      where: { instanceId_waMessageId: { instanceId: this.instanceId, waMessageId } },
      create: { ...updateData, messageTimestamp: originalSendTimestamp, archiveOrigin },
      update: updateData,
    });
  }

  private readonly messageHandle = {
    'messaging-history.set': async ({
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
    }) => {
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

        if (syncType === proto.HistorySync.HistorySyncType.ON_DEMAND) {
          console.log('received on-demand history sync, messages=', messages);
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

          const maxBatchTimestamp = Math.max(...messages.map((message) => message.messageTimestamp as number));

          const processBatch = maxBatchTimestamp >= timestampLimitToImport;

          if (!processBatch) {
            return;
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
        this.logger.error(error);
      }
    },

    'messages.upsert': async (
      { messages, type, requestId }: { messages: WAMessage[]; type: MessageUpsertType; requestId?: string },
      settings: any,
    ) => {
      try {
        for (const received of messages) {
          try {
            if (!received?.key?.id || !received.key.remoteJid) continue;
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
            const editedMessage =
              received?.message?.protocolMessage || received?.message?.editedMessage?.message?.protocolMessage;

            if (editedMessage) {
              if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled)
                this.chatwootService.eventWhatsapp(
                  'messages.edit',
                  { instanceName: this.instance.name, instanceId: this.instance.id },
                  editedMessage,
                );

              await this.sendDataWebhook(Events.MESSAGES_EDITED, editedMessage);

              if (received.key?.id && editedMessage.key?.id) {
                await this.baileysCache.set(`protocol_${received.key.id}`, editedMessage.key.id, 60 * 60 * 24);
              }

              const oldMessage = await this.getMessage(editedMessage.key, true);
              if ((oldMessage as any)?.id) {
                await this.prismaRepository.message.update({
                  where: { id: (oldMessage as any).id },
                  data: {
                    message: editedMessage.editedMessage as any,
                    status: 'EDITED',
                  },
                });
                await this.prismaRepository.messageUpdate.create({
                  data: {
                    fromMe: editedMessage.key.fromMe,
                    keyId: editedMessage.key.id,
                    remoteJid: editedMessage.key.remoteJid,
                    status: 'EDITED',
                    instanceId: this.instanceId,
                    messageId: (oldMessage as any).id,
                  },
                });
              }
            }

            if (editedMessage && replayKey) this.inboundReplay.remember(replayKey);
            if ((type !== 'notify' && type !== 'append') || editedMessage || !received?.message) {
              continue;
            }

            if (Long.isLong(received.messageTimestamp)) {
              received.messageTimestamp = received.messageTimestamp?.toNumber();
            }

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

            if (settings?.groupsIgnore && received.key.remoteJid.includes('@g.us')) {
              continue;
            }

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

            const messageRaw = this.prepareMessage(received);

            if (messageRaw.messageType === 'pollUpdateMessage') {
              const pollCreationKey = messageRaw.message.pollUpdateMessage.pollCreationMessageKey;
              const pollMessage = (await this.getMessage(pollCreationKey, true)) as proto.IWebMessageInfo;
              const pollMessageSecret = (await this.getMessage(pollCreationKey)) as any;

              if (pollMessage) {
                const pollOptions =
                  (pollMessage.message as any).pollCreationMessage?.options ||
                  (pollMessage.message as any).pollCreationMessageV3?.options ||
                  [];
                const pollVote = messageRaw.message.pollUpdateMessage.vote;

                const voterJid = received.key.fromMe
                  ? this.instance.wuid
                  : received.key.participant || received.key.remoteJid;

                let pollEncKey = pollMessageSecret?.messageContextInfo?.messageSecret;

                let successfulVoterJid = voterJid;

                if (typeof pollEncKey === 'string') {
                  pollEncKey = Buffer.from(pollEncKey, 'base64');
                } else if (pollEncKey?.type === 'Buffer' && Array.isArray(pollEncKey.data)) {
                  pollEncKey = Buffer.from(pollEncKey.data);
                }

                if (Buffer.isBuffer(pollEncKey) && pollEncKey.length === 44) {
                  pollEncKey = Buffer.from(pollEncKey.toString('utf8'), 'base64');
                }

                if (pollVote.encPayload && pollEncKey) {
                  const creatorCandidates = [
                    this.instance.wuid,
                    this.client.user?.lid,
                    pollMessage.key.participant,
                    (pollMessage.key as any).participantAlt,
                    pollMessage.key.remoteJid,
                  ];

                  const key = received.key as any;
                  const voterCandidates = [
                    this.instance.wuid,
                    this.client.user?.lid,
                    key.participant,
                    key.participantAlt,
                    key.remoteJidAlt,
                    key.remoteJid,
                  ];

                  const uniqueCreators = [
                    ...new Set(creatorCandidates.filter(Boolean).map((id) => jidNormalizedUser(id))),
                  ];
                  const uniqueVoters = [...new Set(voterCandidates.filter(Boolean).map((id) => jidNormalizedUser(id)))];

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
                        // Continue trying
                      }
                    }
                    if (decryptedVote) break;
                  }

                  if (decryptedVote) {
                    Object.assign(pollVote, decryptedVote);
                  }
                }

                const selectedOptions = pollVote?.selectedOptions || [];

                const selectedOptionNames = pollOptions
                  .filter((option) => {
                    const hash = createHash('sha256').update(option.optionName).digest();
                    return selectedOptions.some((selected) => Buffer.compare(selected, hash) === 0);
                  })
                  .map((option) => option.optionName);

                messageRaw.message.pollUpdateMessage.vote.selectedOptions = selectedOptionNames;

                const pollUpdates = pollOptions.map((option) => ({
                  name: option.optionName,
                  voters: selectedOptionNames.includes(option.optionName) ? [successfulVoterJid] : [],
                }));

                messageRaw.pollUpdates = pollUpdates;
              }
            }

            const isMedia =
              received?.message?.imageMessage ||
              received?.message?.videoMessage ||
              received?.message?.stickerMessage ||
              received?.message?.documentMessage ||
              received?.message?.documentWithCaptionMessage ||
              received?.message?.ptvMessage ||
              received?.message?.audioMessage;

            const isVideo = received?.message?.videoMessage;

            const publicationKind = statusKind(received);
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
              const msg = await this.persistArchivedMessage(messageData, 'WHATSAPP_EVENT');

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

              if (isMedia) {
                if (this.configService.get<S3>('S3').ENABLE) {
                  try {
                    if (isVideo && !this.configService.get<S3>('S3').SAVE_VIDEO) {
                      this.logger.warn('Video upload is disabled. Skipping video upload.');
                      // Skip video upload by returning early from this block
                      return;
                    }

                    const message: any = received;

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
                        received.key.remoteJid,
                        mediaType,
                        `${Date.now()}_${fileName}`,
                      );
                      await s3Service.uploadFile(fullName, buffer, size.fileLength?.low, { 'Content-Type': mimetype });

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

            const normalizeInteractive = require('baileys').getInteractiveResponse;
            const interactiveResponse =
              typeof normalizeInteractive === 'function' ? normalizeInteractive(received) : undefined;
            const payload = {
              ...messageRaw,
              ...(publicationKind ? { statusKind: publicationKind, isGroupStatus: publicationKind === 'group' } : {}),
              ...(interactiveResponse ? { interactiveResponse } : {}),
            };
            await this.sendDataWebhook(Events.MESSAGES_UPSERT, payload);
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
            this.logger.warn('WhatsApp inbound item failed; continuing remaining batch');
          }
        }
      } catch (error) {
        this.logger.error(error);
      }
    },

    'messages.update': async (args: { update: Partial<WAMessage>; key: WAMessageKey }[], settings: any) => {
      this.logger.verbose(`Update messages ${JSON.stringify(args, undefined, 2)}`);

      const readChatToUpdate: Record<string, true> = {}; // {remoteJid: true}

      for await (const { key, update } of args) {
        if (settings?.groupsIgnore && key.remoteJid?.includes('@g.us')) {
          continue;
        }

        const updateKey = `${this.instance.id}_${key.id}_${update.status}`;

        const cached = await this.baileysCache.get(updateKey);

        const secondsSinceEpoch = Math.floor(Date.now() / 1000);
        console.log('CACHE:', { cached, updateKey, messageTimestamp: update.messageTimestamp, secondsSinceEpoch });

        if (
          (update.messageTimestamp && update.messageTimestamp === cached) ||
          (!update.messageTimestamp && secondsSinceEpoch === cached)
        ) {
          this.logger.info(`Update Message duplicated ignored [avoid deadlock]: ${updateKey}`);
          continue;
        }

        if (update.messageTimestamp) {
          await this.baileysCache.set(updateKey, update.messageTimestamp, 30 * 60);
        } else {
          await this.baileysCache.set(updateKey, secondsSinceEpoch, 30 * 60);
        }

        if (status[update.status] === 'READ' && key.fromMe) {
          if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
            this.chatwootService.eventWhatsapp(
              'messages.read',
              { instanceName: this.instance.name, instanceId: this.instanceId },
              { key: key },
            );
          }
        }

        if (key.remoteJid && key.remoteJid !== 'status@broadcast' && key.id !== undefined) {
          let pollUpdates: any;

          if (update.pollUpdates) {
            const pollCreation = await this.getMessage(key);

            if (pollCreation) {
              pollUpdates = getAggregateVotesInPollMessage({
                message: pollCreation as proto.IMessage,
                pollUpdates: update.pollUpdates,
              });
            }
          }

          const resolvedStatus =
            update.message === null && update.status === undefined
              ? 'DELETED'
              : (status[update.status] ?? 'SERVER_ACK');
          const message: any = {
            keyId: key.id,
            remoteJid: key?.remoteJid,
            fromMe: key.fromMe,
            participant: key?.participant,
            status: resolvedStatus,
            pollUpdates,
            instanceId: this.instanceId,
            updateIdentity: messageUpdateIdentity(key.id, resolvedStatus, key.remoteJid, key.participant),
          };

          if (update.message) {
            message.message = update.message;
          }

          let findMessage: any;
          const configDatabaseData = this.configService.get<Database>('DATABASE').SAVE_DATA;
          if (configDatabaseData.HISTORIC || configDatabaseData.NEW_MESSAGE) {
            // Use raw SQL to avoid JSON path issues
            const protocolMapKey = `protocol_${key.id}`;
            const originalMessageId = (await this.baileysCache.get(protocolMapKey)) as string;

            if (originalMessageId) {
              message.keyId = originalMessageId;
            }

            const searchId = originalMessageId || key.id;

            findMessage = await this.getMessage({ ...key, id: searchId }, true, true);

            if (!findMessage?.id) {
              this.logger.warn(`Original message not found for update. Skipping. Key: ${JSON.stringify(key)}`);
              continue;
            }
            message.messageId = findMessage.id;
          }

          if (update.message === null && update.status === undefined) {
            this.sendDataWebhook(Events.MESSAGES_DELETE, { ...key, status: 'DELETED' });

            if (this.configService.get<Database>('DATABASE').SAVE_DATA.MESSAGE_UPDATE)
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

            if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
              this.chatwootService.eventWhatsapp(
                Events.MESSAGES_DELETE,
                { instanceName: this.instance.name, instanceId: this.instanceId },
                { key: key },
              );
            }

            continue;
          }

          if (findMessage && update.status !== undefined) {
            if (!key.fromMe && key.remoteJid) {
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
                serverAcceptedAt: findMessage.serverAcceptedAt ?? incomingTimestamps.serverAcceptedAt,
                deliveredAt: findMessage.deliveredAt ?? incomingTimestamps.deliveredAt,
                readAt: findMessage.readAt ?? incomingTimestamps.readAt,
              },
            });

            const pnJid = [originalRemoteJid, key.remoteJid].find((jid) => jid?.endsWith('@s.whatsapp.net'));
            const lidJid = [originalRemoteJid, key.remoteJid].find((jid) => jid?.endsWith('@lid'));
            if (pnJid && lidJid) {
              await saveOnWhatsappCache(
                [{ remoteJid: pnJid, remoteJidAlt: lidJid, lid: lidJid, exists: true }],
                this.instanceId,
              );
            }
          }

          this.sendDataWebhook(Events.MESSAGES_UPDATE, message);

          if (this.configService.get<Database>('DATABASE').SAVE_DATA.MESSAGE_UPDATE) {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { message: _msg, ...messageData } = message;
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
      participants: string[];
      action: ParticipantAction;
    }) => {
      // Preserve the original event and add identity-safe PN/LID metadata. A LID's
      // numeric local part is never represented as a verified phone number.

      try {
        // Use the same lookup as the /group/participants endpoint.
        const groupParticipants = await this.findParticipants({ groupJid: participantsUpdate.id });

        // Validate that the participant lookup returned usable data.
        if (!groupParticipants?.participants || !Array.isArray(groupParticipants.participants)) {
          throw new Error('Invalid participant data received from findParticipants');
        }

        // Resolve only the participants included in this event.
        const resolvedParticipants = participantsUpdate.participants.map((participantId) => {
          const participantData = groupParticipants.participants.find((participant) =>
            [participant.id, participant.phoneNumber, participant.lid].includes(participantId),
          );
          const identity = normalizeParticipantIdentity(participantData, participantId);

          return {
            jid: participantId,
            username: identity.username,
            lid: identity.lid,
            phoneNumber: identity.phoneNumber,
            phoneNumberDigits: identity.phoneNumberDigits,
            canonicalJid: identity.canonicalJid,
            identifierType: identity.identifierType,
            identityResolved: identity.identityResolved,
            resolutionReason: identity.resolutionReason,
            participantDigits: identity.participantDigits,
            name: participantData?.name,
            imgUrl: participantData?.imgUrl,
          };
        });

        // Mantém formato original + adiciona dados resolvidos
        const enhancedParticipantsUpdate = {
          ...participantsUpdate,
          participants: participantsUpdate.participants, // Mantém array original de strings
          // Add resolved identities in a separate backward-compatible field.
          participantsData: resolvedParticipants,
        };

        this.sendDataWebhook(Events.GROUP_PARTICIPANTS_UPDATE, enhancedParticipantsUpdate);
      } catch (error) {
        this.logger.error(
          `Failed to resolve participant data for GROUP_PARTICIPANTS_UPDATE webhook: ${error.message} | Group: ${participantsUpdate.id} | Participants: ${participantsUpdate.participants.length}`,
        );
        // Fall back to the original event when identity resolution fails.
        this.sendDataWebhook(Events.GROUP_PARTICIPANTS_UPDATE, participantsUpdate);
      }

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
    socket.ev.process(async (events) => {
      // Never queue connection state behind slow settings/database/message work.
      // A native close must be handled even when the general queue is blocked.
      if (events['connection.update']) {
        void this.connectionUpdate(events['connection.update'], socket).catch((error) =>
          this.logger.error(`WhatsApp connection update failed: ${String(error)}`),
        );
      }
      this.eventProcessingQueue = this.eventProcessingQueue
        .catch((error) => {
          this.logger.error(`WhatsApp event processing queue recovered: ${String(error)}`);
        })
        .then(async () => {
          try {
            if (!this.endSession) {
              const database = this.configService.get<Database>('DATABASE');
              const settings = await this.findSettings();
              if (socket !== this.client || this.endSession) return;

              if (events.call) {
                for (const call of events.call) {
                  if (socket !== this.client || this.endSession) break;
                  // Preserve the original event, including stable Baileys group/caller metadata.
                  await this.sendDataWebhook(Events.CALL, { ...call });
                  if (!this.callOffers.take(call)) continue;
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
                      // Use the ordinary text route (safety policy, queue and archive).
                      await this.textMessage({ number: recipient, text: settings.msgCall });
                    } catch {
                      this.logger.warn('WhatsApp call auto-reply failed or was blocked');
                    }
                  }
                }
              }

              if (events['creds.update']) {
                this.instance.authState.saveCreds();
                this.sendDataWebhook(Events.CREDS_UPDATE, { instance: this.instance.name });
              }

              if (events['messaging-history.set']) {
                const payload = events['messaging-history.set'];
                this.sendDataWebhook(Events.MESSAGING_HISTORY_SET, payload);
                await this.messageHandle['messaging-history.set'](payload);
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
                await this.messageHandle['messages.upsert'](payload, settings);
              }

              if (events['messages.update']) {
                const payload = events['messages.update'];
                await this.messageHandle['messages.update'](payload, settings);
              }

              if (events['messages.media-update']) {
                this.sendDataWebhook(Events.MESSAGES_MEDIA_UPDATE, events['messages.media-update']);
              }

              if (events['messages.reaction']) {
                this.sendDataWebhook(Events.MESSAGES_REACTION, events['messages.reaction']);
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

                if (settings?.groupsIgnore && payload.id.includes('@g.us')) {
                  return;
                }

                this.sendDataWebhook(Events.PRESENCE_UPDATE, payload);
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
            this.logger.error(error);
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

  public async offerCall({ number, isVideo, callDuration }: OfferCallDto) {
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

  private async sendMessage(
    sender: string,
    message: any,
    mentions: any,
    linkPreview: any,
    quoted: any,
    messageId?: string,
    ephemeralExpiration?: number,
    contextInfo?: any,
    // participants?: GroupParticipant[],
  ) {
    sender = sender.toLowerCase();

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

    if (message.interactive || message.list) {
      if (process.env.EVOLUTION_NATIVE_INTERACTIVE !== 'true' || require('baileys/package.json').version !== '7.2.0')
        throw new BadRequestException('Native interactive is disabled');
      return this.sendBaileysMessage(sender, message, { ...option, linkPreview });
    }

    if (message['viewOnceMessage']) {
      const m = generateWAMessageFromContent(sender, message, {
        timestamp: new Date(),
        userJid: this.instance.wuid,
        messageId,
        quoted,
      });
      const id = await this.relayBaileysMessage(sender, message, { messageId });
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
        return await this.sendBaileysMessage(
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
      return await this.sendBaileysMessage(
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
      return await this.sendBaileysMessage(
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
        firstMessage = await this.sendBaileysMessage(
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
          await this.sendBaileysMessage(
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
          // Earlier batches may already have reached WhatsApp. Never replay the parent.
          throw new DeliveryUnknownError();
        }
      }

      return firstMessage;
    }

    return await this.sendBaileysMessage(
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
  ) {
    const identifierValidation = validateOutboundIdentifier(number);
    if (identifierValidation.valid === false) {
      throw new BadRequestException({
        code: identifierValidation.code,
        message: identifierValidation.message,
        identifier: number,
      });
    }
    const requestedRecipient = createJid(number).toLowerCase();
    const templateSettings = await this.settingsTemplates.resolve(
      this.instanceId,
      requestedRecipient,
      settingsTemplateId,
    );
    const effectiveSafety = templateSettings?.automationSafety ?? this.localSettings.automationSafety;
    const effectiveMistakes = templateSettings?.mistakesGenerator ?? this.localSettings.mistakesGenerator;
    const preflightBlockCode = this.outboundSafety.preflightBlockCode(requestedRecipient, effectiveSafety);
    if (preflightBlockCode) {
      const preflight = await this.outboundSafety.begin(this.instanceId, requestedRecipient, message, effectiveSafety);
      if (preflight.allowed === false) {
        throw new TooManyRequestsException({
          code: preflight.code,
          retryAfterSeconds: preflight.retryAfterSeconds,
          message: 'Outbound message blocked by the instance automation safety policy.',
        });
      }
    }

    const isWA = (await this.whatsappNumber({ numbers: [number] }))?.shift();

    if (!isWA.exists && !isJidGroup(isWA.jid) && !isWA.jid.includes('@broadcast')) {
      throw new BadRequestException(isWA);
    }

    const sender = isWA.jid.toLowerCase();

    const safety = await this.outboundSafety.begin(this.instanceId, sender, message, effectiveSafety);
    if (safety.allowed === false) {
      throw new TooManyRequestsException({
        code: safety.code,
        retryAfterSeconds: safety.retryAfterSeconds,
        message: 'Outbound message blocked by the instance automation safety policy.',
      });
    }
    message = applyMistakesToMessage(message, effectiveMistakes);
    const pacingDelay = Math.max(options?.delay ?? 0, safety.delayMs);
    const pacingPresence = options?.presence ?? safety.presence;
    let deliveryRecorded = false;

    this.logger.verbose(`Sending message to ${sender}`);

    try {
      await this.applyOutboundPresence(sender, pacingDelay, pacingPresence as WAPresence);

      const linkPreview = options?.linkPreview != false ? undefined : false;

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
        try {
          const cache = this.configService.get<CacheConf>('CACHE');
          if (!cache.REDIS.ENABLED && !cache.LOCAL.ENABLED) group = await this.findGroup({ groupJid: sender }, 'inner');
          else group = await this.getGroupMetadataCache(sender);
          // group = await this.findGroup({ groupJid: sender }, 'inner');
        } catch {
          throw new NotFoundException('Group not found');
        }

        if (!group) {
          throw new NotFoundException('Group not found');
        }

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

        messageSent = await this.sendMessage(
          sender,
          message,
          mentions,
          linkPreview,
          quoted,
          null,
          group?.ephemeralDuration,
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
        messageSent = await this.sendMessage(
          sender,
          message,
          mentions,
          linkPreview,
          quoted,
          null,
          undefined,
          contextInfo,
        );
      }

      deliveryRecorded = true;
      try {
        await this.outboundSafety.sent(this.instanceId, safety.auditId);
      } catch (auditError) {
        this.logger.warn(['Could not update outbound delivery audit', auditError?.message]);
      }

      if (Long.isLong(messageSent?.messageTimestamp)) {
        messageSent.messageTimestamp = messageSent.messageTimestamp?.toNumber();
      }

      const messageRaw = this.prepareMessage(messageSent);

      const isMedia =
        messageSent?.message?.imageMessage ||
        messageSent?.message?.videoMessage ||
        messageSent?.message?.stickerMessage ||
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

      this.logger.verbose(messageSent);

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

      return messageRaw;
    } catch (error) {
      if (!deliveryRecorded) {
        try {
          if (error instanceof DeliveryUnknownError)
            await this.outboundSafety.uncertain(this.instanceId, safety.auditId);
          else await this.outboundSafety.failed(this.instanceId, safety.auditId, error?.message ?? error?.toString());
        } catch (auditError) {
          this.logger.warn(['Could not update failed outbound delivery audit', auditError?.message]);
        }
      }
      if (error instanceof DeliveryUnknownError)
        throw new BadRequestException({ code: DELIVERY_UNKNOWN, message: error.message, retryable: false });
      if (error instanceof SendBusyError)
        throw new TooManyRequestsException({ code: error.code, retryAfterSeconds: 1, message: error.message });
      this.logger.error(error);
      throw new BadRequestException(error.toString());
    }
  }

  private async applyOutboundPresence(sender: string, durationMs: number, presence: WAPresence) {
    if (!durationMs) return;
    this.logger.verbose(`Applying outbound pacing for ${durationMs}ms to ${sender}`);
    let remaining = durationMs;
    while (remaining > 0) {
      const segment = Math.min(remaining, 20000);
      await this.client.presenceSubscribe(sender);
      await this.client.sendPresenceUpdate(presence, sender);
      await delay(segment);
      await this.client.sendPresenceUpdate('paused', sender);
      remaining -= segment;
    }
  }

  private async sendRawBaileysMessageWithSafety(sender: string, message: AnyMessageContent, options?: any) {
    if (typeof sender !== 'string' || sender.length === 0) throw new BadRequestException('A recipient JID is required');
    const recipient = sender.toLowerCase();
    validateStatusOptions(
      recipient,
      message,
      options,
      process.env.EVOLUTION_NATIVE_STATUS === 'true' && require('baileys/package.json').version === '7.2.0',
    );
    const linked = isLinkedMedia(message);
    if (linked) {
      if (process.env.EVOLUTION_NATIVE_LINKED_MEDIA !== 'true' || require('baileys/package.json').version !== '7.2.0')
        throw new BadRequestException('Experimental linked media disabled');
      if (!this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE)
        throw new BadRequestException('Local message archive required for linked media');
      const association = validateLinkedMedia(recipient, message);
      if (association) {
        const row = await this.prismaRepository.message.findUnique({
          where: { instanceId_waMessageId: { instanceId: this.instanceId, waMessageId: association.id } },
        });
        message = {
          ...message,
          association: canonicalMediaParent(row, this.instanceId, recipient, association),
        } as AnyMessageContent;
      }
    }
    const newsletter = isJidNewsletter(recipient);
    let channelMutation = false;
    if (newsletter) {
      if (process.env.EVOLUTION_NATIVE_NEWSLETTER !== 'true' || require('baileys/package.json').version !== '7.2.0')
        throw new BadRequestException('Experimental native channel sending disabled');
      validateNewsletterPublication(message, options);
      const metadata: any = await this.client.newsletterMetadata('jid', recipient);
      const role = metadata?.viewer_metadata?.role;
      const self = [this.client.user?.id, (this.client.user as any)?.lid].filter(Boolean).map(jidNormalizedUser);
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
    const safety = await this.outboundSafety.begin(
      this.instanceId,
      recipient,
      message,
      this.localSettings.automationSafety,
    );
    if (safety.allowed === false) {
      throw new TooManyRequestsException({
        code: safety.code,
        retryAfterSeconds: safety.retryAfterSeconds,
        message: 'Outbound message blocked by the instance automation safety policy.',
      });
    }

    let delivered = false;
    try {
      if (newsletter) {
        if (safety.delayMs > 0) await delay(safety.delayMs);
      } else await this.applyOutboundPresence(recipient, safety.delayMs, safety.presence);
      const result = await this.sendBaileysMessage(recipient, message, options);
      delivered = true;
      try {
        await this.outboundSafety.sent(this.instanceId, safety.auditId);
      } catch (auditError) {
        this.logger.warn(['Could not update raw Baileys delivery audit', auditError?.message]);
      }
      if (linked && result?.key?.id) {
        const raw = this.prepareMessage(result);
        try {
          await this.persistArchivedMessage(raw, 'LOCAL_OUTBOUND');
        } catch {
          this.logger.warn('Linked media sent, but local archive write failed; do not retry automatically');
        }
        this.sendDataWebhook(Events.SEND_MESSAGE, raw);
      }
      if (newsletter && !channelMutation && result?.key?.id) {
        const raw = this.prepareMessage(result);
        if (this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE) {
          try {
            await this.persistArchivedMessage(raw, 'LOCAL_OUTBOUND');
          } catch {
            this.logger.warn('Channel post sent but local archive write failed; do not retry automatically');
          }
        }
        this.sendDataWebhook(Events.SEND_MESSAGE, raw);
      }
      return result;
    } catch (error) {
      if (!delivered) {
        try {
          if (error instanceof DeliveryUnknownError)
            await this.outboundSafety.uncertain(this.instanceId, safety.auditId);
          else await this.outboundSafety.failed(this.instanceId, safety.auditId, error?.message ?? error?.toString());
        } catch (auditError) {
          this.logger.warn(['Could not update failed raw Baileys delivery audit', auditError?.message]);
        }
      }
      throw error;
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

      if (data?.delay && data?.delay > 20000) {
        let remainingDelay = data?.delay;
        while (remainingDelay > 20000) {
          await this.client.presenceSubscribe(sender);

          await this.client.sendPresenceUpdate((data?.presence as WAPresence) ?? 'composing', sender);

          await delay(20000);

          await this.client.sendPresenceUpdate('paused', sender);

          remainingDelay -= 20000;
        }
        if (remainingDelay > 0) {
          await this.client.presenceSubscribe(sender);

          await this.client.sendPresenceUpdate((data?.presence as WAPresence) ?? 'composing', sender);

          await delay(remainingDelay);

          await this.client.sendPresenceUpdate('paused', sender);
        }
      } else {
        await this.client.presenceSubscribe(sender);

        await this.client.sendPresenceUpdate((data?.presence as WAPresence) ?? 'composing', sender);

        await delay(data?.delay);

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

  // Send Message Controller
  public async textMessage(data: SendTextDto, isIntegration = false, fromQueue = false) {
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
      );
    } catch (error) {
      const safetyError = this.parseOutboundSafetyError(error);
      if (fromQueue || !safetyError || !QUEUEABLE_OUTBOUND_SAFETY_CODES.has(safetyError.code)) throw error;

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
    if (!nextSendAt || this.stateConnection.state !== 'open') return;
    const delayMs = Math.min(60_000, Math.max(1000, nextSendAt.getTime() - Date.now()));
    if (this.outboundQueueTimer) clearTimeout(this.outboundQueueTimer);
    this.outboundQueueTimer = setTimeout(() => {
      this.outboundQueueTimer = undefined;
      void this.processOutboundQueue();
    }, delayMs);
    this.outboundQueueTimer.unref?.();
  }

  private async processOutboundQueue() {
    if (this.outboundQueueProcessing || this.stateConnection.state !== 'open') return;
    this.outboundQueueProcessing = true;
    try {
      const queued = await this.outboundMessageQueue.claimNext(this.instanceId);
      if (!queued) return;
      this.logger.info(`Processing outbound queue item ${queued.id} (attempt ${queued.attempts})`);
      try {
        const payload = queued.payload as unknown as { data?: SendTextDto; isIntegration?: boolean } & SendTextDto;
        await this.textMessage(payload.data ?? payload, payload.isIntegration ?? false, true);
        await this.outboundMessageQueue.complete(queued.id);
        this.logger.info(`Delivered outbound queue item ${queued.id}`);
      } catch (error) {
        const safetyError = this.parseOutboundSafetyError(error);
        if (safetyError && QUEUEABLE_OUTBOUND_SAFETY_CODES.has(safetyError.code)) {
          const retry = await this.outboundMessageQueue.rescheduleOrReject(
            queued.id,
            safetyError.code,
            safetyError.retryAfterSeconds,
            JSON.stringify(error),
          );
          if (retry.rescheduled) {
            this.logger.info(
              `Rescheduled outbound queue item ${queued.id} after ${safetyError.code} for ${safetyError.retryAfterSeconds}s`,
            );
          } else {
            this.logger.warn(
              `Rejected outbound queue item ${queued.id} after policy recheck: ${retry.rejection?.message}`,
            );
          }
        } else {
          await this.outboundMessageQueue.fail(
            queued.id,
            error?.message ?? error?.toString() ?? 'Queue send failed',
            Array.isArray(error?.message) && error.message[0]?.code === DELIVERY_UNKNOWN
              ? DELIVERY_UNKNOWN
              : (safetyError?.code ?? 'delivery_failed'),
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

  public async pollMessage(data: SendPollDto) {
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

  private async prepareMediaMessage(mediaMessage: MediaMessage) {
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

          mimetype = response.headers['content-type'];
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
        mimetype = mimeTypes.lookup(mediaMessage.fileName).toString();
        if (mimetype === 'application/mp4') {
          mimetype = 'video/mp4';
        }
      }

      prepareMedia[mediaType].caption = mediaMessage?.caption;
      prepareMedia[mediaType].mimetype = mimetype;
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

    const convert = data?.notConvertSticker
      ? Buffer.from(data.sticker, 'base64')
      : await this.convertToWebP(data.sticker);
    const gifPlayback = data.sticker.includes('.gif');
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

  public async mediaMessage(data: SendMediaDto, file?: any, isIntegration = false) {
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

  public async buttonMessage(data: SendButtonsDto) {
    if (process.env.EVOLUTION_NATIVE_INTERACTIVE === 'true') {
      const message = nativeButtons(data);
      return this.sendMessageWithTyping(data.number, message, {
        delay: data.delay,
        presence: 'composing',
        quoted: data.quoted,
        mentioned: data.mentioned,
        mentionsEveryOne: data.mentionsEveryOne,
        settingsTemplateId: data.settingsTemplateId,
      });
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
        viewOnceMessage: {
          message: {
            interactiveMessage: {
              nativeFlowMessage: {
                buttons: [{ name: this.mapType.get('pix'), buttonParamsJson: this.toJSONString(data.buttons[0]) }],
                messageParamsJson: JSON.stringify({ from: 'api', templateId: v4() }),
              },
            },
          },
        },
      };

      return await this.sendMessageWithTyping(data.number, message, {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
        settingsTemplateId: data?.settingsTemplateId,
      });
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
      viewOnceMessage: {
        message: {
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
            },
          },
        },
      },
    };

    return await this.sendMessageWithTyping(data.number, message, {
      delay: data?.delay,
      presence: 'composing',
      quoted: data?.quoted,
      mentionsEveryOne: data?.mentionsEveryOne,
      mentioned: data?.mentioned,
      settingsTemplateId: data?.settingsTemplateId,
    });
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

  public async listMessage(data: SendListDto) {
    if (process.env.EVOLUTION_NATIVE_INTERACTIVE === 'true') {
      const message = nativeList(data);
      return this.sendMessageWithTyping(data.number, message, {
        delay: data.delay,
        presence: 'composing',
        quoted: data.quoted,
        mentioned: data.mentioned,
        mentionsEveryOne: data.mentionsEveryOne,
        settingsTemplateId: data.settingsTemplateId,
      });
    }
    return await this.sendMessageWithTyping(
      data.number,
      {
        listMessage: {
          title: data.title,
          description: data.description,
          buttonText: data?.buttonText,
          footerText: data?.footerText,
          sections: data.sections,
          listType: 2,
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
      let storedMessage = await this.prismaRepository.message.findUnique({
        where: { instanceId_waMessageId: { instanceId: this.instanceId, waMessageId: del.id } },
      });
      if (!storedMessage) {
        const jsonPath = this.configService.get<Database>('DATABASE').PROVIDER === 'mysql' ? '$.id' : ['id'];
        storedMessage = await this.prismaRepository.message.findFirst({
          where: {
            instanceId: this.instanceId,
            key: { path: jsonPath, equals: del.id } as any,
          },
        });
      }
      const storedKey =
        storedMessage?.key && typeof storedMessage.key === 'object' && !Array.isArray(storedMessage.key)
          ? (storedMessage.key as Record<string, unknown>)
          : null;
      if (storedMessage) {
        const storedJids = [
          storedMessage.remoteJid,
          storedMessage.remoteJidAlt,
          storedKey?.remoteJid,
          storedKey?.remoteJidAlt,
        ].filter(Boolean);
        if (!storedJids.includes(del.remoteJid)) {
          throw new BadRequestException({
            code: 'MESSAGE_CHAT_MISMATCH',
            message: 'The message ID does not belong to the supplied remoteJid.',
            remoteJid: del.remoteJid,
            id: del.id,
          });
        }
      }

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
        await this.client.chatModify(
          {
            deleteForMe: {
              deleteMedia: del.deleteMedia ?? true,
              key: deleteKey,
              timestamp: timestampSeconds,
            },
          },
          deleteKey.remoteJid,
        );
        await persistDeletedMessage('ME');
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
          },
        };
      };

      let connectedAccountIsGroupAdmin: boolean | undefined;
      if (deletingAnotherUsersMessage && isJidGroup(deleteKey.remoteJid)) {
        try {
          const metadata = await this.client.groupMetadata(deleteKey.remoteJid);
          const ownJids = [this.instance.wuid, this.client.user?.id, this.client.user?.lid]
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

      const revokeMessageId = generateMessageIDV2(this.client.user?.id);
      let acknowledgedStatus: number | undefined;
      const waitForMessageUpdate = bindWaitForEvent(this.client.ev, 'messages.update');
      const waitForMessageUpsert = bindWaitForEvent(this.client.ev, 'messages.upsert');
      const waitForMessageReceipt = bindWaitForEvent(this.client.ev, 'message-receipt.update');
      const acknowledgement = Promise.race([
        waitForMessageUpdate(async (updates) => {
          const matchingUpdate = updates.find(({ key }) => key.id === revokeMessageId);
          if (!matchingUpdate?.update.status) return false;
          acknowledgedStatus = matchingUpdate.update.status;
          return matchingUpdate.update.status >= WAMessageStatus.SERVER_ACK;
        }, 10_000),
        waitForMessageUpsert(async ({ messages }) => {
          const matchingMessage = messages.find(({ key }) => key.id === revokeMessageId);
          if (!matchingMessage?.status || matchingMessage.status < WAMessageStatus.SERVER_ACK) return false;
          acknowledgedStatus = matchingMessage.status;
          return true;
        }, 10_000),
        waitForMessageReceipt(async (receipts) => {
          const matchingReceipt = receipts.some(({ key }) => key.id === revokeMessageId);
          if (!matchingReceipt) return false;
          acknowledgedStatus = WAMessageStatus.DELIVERY_ACK;
          return true;
        }, 10_000),
      ]).then(
        () => ({ acknowledged: true as const }),
        (error) => ({ acknowledged: false as const, error }),
      );

      let response;
      try {
        response = await this.sendBaileysMessage(
          deleteKey.remoteJid,
          { delete: deleteKey },
          { messageId: revokeMessageId },
        );
      } catch (error) {
        this.logger.warn(
          `Delete-for-everyone request failed for ${del.id}; falling back to delete-for-me: ${error?.message ?? error}`,
        );
        return deleteForMe('EVERYONE_NOT_CONFIRMED', true);
      }
      const acknowledgementResult = await acknowledgement;
      if (!acknowledgementResult.acknowledged) {
        this.logger.warn(`Delete-for-everyone was not acknowledged for ${del.id}; falling back to delete-for-me.`);
        return deleteForMe('EVERYONE_NOT_CONFIRMED', true);
      }
      await persistDeletedMessage('EVERYONE', response?.key ?? deleteKey);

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
    try {
      const m = data?.message;
      const convertToMp4 = data?.convertToMp4 ?? false;

      if (!m?.key?.id) throw new BadRequestException('Message key is required');
      const archived = getBuffer ? undefined : ((await this.getMessage(m.key, true, true)) as proto.IWebMessageInfo);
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
      const buffer = await boundedMediaRead(() =>
        downloadMediaMessage(
          { key: msg.key, message: msg.message },
          'buffer',
          {},
          trusted
            ? {
                logger: P({ level: 'silent' }) as any,
                reuploadRequest: async (message) => {
                  if (requestedReupload || socket !== this.client || this.endSession) {
                    throw new Error('Media reupload unavailable');
                  }
                  requestedReupload = true;
                  return socket.updateMediaMessage(message);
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
    } catch (error) {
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

      this.reloadConnection();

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

  public async fetchBusinessProfile(number: string, forceLive = false): Promise<NumberBusiness> {
    try {
      const jid = number ? createJid(number) : this.instance.wuid;

      const profile = await this.client.getBusinessProfile(jid);

      if (!profile) {
        const info = await this.whatsappNumber({ numbers: [jid] }, forceLive);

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

      this.reloadConnection();

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error updating profile picture', error.toString());
    }
  }

  public async removeProfilePicture() {
    try {
      await this.client.removeProfilePicture(this.instance.wuid);

      this.reloadConnection();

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
              where: { key: { path: ['id'], equals: messageId } },
            });
            if (!message) throw new NotFoundException('Message not found');

            if (!(message.key.valueOf() as any).fromMe) {
              new BadRequestException('You cannot edit others messages');
            }
            if ((message.key.valueOf() as any)?.deleted) {
              new BadRequestException('You cannot edit deleted messages');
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
      const meta = await this.client.groupMetadata(groupJid);

      const cacheConf = this.configService.get<CacheConf>('CACHE');

      if ((cacheConf?.REDIS?.ENABLED && cacheConf?.REDIS?.URI !== '') || cacheConf?.LOCAL?.ENABLED) {
        this.logger.verbose(`Updating cache for group: ${groupJid}`);
        await groupMetadataCache.set(scopedGroupCacheKey(this.instanceId, groupJid), {
          timestamp: Date.now(),
          data: meta,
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

  public async updateGParticipant(update: GroupUpdateParticipantDto) {
    try {
      const participants = update.participants.map((p) => createJid(p));
      const updateParticipants = await this.client.groupParticipantsUpdate(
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

  private prepareMessage(message: proto.IWebMessageInfo): any {
    const contentType = getContentType(message.message);
    const contentMsg = message?.message[contentType] as any;

    const messageRaw = {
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
      if (!row?.id) return;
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
    const result = await this.prismaRepository.$executeRaw`
      UPDATE "Message"
      SET "status" = ${status[4]}
      WHERE "instanceId" = ${this.instanceId}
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
    const [chat, unreadMessages] = await Promise.all([
      this.prismaRepository.chat.findFirst({ where: { remoteJid } }),
      // Use raw SQL to avoid JSON path issues
      this.prismaRepository.$queryRaw`
        SELECT COUNT(*)::int as count FROM "Message"
        WHERE "instanceId" = ${this.instanceId}
        AND "key"->>'remoteJid' = ${remoteJid}
        AND ("key"->>'fromMe')::boolean = false
        AND "status" = ${status[3]}
      `.then((result: any[]) => result[0]?.count || 0),
    ]);

    if (chat && chat.unreadMessages !== unreadMessages) {
      await this.prismaRepository.chat.update({ where: { id: chat.id }, data: { unreadMessages } });
    }

    return unreadMessages;
  }

  private async addLabel(labelId: string, instanceId: string, chatId: string) {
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
    console.log('stanza', JSON.stringify(stanza));
    const response = await this.client.sendNode(stanza);

    return response;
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

  public async shareSelectedGroupHistory(data: unknown) {
    if (process.env.EVOLUTION_NATIVE_GROUP_HISTORY !== 'true' || require('baileys/package.json').version !== '7.2.0')
      throw new BadRequestException('Experimental group history disabled');
    const selection = validateHistorySelection(data);
    const socket = this.client;
    const method = (socket as any).sendGroupHistory;
    if (typeof method !== 'function') throw new BadRequestException('Group history unavailable');
    const group = await socket.groupMetadata(selection.groupJid);
    const participants = group.participants ?? [];
    const self = [socket.user?.id, (socket.user as any)?.lid].filter(Boolean).map(jidNormalizedUser);
    if (!participants.some((p) => self.includes(jidNormalizedUser(p.id)) && ['admin', 'superadmin'].includes(p.admin)))
      throw new BadRequestException('Group administrator required');
    if (!participants.some((p) => p.id === selection.recipient) || self.includes(selection.recipient))
      throw new BadRequestException('Recipient must be another current group member');
    const rows = await this.prismaRepository.message.findMany({
      where: { instanceId: this.instanceId, id: { in: selection.messageIds } },
    });
    const messages = selectGroupHistoryRows(rows, selection, this.instanceId);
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
      const result = await this.withSendTimeout(() =>
        method.call(socket, selection.groupJid, [selection.recipient], messages, {
          sendNotice: false,
          limit: messages.length,
        }),
      );
      await this.outboundSafety.sent(this.instanceId, safety.auditId);
      return this.serializeBaileysApiValue(result);
    } catch (error) {
      // No automatic resend: an accepted bundle might have been sent.
      await this.outboundSafety
        .uncertain(this.instanceId, safety.auditId)
        .catch(() => this.logger.warn('History share audit reconciliation failed'));
      throw new BadRequestException('History share failed or has unknown delivery; reconcile before retry');
    }
  }

  public async baileysInvoke(method: BaileysApiMethod, args: unknown[] = []) {
    if (!isBaileysApiMethod(method)) {
      throw new BadRequestException(`Unsupported Baileys API method: ${method}`);
    }

    const socketMethod = this.client?.[method] as unknown;
    if (typeof socketMethod !== 'function') {
      throw new BadRequestException(`Baileys method is unavailable on this connection: ${method}`);
    }

    const normalizedArgs = args.map((argument) => this.deserializeBaileysApiValue(argument));

    try {
      let result: unknown;
      if (method === 'communityMetadata') {
        const jid = normalizedArgs[0];
        if (typeof jid !== 'string' || !jid.endsWith('@g.us')) {
          throw new Error('Community JID must end with @g.us');
        }

        // Baileys rc14's community parser assumes a <community> response. WhatsApp
        // can return the equivalent <group> node, causing an undefined.attrs crash.
        // The group parser supports community flags and validates missing nodes.
        const metadata = await this.client.groupMetadata(jid);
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
        const metadata = await this.client.groupMetadata(jid);
        if (!metadata.isCommunity) {
          throw new Error(
            metadata.linkedParent
              ? `${jid} is a subgroup. Use the parent community JID ${metadata.linkedParent}.`
              : `${jid} is a regular group. Use groupUpdateDescription instead.`,
          );
        }
        result = await this.client.groupUpdateDescription(jid, description as string | undefined);
      } else if (method === 'groupFetchAllParticipating') {
        const includeParticipants = normalizedArgs[0] !== false;
        const groups = await this.client.groupFetchAllParticipating();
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
        const linked = await this.client.communityFetchLinkedGroups(normalizedArgs[0] as string);
        result = {
          ...linked,
          linkedGroups: await Promise.all(
            linked.linkedGroups.map(async (partial) => {
              if (!partial.id || (partial.creation !== undefined && partial.owner !== undefined)) return partial;
              try {
                const metadata = await this.client.groupMetadata(partial.id);
                const details = { ...metadata } as Record<string, unknown>;
                delete details.participants;
                return { ...partial, ...details, metadataComplete: true };
              } catch {
                return { ...partial, metadataComplete: false };
              }
            }),
          ),
        };
      } else if (method === 'sendMessage') {
        result = await this.sendRawBaileysMessageWithSafety(
          normalizedArgs[0] as string,
          normalizedArgs[1] as AnyMessageContent,
          normalizedArgs[2],
        );
      } else if (method === 'relayMessage') {
        result = await this.withSendTimeout(() => socketMethod.apply(this.client, normalizedArgs));
      } else {
        result = await socketMethod.apply(this.client, normalizedArgs);
      }

      if (method === 'groupRequestParticipantsList' && Array.isArray(result)) {
        this.authoritativeLids.observeJoinRequests(result);
        result = result.map((request) => normalizeGroupJoinRequestIdentity(request as Record<string, unknown>));
      }

      if (
        method === 'groupMetadata' ||
        method === 'communityMetadata' ||
        method === 'groupFetchAllParticipating' ||
        method === 'communityFetchAllParticipating'
      ) {
        result = this.clarifyGroupParticipantIdentifiers(result);
      }

      const response: Record<string, unknown> = {
        method,
        result: this.serializeBaileysApiValue(result),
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
            'WhatsApp returned no commerce records. Catalog methods require the business profile owner JID; group JIDs are not catalog owners. Baileys also has a known upstream empty-after-timeout catalog issue.',
          upstreamIssue: 'https://github.com/WhiskeySockets/Baileys/issues/2717',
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
      if (queryCode)
        throw new BadRequestException({
          code: queryCode,
          method,
          retryable: false,
          message: 'WhatsApp query did not complete successfully; verify the operation before retrying.',
        });
      const message = error instanceof Error ? error.message : String(error);
      const isConnectionFailure = /connection closed|timed? ?out|socket|disconnected/i.test(message);
      const methodMetadata = BAILEYS_METHOD_METADATA[method] as unknown as { parameters?: { name: string }[] };
      const hasJidParameter = ['jid', 'to', 'toJid', 'participants'].some((name) =>
        methodMetadata.parameters?.some((parameter) => parameter.name === name),
      );
      throw new BadRequestException({
        code: isConnectionFailure ? 'baileys_connection_unavailable' : 'baileys_operation_failed',
        method,
        message,
        remediation: isConnectionFailure
          ? 'Reconnect the WhatsApp instance and retry this read operation after the connection is open.'
          : hasJidParameter
            ? 'Verify that the JID belongs to the selected resource and that the connected account has permission.'
            : 'Verify that the connected WhatsApp account supports and has permission for this operation.',
      });
    }
  }

  // Business controller compatibility methods.
  public async fetchCatalog(instanceName: string, data: getCollectionsDto) {
    const jid = data.number ? createJid(data.number) : this.client?.user?.id;
    const limit = data.limit || 10;
    const cursor = null;

    const onWhatsapp = (await this.whatsappNumber({ numbers: [jid] }))?.shift();

    if (!onWhatsapp.exists) {
      throw new BadRequestException(onWhatsapp);
    }

    try {
      const info = (await this.whatsappNumber({ numbers: [jid] }))?.shift();
      const business = await this.fetchBusinessProfile(info?.jid);

      let catalog = await this.getCatalog({ jid: info?.jid, limit, cursor });
      let nextPageCursor = catalog.nextPageCursor;
      let nextPageCursorJson = nextPageCursor ? JSON.parse(atob(nextPageCursor)) : null;
      let pagination = nextPageCursorJson?.pagination_cursor
        ? JSON.parse(atob(nextPageCursorJson.pagination_cursor))
        : null;
      let fetcherHasMore = pagination?.fetcher_has_more === true ? true : false;

      let productsCatalog = catalog.products || [];
      let countLoops = 0;
      while (fetcherHasMore && countLoops < 4) {
        catalog = await this.getCatalog({ jid: info?.jid, limit, cursor: nextPageCursor });
        nextPageCursor = catalog.nextPageCursor;
        nextPageCursorJson = nextPageCursor ? JSON.parse(atob(nextPageCursor)) : null;
        pagination = nextPageCursorJson?.pagination_cursor
          ? JSON.parse(atob(nextPageCursorJson.pagination_cursor))
          : null;
        fetcherHasMore = pagination?.fetcher_has_more === true ? true : false;
        productsCatalog = [...productsCatalog, ...catalog.products];
        countLoops++;
      }

      return {
        wuid: info?.jid || jid,
        numberExists: info?.exists,
        isBusiness: business.isBusiness,
        catalogLength: productsCatalog.length,
        catalog: productsCatalog,
      };
    } catch (error) {
      console.log(error);
      return { wuid: jid, name: null, isBusiness: false };
    }
  }

  public async getCatalog({
    jid,
    limit,
    cursor,
  }: GetCatalogOptions): Promise<{ products: Product[]; nextPageCursor: string | undefined }> {
    try {
      jid = jid ? createJid(jid) : this.instance.wuid;

      const catalog = await this.client.getCatalog({ jid, limit: limit, cursor: cursor });

      if (!catalog) {
        return { products: undefined, nextPageCursor: undefined };
      }

      return catalog;
    } catch (error) {
      throw new InternalServerErrorException('Error getCatalog', error.toString());
    }
  }

  public async fetchCollections(instanceName: string, data: getCollectionsDto) {
    const jid = data.number ? createJid(data.number) : this.client?.user?.id;
    // WhatsApp caps collection queries at 20 items in this compatibility route.
    const limit = data.limit <= 20 ? data.limit : 20;

    const onWhatsapp = (await this.whatsappNumber({ numbers: [jid] }))?.shift();

    if (!onWhatsapp.exists) {
      throw new BadRequestException(onWhatsapp);
    }

    try {
      const info = (await this.whatsappNumber({ numbers: [jid] }))?.shift();
      const business = await this.fetchBusinessProfile(info?.jid);
      const collections = await this.getCollections(info?.jid, limit);

      return {
        wuid: info?.jid || jid,
        name: info?.name,
        numberExists: info?.exists,
        isBusiness: business.isBusiness,
        collectionsLength: collections?.length,
        collections: collections,
      };
    } catch {
      return { wuid: jid, name: null, isBusiness: false };
    }
  }

  public async getCollections(jid?: string | undefined, limit?: number): Promise<CatalogCollection[]> {
    try {
      jid = jid ? createJid(jid) : this.instance.wuid;

      const result = await this.client.getCollections(jid, limit);

      if (!result) {
        return [{ id: undefined, name: undefined, products: [], status: undefined }];
      }

      return result.collections;
    } catch (error) {
      throw new InternalServerErrorException('Error getCatalog', error.toString());
    }
  }
}
