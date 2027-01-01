import { RouterBroker } from '@api/abstract/abstract.router';
import { BaileysNamedInvokeDto } from '@api/dto/baileys.dto';
import { InstanceDto } from '@api/dto/instance.dto';
import { HttpStatus } from '@api/routes/index.router';
import { baileysController } from '@api/server.module';
import { BadRequestException } from '@exceptions';
import {
  baileysAccountSelfDiagnosticErrorDetail,
  baileysCommunityAdminReadErrorDetail,
  baileysGroupBatchErrorDetail,
  baileysPrivacyExceptionReadErrorDetail,
  baileysStatusMuteObservationErrorDetail,
  baileysStoredPollVoteErrorDetail,
  parseBaileysAccountSelfDiagnostic,
  parseBaileysCommunitySubgroupCounts,
  parseBaileysGroupMetadataBatch,
  parseBaileysMarkPlayed,
  parseBaileysObservedStatusMutes,
  parseBaileysPollVoteStored,
  parseBaileysPrivacyExceptions,
  parseBaileysReadStoredMessages,
  parseBaileysStoredMessageRead,
} from '@validate/baileys.schema';
import { instanceSchema } from '@validate/instance.schema';
import { Request, RequestHandler, Response, Router } from 'express';

import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs, mapBaileysNamedQueryToBody } from './baileys.metadata';
import { BAILEYS_METHOD_GROUPS } from './baileys.methods';

export class BaileysRouter extends RouterBroker {
  constructor(...guards: RequestHandler[]) {
    super();
    this.router
      .post('/account/onWhatsapp/:instanceName', ...guards, async (req, res) => {
        const live = req.query.live === 'true' || req.body?.live === true;
        if (req.body) delete req.body.live;
        const invocation = await this.dataValidate<InstanceDto>({
          request: req,
          schema: instanceSchema,
          ClassRef: InstanceDto,
          execute: (instance) => baileysController.onWhatsapp(instance, req.body, live),
        });

        this.setReadHeaders(res, invocation);
        res.status(HttpStatus.OK).json(invocation.response);
      })
      .post('/account/profilePictureUrl/:instanceName', ...guards, async (req, res) => {
        const live = req.query.live === 'true' || req.body?.live === true;
        if (req.body) delete req.body.live;
        const invocation = await this.dataValidate<InstanceDto>({
          request: req,
          schema: instanceSchema,
          ClassRef: InstanceDto,
          execute: (instance) => baileysController.profilePictureUrl(instance, req.body, live),
        });

        this.setReadHeaders(res, invocation);
        res.status(HttpStatus.OK).json(invocation.response);
      })
      .post('/advanced/assertSessions/:instanceName', ...guards, async (req, res) => {
        const response = await this.dataValidate<InstanceDto>({
          request: req,
          schema: instanceSchema,
          ClassRef: InstanceDto,
          execute: (instance) => baileysController.assertSessions(instance, req.body),
        });

        res.status(HttpStatus.OK).json(response);
      })
      .post('/advanced/createParticipantNodes/:instanceName', ...guards, async (req, res) => {
        const response = await this.dataValidate<InstanceDto>({
          request: req,
          schema: instanceSchema,
          ClassRef: InstanceDto,
          execute: (instance) => baileysController.createParticipantNodes(instance, req.body),
        });

        res.status(HttpStatus.OK).json(response);
      })
      .post('/advanced/getUSyncDevices/:instanceName', ...guards, async (req, res) => {
        const response = await this.dataValidate<InstanceDto>({
          request: req,
          schema: instanceSchema,
          ClassRef: InstanceDto,
          execute: (instance) => baileysController.getUSyncDevices(instance, req.body),
        });

        res.status(HttpStatus.OK).json(response);
      })
      .post('/advanced/generateMessageTag/:instanceName', ...guards, async (req, res) => {
        const response = await this.dataValidate<InstanceDto>({
          request: req,
          schema: instanceSchema,
          ClassRef: InstanceDto,
          execute: (instance) => baileysController.generateMessageTag(instance),
        });

        res.status(HttpStatus.OK).json(response);
      })
      .post('/advanced/sendNode/:instanceName', ...guards, async (req, res) => {
        const response = await this.dataValidate<InstanceDto>({
          request: req,
          schema: instanceSchema,
          ClassRef: InstanceDto,
          execute: (instance) => baileysController.sendNode(instance, req.body),
        });

        res.status(HttpStatus.OK).json(response);
      })
      .post('/advanced/signalRepositoryDecryptMessage/:instanceName', ...guards, async (req, res) => {
        const response = await this.dataValidate<InstanceDto>({
          request: req,
          schema: instanceSchema,
          ClassRef: InstanceDto,
          execute: (instance) => baileysController.signalRepositoryDecryptMessage(instance, req.body),
        });

        res.status(HttpStatus.OK).json(response);
      })
      .post('/advanced/getAuthState/:instanceName', ...guards, async (req, res) => {
        const response = await this.dataValidate<InstanceDto>({
          request: req,
          schema: instanceSchema,
          ClassRef: InstanceDto,
          execute: (instance) => baileysController.getAuthState(instance),
        });

        res.status(HttpStatus.OK).json(response);
      });

    this.router.post('/groups/groupMetadataBatch/:instanceName', ...guards, async (req, res) => {
      if (Object.keys(req.query).length !== 0)
        throw new BadRequestException(baileysGroupBatchErrorDetail('group_batch_invalid_request'));
      const data = parseBaileysGroupMetadataBatch(req.body);
      const response = await baileysController.groupMetadataBatch({ instanceName: req.params.instanceName }, data);
      res.setHeader('X-Evolution-Data-Source', 'live');
      res.status(HttpStatus.OK).json(response);
    });

    this.router.post('/groups/shareSelectedHistory/:instanceName', ...guards, async (req, res) => {
      const response = await this.dataValidate<InstanceDto>({
        request: req,
        schema: instanceSchema,
        ClassRef: InstanceDto,
        execute: (instance) => baileysController.shareSelectedGroupHistory(instance, req.body),
      });
      res.status(HttpStatus.OK).json(response);
    });

    this.router.post('/groups/importSelectedHistory/:instanceName', ...guards, async (req, res) => {
      const response = await this.dataValidate<InstanceDto>({
        request: req,
        schema: instanceSchema,
        ClassRef: InstanceDto,
        execute: (instance) => baileysController.importSelectedGroupHistory(instance, req.body),
      });
      res.status(HttpStatus.OK).json(response);
    });

    this.router.post('/groups/setHistoryPolicy/:instanceName', ...guards, async (req, res) => {
      const response = await this.dataValidate<InstanceDto>({
        request: req,
        schema: instanceSchema,
        ClassRef: InstanceDto,
        execute: (instance) => baileysController.setGroupHistoryPolicy(instance, req.body),
      });
      res.status(HttpStatus.OK).json(response);
    });

    // Dedicated stored-message routes never accept generic native arguments, caller keys,
    // a live refresh switch, or an alternate instance supplied by the request body/query.
    this.router.post('/messages/getInteractiveResponse/:instanceName', ...guards, async (req, res) => {
      this.rejectStoredMessageQuery(req);
      const data = parseBaileysStoredMessageRead(req.body);
      const response = await baileysController.getInteractiveResponse({ instanceName: req.params.instanceName }, data);
      res.setHeader('X-Evolution-Data-Source', 'local');
      res.status(HttpStatus.OK).json(response);
    });

    this.router.post('/messages/getMessageEvidence/:instanceName', ...guards, async (req, res) => {
      this.rejectStoredMessageQuery(req);
      const data = parseBaileysStoredMessageRead(req.body);
      const response = await baileysController.getMessageEvidence({ instanceName: req.params.instanceName }, data);
      res.setHeader('X-Evolution-Data-Source', 'local');
      res.status(HttpStatus.OK).json(response);
    });

    this.router.post('/messages/markPlayed/:instanceName', ...guards, async (req, res) => {
      this.rejectStoredMessageQuery(req, true);
      const data = parseBaileysMarkPlayed(req.body);
      const response = await baileysController.markPlayed({ instanceName: req.params.instanceName }, data);
      res.status(HttpStatus.OK).json(response);
    });

    this.router.post('/messages/readStoredMessages/:instanceName', ...guards, async (req, res) => {
      this.rejectStoredMessageQuery(req, true);
      const data = parseBaileysReadStoredMessages(req.body);
      const response = await baileysController.readStoredMessages({ instanceName: req.params.instanceName }, data);
      res.status(HttpStatus.OK).json(response);
    });

    this.router.post('/messages/pollVoteStored/:instanceName', ...guards, async (req, res) => {
      if (!req.is('application/json') || Object.keys(req.query).length !== 0)
        throw new BadRequestException(baileysStoredPollVoteErrorDetail('stored_poll_vote_invalid_request'));
      const data = parseBaileysPollVoteStored(req.body);
      const response = await baileysController.pollVoteStored({ instanceName: req.params.instanceName }, data);
      res.status(HttpStatus.OK).json(response);
    });

    this.router.post('/account/fetchDefaultDisappearingMode/:instanceName', ...guards, async (req, res) => {
      if (!req.is('application/json') || Object.keys(req.query).length !== 0)
        throw new BadRequestException(
          baileysAccountSelfDiagnosticErrorDetail('account_self_diagnostic_invalid_request'),
        );
      parseBaileysAccountSelfDiagnostic(req.body);
      const response = await baileysController.fetchDefaultDisappearingMode({ instanceName: req.params.instanceName });
      res.setHeader('X-Evolution-Data-Source', 'live');
      res.status(HttpStatus.OK).json(response);
    });

    this.router.post('/account/fetchNewChatThreadCap/:instanceName', ...guards, async (req, res) => {
      if (!req.is('application/json') || Object.keys(req.query).length !== 0)
        throw new BadRequestException(
          baileysAccountSelfDiagnosticErrorDetail('account_self_diagnostic_invalid_request'),
        );
      parseBaileysAccountSelfDiagnostic(req.body);
      const response = await baileysController.fetchNewChatThreadCap({ instanceName: req.params.instanceName });
      res.setHeader('X-Evolution-Data-Source', 'live');
      res.status(HttpStatus.OK).json(response);
    });

    this.router.post('/communities/communitySubgroupCounts/:instanceName', ...guards, async (req, res) => {
      if (!req.is('application/json') || Object.keys(req.query).length !== 0)
        throw new BadRequestException(baileysCommunityAdminReadErrorDetail('community_admin_read_invalid_request'));
      const data = parseBaileysCommunitySubgroupCounts(req.body);
      const response = await baileysController.communitySubgroupCounts({ instanceName: req.params.instanceName }, data);
      res.setHeader('X-Evolution-Data-Source', 'live');
      res.status(HttpStatus.OK).json(response);
    });

    this.router.post('/account/fetchPrivacyExceptions/:instanceName', ...guards, async (req, res) => {
      if (!req.is('application/json') || Object.keys(req.query).length !== 0)
        throw new BadRequestException(baileysPrivacyExceptionReadErrorDetail('privacy_exception_read_invalid_request'));
      const data = parseBaileysPrivacyExceptions(req.body);
      const response = await baileysController.fetchPrivacyExceptions({ instanceName: req.params.instanceName }, data);
      res.setHeader('X-Evolution-Data-Source', 'live');
      res.status(HttpStatus.OK).json(response);
    });

    this.router.post('/account/getObservedStatusMutes/:instanceName', ...guards, async (req, res) => {
      if (!req.is('application/json') || Object.keys(req.query).length !== 0)
        throw new BadRequestException(
          baileysStatusMuteObservationErrorDetail('status_mute_observation_invalid_request'),
        );
      const data = parseBaileysObservedStatusMutes(req.body);
      const response = baileysController.getObservedStatusMutes({ instanceName: req.params.instanceName }, data);
      res.setHeader('X-Evolution-Data-Source', 'local');
      res.status(HttpStatus.OK).json(response);
    });

    this.router.get(this.routerPath('methods'), ...guards, async (_req, res) => {
      res.status(HttpStatus.OK).json(baileysController.listMethods());
    });

    for (const [group, methods] of Object.entries(BAILEYS_METHOD_GROUPS)) {
      for (const method of methods) {
        this.router.post(`/${group}/${method}/:instanceName`, ...guards, async (req, res) => {
          const live = req.query.live === 'true' || req.body?.live === true;
          if (req.body) delete req.body.live;
          Object.assign(req.body, mapBaileysNamedQueryToBody(method, req.query as Record<string, unknown>));
          const invocation = await this.dataValidate<BaileysNamedInvokeDto>({
            request: req,
            schema: getBaileysNamedBodySchema(method),
            ClassRef: BaileysNamedInvokeDto,
            execute: (instance, data) =>
              baileysController.invoke(instance, method, mapBaileysNamedBodyToArgs(method, data), live),
          });

          this.setReadHeaders(res, invocation);
          res.status(HttpStatus.OK).json(invocation.response);
        });
      }
    }
  }

  public readonly router: Router = Router();

  private rejectStoredMessageQuery(req: Request, receipt = false) {
    if (Object.keys(req.query).length === 0) return;
    if (receipt) throw new BadRequestException({ code: 'baileys_receipt_invalid_request', retryable: false });
    throw new BadRequestException('Stored message routes accept only the documented JSON body.');
  }

  private setReadHeaders(res: Response, invocation: { source: string; ageSeconds?: number; cacheWarning?: string }) {
    res.setHeader('X-Evolution-Data-Source', invocation.source);
    if (invocation.cacheWarning) res.setHeader('X-Evolution-Cache-Warning', invocation.cacheWarning);
    if (invocation.ageSeconds !== undefined) res.setHeader('X-Evolution-Data-Age', invocation.ageSeconds.toString());
  }
}
