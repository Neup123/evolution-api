import {
  BaileysCommunitySubgroupCountsDto,
  BaileysGroupMetadataBatchDto,
  BaileysMarkPlayedDto,
  BaileysObservedStatusMutesDto,
  BaileysPollVoteStoredDto,
  BaileysPrivacyExceptionsDto,
  BaileysReadStoredMessagesDto,
  BaileysStoredMessageReadDto,
} from '@api/dto/baileys.dto';
import { InstanceDto } from '@api/dto/instance.dto';
import {
  LOCALIZABLE_BAILEYS_METHODS,
  LOCALIZABLE_EVOLUTION_METHODS,
  LocalReadService,
  supportsLocalRead,
} from '@api/services/local-read.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { Integration } from '@api/types/wa.types';
import { Logger } from '@config/logger.config';
import {
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
  TooManyRequestsException,
} from '@exceptions';
import {
  baileysAccountSelfDiagnosticErrorDetail,
  baileysCommunityAdminReadErrorDetail,
  baileysGroupBatchErrorDetail,
  baileysPrivacyExceptionReadErrorDetail,
  baileysStatusMuteObservationErrorDetail,
  baileysStoredPollVoteErrorDetail,
  checkedBaileysCommunitySubgroupCountsResponse,
  checkedBaileysDefaultDisappearingModeResponse,
  checkedBaileysGroupMetadataBatchResponse,
  checkedBaileysMessageEvidence,
  checkedBaileysNewChatThreadCapResponse,
  checkedBaileysObservedStatusMutesResponse,
  checkedBaileysPollVoteStoredResponse,
  checkedBaileysPrivacyExceptionsResponse,
  checkedBaileysStoredInteractiveResult,
  parseBaileysCommunitySubgroupCounts,
  parseBaileysObservedStatusMutes,
  parseBaileysPollVoteStored,
  parseBaileysPrivacyExceptions,
} from '@validate/baileys.schema';

import { listBaileysMethodMetadata } from './baileys.metadata';
import {
  BAILEYS_API_METHODS,
  BAILEYS_EXISTING_API_METHODS,
  BAILEYS_METHOD_GROUPS,
  BAILEYS_UNSUPPORTED_API_METHODS,
  BAILEYS_VERSION,
  BaileysApiMethod,
} from './baileys.methods';
import { isRawBaileysApiMethod, RAW_BAILEYS_API_METHODS } from './baileys-raw-api';

export class BaileysController {
  private readonly logger = new Logger('BaileysController');

  constructor(
    private readonly waMonitor: WAMonitoringService,
    private readonly localReadService: LocalReadService,
  ) {}

  public async importSelectedGroupHistory({ instanceName }: InstanceDto, data: unknown) {
    return this.waMonitor.waInstances[instanceName].importSelectedGroupHistory(data);
  }

  public async setGroupHistoryPolicy({ instanceName }: InstanceDto, data: unknown) {
    return this.waMonitor.waInstances[instanceName].setGroupHistoryPolicy(data);
  }

  public async shareSelectedGroupHistory({ instanceName }: InstanceDto, data: unknown) {
    return this.waMonitor.waInstances[instanceName].shareSelectedGroupHistory(data);
  }

  private storedMessageInstance(instanceName: string) {
    const instances = this.waMonitor.waInstances;
    return Object.prototype.hasOwnProperty.call(instances, instanceName) ? instances[instanceName] : undefined;
  }

  private async readStoredMessage(
    instanceName: string,
    method: 'getInteractiveResponse' | 'getMessageEvidence',
    messageId: string,
  ): Promise<unknown> {
    const instance = this.storedMessageInstance(instanceName);
    if (!instance || typeof instance[method] !== 'function') throw new NotFoundException('Stored message unavailable.');
    try {
      return await instance[method](messageId);
    } catch (error) {
      if (error?.status === 404) throw new NotFoundException('Stored message unavailable.');
      throw new InternalServerErrorException('Stored message evidence unavailable.');
    }
  }

  public async getInteractiveResponse({ instanceName }: InstanceDto, data: BaileysStoredMessageReadDto) {
    const instance = this.storedMessageInstance(instanceName);
    const instanceId = instance?.instanceId;
    if (
      instance?.integration !== Integration.WHATSAPP_BAILEYS ||
      typeof instanceId !== 'string' ||
      !instanceId.trim() ||
      typeof instance.getInteractiveResponse !== 'function'
    )
      throw new NotFoundException('Stored message unavailable.');

    const isCurrent = () =>
      this.storedMessageInstance(instanceName) === instance &&
      instance.integration === Integration.WHATSAPP_BAILEYS &&
      instance.instanceId === instanceId;
    try {
      // Archive-only observation, scoped to the authorized current integration.
      // An optional parent association never proves the current provider owner,
      // and a replaced monitor entry cannot return an earlier scoped read.
      const result = await instance.getInteractiveResponse(data.messageId);
      if (!isCurrent()) throw new NotFoundException('Stored message unavailable.');
      const bounded = checkedBaileysStoredInteractiveResult(result, data.messageId);
      if (!isCurrent()) throw new NotFoundException('Stored message unavailable.');
      return { method: 'getInteractiveResponse', result: bounded };
    } catch (error) {
      if (!isCurrent() || error?.status === 404) throw new NotFoundException('Stored message unavailable.');
      throw new InternalServerErrorException('Stored message evidence unavailable.');
    }
  }

  public async getMessageEvidence({ instanceName }: InstanceDto, data: BaileysStoredMessageReadDto) {
    const result = await this.readStoredMessage(instanceName, 'getMessageEvidence', data.messageId);
    return { method: 'getMessageEvidence', result: checkedBaileysMessageEvidence(result, data.messageId) };
  }

  private async invokeStoredReceipt(
    instanceName: string,
    serviceMethod: 'baileysMarkPlayedStored' | 'baileysReadStoredMessages',
    publicMethod: 'markPlayed' | 'readMessages',
    data: BaileysMarkPlayedDto | BaileysReadStoredMessagesDto,
  ) {
    const instance = this.storedMessageInstance(instanceName);
    if (!instance || typeof instance[serviceMethod] !== 'function')
      throw new NotFoundException({ code: 'baileys_receipt_target_unverified', retryable: false });
    try {
      const response = await instance[serviceMethod](data);
      if (response?.method !== publicMethod || response.result !== null)
        throw new BadRequestException({ code: 'baileys_receipt_outcome_unknown', retryable: false });
      // Completion of the native receipt call is not a recipient delivery or played observation.
      return { method: publicMethod, result: null };
    } catch (error) {
      const code = error?.message?.[0]?.code;
      if (error?.status === 404 && code === 'baileys_receipt_target_unverified')
        throw new NotFoundException({ code, retryable: false });
      if (error?.status === 409 && code === 'stored_owner_unproven')
        throw {
          status: 409,
          error: 'Conflict',
          message: [
            { code, retryable: false, message: 'Current account ownership of the stored message is unproven.' },
          ],
        };
      if (
        error?.status === 400 &&
        (code === 'baileys_receipt_invalid_request' ||
          code === 'baileys_receipt_unavailable' ||
          code === 'baileys_receipt_outcome_unknown')
      )
        throw new BadRequestException({ code, retryable: false });
      // An unexpected failure after invoking a receipt operation cannot establish no transport effect.
      throw new BadRequestException({ code: 'baileys_receipt_outcome_unknown', retryable: false });
    }
  }

  public async markPlayed({ instanceName }: InstanceDto, data: BaileysMarkPlayedDto) {
    return this.invokeStoredReceipt(instanceName, 'baileysMarkPlayedStored', 'markPlayed', data);
  }

  public async readStoredMessages({ instanceName }: InstanceDto, data: BaileysReadStoredMessagesDto) {
    return this.invokeStoredReceipt(instanceName, 'baileysReadStoredMessages', 'readMessages', data);
  }

  public async pollVoteStored({ instanceName }: InstanceDto, data: BaileysPollVoteStoredDto) {
    const input = parseBaileysPollVoteStored(data);
    const instance = this.storedMessageInstance(instanceName);
    if (!instance || typeof instance.baileysPollVoteStored !== 'function')
      throw new NotFoundException(baileysStoredPollVoteErrorDetail('stored_poll_vote_target_unverified'));
    try {
      const response = await instance.baileysPollVoteStored(input);
      if (this.storedMessageInstance(instanceName) !== instance)
        throw new BadRequestException(baileysStoredPollVoteErrorDetail('stored_poll_vote_outcome_unknown'));
      return checkedBaileysPollVoteStoredResponse(response);
    } catch (error) {
      // Only a known pre-native refusal from the exact still-current instance
      // can retain that classification. An unexpected or stale result cannot
      // establish whether a vote was submitted.
      if (this.storedMessageInstance(instanceName) !== instance)
        throw new BadRequestException(baileysStoredPollVoteErrorDetail('stored_poll_vote_outcome_unknown'));
      const code = error?.message?.[0]?.code;
      if (error?.status === 404 && code === 'stored_poll_vote_target_unverified')
        throw new NotFoundException(baileysStoredPollVoteErrorDetail(code));
      if (error?.status === 409 && (code === 'stored_owner_unproven' || code === 'stored_poll_vote_parent_changed'))
        throw { status: 409, error: 'Conflict', message: [baileysStoredPollVoteErrorDetail(code)] };
      if (error?.status === 429 && code === 'stored_poll_vote_safety_blocked')
        throw new TooManyRequestsException(baileysStoredPollVoteErrorDetail(code));
      if (
        error?.status === 400 &&
        (code === 'stored_poll_vote_invalid_request' ||
          code === 'stored_poll_vote_unavailable' ||
          code === 'stored_poll_vote_outcome_unknown')
      )
        throw new BadRequestException(baileysStoredPollVoteErrorDetail(code));
      throw new BadRequestException(baileysStoredPollVoteErrorDetail('stored_poll_vote_outcome_unknown'));
    }
  }

  public async groupMetadataBatch({ instanceName }: InstanceDto, data: BaileysGroupMetadataBatchDto) {
    const instance = this.storedMessageInstance(instanceName);
    if (!instance || typeof instance.baileysGroupMetadataBatch !== 'function')
      throw new BadRequestException(baileysGroupBatchErrorDetail('group_batch_unavailable'));
    const requestedJids = [...data.jids];
    try {
      const response = await instance.baileysGroupMetadataBatch({ jids: [...requestedJids] });
      if (this.storedMessageInstance(instanceName) !== instance)
        throw new BadRequestException(baileysGroupBatchErrorDetail('group_batch_unverified'));
      return checkedBaileysGroupMetadataBatchResponse(response, requestedJids);
    } catch (error) {
      const code = error?.message?.[0]?.code;
      if (error?.status === 409 && code === 'group_membership_unproven')
        throw { status: 409, error: 'Conflict', message: [baileysGroupBatchErrorDetail(code)] };
      if (
        error?.status === 400 &&
        (code === 'group_batch_invalid_request' ||
          code === 'group_batch_unavailable' ||
          code === 'group_batch_unverified')
      )
        throw new BadRequestException(baileysGroupBatchErrorDetail(code));
      throw new BadRequestException(baileysGroupBatchErrorDetail('group_batch_unavailable'));
    }
  }

  private async accountSelfDiagnostic(
    instanceName: string,
    method: 'fetchDefaultDisappearingMode' | 'fetchNewChatThreadCap',
  ) {
    const serviceMethod =
      method === 'fetchDefaultDisappearingMode'
        ? 'baileysFetchDefaultDisappearingMode'
        : 'baileysFetchNewChatThreadCap';
    const instance = this.storedMessageInstance(instanceName);
    if (instance?.integration !== Integration.WHATSAPP_BAILEYS || typeof instance[serviceMethod] !== 'function')
      throw new BadRequestException(baileysAccountSelfDiagnosticErrorDetail('account_self_diagnostic_unavailable'));

    const isCurrent = () =>
      this.storedMessageInstance(instanceName) === instance && instance.integration === Integration.WHATSAPP_BAILEYS;
    const ownerChanged = () => ({
      status: 409,
      error: 'Conflict',
      message: [baileysAccountSelfDiagnosticErrorDetail('account_self_diagnostic_owner_changed')],
    });
    try {
      // The service binds one live native observation to the exact current
      // socket and account. This route never selects a cached snapshot.
      const response = await instance[serviceMethod]();
      if (!isCurrent()) throw ownerChanged();
      return method === 'fetchDefaultDisappearingMode'
        ? checkedBaileysDefaultDisappearingModeResponse(response)
        : checkedBaileysNewChatThreadCapResponse(response);
    } catch (error) {
      const code = error?.message?.[0]?.code;
      if (!isCurrent() || (error?.status === 409 && code === 'account_self_diagnostic_owner_changed'))
        throw ownerChanged();
      if (
        error?.status === 400 &&
        (code === 'account_self_diagnostic_unavailable' || code === 'account_self_diagnostic_unverified')
      )
        throw new BadRequestException(baileysAccountSelfDiagnosticErrorDetail(code));
      throw new BadRequestException(baileysAccountSelfDiagnosticErrorDetail('account_self_diagnostic_unavailable'));
    }
  }

  public async fetchDefaultDisappearingMode({ instanceName }: InstanceDto) {
    return this.accountSelfDiagnostic(instanceName, 'fetchDefaultDisappearingMode');
  }

  public async fetchNewChatThreadCap({ instanceName }: InstanceDto) {
    return this.accountSelfDiagnostic(instanceName, 'fetchNewChatThreadCap');
  }

  public async communitySubgroupCounts({ instanceName }: InstanceDto, data: BaileysCommunitySubgroupCountsDto) {
    const input = parseBaileysCommunitySubgroupCounts(data);
    const instance = this.storedMessageInstance(instanceName);
    if (
      instance?.integration !== Integration.WHATSAPP_BAILEYS ||
      typeof instance.baileysCommunitySubgroupCounts !== 'function'
    )
      throw new BadRequestException(baileysCommunityAdminReadErrorDetail('community_admin_read_unavailable'));

    const isCurrent = () =>
      this.storedMessageInstance(instanceName) === instance && instance.integration === Integration.WHATSAPP_BAILEYS;
    const authorityUnproven = () => ({
      status: 409,
      error: 'Conflict',
      message: [baileysCommunityAdminReadErrorDetail('community_admin_authority_unproven')],
    });
    try {
      // The service independently proves current exact parent admin authority
      // before and after the bound native count read. No local or raw fallback.
      const response = await instance.baileysCommunitySubgroupCounts(input);
      if (!isCurrent()) throw authorityUnproven();
      return checkedBaileysCommunitySubgroupCountsResponse(response, input.parentJid);
    } catch (error) {
      const code = error?.message?.[0]?.code;
      if (!isCurrent() || (error?.status === 409 && code === 'community_admin_authority_unproven'))
        throw authorityUnproven();
      if (
        error?.status === 400 &&
        (code === 'community_admin_read_invalid_request' ||
          code === 'community_admin_read_unavailable' ||
          code === 'community_admin_read_unverified')
      )
        throw new BadRequestException(baileysCommunityAdminReadErrorDetail(code));
      throw new BadRequestException(baileysCommunityAdminReadErrorDetail('community_admin_read_unavailable'));
    }
  }

  public async fetchPrivacyExceptions({ instanceName }: InstanceDto, data: BaileysPrivacyExceptionsDto) {
    const input = parseBaileysPrivacyExceptions(data);
    const instance = this.storedMessageInstance(instanceName);
    if (
      instance?.integration !== Integration.WHATSAPP_BAILEYS ||
      typeof instance.baileysFetchPrivacyExceptions !== 'function'
    )
      throw new BadRequestException(baileysPrivacyExceptionReadErrorDetail('privacy_exception_read_unavailable'));

    const isCurrent = () =>
      this.storedMessageInstance(instanceName) === instance && instance.integration === Integration.WHATSAPP_BAILEYS;
    const ownerChanged = () => ({
      status: 409,
      error: 'Conflict',
      message: [baileysPrivacyExceptionReadErrorDetail('privacy_exception_read_owner_changed')],
    });
    try {
      // The service binds one self-account native function to the exact
      // current socket/owner and verifies the private native version marker.
      // No caller identity, snapshot, version or local fallback is admitted.
      const response = await instance.baileysFetchPrivacyExceptions(input);
      if (!isCurrent()) throw ownerChanged();
      return checkedBaileysPrivacyExceptionsResponse(response, input.category);
    } catch (error) {
      const code = error?.message?.[0]?.code;
      if (!isCurrent() || (error?.status === 409 && code === 'privacy_exception_read_owner_changed'))
        throw ownerChanged();
      if (
        error?.status === 400 &&
        (code === 'privacy_exception_read_invalid_request' ||
          code === 'privacy_exception_read_unavailable' ||
          code === 'privacy_exception_read_unverified')
      )
        throw new BadRequestException(baileysPrivacyExceptionReadErrorDetail(code));
      throw new BadRequestException(baileysPrivacyExceptionReadErrorDetail('privacy_exception_read_unavailable'));
    }
  }

  public getObservedStatusMutes({ instanceName }: InstanceDto, data: BaileysObservedStatusMutesDto) {
    const input = parseBaileysObservedStatusMutes(data);
    const instance = this.storedMessageInstance(instanceName);
    if (
      instance?.integration !== Integration.WHATSAPP_BAILEYS ||
      typeof instance.baileysGetObservedStatusMutes !== 'function'
    )
      throw new BadRequestException(baileysStatusMuteObservationErrorDetail('status_mute_observation_unavailable'));

    const isCurrent = () =>
      this.storedMessageInstance(instanceName) === instance && instance.integration === Integration.WHATSAPP_BAILEYS;
    const ownerChanged = () => ({
      status: 409,
      error: 'Conflict',
      message: [baileysStatusMuteObservationErrorDetail('status_mute_observation_owner_changed')],
    });
    try {
      // The service binds the retained in-memory native event observations to
      // the actual current owner/socket/generation. This is not a native query,
      // remote preferences snapshot, setter or local-read cache fallback.
      const response = instance.baileysGetObservedStatusMutes(input);
      if (!isCurrent()) throw ownerChanged();
      return checkedBaileysObservedStatusMutesResponse(response);
    } catch (error) {
      const code = error?.message?.[0]?.code;
      if (!isCurrent() || (error?.status === 409 && code === 'status_mute_observation_owner_changed'))
        throw ownerChanged();
      if (
        error?.status === 400 &&
        (code === 'status_mute_observation_invalid_request' || code === 'status_mute_observation_unavailable')
      )
        throw new BadRequestException(baileysStatusMuteObservationErrorDetail(code));
      throw new BadRequestException(baileysStatusMuteObservationErrorDetail('status_mute_observation_unavailable'));
    }
  }

  public async onWhatsapp({ instanceName }: InstanceDto, body: any, live = false) {
    const read = await this.localReadService.execute({
      instanceName,
      method: 'onWhatsapp',
      args: [body?.jid],
      live,
      callLive: () => this.waMonitor.waInstances[instanceName].baileysOnWhatsapp(body?.jid),
    });
    return { response: read.value, source: read.source, ageSeconds: read.ageSeconds };
  }

  public async profilePictureUrl({ instanceName }: InstanceDto, body: any, live = false) {
    const args = [body?.jid, body?.type, body?.timeoutMs];
    const read = await this.localReadService.execute({
      instanceName,
      method: 'profilePictureUrl',
      args,
      live,
      callLive: () =>
        this.waMonitor.waInstances[instanceName].baileysProfilePictureUrl(body?.jid, body?.type, body?.timeoutMs),
    });
    return { response: read.value, source: read.source, ageSeconds: read.ageSeconds };
  }

  public async assertSessions({ instanceName }: InstanceDto, body: any) {
    const instance = this.waMonitor.waInstances[instanceName];

    return instance.baileysAssertSessions(body?.jids, body?.force);
  }

  public async createParticipantNodes(_instance: InstanceDto, _body: unknown) {
    void _instance;
    void _body;
    throw new BadRequestException('Raw protocol APIs are disabled; use a checked typed operation');
  }

  public async getUSyncDevices({ instanceName }: InstanceDto, body: any) {
    const instance = this.waMonitor.waInstances[instanceName];

    return instance.baileysGetUSyncDevices(body?.jids, body?.useCache, body?.ignoreZeroDevices);
  }

  public async generateMessageTag({ instanceName }: InstanceDto) {
    const instance = this.waMonitor.waInstances[instanceName];

    return instance.baileysGenerateMessageTag();
  }

  public async sendNode(_instance: InstanceDto, _body: unknown) {
    void _instance;
    void _body;
    throw new BadRequestException('Raw protocol APIs are disabled; use a checked typed operation');
  }

  public async signalRepositoryDecryptMessage({ instanceName }: InstanceDto, body: any) {
    const instance = this.waMonitor.waInstances[instanceName];

    return instance.baileysSignalRepositoryDecryptMessage(body?.jid, body?.type, body?.ciphertext);
  }

  public async getAuthState({ instanceName }: InstanceDto) {
    const instance = this.waMonitor.waInstances[instanceName];

    return instance.baileysGetAuthState();
  }

  public listMethods() {
    return {
      version: BAILEYS_VERSION,
      localReadMethods: [...LOCALIZABLE_BAILEYS_METHODS, ...LOCALIZABLE_EVOLUTION_METHODS],
      methods: BAILEYS_API_METHODS,
      groups: BAILEYS_METHOD_GROUPS,
      metadata: listBaileysMethodMetadata(),
      execution: Object.fromEntries(
        [...BAILEYS_API_METHODS, ...BAILEYS_EXISTING_API_METHODS].map((method) => [
          method,
          supportsLocalRead(method) ? 'local-first' : 'live-only',
        ]),
      ),
      manualRoutes: {
        shareSelectedGroupHistory: '/baileys/groups/shareSelectedHistory/:instanceName',
        importSelectedGroupHistory: '/baileys/groups/importSelectedHistory/:instanceName',
        setGroupHistoryPolicy: '/baileys/groups/setHistoryPolicy/:instanceName',
        getInteractiveResponse: '/baileys/messages/getInteractiveResponse/:instanceName',
        getMessageEvidence: '/baileys/messages/getMessageEvidence/:instanceName',
        markPlayed: '/baileys/messages/markPlayed/:instanceName',
        readStoredMessages: '/baileys/messages/readStoredMessages/:instanceName',
        pollVoteStored: '/baileys/messages/pollVoteStored/:instanceName',
        groupMetadataBatch: '/baileys/groups/groupMetadataBatch/:instanceName',
        communitySubgroupCounts: '/baileys/communities/communitySubgroupCounts/:instanceName',
        fetchDefaultDisappearingMode: '/baileys/account/fetchDefaultDisappearingMode/:instanceName',
        fetchNewChatThreadCap: '/baileys/account/fetchNewChatThreadCap/:instanceName',
        fetchPrivacyExceptions: '/baileys/account/fetchPrivacyExceptions/:instanceName',
        getObservedStatusMutes: '/baileys/account/getObservedStatusMutes/:instanceName',
        onWhatsapp: '/baileys/account/onWhatsapp/:instanceName',
        profilePictureUrl: '/baileys/account/profilePictureUrl/:instanceName',
        assertSessions: '/baileys/advanced/assertSessions/:instanceName',
        createParticipantNodes: '/baileys/advanced/createParticipantNodes/:instanceName',
        getUSyncDevices: '/baileys/advanced/getUSyncDevices/:instanceName',
        generateMessageTag: '/baileys/advanced/generateMessageTag/:instanceName',
        sendNode: '/baileys/advanced/sendNode/:instanceName',
        signalRepositoryDecryptMessage: '/baileys/advanced/signalRepositoryDecryptMessage/:instanceName',
        getAuthState: '/baileys/advanced/getAuthState/:instanceName',
      },
      removedLegacyRoute: '/baileys/{method}/{instanceName}',
      unsupportedMethods: [
        ...BAILEYS_UNSUPPORTED_API_METHODS,
        ...RAW_BAILEYS_API_METHODS,
        'sendNode',
        'createParticipantNodes',
      ],
      disabledRawMethods: [...RAW_BAILEYS_API_METHODS, 'sendNode', 'createParticipantNodes'],
      binaryFormat: { $base64: '<base64 encoded bytes>' },
    };
  }

  public async invoke({ instanceName }: InstanceDto, method: BaileysApiMethod, args: unknown[] = [], live = false) {
    if (isRawBaileysApiMethod(method))
      throw new BadRequestException('Raw protocol APIs are disabled; use a checked typed operation');
    const read = await this.localReadService.execute({
      instanceName,
      method,
      args,
      live,
      callLive: async () => {
        const instance = this.waMonitor.waInstances[instanceName];
        return instance.baileysInvoke(method, args);
      },
    });

    // Once the provider call returns, a local cache failure cannot undo the
    // mutation. Surface the diagnostic separately instead of inviting retries.
    let cacheWarning: string | undefined;
    try {
      if (!supportsLocalRead(method)) {
        if (method.startsWith('group') || method.startsWith('community')) {
          await this.localReadService.invalidateByInstanceName(instanceName, [
            'groupMetadata',
            'groupRequestParticipantsList',
            'groupInviteCode',
            'groupGetInviteInfo',
            'groupFetchAllParticipating',
            'communityMetadata',
            'communityFetchLinkedGroups',
            'communityRequestParticipantsList',
            'communityInviteCode',
            'communityGetInviteInfo',
            'communityFetchAllParticipating',
            'group.findGroupInfos',
            'group.fetchAllGroups',
            'group.participants',
          ]);
        } else if (method.startsWith('newsletter')) {
          await this.localReadService.invalidateByInstanceName(instanceName, [
            'newsletterSubscribers',
            'newsletterMetadata',
            'newsletterFetchMessages',
            'newsletterAdminCount',
          ]);
        } else if (method.startsWith('product') || method.startsWith('updateBussines')) {
          await this.localReadService.invalidateByInstanceName(instanceName, [
            'getOrderDetails',
            'getCatalog',
            'getCollections',
            'getBusinessProfile',
            'chat.fetchBusinessProfile',
          ]);
        } else if (method.startsWith('update')) {
          await this.localReadService.invalidateByInstanceName(instanceName, [
            'fetchPrivacySettings',
            'fetchBlocklist',
            'fetchStatus',
            'fetchDisappearingDuration',
            'getBusinessProfile',
            'chat.fetchPrivacySettings',
            'chat.fetchProfile',
            'chat.fetchBusinessProfile',
            'chat.fetchProfilePictureUrl',
            'chat.whatsappNumbers',
          ]);
        }
      }
    } catch {
      cacheWarning = 'Local cache invalidation failed; use a live read to verify before another mutation.';
      this.logger.warn('Baileys operation completed but local cache invalidation failed');
    }

    return {
      response: read.value,
      source: read.source,
      ageSeconds: read.ageSeconds,
      ...(cacheWarning ? { cacheWarning } : {}),
    };
  }
}
