import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { configService, Log, Rabbitmq } from '@config/env.config';
import { Logger } from '@config/logger.config';
import * as amqp from 'amqplib';

import { EmitData, EventController, EventControllerInterface } from '../event.controller';

type Connection = Awaited<ReturnType<typeof amqp.connect>>;
type Channel = Awaited<ReturnType<Connection['createChannel']>>;

type BrokerSession = {
  connection?: Connection;
  channel?: Channel;
  blocked: boolean;
  backpressured: boolean;
};

const INITIAL_RECONNECT_MS = 5_000;
const MAX_BACKOFF_EXPONENT = 5;
const UNAVAILABLE_LOG_INTERVAL_MS = 60_000;
const DECLARATION_TIMEOUT_MS = 15_000;

export class RabbitmqController extends EventController implements EventControllerInterface {
  public amqpChannel: Channel | null = null;
  private readonly logger = new Logger('RabbitmqController');
  // One session owns the channel. Connecting -> ready -> detached on loss.
  // One connect task and one retry timer prevent parallel reconnects. Cleanup
  // is terminal until an explicit init; stale events cannot detach a newer session.
  private session: BrokerSession | null = null;
  private connectTask: Promise<void> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectExponent = 0;
  private stopping = false;
  private lastUnavailableLog = -Infinity;

  constructor(prismaRepository: PrismaRepository, waMonitor: WAMonitoringService) {
    super(prismaRepository, waMonitor, configService.get<Rabbitmq>('RABBITMQ')?.ENABLED, 'rabbitmq');
  }

  public async init(): Promise<void> {
    if (!this.status) return;
    this.stopping = false;
    await this.connect();
  }

  private connect(): Promise<void> {
    if (!this.status || this.stopping || this.amqpChannel || this.reconnectTimer) return Promise.resolve();
    if (this.connectTask) return this.connectTask;
    const session: BrokerSession = { blocked: false, backpressured: false };
    this.session = session;
    const task = this.open(session).finally(() => {
      this.connectTask = null;
      if (!this.amqpChannel) this.scheduleReconnect();
    });
    this.connectTask = task;
    return task;
  }

  private async open(session: BrokerSession): Promise<void> {
    try {
      const config = configService.get<Rabbitmq>('RABBITMQ');
      // Let amqplib decode credentials and vhost and select the protocol port.
      const url = new URL(config.URI);
      url.searchParams.set('frameMax', String(config.FRAME_MAX));
      url.searchParams.set('heartbeat', '30');
      const connection = await amqp.connect(url.toString(), { timeout: 10_000 });
      session.connection = connection;
      connection.on('error', () => this.handleConnectionLoss(session));
      connection.on('close', () => this.handleConnectionLoss(session));
      connection.on('blocked', () => {
        if (this.session !== session) return;
        session.blocked = true;
        this.logger.warn('RabbitMQ broker blocked publishing');
      });
      connection.on('unblocked', () => {
        if (this.session === session) session.blocked = false;
      });
      if (this.session !== session || this.stopping) {
        await this.closeSession(session);
        return;
      }

      const channel = await connection.createChannel();
      session.channel = channel;
      channel.on('error', () => this.handleConnectionLoss(session));
      channel.on('close', () => this.handleConnectionLoss(session));
      channel.on('drain', () => {
        if (this.session === session) session.backpressured = false;
      });
      if (this.session !== session || this.stopping) {
        await this.closeSession(session);
        return;
      }

      await this.withDeclarationDeadline(async () => {
        await channel.assertExchange(config.EXCHANGE_NAME, 'topic', { durable: true, autoDelete: false });
        if (config.GLOBAL_ENABLED) await this.initGlobalQueues(channel, config);
      });
      if (this.session !== session || this.stopping) {
        await this.closeSession(session);
        return;
      }
      this.amqpChannel = channel;
      this.reconnectExponent = 0;
      this.lastUnavailableLog = -Infinity;
      this.logger.info('AMQP initialized successfully');
    } catch (error) {
      if (this.session === session) {
        this.session = null;
        this.amqpChannel = null;
        this.logger.error({
          local: 'RabbitmqController.connect',
          message: 'Failed to initialize AMQP; recovery remains scheduled',
          error: this.safeError(error),
        });
      }
      // A stalled close handshake must not prevent the next recovery attempt.
      void this.closeSession(session);
    }
  }

  private safeError(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).replace(/amqps?:\/\/[^\s]+/g, '[AMQP URI]');
  }

  private handleConnectionLoss(session: BrokerSession): void {
    if (this.session !== session) return;
    this.session = null;
    this.amqpChannel = null;
    this.logger.warn('RabbitMQ connection or channel closed; scheduling recovery');
    // Detach first, so error/close events from closing this session are stale.
    void this.closeSession(session);
    this.scheduleReconnect();
  }

  private async closeSession(session: BrokerSession): Promise<void> {
    const connection = session.connection;
    session.connection = undefined;
    session.channel = undefined;
    if (!connection) return;
    try {
      await connection.close();
    } catch (error) {
      this.logger.warn({
        local: 'RabbitmqController.cleanup',
        message: 'Error closing detached RabbitMQ connection',
        error: this.safeError(error),
      });
    }
  }

  private scheduleReconnect(): void {
    if (!this.status || this.stopping || this.amqpChannel || this.connectTask || this.reconnectTimer) return;
    // Saturate the delay, not the number of attempts. A long outage must not
    // permanently disable RabbitMQ until the entire Evolution process restarts.
    const delay = INITIAL_RECONNECT_MS * Math.pow(2, this.reconnectExponent);
    this.reconnectExponent = Math.min(this.reconnectExponent + 1, MAX_BACKOFF_EXPONENT);
    this.logger.info(`Scheduling RabbitMQ recovery in ${delay}ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  public get channel(): Channel {
    return this.amqpChannel;
  }

  private canPublish(session: BrokerSession, channel: Channel): boolean {
    return this.session === session && this.amqpChannel === channel && !session.blocked && !session.backpressured;
  }

  private warnUnavailable(): void {
    const now = Date.now();
    if (now - this.lastUnavailableLog < UNAVAILABLE_LOG_INTERVAL_MS) return;
    this.lastUnavailableLog = now;
    this.logger.warn('RabbitMQ is unavailable or backpressured; eligible events are not published or replayed');
  }

  private async withDeclarationDeadline(operation: () => Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout>;
    try {
      await Promise.race([
        operation(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('RabbitMQ topology declaration timed out')),
            DECLARATION_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async declareQueue(channel: Channel, exchange: string, queue: string, routingKey: string): Promise<void> {
    await channel.assertExchange(exchange, 'topic', { durable: true, autoDelete: false });
    await channel.assertQueue(queue, {
      durable: true,
      autoDelete: false,
      arguments: { 'x-queue-type': 'quorum' },
    });
    await channel.bindQueue(queue, exchange, routingKey);
  }

  private async initGlobalQueues(channel: Channel, config: Rabbitmq): Promise<void> {
    for (const [event, enabled] of Object.entries(config.EVENTS || {})) {
      if (!enabled) continue;
      const name = event.replace(/_/g, '.').toLowerCase();
      const queue = config.PREFIX_KEY ? `${config.PREFIX_KEY}.${name}` : name;
      // Preserve the existing startup queue binding contract. Runtime routing
      // is declared with the original event name in emit.
      await this.declareQueue(channel, config.EXCHANGE_NAME, queue, event);
    }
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
    integration,
    extra,
  }: EmitData): Promise<void> {
    if (!this.status || (integration && !integration.includes('rabbitmq'))) return;
    const config = configService.get<Rabbitmq>('RABBITMQ');
    const key = event.replace(/[.-]/gm, '_').toUpperCase();
    const localConfig = await this.get(instanceName);
    const local = localConfig?.enabled && Array.isArray(localConfig.events) && localConfig.events.includes(key);
    const global = config.GLOBAL_ENABLED && config.EVENTS?.[key];
    // Unsubscribed events must not trigger recovery or log delivery failures.
    if (!local && !global) return;

    const session = this.session;
    const channel = this.amqpChannel;
    if (!session || !channel || !this.canPublish(session, channel)) {
      this.scheduleReconnect();
      this.warnUnavailable();
      return;
    }

    const message = {
      ...(extra ?? {}),
      event,
      instance: instanceName,
      data,
      server_url: serverUrl,
      date_time: dateTime,
      sender,
      apikey: apiKey,
    };
    const name = event.replace(/_/g, '.').toLowerCase();
    const globalQueue = config.PREFIX_KEY ? `${config.PREFIX_KEY}.${name}` : name;
    const targets = [
      ...(local
        ? [
            {
              exchange: instanceName ?? config.EXCHANGE_NAME,
              queue: `${instanceName}.${name}`,
              routingKey: name,
              log: 'RabbitMQ',
            },
          ]
        : []),
      ...(global
        ? [{ exchange: config.EXCHANGE_NAME, queue: globalQueue, routingKey: event, log: 'RabbitMQ-Global' }]
        : []),
    ];

    for (const target of targets) {
      try {
        if (!this.canPublish(session, channel)) {
          this.warnUnavailable();
          return;
        }
        await this.withDeclarationDeadline(() =>
          this.declareQueue(channel, target.exchange, target.queue, target.routingKey),
        );
        if (!this.canPublish(session, channel)) {
          this.warnUnavailable();
          return;
        }
        // publish returns buffer capacity, not a broker acknowledgement.
        // Never repeat an ambiguous publish; a durable outbox is not provided.
        const writable = channel.publish(target.exchange, event, Buffer.from(JSON.stringify(message)));
        if (!writable) session.backpressured = true;
        if (configService.get<Log>('LOG').LEVEL.includes('WEBHOOKS')) {
          this.logger.log({ local: `${origin}.sendData-${target.log}`, ...message });
        }
      } catch (error) {
        this.logger.error({
          local: 'RabbitmqController.emit',
          message: 'RabbitMQ publication failed; no automatic replay',
          error: this.safeError(error),
        });
        this.handleConnectionLoss(session);
        return;
      }
    }
  }

  public async cleanup(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const session = this.session;
    this.session = null;
    this.amqpChannel = null;
    if (session) await this.closeSession(session);
  }
}
