import { authGuard } from '@api/guards/auth.guard';
import { instanceExistsGuard, instanceLoggedGuard } from '@api/guards/instance.guard';
import Telemetry from '@api/guards/telemetry.guard';
import { ChannelRouter } from '@api/integrations/channel/channel.router';
import { ChatbotRouter } from '@api/integrations/chatbot/chatbot.router';
import { EventRouter } from '@api/integrations/event/event.router';
import { StorageRouter } from '@api/integrations/storage/storage.router';
import { ArchiveRouter } from '@api/routes/archive.router';
import { archiveService, prismaRepository, waMonitor } from '@api/server.module';
import {
  applyNumberOutreachLimit,
  createSimilarityFingerprint,
  extractOutboundText,
  fingerprintSimilarityPercent,
} from '@api/services/outbound-safety.service';
import { configService, Database, Facebook } from '@config/env.config';
import type { Prisma } from '@prisma/client';
import { fetchConfiguredWaWebVersion } from '@utils/fetchLatestWaWebVersion';
import { metricsPeerAllowed } from '@utils/metrics-peer-allowed';
import { NextFunction, Request, Response, Router } from 'express';
import fs from 'fs';
import mimeTypes from 'mime-types';
import path from 'path';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';

import { readOutreachSnapshot } from '../../campaigns/outreach-adapter';
import { CoreCampaignPlanningSource } from '../../campaigns/planning-source';
import { PostgresCampaignStorage } from '../../campaigns/postgres-storage';
import {
  CampaignDispatchWorker,
  createCoreCampaignTransport,
  productionCampaignPolicy,
  runCampaignTickWithLock,
  startCampaignDispatchWorker,
} from '../../campaigns/production-dispatch';
import { createCampaignRouter, RetroMatchCandidate } from '../../campaigns/router';
import { readCampaignThread } from '../../campaigns/thread-history';
import { validateOutreachWarmup } from '../../utils/outreach-warmup';
import { BusinessRouter } from './business.router';
import { CallRouter } from './call.router';
import { ChatRouter } from './chat.router';
import { GroupRouter } from './group.router';
import { HttpStatus } from './http-status';
import { InstanceRouter } from './instance.router';
import { LabelRouter } from './label.router';
import { ProxyRouter } from './proxy.router';
import { MessageRouter } from './sendMessage.router';
import { SettingsRouter } from './settings.router';
import { SettingsTemplateRouter } from './settingsTemplate.router';
import { TemplateRouter } from './template.router';
import { ViewsRouter } from './view.router';

const router: Router = Router();
const serverConfig = configService.get('SERVER');
const databaseConfig = configService.get<Database>('DATABASE');
const guards = [instanceExistsGuard, instanceLoggedGuard, authGuard['apikey']];

const telemetry = new Telemetry();

const packageJson = JSON.parse(fs.readFileSync('./package.json', 'utf8'));

if (!serverConfig.DISABLE_DOCS) {
  const base = YAML.parse(fs.readFileSync(path.join(process.cwd(), 'docs', 'openapi.yaml'), 'utf8'), {
    maxAliasCount: -1,
  });
  const runtimeRoutes = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'docs', 'runtime-routes.json'), 'utf8'));
  for (const route of runtimeRoutes) {
    base.paths[route.path] ??= {};
    const existing = base.paths[route.path][route.method] ?? {};
    base.paths[route.path][route.method] = {
      ...route.operation,
      ...existing,
      parameters: route.operation.parameters,
      ...(route.operation.requestBody ? { requestBody: route.operation.requestBody } : {}),
      responses: { ...route.operation.responses, ...(existing.responses ?? {}) },
    };
  }
  const openApiDocument = YAML.stringify(base);

  router.get('/docs/openapi.yaml', (_req, res) => {
    res.type('application/yaml').send(openApiDocument);
  });
  router.get('/docs/runtime-routes.json', (_req, res) => {
    res.type('application/json').send(runtimeRoutes);
  });
  router.get('/webhooks/asyncapi.yaml', (_req, res) => {
    res.type('application/yaml').sendFile(path.join(process.cwd(), 'docs', 'asyncapi.yaml'));
  });
  router.get(['/webhooks/docs', '/webhooks/docs/'], (_req, res) => {
    res.sendFile(path.join(process.cwd(), 'docs', 'webhooks', 'index.html'));
  });
  router.use(
    '/docs',
    swaggerUi.serve,
    swaggerUi.setup(undefined, {
      customSiteTitle: 'Evolution API - Baileys Swagger',
      swaggerOptions: {
        url: '/docs/openapi.yaml',
        docExpansion: 'none',
        filter: true,
        persistAuthorization: true,
        tagsSorter: 'alpha',
        operationsSorter: 'alpha',
      },
    }),
  );
}

// Middleware for metrics IP whitelist
const metricsIPWhitelist = (req: Request, res: Response, next: NextFunction) => {
  const metricsConfig = configService.get('METRICS');
  // Only the transport peer is authoritative; untrusted forwarded headers cannot grant access.
  if (!metricsPeerAllowed(req.socket.remoteAddress, metricsConfig.ALLOWED_IPS)) {
    return res.status(403).send('Forbidden: IP not allowed');
  }

  next();
};

// Middleware for metrics Basic Authentication
const metricsBasicAuth = (req: Request, res: Response, next: NextFunction) => {
  const metricsConfig = configService.get('METRICS');
  const metricsUser = metricsConfig.USER;
  const metricsPass = metricsConfig.PASSWORD;

  if (!metricsUser || !metricsPass) {
    return res.status(500).send('Metrics authentication not configured');
  }

  const auth = req.get('Authorization');
  if (!auth || !auth.startsWith('Basic ')) {
    res.set('WWW-Authenticate', 'Basic realm="Evolution API Metrics"');
    return res.status(401).send('Authentication required');
  }

  const credentials = Buffer.from(auth.slice(6), 'base64').toString();
  const [user, pass] = credentials.split(':');

  if (user !== metricsUser || pass !== metricsPass) {
    return res.status(401).send('Invalid credentials');
  }

  next();
};

// Expose Prometheus metrics when enabled by env flag
const metricsConfig = configService.get('METRICS');
if (metricsConfig.ENABLED) {
  const metricsMiddleware = [];

  // Add IP whitelist if configured
  if (metricsConfig.ALLOWED_IPS) {
    metricsMiddleware.push(metricsIPWhitelist);
  }

  // Add Basic Auth if required
  if (metricsConfig.AUTH_REQUIRED) {
    metricsMiddleware.push(metricsBasicAuth);
  }

  router.get('/metrics', ...metricsMiddleware, async (req, res) => {
    res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate');

    const escapeLabel = (value: unknown) =>
      String(value ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/\n/g, '\\n')
        .replace(/"/g, '\\"');

    const lines: string[] = [];

    const clientName = databaseConfig.CONNECTION.CLIENT_NAME || 'unknown';
    const serverUrl = serverConfig.URL || '';

    // environment info
    lines.push('# HELP evolution_environment_info Environment information');
    lines.push('# TYPE evolution_environment_info gauge');
    lines.push(
      `evolution_environment_info{version="${escapeLabel(packageJson.version)}",clientName="${escapeLabel(
        clientName,
      )}",serverUrl="${escapeLabel(serverUrl)}"} 1`,
    );

    const instances = (waMonitor && waMonitor.waInstances) || {};
    const instanceEntries = Object.entries(instances);

    // total instances
    lines.push('# HELP evolution_instances_total Total number of instances');
    lines.push('# TYPE evolution_instances_total gauge');
    lines.push(`evolution_instances_total ${instanceEntries.length}`);

    // per-instance status
    lines.push('# HELP evolution_instance_up 1 if instance state is open, else 0');
    lines.push('# TYPE evolution_instance_up gauge');
    lines.push('# HELP evolution_instance_state Instance state as a labelled metric');
    lines.push('# TYPE evolution_instance_state gauge');

    for (const [name, instance] of instanceEntries) {
      const state = instance?.connectionStatus?.state || 'unknown';
      const integration = instance?.integration || '';
      const up = state === 'open' ? 1 : 0;

      lines.push(
        `evolution_instance_up{instance="${escapeLabel(name)}",integration="${escapeLabel(integration)}"} ${up}`,
      );
      lines.push(
        `evolution_instance_state{instance="${escapeLabel(name)}",integration="${escapeLabel(
          integration,
        )}",state="${escapeLabel(state)}"} 1`,
      );
    }

    res.send(lines.join('\n') + '\n');
  });
}

if (!serverConfig.DISABLE_MANAGER) router.use('/manager', new ViewsRouter().router);

router.get('/assets/*', (req, res) => {
  const fileName = req.params[0];

  // Security: Reject paths containing traversal patterns
  if (!fileName || fileName.includes('..') || fileName.includes('\\') || path.isAbsolute(fileName)) {
    return res.status(403).send('Forbidden');
  }

  const basePath = path.join(process.cwd(), 'manager', 'dist');
  const assetsPath = path.join(basePath, 'assets');
  const filePath = path.join(assetsPath, fileName);

  // Security: Ensure the resolved path is within the assets directory
  const resolvedPath = path.resolve(filePath);
  const resolvedAssetsPath = path.resolve(assetsPath);

  if (!resolvedPath.startsWith(resolvedAssetsPath + path.sep) && resolvedPath !== resolvedAssetsPath) {
    return res.status(403).send('Forbidden');
  }

  if (fs.existsSync(resolvedPath)) {
    res.set('Content-Type', mimeTypes.lookup(resolvedPath) || 'text/css');
    res.send(fs.readFileSync(resolvedPath));
  } else {
    res.status(404).send('File not found');
  }
});

router
  .use((req, res, next) => telemetry.collectTelemetry(req, res, next))

  .get('/', async (req, res) => {
    res.status(HttpStatus.OK).json({
      status: HttpStatus.OK,
      message: 'Welcome to the Evolution API, it is working!',
      version: packageJson.version,
      sourceRevision: process.env.SOURCE_REVISION || undefined,
      clientName: databaseConfig.CONNECTION.CLIENT_NAME,
      manager: !serverConfig.DISABLE_MANAGER ? `${req.protocol}://${req.get('host')}/manager` : undefined,
      swagger: `${req.protocol}://${req.get('host')}/docs`,
      webhookDocumentation: `${req.protocol}://${req.get('host')}/webhooks/docs`,
      documentation: 'https://github.com/Neup123/evolution-api/tree/main/docs',
      whatsappWebVersion: (await fetchConfiguredWaWebVersion()).version.join('.'),
    });
  })
  .post('/verify-creds', authGuard['apikey'], async (req, res) => {
    const facebookConfig = configService.get<Facebook>('FACEBOOK');
    return res.status(HttpStatus.OK).json({
      status: HttpStatus.OK,
      message: 'Credentials are valid',
      facebookAppId: facebookConfig.APP_ID,
      facebookConfigId: facebookConfig.CONFIG_ID,
      facebookUserToken: facebookConfig.USER_TOKEN,
    });
  })
  .use('/instance', new InstanceRouter(configService, ...guards).router)
  .use('/archive', new ArchiveRouter(authGuard['apikey']).router)
  .use('/message', new MessageRouter(...guards).router)
  .use('/call', new CallRouter(...guards).router)
  .use('/chat', new ChatRouter(...guards).router)
  .use('/business', new BusinessRouter(...guards).router)
  .use('/group', new GroupRouter(...guards).router)
  .use('/template', new TemplateRouter(configService, ...guards).router)
  .use('/settings', new SettingsRouter(...guards).router)
  .use('/settings-template', new SettingsTemplateRouter(authGuard['apikey']).router)
  .use('/proxy', new ProxyRouter(...guards).router)
  .use('/label', new LabelRouter(...guards).router)
  .use('', new ChannelRouter(configService, ...guards).router)
  .use('', new EventRouter(configService, ...guards).router)
  .use('', new ChatbotRouter(...guards).router)
  .use('', new StorageRouter(...guards).router);

// Campaign storage currently supports PostgreSQL only. Keep other providers unaffected.
if ((process.env.DATABASE_PROVIDER ?? 'postgresql') === 'postgresql') {
  const campaignStorage = new PostgresCampaignStorage(prismaRepository);
  const campaignSource = new CoreCampaignPlanningSource(
    prismaRepository,
    (name) => waMonitor.waInstances[name]?.connectionStatus?.state === 'open',
    async (instanceId) => {
      const binding = await prismaRepository.settingsTemplateBinding.findUnique({
        where: { instanceId_scope_target: { instanceId, scope: 'instance', target: '' } },
        include: { Template: true },
      });
      const settings = binding?.Template.settings as {
        campaigns?: { allowed?: boolean; region?: string; languages?: string[]; dailyCap?: number; warmup?: unknown };
        automationSafety?: import('@api/dto/settings.dto').AutomationSafetySettings;
      } | null;
      const policy = settings?.campaigns;
      // Until campaign-specific settings are provisioned, do not assume sending permission.
      if (
        !policy ||
        typeof policy.allowed !== 'boolean' ||
        typeof policy.region !== 'string' ||
        !Array.isArray(policy.languages) ||
        !policy.languages.every((language) => typeof language === 'string') ||
        (policy.dailyCap !== undefined && (!Number.isSafeInteger(policy.dailyCap) || policy.dailyCap < 0))
      )
        return undefined;
      const warmup = validateOutreachWarmup(policy.warmup) ? policy.warmup : undefined;
      if (policy.warmup !== undefined && !warmup) return undefined;
      const outreach = await readOutreachSnapshot(
        prismaRepository,
        instanceId,
        applyNumberOutreachLimit(settings?.automationSafety, settings?.automationSafety, policy.dailyCap),
        policy.dailyCap,
      );
      if (!outreach) return undefined;
      return {
        campaignsAllowed: policy.allowed,
        region: policy.region,
        languages: policy.languages,
        ...outreach,
        ...(warmup ? { warmup } : {}),
      };
    },
    async (phone) => {
      const jid = phone.slice(1) + '@s.whatsapp.net';
      const previous = await prismaRepository.message.findFirst({
        where: { OR: [{ remoteJid: jid }, { remoteJidAlt: jid }] },
        orderBy: [{ messageTimestamp: 'desc' }, { id: 'asc' }],
        select: { instanceId: true },
      });
      const [engagements, queued] = await Promise.all([
        prismaRepository.recipientEngagement.findMany({
          where: { recipient: jid },
          select: { instanceId: true, lastInboundAt: true, lastOutreachAt: true },
        }),
        prismaRepository.outboundMessageQueue.findMany({
          where: { recipient: jid, status: { in: ['PENDING', 'PROCESSING'] } },
          distinct: ['instanceId'],
          select: { instanceId: true },
        }),
      ]);
      const engagementByInstance: Record<
        string,
        { lastInboundAt?: string; lastOutreachAt?: string; pendingCold?: boolean }
      > = {};
      for (const row of engagements)
        engagementByInstance[row.instanceId] = {
          lastInboundAt: row.lastInboundAt?.toISOString(),
          lastOutreachAt: row.lastOutreachAt?.toISOString(),
        };
      for (const row of queued)
        engagementByInstance[row.instanceId] = {
          ...engagementByInstance[row.instanceId],
          pendingCold: true,
        };
      return { region: '', previousInstanceId: previous?.instanceId, engagementByInstance };
    },
  );
  if (process.env.CAMPAIGN_DISPATCH_ENABLED === 'true') {
    const transport = createCoreCampaignTransport(async (instanceId) => {
      const instance = await prismaRepository.instance.findUnique({
        where: { id: instanceId },
        select: { name: true },
      });
      const service = instance && waMonitor.waInstances[instance.name];
      if (!service || typeof service.sendCampaignMessage !== 'function') return undefined;
      return {
        connected: service.connectionStatus?.state === 'open',
        sendCampaignMessage: (phone, template, sendId, campaignDailyCap) =>
          service.sendCampaignMessage(phone, template, sendId, campaignDailyCap),
      };
    });
    const worker = new CampaignDispatchWorker(campaignStorage, campaignSource, transport, productionCampaignPolicy());
    startCampaignDispatchWorker(worker, Number(process.env.CAMPAIGN_DISPATCH_POLL_MS ?? 1000), async () => {
      await runCampaignTickWithLock(prismaRepository, worker);
    });
  }
  router.use(
    '/campaigns',
    createCampaignRouter(
      campaignStorage,
      campaignSource,
      authGuard['apikey'],
      {
        send: async (instanceId, phone, text) => {
          const instance = await prismaRepository.instance.findUnique({
            where: { id: instanceId },
            select: { name: true },
          });
          const service = instance && waMonitor.waInstances[instance.name];
          if (!service || service.connectionStatus?.state !== 'open' || typeof service.textMessage !== 'function') {
            throw new Error('Original campaign sending instance unavailable');
          }
          const result = await service.textMessage({ number: phone.slice(1), text });
          const messageId = result?.key?.id;
          if (typeof messageId !== 'string' || !messageId) {
            throw new Error('Campaign reply acknowledgement missing');
          }
          return { messageId };
        },
      },
      async (instanceId, phone, labelId, action) => {
        const instance = await prismaRepository.instance.findUnique({
          where: { id: instanceId },
          select: { name: true },
        });
        const service = instance && waMonitor.waInstances[instance.name];
        if (!service || typeof service.handleLabel !== 'function')
          throw new Error('Campaign label service unavailable');
        await service.handleLabel({ number: phone.slice(1), labelId, action });
      },
      async (instanceId, phone, messageId, fromMe) => {
        const jid = phone.slice(1) + '@s.whatsapp.net';
        const instance = await prismaRepository.instance.findUnique({
          where: { id: instanceId },
          select: { name: true },
        });
        if (!instance) return undefined;
        return archiveService.campaignMessageTimestamp(instance.name, messageId, jid, fromMe);
      },
      async (campaign, since, threshold) => {
        const templates = Object.entries(campaign.templates).map(([language, template]) => ({
          language,
          fingerprint: createSimilarityFingerprint(template.text),
        }));
        const messages = await prismaRepository.message.findMany({
          where: {
            messageTimestamp: { gte: Math.floor(since.getTime() / 1000) },
            // This branch is PostgreSQL-only; the MySQL-generated client uses a different JSON-path type.
            key: { path: ['fromMe'], equals: true } as unknown as Prisma.MessageWhereInput['key'],
            ...(campaign.participatingInstances === 'all'
              ? {}
              : { instanceId: { in: [...campaign.participatingInstances] } }),
          },
          select: {
            instanceId: true,
            waMessageId: true,
            remoteJid: true,
            remoteJidAlt: true,
            messageTimestamp: true,
            message: true,
          },
          orderBy: { messageTimestamp: 'desc' },
        });
        const candidates: RetroMatchCandidate[] = [];
        for (const message of messages) {
          const jid = [message.remoteJid, message.remoteJidAlt].find(
            (value) => value && /^[1-9][0-9]{1,14}@s\.whatsapp\.net$/.test(value),
          );
          if (!jid || !message.waMessageId) continue;
          const fingerprint = createSimilarityFingerprint(extractOutboundText(message.message));
          if (!fingerprint) continue;
          for (const template of templates) {
            if (!template.fingerprint) continue;
            const similarity = fingerprintSimilarityPercent(fingerprint, template.fingerprint);
            if (similarity >= threshold)
              candidates.push({
                phone: '+' + jid.split('@')[0],
                instanceId: message.instanceId,
                messageId: message.waMessageId,
                language: template.language,
                sentAt: new Date(message.messageTimestamp * 1000).toISOString(),
                similarity,
              });
          }
        }
        return candidates;
      },
      async (instanceId, phone, messageId, limit, cursor) => {
        const instance = await prismaRepository.instance.findUnique({
          where: { id: instanceId },
          select: { name: true },
        });
        if (!instance) throw new Error('Campaign sender unavailable');
        return readCampaignThread(prismaRepository, instance.name, phone, messageId, limit, cursor);
      },
    ),
  );
}

export { HttpStatus, router };
