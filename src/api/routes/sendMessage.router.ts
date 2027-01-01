import { RouterBroker } from '@api/abstract/abstract.router';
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
} from '@api/dto/sendMessage.dto';
import { sendMessageController } from '@api/server.module';
import { BadRequestException } from '@exceptions';
import {
  hasTypedPollRequestFields,
  parseTypedEventRequest,
  parseTypedTextPollRequest,
  validateTypedPollRequest,
} from '@utils/typed-poll-event';
import { baileysStoredLocationRequestErrorDetail, parseBaileysStoredLocationRequest } from '@validate/baileys.schema';
import {
  audioMessageSchema,
  buttonsMessageSchema,
  contactMessageSchema,
  eventMessageSchema,
  listMessageSchema,
  locationMessageSchema,
  mediaMessageSchema,
  pollMessageSchema,
  ptvMessageSchema,
  reactionMessageSchema,
  requestLocationMessageSchema,
  statusMessageSchema,
  stickerMessageSchema,
  templateMessageSchema,
  textMessageSchema,
  typedPollMessageSchema,
} from '@validate/validate.schema';
import { RequestHandler, Router } from 'express';
import multer from 'multer';

import { HttpStatus } from './index.router';

const upload = multer({ storage: multer.memoryStorage() });

export class MessageRouter extends RouterBroker {
  constructor(...guards: RequestHandler[]) {
    super();
    this.router
      .post(this.routerPath('sendTemplate'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendTemplateDto>({
          request: req,
          schema: templateMessageSchema,
          ClassRef: SendTemplateDto,
          execute: (instance, data) => sendMessageController.sendTemplate(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendText'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendTextDto>({
          request: req,
          schema: textMessageSchema,
          ClassRef: SendTextDto,
          execute: (instance, data) => sendMessageController.sendText(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .get(this.routerPath('outboundQueue'), ...guards, async (req, res) => {
        const response = await this.dataValidate<InstanceDto>({
          request: req,
          schema: null,
          ClassRef: InstanceDto,
          execute: (instance) => sendMessageController.outboundQueue(instance, Number(req.query.limit) || undefined),
        });

        return res.status(HttpStatus.OK).json(response);
      })
      .delete(this.routerPath('outboundQueue'), ...guards, async (req, res) => {
        const response = await this.dataValidate<InstanceDto>({
          request: req,
          schema: null,
          ClassRef: InstanceDto,
          execute: (instance) => sendMessageController.clearOutboundQueue(instance),
        });

        return res.status(HttpStatus.OK).json(response);
      })
      .post(this.routerPath('sendMedia'), ...guards, upload.single('file'), async (req, res) => {
        const bodyData = req.body;

        const response = await this.dataValidate<SendMediaDto>({
          request: req,
          schema: mediaMessageSchema,
          ClassRef: SendMediaDto,
          execute: (instance) => sendMessageController.sendMedia(instance, bodyData, req.file as any),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendPtv'), ...guards, upload.single('file'), async (req, res) => {
        const bodyData = req.body;

        const response = await this.dataValidate<SendPtvDto>({
          request: req,
          schema: ptvMessageSchema,
          ClassRef: SendPtvDto,
          execute: (instance) => sendMessageController.sendPtv(instance, bodyData, req.file as any),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendWhatsAppAudio'), ...guards, upload.single('file'), async (req, res) => {
        const bodyData = req.body;

        const response = await this.dataValidate<SendAudioDto>({
          request: req,
          schema: audioMessageSchema,
          ClassRef: SendMediaDto,
          execute: (instance) => sendMessageController.sendWhatsAppAudio(instance, bodyData, req.file as any),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      // TODO: Revisar funcionamento do envio de Status
      .post(this.routerPath('sendStatus'), ...guards, upload.single('file'), async (req, res) => {
        const bodyData = req.body;

        const response = await this.dataValidate<SendStatusDto>({
          request: req,
          schema: statusMessageSchema,
          ClassRef: SendStatusDto,
          execute: (instance) => sendMessageController.sendStatus(instance, bodyData, req.file as any),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendSticker'), ...guards, upload.single('file'), async (req, res) => {
        const bodyData = req.body;

        const response = await this.dataValidate<SendStickerDto>({
          request: req,
          schema: stickerMessageSchema,
          ClassRef: SendStickerDto,
          execute: (instance) => sendMessageController.sendSticker(instance, bodyData, req.file as any),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('requestLocation'), ...guards, async (req, res) => {
        if (!req.is('application/json') || Object.keys(req.query).length !== 0)
          throw new BadRequestException(
            baileysStoredLocationRequestErrorDetail('stored_location_request_invalid_request'),
          );
        const input = parseBaileysStoredLocationRequest(req.body);
        const response = await this.dataValidate<SendRequestLocationDto>({
          request: req,
          schema: requestLocationMessageSchema,
          ClassRef: SendRequestLocationDto,
          execute: (instance) => sendMessageController.requestLocation(instance, input),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendLocation'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendLocationDto>({
          request: req,
          schema: locationMessageSchema,
          ClassRef: SendLocationDto,
          execute: (instance, data) => sendMessageController.sendLocation(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendContact'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendContactDto>({
          request: req,
          schema: contactMessageSchema,
          ClassRef: SendContactDto,
          execute: (instance, data) => sendMessageController.sendContact(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendReaction'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendReactionDto>({
          request: req,
          schema: reactionMessageSchema,
          ClassRef: SendReactionDto,
          execute: (instance, data) => sendMessageController.sendReaction(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendPoll'), ...guards, async (req, res) => {
        try {
          if (hasTypedPollRequestFields(req.body)) {
            if (!req.is('application/json')) throw new Error('Typed poll options require JSON');
            validateTypedPollRequest(req.body);
          }
        } catch {
          throw new BadRequestException('Invalid typed poll request');
        }
        const response = await this.dataValidate<SendPollDto>({
          request: req,
          schema: pollMessageSchema,
          ClassRef: SendPollDto,
          execute: (instance, data) => sendMessageController.sendPoll(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendTypedPoll'), ...guards, async (req, res) => {
        let input: Readonly<SendTypedPollDto>;
        try {
          if (!req.is('application/json') || Object.keys(req.query).length !== 0)
            throw new Error('Checked text polls require a JSON body only');
          input = parseTypedTextPollRequest(req.body);
        } catch {
          throw new BadRequestException('Invalid typed poll request');
        }
        const response = await this.dataValidate<SendTypedPollDto>({
          request: req,
          schema: typedPollMessageSchema,
          ClassRef: SendTypedPollDto,
          execute: (instance) => sendMessageController.sendTypedPoll(instance, input),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendEvent'), ...guards, async (req, res) => {
        let input: Readonly<SendEventDto>;
        try {
          if (!req.is('application/json')) throw new Error('Typed events require JSON');
          input = parseTypedEventRequest(req.body);
        } catch {
          throw new BadRequestException('Invalid typed event request');
        }
        const response = await this.dataValidate<SendEventDto>({
          request: req,
          schema: eventMessageSchema,
          ClassRef: SendEventDto,
          execute: (instance) => sendMessageController.sendEvent(instance, input),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendList'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendListDto>({
          request: req,
          schema: listMessageSchema,
          ClassRef: SendListDto,
          execute: (instance, data) => sendMessageController.sendList(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendButtons'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendButtonsDto>({
          request: req,
          schema: buttonsMessageSchema,
          ClassRef: SendButtonsDto,
          execute: (instance, data) => sendMessageController.sendButtons(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      });
  }

  public readonly router: Router = Router();
}
