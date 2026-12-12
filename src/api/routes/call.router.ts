import { pipeline } from 'node:stream/promises';

import { RouterBroker } from '@api/abstract/abstract.router';
import { NativeVoiceCommandDto, NativeVoiceReceiveDto, OfferCallDto } from '@api/dto/call.dto';
import { callController } from '@api/server.module';
import { nativeVoiceCommandSchema, nativeVoiceReceiveSchema } from '@validate/native-voice.schema';
import { offerCallSchema } from '@validate/validate.schema';
import { RequestHandler, Router } from 'express';

import { HttpStatus } from './index.router';

export class CallRouter extends RouterBroker {
  constructor(...guards: RequestHandler[]) {
    super();
    this.router.post(this.routerPath('offer'), ...guards, async (req, res) => {
      const response = await this.dataValidate<OfferCallDto>({
        request: req,
        schema: offerCallSchema,
        ClassRef: OfferCallDto,
        execute: (instance, data) => callController.offerCall(instance, data),
      });

      return res.status(HttpStatus.CREATED).json(response);
    });

    this.router.post(this.routerPath('native'), ...guards, async (req, res) => {
      const response = await this.dataValidate<NativeVoiceCommandDto>({
        request: req,
        schema: nativeVoiceCommandSchema,
        ClassRef: NativeVoiceCommandDto,
        execute: (instance, data) => callController.nativeVoiceControl(instance, data),
      });
      return res.status(HttpStatus.OK).json(response);
    });

    this.router.post(this.routerPath('nativeReceive'), ...guards, async (req, res) => {
      const source = await this.dataValidate<NativeVoiceReceiveDto>({
        request: req,
        schema: nativeVoiceReceiveSchema,
        ClassRef: NativeVoiceReceiveDto,
        execute: (instance, data) => callController.nativeVoiceReceive(instance, data),
      });
      if (req.aborted || res.destroyed) {
        source.destroy();
        return;
      }
      res.status(HttpStatus.OK);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store, no-transform');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      try {
        await pipeline(source, res);
      } catch {
        source.destroy();
        if (!res.destroyed) res.destroy();
      }
    });
  }

  public readonly router: Router = Router();
}
