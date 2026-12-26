import { createHmac, randomUUID } from 'node:crypto';

import { EventDto } from '@api/integrations/event/event.dto';
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { wa } from '@api/types/wa.types';
import { configService, Log, Webhook } from '@config/env.config';
import { Logger } from '@config/logger.config';
// import { BadRequestException } from '@exceptions';
import axios, { AxiosInstance } from 'axios';
import * as jwt from 'jsonwebtoken';

import type { CampaignWebhookAttempt, CampaignWebhookEvent } from '../../../../campaigns/model';
import type { CampaignStorage } from '../../../../campaigns/storage';
import { EmitData, EventController, EventControllerInterface } from '../event.controller';

export class WebhookController extends EventController implements EventControllerInterface {
  private readonly logger = new Logger('WebhookController');

  private eventUrl(url: string, event: string): string {
    return `${url.replace(/\/+$/, '')}/${event}`;
  }

  constructor(prismaRepository: PrismaRepository, waMonitor: WAMonitoringService) {
    super(prismaRepository, waMonitor, true, 'webhook');
  }

  override async set(instanceName: string, data: EventDto): Promise<wa.LocalWebHook> {
    // if (!/^(https?:\/\/)/.test(data.webhook.url)) {
    //   throw new BadRequestException('Invalid "url" property');
    // }

    if (!data.webhook?.enabled) {
      data.webhook.events = [];
    } else {
      if (!data.webhook.events?.length) {
        data.webhook.events = EventController.events;
      }
    }

    const webhook = await this.prisma.webhook.upsert({
      where: {
        instanceId: this.monitor.waInstances[instanceName].instanceId,
      },
      update: {
        enabled: data.webhook?.enabled,
        events: data.webhook?.events,
        url: data.webhook?.url,
        headers: data.webhook?.headers,
        webhookBase64: data.webhook.base64,
        webhookByEvents: data.webhook.byEvents,
      },
      create: {
        enabled: data.webhook?.enabled,
        events: data.webhook?.events,
        instanceId: this.monitor.waInstances[instanceName].instanceId,
        url: data.webhook?.url,
        headers: data.webhook?.headers,
        webhookBase64: data.webhook.base64,
        webhookByEvents: data.webhook.byEvents,
      },
    });

    // Keep the original endpoint in the new delivery table in sync. This makes
    // old POST /webhook/set clients safe to use after the migration.
    await this.prisma.webhookEndpoint.upsert({
      where: { id: webhook.id },
      update: {
        enabled: webhook.enabled,
        events: webhook.events,
        url: webhook.url,
        headers: webhook.headers,
        webhookBase64: webhook.webhookBase64,
        webhookByEvents: webhook.webhookByEvents,
      },
      create: {
        id: webhook.id,
        instanceId: webhook.instanceId,
        enabled: webhook.enabled,
        events: webhook.events,
        url: webhook.url,
        headers: webhook.headers,
        webhookBase64: webhook.webhookBase64,
        webhookByEvents: webhook.webhookByEvents,
      },
    });

    const channel = this.monitor.waInstances[instanceName];
    await channel.loadWebhook();

    return webhook;
  }

  public async setMany(instanceName: string, webhooks: EventDto['webhooks']): Promise<wa.LocalWebhookEndpoint[]> {
    const instanceId = this.monitor.waInstances[instanceName].instanceId;
    const endpoints = webhooks.map((webhook) => ({
      name: webhook.name?.trim() || undefined,
      enabled: webhook.enabled,
      events: !webhook.enabled ? [] : webhook.events?.length ? webhook.events : EventController.events,
      url: webhook.url,
      headers: webhook.headers,
      webhookBase64: webhook.base64,
      webhookByEvents: webhook.byEvents,
      instanceId,
    }));

    // Replacement is deliberate: it lets clients reconcile an instance's full
    // destination list atomically without guessing individual endpoint IDs.
    const saved = await this.prisma.$transaction(async (prisma) => {
      await prisma.webhookEndpoint.deleteMany({ where: { instanceId } });
      await prisma.webhookEndpoint.createMany({ data: endpoints });
      const first = endpoints[0];
      await prisma.webhook.upsert({
        where: { instanceId },
        update: {
          enabled: first.enabled,
          events: first.events,
          url: first.url,
          headers: first.headers,
          webhookBase64: first.webhookBase64,
          webhookByEvents: first.webhookByEvents,
        },
        create: {
          enabled: first.enabled,
          events: first.events,
          url: first.url,
          headers: first.headers,
          webhookBase64: first.webhookBase64,
          webhookByEvents: first.webhookByEvents,
          instanceId: first.instanceId,
        },
      });
      return prisma.webhookEndpoint.findMany({ where: { instanceId }, orderBy: { createdAt: 'asc' } });
    });

    const channel = this.monitor.waInstances[instanceName];
    await channel.loadWebhook();
    return saved;
  }

  public async getAll(instanceName: string): Promise<wa.LocalWebhookEndpoint[]> {
    const instance = this.monitor.waInstances[instanceName];
    if (!instance) return [];

    const endpoints = await this.prisma.webhookEndpoint.findMany({
      where: { instanceId: instance.instanceId },
      orderBy: { createdAt: 'asc' },
    });
    if (endpoints.length) return endpoints;

    const legacy = await this.get(instanceName);
    return legacy ? [legacy] : [];
  }

  public async emit({
    instanceName,
    origin,
    event,
    data,
    serverUrl,
    dateTime,
    sender,
    apiKey,
    local,
    integration,
    extra,
  }: EmitData): Promise<void> {
    if (integration && !integration.includes('webhook')) {
      return;
    }

    const endpoints = await this.getAll(instanceName);

    const webhookConfig = configService.get<Webhook>('WEBHOOK');
    const we = event.replace(/[.-]/gm, '_').toUpperCase();
    const transformedWe = we.replace(/_/gm, '-').toLowerCase();
    const enabledLog = configService.get<Log>('LOG').LEVEL.includes('WEBHOOKS');
    const regex = /^(https?:\/\/)/;

    const webhookData = {
      ...(extra ?? {}),
      event,
      instance: instanceName,
      data,
      destination: `${webhookConfig.GLOBAL.URL}/${transformedWe}`,
      date_time: dateTime,
      sender,
      server_url: serverUrl,
      apikey: apiKey,
    };

    if (local) {
      for (const instance of endpoints) {
        const webhookLocal = instance.events;
        if (!instance.enabled || !Array.isArray(webhookLocal) || !webhookLocal.includes(we)) continue;
        const webhookHeaders = { ...((instance.headers as Record<string, string>) || {}) };
        if ('jwt_key' in webhookHeaders) {
          webhookHeaders.Authorization = `Bearer ${this.generateJwtToken(webhookHeaders.jwt_key)}`;
          delete webhookHeaders.jwt_key;
        }
        const baseURL = instance.webhookByEvents ? this.eventUrl(instance.url, transformedWe) : instance.url;
        const endpointData = { ...webhookData, destination: baseURL };

        if (enabledLog) {
          const logData = {
            local: `${origin}.sendData-Webhook`,
            url: baseURL,
            ...endpointData,
          };

          this.logger.log(logData);
        }

        try {
          if (instance?.enabled && regex.test(instance.url)) {
            const httpService = axios.create({
              baseURL,
              headers: webhookHeaders as Record<string, string> | undefined,
              timeout: webhookConfig.REQUEST?.TIMEOUT_MS ?? 30000,
            });

            await this.retryWebhookRequest(httpService, endpointData, `${origin}.sendData-Webhook`, baseURL, serverUrl);
          }
        } catch (error) {
          this.logger.error({
            local: `${origin}.sendData-Webhook`,
            message: `All delivery attempts failed: ${error?.message}`,
            hostName: error?.hostname,
            syscall: error?.syscall,
            code: error?.code,
            error: error?.errno,
            stack: error?.stack,
            name: error?.name,
            url: baseURL,
            server_url: serverUrl,
          });
        }
      }
    }

    if (webhookConfig.GLOBAL?.ENABLED) {
      if (webhookConfig.EVENTS[we]) {
        let globalURL = webhookConfig.GLOBAL.URL;

        if (webhookConfig.GLOBAL.WEBHOOK_BY_EVENTS) {
          globalURL = this.eventUrl(globalURL, transformedWe);
        }

        if (enabledLog) {
          const logData = {
            local: `${origin}.sendData-Webhook-Global`,
            url: globalURL,
            ...webhookData,
          };

          this.logger.log(logData);
        }

        try {
          if (regex.test(globalURL)) {
            const httpService = axios.create({
              baseURL: globalURL,
              timeout: webhookConfig.REQUEST?.TIMEOUT_MS ?? 30000,
            });

            await this.retryWebhookRequest(
              httpService,
              webhookData,
              `${origin}.sendData-Webhook-Global`,
              globalURL,
              serverUrl,
            );
          }
        } catch (error) {
          this.logger.error({
            local: `${origin}.sendData-Webhook-Global`,
            message: `All delivery attempts failed: ${error?.message}`,
            hostName: error?.hostname,
            syscall: error?.syscall,
            code: error?.code,
            error: error?.errno,
            stack: error?.stack,
            name: error?.name,
            url: globalURL,
            server_url: serverUrl,
          });
        }
      }
    }
  }

  /** Deliver only a persisted event, using a destination-validated client supplied by the caller. */
  public async deliverStoredCampaignEvent(
    httpService: AxiosInstance,
    signingSecret: string,
    storage: Pick<CampaignStorage, 'listWebhookEvents' | 'recordWebhookAttempt'>,
    campaignId: string,
    eventId: string,
  ): Promise<void> {
    if (!storage.listWebhookEvents || !storage.recordWebhookAttempt) {
      throw new Error('Campaign webhook storage is unavailable');
    }
    const event = (await storage.listWebhookEvents(campaignId)).find((row) => row.id === eventId);
    if (!event) throw new Error('Campaign webhook event not found');
    const record = storage.recordWebhookAttempt.bind(storage);
    await this.deliverCampaignEvent(httpService, signingSecret, event, async (attempt) => {
      if (!(await record(attempt))) throw new Error('Campaign webhook attempt was not persisted');
    });
  }

  /** Campaign events use the existing retry pipeline; callers own durable event IDs. */
  public async deliverCampaignEvent(
    httpService: AxiosInstance,
    signingSecret: string,
    event: CampaignWebhookEvent,
    recordAttempt?: (attempt: CampaignWebhookAttempt) => Promise<unknown>,
  ): Promise<void> {
    const body = JSON.stringify(event);
    const signature = createHmac('sha256', signingSecret).update(body).digest('hex');
    const observe = recordAttempt
      ? async (statusCode: number | null, error: CampaignWebhookAttempt['error']) => {
          try {
            await recordAttempt({
              id: randomUUID(),
              campaignId: event.campaignId,
              eventId: event.id,
              attemptedAt: new Date().toISOString(),
              statusCode,
              error,
            });
          } catch {
            // A failed audit write must not trigger another HTTP delivery.
            this.logger.error('Campaign webhook attempt could not be recorded');
          }
        }
      : undefined;
    await this.retryWebhookRequest(
      httpService,
      body,
      'campaign.webhook',
      '',
      '',
      undefined,
      undefined,
      {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': 'sha256=' + signature,
        'Idempotency-Key': event.id,
      },
      observe,
    );
  }

  private async retryWebhookRequest(
    httpService: AxiosInstance,
    webhookData: any,
    origin: string,
    baseURL: string,
    serverUrl: string,
    maxRetries?: number,
    delaySeconds?: number,
    headers?: Record<string, string>,
    observe?: (statusCode: number | null, error: CampaignWebhookAttempt['error']) => Promise<void>,
  ): Promise<void> {
    const webhookConfig = configService.get<Webhook>('WEBHOOK');
    const maxRetryAttempts = maxRetries ?? webhookConfig.RETRY?.MAX_ATTEMPTS ?? 10;
    const initialDelay = delaySeconds ?? webhookConfig.RETRY?.INITIAL_DELAY_SECONDS ?? 5;
    const useExponentialBackoff = webhookConfig.RETRY?.USE_EXPONENTIAL_BACKOFF ?? true;
    const maxDelay = webhookConfig.RETRY?.MAX_DELAY_SECONDS ?? 300;
    const jitterFactor = webhookConfig.RETRY?.JITTER_FACTOR ?? 0.2;
    const nonRetryableStatusCodes = webhookConfig.RETRY?.NON_RETRYABLE_STATUS_CODES ?? [400, 401, 403, 404, 422];

    let attempts = 0;

    while (attempts < maxRetryAttempts) {
      try {
        const response = await httpService.post('', webhookData, headers ? { headers } : undefined);
        await observe?.(response.status, null);
        if (attempts > 0) {
          this.logger.log({
            local: `${origin}`,
            message: `Delivery succeeded after ${attempts + 1} attempts`,
            url: baseURL,
          });
        }
        return;
      } catch (error) {
        attempts++;

        const isTimeout = error.code === 'ECONNABORTED';
        const statusCode = typeof error?.response?.status === 'number' ? error.response.status : null;
        await observe?.(statusCode, statusCode !== null ? 'http' : isTimeout ? 'timeout' : 'network');

        if (error?.response?.status && nonRetryableStatusCodes.includes(error.response.status)) {
          this.logger.error({
            local: `${origin}`,
            message: `Non-retryable error (${error.response.status}): ${error?.message}. Cancelling retries.`,
            statusCode: error?.response?.status,
            url: baseURL,
            server_url: serverUrl,
          });
          throw error;
        }

        this.logger.error({
          local: `${origin}`,
          message: `Attempt ${attempts}/${maxRetryAttempts} failed: ${isTimeout ? 'Request timeout' : error?.message}`,
          hostName: error?.hostname,
          syscall: error?.syscall,
          code: error?.code,
          isTimeout,
          statusCode: error?.response?.status,
          error: error?.errno,
          stack: error?.stack,
          name: error?.name,
          url: baseURL,
          server_url: serverUrl,
        });

        if (attempts === maxRetryAttempts) {
          throw error;
        }

        let nextDelay = initialDelay;
        if (useExponentialBackoff) {
          nextDelay = Math.min(initialDelay * Math.pow(2, attempts - 1), maxDelay);

          const jitter = nextDelay * jitterFactor * (Math.random() * 2 - 1);
          nextDelay = Math.max(initialDelay, nextDelay + jitter);
        }

        this.logger.log({
          local: `${origin}`,
          message: `Waiting ${nextDelay.toFixed(1)} seconds before the next attempt`,
          url: baseURL,
        });

        await new Promise((resolve) => setTimeout(resolve, nextDelay * 1000));
      }
    }
  }

  private generateJwtToken(authToken: string): string {
    try {
      const payload = {
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 600, // 10 min expiration
        app: 'evolution',
        action: 'webhook',
      };

      const token = jwt.sign(payload, authToken, { algorithm: 'HS256' });
      return token;
    } catch (error) {
      this.logger.error({
        local: 'WebhookController.generateJwtToken',
        message: `JWT generation failed: ${error?.message}`,
      });
      throw error;
    }
  }
}
