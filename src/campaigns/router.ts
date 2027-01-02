import { createHash, randomUUID } from 'node:crypto';

import { RequestHandler, Router } from 'express';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import multer from 'multer';

import { validateOutreachWarmup } from '../utils/outreach-warmup';
import { applyCampaignContentEdit, validCampaignContentEdit } from './content-edit';
import { parseOwnerResidence } from './owner-residence-settings';
import {
  latestPriorCampaignTimes,
  planCampaignWithQuota,
  RecipientContext,
  renderCampaignTemplate,
  selectAudience,
  SenderSnapshot,
} from './distribution';
import { forecastCampaignDuration } from './duration';
import { validCampaignQuickReplies } from './interactive-template';
import { CampaignCommand, CampaignState, nextCampaignState } from './lifecycle';
import {
  campaignHasMedia,
  CampaignMediaAssetUnavailableError,
  campaignMediaDispatchEnabled,
  campaignMediaMaxBytes,
  campaignMediaPolicy,
  campaignMediaReferencesValid,
  isCampaignMediaKind,
  validateCampaignMediaUpload,
  validCampaignMediaReference,
  validCampaignTemplateMedia,
  validRenderedCampaignMediaCaption,
} from './media';
import {
  CampaignMediaCapacityError,
  type CampaignMediaStorageCapacity,
  campaignMediaStorageCapacity,
  CampaignMediaStorageUnavailableError,
} from './media-capacity';
import {
  CampaignDefinition,
  CampaignRecipient,
  CampaignReply,
  CampaignSendRecord,
  changedUsedOutcomeStatusIds,
  effectiveCampaignOutcome,
  effectiveOutcomeStatuses,
  outcomeStatusConfigChanged,
} from './model';
import { defaultOptOutLines, validOptOutLine } from './opt-out-lines';
import { validOptOutPausePercent } from './opt-out-rate';
import { projectCampaignOptOutTag } from './opt-out-tag';
import { resolveRecipientHints } from './planning-source';
import { CampaignReplyTransportError } from './reply-transport';
import { singleZoneCountries } from './single-zone-countries';
import { CampaignStorage, outcomeLabelClaimId } from './storage';
import {
  campaignVariableNames,
  discoverCustomVariablePolicy,
  discoverVariableFields,
  isAllowedCampaignVariable,
  isAllowedCustomVariable,
  resolveCampaignVariables,
} from './variable-fields';

export interface RetroMatchCandidate {
  phone: string;
  instanceId: string;
  messageId: string;
  language: string;
  sentAt: string;
  similarity: number;
}

export type RetroMatchSource = (
  campaign: CampaignDefinition,
  since: Date,
  threshold: number,
) => Promise<RetroMatchCandidate[]>;

export interface CampaignReplyTransport {
  send(instanceId: string, phone: string, text: string): Promise<{ messageId: string }>;
}

const confirmedSend = (row: CampaignSendRecord) =>
  Boolean(row.messageId) && ['sent', 'delivered', 'read', 'replied'].includes(row.state);

const validInstant = (value: string | null | undefined): number | undefined => {
  if (typeof value !== 'string') return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : undefined;
};

/** A recorded, dated inbound message on this campaign's original sender. */
function attributedInbound(send: CampaignSendRecord, reply: CampaignReply): boolean {
  const at = validInstant(reply.createdAt);
  const boundary = validInstant(send.sentAt == null ? send.createdAt : send.sentAt);
  return (
    confirmedSend(send) &&
    reply.direction === 'inbound' &&
    reply.campaignId === send.campaignId &&
    reply.phone === send.phone &&
    reply.instanceId === send.instanceId &&
    at !== undefined &&
    boundary !== undefined &&
    at >= boundary
  );
}

/** Never infer a reply from an outcome, opt-out flag, outbound message or bare send state. */
function campaignReplyEvidence(
  send: CampaignSendRecord | undefined,
  replies: readonly CampaignReply[],
  lastInboundAt?: string,
): 'attributed' | 'activity' | null {
  if (!send || !confirmedSend(send)) return null;
  if (replies.some((reply) => attributedInbound(send, reply))) return 'attributed';
  const sentAt = validInstant(send.sentAt);
  // Core engagement is historical sender-scoped activity, not an attributable message;
  // its legacy timestamps depend on the existing core ingestion path.
  const activityAt = validInstant(lastInboundAt);
  return sentAt !== undefined && activityAt !== undefined && activityAt >= sentAt ? 'activity' : null;
}

export interface CampaignPlanningSource {
  senderNameFor?(instanceId: string): Promise<string | undefined>;
  contextFor?(phone: string): Promise<RecipientContext>;
  lastInboundAt?(phone: string, instanceId: string): Promise<string | undefined>;
  variablesFor?(
    phone: string,
    instanceId: string,
    language: string,
    timezone?: string,
  ): Promise<Record<string, string>>;
  snapshot(campaign: CampaignDefinition): Promise<{
    recipients: CampaignRecipient[];
    contexts: ReadonlyMap<string, RecipientContext>;
    senders: SenderSnapshot[];
  }>;
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(string);
const sentenceDictionary = (value: unknown): value is Record<string, string[]> =>
  object(value) && Object.values(value).every(strings);
const dictionary = (value: unknown) => object(value) && Object.values(value).every((item) => typeof item === 'string');
const nonnegative = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Ordinary text responses remain unchanged; malformed media data is never echoed as a descriptor. */
function publicCampaignTemplates(templates: CampaignDefinition['templates']) {
  return Object.fromEntries(
    Object.entries(templates).map(([language, template]) => {
      if (!object(template)) return [language, { text: '', type: 'invalid' }];
      if (
        !Object.prototype.hasOwnProperty.call(template, 'media') &&
        (!Object.prototype.hasOwnProperty.call(template, 'type') || template.type === 'text')
      )
        return [
          language,
          {
            text: typeof template.text === 'string' ? template.text : '',
            ...(template.type === 'text' ? { type: 'text' } : {}),
            ...(typeof template.linkPreview === 'boolean' ? { linkPreview: template.linkPreview } : {}),
            ...(typeof template.optOutLine === 'string' ? { optOutLine: template.optOutLine } : {}),
            ...(Array.isArray(template.buttons) &&
            template.buttons.every((b) => object(b) && typeof b.id === 'string' && typeof b.label === 'string')
              ? { buttons: template.buttons.map(({ id, label }) => ({ id, label })) }
              : {}),
          },
        ];
      if (!validCampaignTemplateMedia(template)) return [language, { text: '', type: 'invalid' }];
      return [
        language,
        {
          text: template.text,
          type: template.type,
          media: template.media,
          ...(template.optOutLine === undefined ? {} : { optOutLine: template.optOutLine }),
          ...(template.linkPreview === false ? { linkPreview: false } : {}),
          ...(template.buttons === undefined ? {} : { buttons: [] }),
        },
      ];
    }),
  );
}

function publicCampaign(campaign: CampaignDefinition) {
  const { webhook, ...definition } = campaign;
  delete (definition as Record<string, unknown>).outcomeHistory;
  delete (definition as Record<string, unknown>).outcomeLabelClaims;
  delete (definition as Record<string, unknown>).outcomeLabelResolutions;
  delete (definition as Record<string, unknown>).startKey;
  delete (definition as Record<string, unknown>).startOrder;
  delete (definition as Record<string, unknown>).contentHistory;
  delete (definition as Record<string, unknown>).contentRevision;
  delete (definition as Record<string, unknown>).contentSelectedOptOutLines;
  const projected = campaignHasMedia(campaign)
    ? {
        ...definition,
        templates: publicCampaignTemplates(campaign.templates),
        ...(campaign.inboundTrigger?.templates
          ? {
              inboundTrigger: {
                ...campaign.inboundTrigger,
                templates: publicCampaignTemplates(campaign.inboundTrigger.templates),
              },
            }
          : {}),
      }
    : definition;
  return webhook ? { ...projected, webhook: { targetUrl: webhook.targetUrl, configured: true } } : projected;
}

export function validDefinition(value: unknown): value is Omit<CampaignDefinition, 'id'> {
  if (!object(value) || !string(value.name) || !string(value.fallbackLanguage)) return false;
  if (
    value.followUpOfCampaignId !== undefined &&
    (!string(value.followUpOfCampaignId) || value.followUpOfCampaignId === value.id)
  )
    return false;
  const { audience, templates, variableDefaults, participatingInstances, routingRules, optOutKeywords } = value;
  const validDate = (date: unknown) =>
    typeof date === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    !Number.isNaN(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date;
  if (value.startDate !== undefined && !validDate(value.startDate)) return false;
  if (value.endDate !== undefined && !validDate(value.endDate)) return false;
  if (typeof value.startDate === 'string' && typeof value.endDate === 'string' && value.startDate > value.endDate)
    return false;
  if (value.sendingWindow !== undefined) {
    const w = value.sendingWindow;
    if (
      !object(w) ||
      !Number.isInteger(w.startHour) ||
      !Number.isInteger(w.endHour) ||
      (w.startHour as number) < 0 ||
      (w.startHour as number) > 23 ||
      (w.endHour as number) < 1 ||
      (w.endHour as number) > 24 ||
      (w.startHour as number) >= (w.endHour as number)
    )
      return false;
  }
  if (value.outcomeStatuses !== undefined) {
    if (!Array.isArray(value.outcomeStatuses) || !value.outcomeStatuses.length) return false;
    if (
      !value.outcomeStatuses.every(
        (status) =>
          object(status) &&
          string(status.id) &&
          string(status.name) &&
          string(status.color) &&
          typeof status.countsAsSuccess === 'boolean' &&
          (status.labelId === undefined || string(status.labelId)),
      )
    )
      return false;
    if (new Set(value.outcomeStatuses.map((status) => status.id)).size !== value.outcomeStatuses.length) return false;
  }
  if (value.inboundTrigger !== undefined) {
    const trigger = value.inboundTrigger;
    if (
      !object(trigger) ||
      typeof trigger.delayMinutes !== 'number' ||
      !nonnegative(trigger.delayMinutes) ||
      trigger.delayMinutes < 5 ||
      trigger.delayMinutes > 525600 ||
      typeof trigger.existing !== 'boolean' ||
      typeof trigger.newRecipients !== 'boolean' ||
      (!trigger.existing && !trigger.newRecipients)
    )
      return false;
    if (
      trigger.messageMode !== undefined &&
      (typeof trigger.messageMode !== 'string' || !['same', 'different', 'none'].includes(trigger.messageMode))
    )
      return false;
    if (trigger.messageMode === 'different' && trigger.templates === undefined) return false;
    if ((trigger.messageMode === 'same' || trigger.messageMode === 'none') && trigger.templates !== undefined)
      return false;
  }
  if (value.webhook !== undefined) {
    if (!object(value.webhook) || !string(value.webhook.targetUrl) || !string(value.webhook.signingSecret))
      return false;
    try {
      const url = new URL(value.webhook.targetUrl);
      if (url.protocol !== 'https:' || url.username || url.password) return false;
    } catch {
      return false;
    }
  }
  if (!object(audience) || !strings(audience.sources) || !audience.sources.length) return false;
  if (!audience.sources.every((source) => source === 'imported' || source === 'contacts')) return false;
  if (audience.combine !== 'AND' && audience.combine !== 'OR') return false;
  if (!object(templates) || !Object.prototype.hasOwnProperty.call(templates, value.fallbackLanguage)) return false;
  if (
    !Object.values(templates).every((template) => {
      if (!object(template) || !string(template.text) || !validCampaignTemplateMedia(template)) return false;
      if (!validCampaignQuickReplies(template)) return false;
      if (template.linkPreview !== undefined && typeof template.linkPreview !== 'boolean') return false;
      if (template.linkPreview === true && Array.isArray(template.buttons) && template.buttons.length > 0) return false;
      return (
        template.buttons === undefined ||
        (Array.isArray(template.buttons) &&
          template.buttons.every((button) => object(button) && string(button.id) && string(button.label)))
      );
    })
  )
    return false;
  if (!dictionary(variableDefaults) || !Object.keys(variableDefaults).every(isAllowedCampaignVariable)) return false;
  const typedTemplates = templates as Record<string, { text: string; buttons?: { label: string }[] }>;
  if (
    Object.values(typedTemplates).some((template) =>
      [template.text, ...(template.buttons ?? []).map((button) => button.label)].some((text) =>
        [...text.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].some((match) => !isAllowedCampaignVariable(match[1])),
      ),
    )
  )
    return false;
  // The optional inbound message follows the same validation and variable
  // contract as the ordinary list message, including the fallback language.
  // The trigger metadata was already validated above; do not recursively
  // revalidate it without its required templates in explicit different mode.
  if (object(value.inboundTrigger) && value.inboundTrigger.templates !== undefined) {
    if (!validDefinition({ ...value, templates: value.inboundTrigger.templates, inboundTrigger: undefined }))
      return false;
  }
  if (participatingInstances !== 'all' && !strings(participatingInstances)) return false;
  if (!nonnegative(value.defaultDailyCap) || !nonnegative(value.cooldownDays)) return false;
  if (value.warmup !== undefined && !validateOutreachWarmup(value.warmup)) return false;
  if (
    value.hourlyCap !== undefined &&
    (!nonnegative(value.hourlyCap) || Number(value.hourlyCap) < 1 || Number(value.hourlyCap) > 1000000)
  )
    return false;
  if (value.optOutPausePercent !== undefined && !validOptOutPausePercent(value.optOutPausePercent)) return false;
  if (
    !Array.isArray(routingRules) ||
    !routingRules.every(
      (rule) =>
        object(rule) &&
        (rule.dimension === 'language' || rule.dimension === 'region') &&
        string(rule.recipientValue) &&
        string(rule.senderValue) &&
        (rule.enforcement === 'prefer' || rule.enforcement === 'mandatory'),
    )
  )
    return false;
  if (!object(optOutKeywords) || !Object.values(optOutKeywords).every(strings)) return false;
  if (
    value.optOutLines !== undefined &&
    (!object(value.optOutLines) ||
      !Object.values(value.optOutLines).every(string) ||
      Object.values(value.optOutLines).some((line: string) =>
        [...line.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].some((match) => !isAllowedCampaignVariable(match[1])),
      ))
  )
    return false;
  return Object.keys(templates).every((language) => validOptOutLine(value as unknown as CampaignDefinition, language));
}

/** Mount only behind the Evo global API-key guard, not an instance-scoped credential. */
export function createCampaignRouter(
  storage: CampaignStorage & {
    startIdempotent?(
      id: string,
      key: string,
      enrolled?: readonly string[],
    ): Promise<'started' | 'missing' | 'conflict'>;
    getLifecycle?(id: string): Promise<CampaignState | undefined>;
    transitionLifecycle?(
      id: string,
      expected: CampaignState,
      command: CampaignCommand,
      enrolled?: readonly string[],
    ): Promise<boolean>;
  },
  source: CampaignPlanningSource,
  auth: RequestHandler,
  replyTransport?: CampaignReplyTransport,
  outcomeLabel?: (instanceId: string, phone: string, labelId: string, action: 'add' | 'remove') => Promise<void>,
  messageTimestamp?: (
    instanceId: string,
    phone: string,
    messageId: string,
    fromMe: boolean,
  ) => Promise<string | undefined>,
  retroMatchSource?: RetroMatchSource,
  threadReader?: (
    instanceId: string,
    phone: string,
    messageId: string,
    limit: number,
    cursor?: string,
  ) => Promise<unknown>,
) {
  const router = Router();
  router.use(auth);
  const mediaUnavailable = {
    message: 'Campaign media dispatch is not enabled',
    reason: 'campaign_media_dispatch_unavailable',
  };
  const mediaReadAvailable = async (): Promise<boolean> => {
    try {
      return (
        !!storage.campaignMediaAvailable &&
        !!storage.getCampaignMediaReference &&
        (await storage.campaignMediaAvailable())
      );
    } catch {
      return false;
    }
  };
  const mediaDispatchAvailable = async (): Promise<boolean> => {
    if (
      !campaignMediaDispatchEnabled() ||
      !storage.getCampaignMedia ||
      !storage.campaignMediaDispatchReady ||
      !(await mediaReadAvailable())
    )
      return false;
    try {
      return (await storage.campaignMediaDispatchReady()) === true;
    } catch {
      return false;
    }
  };
  const uploadCapacity = async (): Promise<CampaignMediaStorageCapacity | undefined> => {
    if (!storage.saveCampaignMedia || !storage.campaignMediaCapacity || !(await mediaReadAvailable())) return undefined;
    try {
      const capacity = await storage.campaignMediaCapacity();
      if (!capacity) return undefined;
      const verified = campaignMediaStorageCapacity(capacity, capacity.usedBytes, capacity.assetCount);
      return verified?.newAssetsAvailable === capacity.newAssetsAvailable ? verified : undefined;
    } catch {
      return undefined;
    }
  };
  const validateDefinitionMedia = async (
    definition: CampaignDefinition,
  ): Promise<'valid' | 'invalid' | 'unavailable'> => {
    if (!campaignHasMedia(definition)) return 'valid';
    if (!(await mediaReadAvailable())) return 'unavailable';
    try {
      return (await campaignMediaReferencesValid(definition, (id) => storage.getCampaignMediaReference!(id)))
        ? 'valid'
        : 'invalid';
    } catch {
      return 'unavailable';
    }
  };

  const mediaUpload = multer({
    storage: multer.memoryStorage(),
    preservePath: true,
    limits: { fileSize: campaignMediaMaxBytes, files: 1, fields: 1, parts: 3, fieldSize: 32, fieldNameSize: 16 },
  }).single('file');

  // Master campaign authorization above applies before multipart parsing or private storage inspection.
  // This route returns immutable metadata only. No raw bytes, download, URL, provider or deletion route.
  router.get('/media/policy', async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store');
      const capacity = await uploadCapacity();
      return res.json({
        uploadAvailable: !!capacity,
        dispatchAvailable: await mediaDispatchAvailable(),
        types: campaignMediaPolicy,
        storageCapacity: capacity ?? null,
      });
    } catch (error) {
      next(error);
    }
  });
  router.post('/media', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store');
      // Full capacity still permits exact repeat uploads; the locked store decides before insertion.
      if (!(await uploadCapacity())) return res.status(503).json({ message: 'Campaign media storage unavailable' });
      if (!req.is('multipart/form-data')) return res.status(400).json({ message: 'Expected one multipart media file' });
      mediaUpload(req, res, async (error: unknown) => {
        if (error) {
          const tooLarge = error instanceof multer.MulterError && object(error) && error.code === 'LIMIT_FILE_SIZE';
          return res
            .status(tooLarge ? 413 : 400)
            .json({ message: tooLarge ? 'Campaign media file too large' : 'Invalid campaign media upload' });
        }
        try {
          if (
            !req.file ||
            !object(req.body) ||
            Object.keys(req.body).length !== 1 ||
            !isCampaignMediaKind(req.body.type)
          )
            return res.status(400).json({ message: 'Invalid campaign media upload' });
          if (req.file.size > campaignMediaPolicy[req.body.type].maxBytes)
            return res.status(413).json({ message: 'Campaign media file too large' });
          // Multipart filename bytes are decoded once, then the media validator rejects paths/control characters.
          const encoded = Buffer.from(req.file.originalname, 'latin1');
          const fileName = encoded.toString('utf8');
          if (!Buffer.from(fileName, 'utf8').equals(encoded))
            return res.status(400).json({ message: 'Invalid campaign media filename' });
          const asset = await validateCampaignMediaUpload({
            type: req.body.type,
            fileName,
            mimeType: req.file.mimetype,
            bytes: req.file.buffer,
          });
          if (!asset) return res.status(400).json({ message: 'Invalid campaign media file' });
          const media = await storage.saveCampaignMedia!(asset);
          if (!validCampaignMediaReference(media))
            return res.status(503).json({ message: 'Campaign media storage unavailable' });
          return res.status(201).json({ media });
        } catch (uploadError) {
          if (uploadError instanceof CampaignMediaCapacityError)
            return res.status(507).json({ message: uploadError.message, reason: 'campaign_media_capacity_reached' });
          if (uploadError instanceof CampaignMediaStorageUnavailableError)
            return res.status(503).json({ message: 'Campaign media storage unavailable' });
          next(uploadError);
        }
      });
    } catch (error) {
      next(error);
    }
  });
  router.get('/media/:mediaId', async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      if (!(await mediaReadAvailable())) return res.status(503).json({ message: 'Campaign media storage unavailable' });
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(req.params.mediaId))
        return res.sendStatus(404);
      const media = await storage.getCampaignMediaReference!(req.params.mediaId);
      if (!validCampaignMediaReference(media) || media.id !== req.params.mediaId) return res.sendStatus(404);
      return res.json({ media });
    } catch {
      return res.status(503).json({ message: 'Campaign media storage unavailable' });
    }
  });
  // These operator endpoints use the existing global campaign API-key guard.
  router.get('/operator/sender-protection', async (req, res, next) => {
    try {
      if (!storage.listSenderProtection) return res.sendStatus(503);
      const campaignId = req.query.campaignId;
      if (
        campaignId !== undefined &&
        (typeof campaignId !== 'string' || !campaignId || campaignId.length > 200 || campaignId.trim() !== campaignId)
      )
        return res.sendStatus(400);
      if (campaignId !== undefined && !(await storage.getCampaign(campaignId as string))) return res.sendStatus(404);
      // Number-only by default; optional exact campaign context can only tighten the threshold.
      // This is a read-only assessment and cannot create or release a durable sender pause.
      return res.json(await storage.listSenderProtection(campaignId as string | undefined));
    } catch (error) {
      next(error);
    }
  });
  router.get('/operator/sender-protection/audit', async (req, res, next) => {
    try {
      if (!storage.listSenderProtectionActions) return res.sendStatus(503);
      if (typeof req.query.instanceId !== 'string' || req.query.instanceId.length > 200) return res.sendStatus(400);
      return res.json(await storage.listSenderProtectionActions(req.query.instanceId));
    } catch (error) {
      next(error);
    }
  });
  router.post('/operator/sender-protection/resolve', async (req, res, next) => {
    try {
      if (!storage.resolveSenderProtection) return res.sendStatus(503);
      const v = req.body;
      if (
        !object(v) ||
        typeof v.instanceId !== 'string' ||
        v.instanceId.length > 200 ||
        (v.target !== 'pause' && v.target !== 'unattributed' && v.target !== 'assessment') ||
        (v.action !== 'keep' && v.action !== 'release') ||
        ((v.target === 'pause' || v.target === 'assessment') && !v.instanceId) ||
        !string(v.generation) ||
        v.generation.length > 200 ||
        !string(v.operator) ||
        v.operator.length > 120 ||
        !string(v.evidence) ||
        v.evidence.trim().length < 10 ||
        v.evidence.length > 2000 ||
        (v.verifiedFalsePositive !== undefined && typeof v.verifiedFalsePositive !== 'boolean')
      )
        return res.sendStatus(400);
      const result = await storage.resolveSenderProtection({
        instanceId: v.instanceId,
        target: v.target,
        action: v.action,
        generation: v.generation,
        operator: v.operator.trim(),
        evidence: v.evidence.trim(),
        verifiedFalsePositive: v.verifiedFalsePositive as boolean | undefined,
      });
      return res.status(result.outcome === 'stale' || result.outcome === 'blocked' ? 409 : 200).json(result);
    } catch (error) {
      next(error);
    }
  });
  router.post('/operator/unattributed-observations/evidence', async (req, res, next) => {
    try {
      if (!storage.attachUnattributedEvidence) return res.sendStatus(503);
      const v = req.body;
      if (
        !object(v) ||
        typeof v.instanceId !== 'string' ||
        v.instanceId.length > 200 ||
        !string(v.generation) ||
        v.generation.length > 200 ||
        (v.observationId !== undefined && (!string(v.observationId) || v.observationId.length > 200)) ||
        (v.action !== undefined && v.action !== 'attach' && v.action !== 'keep') ||
        (v.action === 'keep' && !string(v.observationId)) ||
        (v.action !== 'keep' &&
          (!string(v.reference) || v.reference.length > 500 || v.independentlyVerified !== true)) ||
        !string(v.operator) ||
        v.operator.length > 120 ||
        !string(v.evidence) ||
        v.evidence.trim().length < 10 ||
        v.evidence.length > 2000
      )
        return res.sendStatus(400);
      const result = await storage.attachUnattributedEvidence({
        instanceId: v.instanceId,
        generation: v.generation,
        observationId: v.observationId as string | undefined,
        reference: typeof v.reference === 'string' ? v.reference.trim() : '',
        action: v.action as 'attach' | 'keep' | undefined,
        operator: v.operator.trim(),
        evidence: v.evidence.trim(),
      });
      return res.status(result.outcome === 'attached' || result.outcome === 'kept' ? 200 : 409).json(result);
    } catch (error) {
      next(error);
    }
  });
  router.get('/operator/unattributed-observations', async (req, res, next) => {
    try {
      if (!storage.listUnattributedObservations) return res.sendStatus(503);
      if (typeof req.query.instanceId !== 'string' || req.query.instanceId.length > 200) return res.sendStatus(400);
      return res.json(await storage.listUnattributedObservations(req.query.instanceId));
    } catch (error) {
      next(error);
    }
  });
  router.post('/operator/unattributed-observations/reconcile', async (req, res, next) => {
    try {
      if (!storage.reconcileUnattributedOptOut) return res.sendStatus(503);
      const v = req.body;
      if (
        !object(v) ||
        typeof v.instanceId !== 'string' ||
        v.instanceId.length > 200 ||
        !string(v.generation) ||
        v.generation.length > 200 ||
        !string(v.observationId) ||
        v.observationId.length > 200 ||
        !string(v.archiveRecordId) ||
        v.archiveRecordId.length > 200 ||
        !string(v.operator) ||
        v.operator.length > 120 ||
        !string(v.evidence) ||
        v.evidence.trim().length < 10 ||
        v.evidence.length > 2000 ||
        (v.resolution !== undefined && v.resolution !== 'opt_out' && v.resolution !== 'false_positive') ||
        (v.verifiedFalsePositive !== undefined && typeof v.verifiedFalsePositive !== 'boolean') ||
        (v.resolution === 'false_positive' && v.verifiedFalsePositive !== true)
      )
        return res.sendStatus(400);
      const result = await storage.reconcileUnattributedOptOut({
        instanceId: v.instanceId,
        generation: v.generation,
        observationId: v.observationId,
        archiveRecordId: v.archiveRecordId,
        operator: v.operator.trim(),
        evidence: v.evidence.trim(),
        resolution: v.resolution as 'opt_out' | 'false_positive' | undefined,
        verifiedFalsePositive: v.verifiedFalsePositive as boolean | undefined,
      });
      return res.status(result.outcome === 'reconciled' ? 200 : 409).json(result);
    } catch (error) {
      next(error);
    }
  });
  router.get('/operator/follow-ups', async (_req, res, next) => {
    try {
      if (!storage.listFollowUpReviews) return res.sendStatus(503);
      return res.json(await storage.listFollowUpReviews());
    } catch (error) {
      next(error);
    }
  });
  router.get('/operator/follow-ups/audit', async (req, res, next) => {
    try {
      if (!storage.listFollowUpActions) return res.sendStatus(503);
      if (
        typeof req.query.campaignId !== 'string' ||
        !req.query.campaignId ||
        req.query.campaignId.length > 200 ||
        typeof req.query.phone !== 'string' ||
        !/^\+[1-9][0-9]{1,14}$/.test(req.query.phone)
      )
        return res.sendStatus(400);
      return res.json(await storage.listFollowUpActions(req.query.campaignId, req.query.phone));
    } catch (error) {
      next(error);
    }
  });
  router.post('/operator/follow-ups/resolve', async (req, res, next) => {
    try {
      if (!storage.resolveFollowUp) return res.sendStatus(503);
      const v = req.body;
      if (
        !object(v) ||
        !string(v.campaignId) ||
        v.campaignId.length > 200 ||
        typeof v.phone !== 'string' ||
        !/^\+[1-9][0-9]{1,14}$/.test(v.phone) ||
        (v.action !== 'keep' && v.action !== 'skip') ||
        !string(v.operator) ||
        v.operator.length > 120 ||
        !string(v.evidence) ||
        v.evidence.trim().length < 10 ||
        v.evidence.length > 2000
      )
        return res.sendStatus(400);
      const outcome = await storage.resolveFollowUp({
        campaignId: v.campaignId,
        phone: v.phone,
        action: v.action,
        operator: v.operator.trim(),
        evidence: v.evidence.trim(),
      });
      return res.status(outcome === 'in_flight' || outcome === 'not_found' ? 409 : 200).json({ outcome });
    } catch (error) {
      next(error);
    }
  });
  router.post('/create', async (req, res, next) => {
    try {
      const input = object(req.body)
        ? {
            ...req.body,
            cooldownDays: req.body.cooldownDays === undefined ? 14 : req.body.cooldownDays,
            ...(object(req.body.inboundTrigger)
              ? {
                  inboundTrigger: {
                    ...req.body.inboundTrigger,
                    delayMinutes:
                      req.body.inboundTrigger.delayMinutes === undefined ? 5 : req.body.inboundTrigger.delayMinutes,
                  },
                }
              : {}),
          }
        : req.body;
      if (!validDefinition(input)) return res.status(400).json({ message: 'Invalid campaign definition' });
      if (input.followUpOfCampaignId && !(await storage.getCampaign(input.followUpOfCampaignId)))
        return res.status(400).json({ message: 'Follow-up campaign not found' });
      const definition: CampaignDefinition = { ...input, id: randomUUID() };
      if (campaignHasMedia(definition)) {
        const mediaFields = [
          'name',
          'audience',
          'templates',
          'variableDefaults',
          'fallbackLanguage',
          'participatingInstances',
          'defaultDailyCap',
          'warmup',
          'hourlyCap',
          'followUpOfCampaignId',
          'optOutPausePercent',
          'startDate',
          'endDate',
          'sendingWindow',
          'routingRules',
          'cooldownDays',
          'optOutKeywords',
          'optOutLines',
          'outcomeStatuses',
          'webhook',
          'inboundTrigger',
        ];
        if (
          Object.keys(input).some((key) => !mediaFields.includes(key)) ||
          (definition.inboundTrigger &&
            Object.keys(definition.inboundTrigger).some(
              (key) => !['delayMinutes', 'existing', 'newRecipients', 'messageMode', 'templates'].includes(key),
            ))
        )
          return res.status(400).json({ message: 'Invalid campaign media definition' });
        const media = await validateDefinitionMedia(definition);
        if (media === 'unavailable') return res.status(503).json({ message: 'Campaign media storage unavailable' });
        if (media === 'invalid') return res.status(400).json({ message: 'Invalid campaign media reference' });
      }
      delete (definition as unknown as Record<string, unknown>).outcomeHistory;
      delete (definition as unknown as Record<string, unknown>).outcomeLabelClaims;
      delete (definition as unknown as Record<string, unknown>).outcomeLabelResolutions;
      delete (definition as unknown as Record<string, unknown>).lifecycle;
      delete (definition as unknown as Record<string, unknown>).startKey;
      delete (definition as unknown as Record<string, unknown>).startOrder;
      delete (definition as unknown as Record<string, unknown>).enrolledInstanceIds;
      delete (definition as unknown as Record<string, unknown>).contentRevision;
      delete (definition as unknown as Record<string, unknown>).contentSelectedOptOutLines;
      delete (definition as unknown as Record<string, unknown>).contentHistory;
      await storage.saveCampaign(definition);
      return res.status(201).json(publicCampaign(definition));
    } catch (error) {
      next(error);
    }
  });
  router.get('/', async (_req, res, next) => {
    try {
      if (!storage.listCampaigns) return res.sendStatus(503);
      const campaigns = await storage.listCampaigns();
      return res.json({
        campaigns: await Promise.all(
          campaigns.map(async (campaign) => ({
            ...publicCampaign(campaign),
            state: await storage.getLifecycle(campaign.id),
          })),
        ),
      });
    } catch (error) {
      next(error);
    }
  });
  router.get('/opt-out-line-defaults', (_req, res) => res.json(defaultOptOutLines));
  router.get('/opt-out-sentences', async (_req, res, next) => {
    try {
      if (!storage.getOptOutSentences) return res.sendStatus(503);
      return res.json(await storage.getOptOutSentences());
    } catch (error) {
      next(error);
    }
  });
  router.put('/opt-out-sentences', async (req, res, next) => {
    try {
      if (!storage.saveOptOutSentences) return res.sendStatus(503);
      if (!sentenceDictionary(req.body)) return res.sendStatus(400);
      await storage.saveOptOutSentences(req.body);
      return res.json(req.body);
    } catch (error) {
      next(error);
    }
  });
  // Draft configuration endpoint; enforcement and Manager integration are still required.
  router.get('/owner-residence', async (_req, res, next) => {
    try {
      if (!storage.getOwnerResidence) return res.sendStatus(503);
      const residence = await storage.getOwnerResidence();
      return res.json({ configured: !!residence, residence: residence ?? null });
    } catch (error) { next(error); }
  });
  router.put('/owner-residence', async (req, res, next) => {
    try {
      if (!storage.saveOwnerResidence) return res.sendStatus(503);
      const residence = parseOwnerResidence(req.body);
      if (!residence) return res.status(400).json({ message: 'A valid owner residence is required' });
      await storage.saveOwnerResidence(residence);
      return res.json({ configured: true, residence });
    } catch (error) { next(error); }
  });
  router.get('/variable-fields', (_req, res) => {
    return res.json({ fields: discoverVariableFields(), customNamePolicy: discoverCustomVariablePolicy() });
  });
  async function definitionEditability(id: string) {
    const [state, sends, lockedOutcomeStatusIds] = await Promise.all([
      storage.getLifecycle(id),
      storage.listSends(id),
      storage.listUsedOutcomeStatusIds?.(id) ?? Promise.resolve(null),
    ]);
    const reason =
      state === undefined
        ? 'lifecycle-unavailable'
        : state !== 'draft'
          ? 'sealed-after-start'
          : sends.length
            ? 'has-send-records'
            : null;
    return {
      editable: reason === null,
      contentEditable: !!storage.updateContent && (state === 'running' || state === 'paused'),
      reason,
      lockedOutcomeStatusIds,
    };
  }

  router.get('/:id', async (req, res, next) => {
    try {
      const campaign = await storage.getCampaign(req.params.id);
      if (!campaign) return res.status(404).json({ message: 'Campaign not found' });
      return res.json({
        ...publicCampaign(campaign),
        contentRevision: campaign.contentRevision ?? null,
        editability: await definitionEditability(campaign.id),
      });
    } catch (error) {
      next(error);
    }
  });
  router.patch('/:id', async (req, res, next) => {
    try {
      const current = await storage.getCampaign(req.params.id);
      if (!current) return res.sendStatus(404);
      const allowed = [
        'name',
        'audience',
        'templates',
        'variableDefaults',
        'fallbackLanguage',
        'participatingInstances',
        'defaultDailyCap',
        'warmup',
        'hourlyCap',
        'followUpOfCampaignId',
        'optOutPausePercent',
        'startDate',
        'endDate',
        'sendingWindow',
        'routingRules',
        'cooldownDays',
        'optOutKeywords',
        'optOutLines',
        'outcomeStatuses',
        'webhook',
        'inboundTrigger',
      ];
      if (!object(req.body) || Object.keys(req.body).some((key) => !allowed.includes(key))) return res.sendStatus(400);
      const editability = await definitionEditability(current.id);
      if (!editability.editable)
        return res.status(409).json({ message: 'Campaign definition is sealed', reason: editability.reason });
      const updated = { ...current, ...req.body, id: current.id };
      for (const key of [
        'followUpOfCampaignId',
        'warmup',
        'hourlyCap',
        'webhook',
        'inboundTrigger',
        'optOutPausePercent',
        'outcomeStatuses',
        'startDate',
        'endDate',
        'sendingWindow',
      ] as const)
        if (req.body[key] === null) delete updated[key];
      if (!validDefinition(updated)) return res.status(400).json({ message: 'Invalid campaign definition' });
      if (campaignHasMedia(updated)) {
        if (
          updated.inboundTrigger &&
          Object.keys(updated.inboundTrigger).some(
            (key) => !['delayMinutes', 'existing', 'newRecipients', 'messageMode', 'templates'].includes(key),
          )
        )
          return res.status(400).json({ message: 'Invalid campaign media definition' });
        const media = await validateDefinitionMedia(updated);
        if (media === 'unavailable') return res.status(503).json({ message: 'Campaign media storage unavailable' });
        if (media === 'invalid') return res.status(400).json({ message: 'Invalid campaign media reference' });
      }
      if (updated.followUpOfCampaignId && !(await storage.getCampaign(updated.followUpOfCampaignId)))
        return res.status(400).json({ message: 'Follow-up campaign not found' });
      if (outcomeStatusConfigChanged(current, updated)) {
        if (editability.lockedOutcomeStatusIds === null)
          return res.status(503).json({ message: 'Outcome status history unavailable' });
        const locked = changedUsedOutcomeStatusIds(current, updated, editability.lockedOutcomeStatusIds);
        if (locked.length)
          return res.status(409).json({
            message: 'Recorded outcome status semantics are sealed',
            reason: 'used-outcome-status',
            lockedOutcomeStatusIds: locked,
          });
      }
      if (!(await storage.updateDraft(updated, current)))
        return res.status(409).json({ message: 'Draft changed, started, or has send records' });
      return res.json({ ...publicCampaign(updated), contentRevision: updated.contentRevision ?? null, editability });
    } catch (error) {
      next(error);
    }
  });
  // Active definitions remain sealed. This one narrow action changes only the
  // raw message bodies, with a client revision and a row-locked admission fence.
  router.patch('/:id/content', async (req, res, next) => {
    try {
      const current = await storage.getCampaign(req.params.id);
      if (!current) return res.sendStatus(404);
      if (!validCampaignContentEdit(req.body))
        return res
          .status(400)
          .json({ message: 'Only existing campaign message bodies and opt-out copy can be edited' });
      if (!storage.updateContent) return res.sendStatus(503);
      const state = await storage.getLifecycle(current.id);
      if (state !== 'running' && state !== 'paused')
        return res.status(409).json({ message: 'Active campaign content is not editable in this state' });
      if ((current.contentRevision ?? null) !== req.body.expectedRevision)
        return res.status(409).json({ message: 'Campaign content revision changed; reload the campaign' });
      if (!applyCampaignContentEdit(current, req.body, randomUUID(), new Date().toISOString()))
        return res.status(400).json({ message: 'Invalid message bodies, opt-out copy, or changed template languages' });
      const updated = await storage.updateContent(current.id, req.body);
      if (!updated)
        return res.status(409).json({ message: 'Campaign content or lifecycle changed; reload the campaign' });
      return res.json({
        ...publicCampaign(updated),
        contentRevision: updated.contentRevision ?? null,
        editability: await definitionEditability(updated.id),
      });
    } catch (error) {
      next(error);
    }
  });
  router.delete('/:id', async (req, res, next) => {
    try {
      if (!(await storage.getCampaign(req.params.id))) return res.sendStatus(404);
      if (!(await storage.deleteDraft(req.params.id)))
        return res.status(409).json({ message: 'Only drafts without send records can be deleted' });
      return res.sendStatus(204);
    } catch (error) {
      next(error);
    }
  });
  router.get('/:id/inbound-trigger/pending', async (req, res, next) => {
    try {
      if (!(await storage.getCampaign(req.params.id))) return res.sendStatus(404);
      if (!storage.pendingInboundTriggers) return res.sendStatus(503);
      return res.json({ pending: await storage.pendingInboundTriggers(req.params.id) });
    } catch (error) {
      next(error);
    }
  });
  // Attach verified location to a pending inbound-only person without adding them to the imported audience.
  router.put('/:id/inbound-trigger/recipient', async (req, res, next) => {
    try {
      const campaign = await storage.getCampaign(req.params.id);
      if (!campaign) return res.sendStatus(404);
      if (!storage.pendingInboundTriggers) return res.sendStatus(503);
      const body: unknown = req.body;
      if (
        !object(body) ||
        typeof body.phone !== 'string' ||
        !/^\+[1-9][0-9]{1,14}$/.test(body.phone) ||
        !string(body.timezone) ||
        !object(body.location) ||
        typeof body.location.latitude !== 'number' ||
        !Number.isFinite(body.location.latitude) ||
        Math.abs(body.location.latitude) >= 60 ||
        typeof body.location.longitude !== 'number' ||
        !Number.isFinite(body.location.longitude) ||
        Math.abs(body.location.longitude) > 180 ||
        (body.explicitLanguage !== undefined && !string(body.explicitLanguage)) ||
        (body.variables !== undefined && !dictionary(body.variables))
      )
        return res.sendStatus(400);
      try {
        new Intl.DateTimeFormat('en', { timeZone: body.timezone });
      } catch {
        return res.sendStatus(400);
      }
      if (!(await storage.pendingInboundTriggers(campaign.id)).some((row) => row.phone === body.phone))
        return res.sendStatus(404);
      await storage.upsertRecipient({
        campaignId: campaign.id,
        phone: body.phone,
        sources: ['inbound-trigger'],
        variables: (body.variables ?? {}) as Record<string, string>,
        variableOrigins: Object.fromEntries(Object.keys(body.variables ?? {}).map((name) => [name, 'custom' as const])),
        timezone: body.timezone,
        location: { latitude: body.location.latitude, longitude: body.location.longitude },
        ...(typeof body.explicitLanguage === 'string' ? { explicitLanguage: body.explicitLanguage } : {}),
      });
      return res.sendStatus(204);
    } catch (error) {
      next(error);
    }
  });
  router.post('/:id/recipients/import', async (req, res, next) => {
    try {
      const campaign = await storage.getCampaign(req.params.id);
      if (!campaign) return res.sendStatus(404);
      const body: unknown = req.body;
      if (!object(body) || !Array.isArray(body.recipients) || !body.recipients.length) return res.sendStatus(400);
      const rows: CampaignRecipient[] = [];
      for (const item of body.recipients) {
        if (
          !object(item) ||
          typeof item.phone !== 'string' ||
          !/^\+[1-9][0-9]{1,14}$/.test(item.phone) ||
          (item.explicitLanguage !== undefined && !string(item.explicitLanguage)) ||
          (item.timezone !== undefined && !string(item.timezone)) ||
          (item.location !== undefined &&
            (!object(item.location) ||
              typeof item.location.latitude !== 'number' ||
              !Number.isFinite(item.location.latitude) ||
              Math.abs(item.location.latitude) >= 60 ||
              typeof item.location.longitude !== 'number' ||
              !Number.isFinite(item.location.longitude) ||
              Math.abs(item.location.longitude) > 180)) ||
          (item.variables !== undefined && !dictionary(item.variables))
        )
          return res.sendStatus(400);
        if (typeof item.timezone === 'string') {
          try {
            new Intl.DateTimeFormat('en', { timeZone: item.timezone });
          } catch {
            return res.sendStatus(400);
          }
        }
        const variables: Record<string, string> = Object.create(null);
        for (const [name, value] of Object.entries(item.variables ?? {})) {
          if (typeof value !== 'string') return res.sendStatus(400);
          variables[name] = value;
        }
        const parsed = parsePhoneNumberFromString(item.phone);
        const country = parsed?.isValid() ? parsed.country : undefined;
        const derivedTimezone = country ? singleZoneCountries[country] : undefined;
        rows.push({
          campaignId: campaign.id,
          phone: item.phone,
          country: country ?? null,
          timezoneSource: typeof item.timezone === 'string' ? 'provided' : derivedTimezone ? 'phone-prefix' : 'unknown',
          sources: ['imported'],
          variables,
          variableOrigins: Object.fromEntries(Object.keys(variables).map((name) => [name, 'custom' as const])),
          ...(typeof item.explicitLanguage === 'string' ? { explicitLanguage: item.explicitLanguage } : {}),
          ...(typeof item.timezone === 'string'
            ? { timezone: item.timezone }
            : derivedTimezone
              ? { timezone: derivedTimezone }
              : {}),
          location: object(item.location)
            ? { latitude: item.location.latitude as number, longitude: item.location.longitude as number }
            : null,
        });
      }
      if (!storage.importRecipients) return res.sendStatus(503);
      const suppliedKey = req.get('Idempotency-Key');
      if (suppliedKey !== undefined && !string(suppliedKey)) return res.sendStatus(400);
      const result = { imported: new Set(rows.map((row) => row.phone)).size };
      const fingerprint = createHash('sha256')
        .update(
          JSON.stringify(
            rows.map((row) => {
              const normalized = { ...row };
              delete normalized.variableOrigins;
              delete normalized.country;
              if (normalized.timezoneSource !== 'provided') delete normalized.timezone;
              delete normalized.timezoneSource;
              if (normalized.location === null) delete normalized.location;
              return {
                ...normalized,
                variables: Object.fromEntries(Object.entries(row.variables).sort(([a], [b]) => a.localeCompare(b))),
              };
            }),
          ),
        )
        .digest('hex');
      const status = await storage.importRecipients(
        {
          campaignId: campaign.id,
          operation: 'import',
          key: suppliedKey ?? randomUUID(),
          requestFingerprint: fingerprint,
          result,
        },
        rows,
      );
      return status === 'conflict' ? res.sendStatus(409) : res.json(result);
    } catch (error) {
      next(error);
    }
  });
  router.get('/:id/status', async (req, res, next) => {
    try {
      const campaign = await storage.getCampaign(req.params.id);
      if (!campaign) return res.status(404).json({ message: 'Campaign not found' });
      const sends = await storage.listSends(campaign.id);
      const counts: Record<string, number> = {};
      for (const send of sends) counts[send.state] = (counts[send.state] ?? 0) + 1;
      return res.json({ campaignId: campaign.id, sendCounts: counts, totalAttempts: sends.length });
    } catch (error) {
      next(error);
    }
  });
  router.get('/:id/senders', async (req, res, next) => {
    try {
      const campaign = await storage.getCampaign(req.params.id);
      if (!campaign) return res.sendStatus(404);
      const snapshot = await source.snapshot(campaign);
      return res.json({
        senders: snapshot.senders.map((sender) => ({
          id: sender.id,
          name: sender.name ?? sender.id,
          enrolled: !!campaign.enrolledInstanceIds?.includes(sender.id),
          selected: campaign.participatingInstances === 'all' || campaign.participatingInstances.includes(sender.id),
          ready:
            sender.connected &&
            sender.campaignsAllowed &&
            !sender.safetyDisabled &&
            !sender.senderPaused &&
            !!sender.warmup,
        })),
      });
    } catch (error) {
      next(error);
    }
  });
  router.post('/:id/senders/:instanceId/enroll', async (req, res, next) => {
    try {
      const campaign = await storage.getCampaign(req.params.id);
      if (!campaign) return res.sendStatus(404);
      if (!storage.enrollSender) return res.sendStatus(503);
      const snapshot = await source.snapshot(campaign);
      const sender = snapshot.senders.find((item) => item.id === req.params.instanceId);
      if (
        !sender ||
        !sender.connected ||
        !sender.campaignsAllowed ||
        sender.safetyDisabled ||
        sender.senderPaused ||
        !sender.warmup
      )
        return res
          .status(409)
          .json({ message: 'Number must be connected and have an active safety and warm-up template.' });
      if (!(await storage.enrollSender(campaign.id, sender.id))) return res.sendStatus(409);
      return res.json({ campaignId: campaign.id, instanceId: sender.id, enrolled: true });
    } catch (error) {
      next(error);
    }
  });
  for (const command of ['start', 'pause', 'resume', 'cancel'] as const) {
    router.post(`/:id/${command}`, async (req, res, next) => {
      try {
        if (!storage.getLifecycle || !storage.transitionLifecycle) {
          return res.status(503).json({ message: 'Campaign lifecycle storage unavailable' });
        }
        const id = req.params.id;
        const key = req.get('Idempotency-Key');
        if (command === 'start' || command === 'resume') {
          const current = await storage.getCampaign(id);
          if (!current) return res.sendStatus(404);
          if (campaignHasMedia(current)) {
            if (!campaignMediaDispatchEnabled()) return res.status(409).json(mediaUnavailable);
            if (!(await mediaDispatchAvailable()))
              return res.status(503).json({
                message: 'Campaign media storage unavailable',
                reason: 'campaign_media_storage_unavailable',
              });
          }
        }
        const stateBeforeStart = command === 'start' ? await storage.getLifecycle(id) : undefined;
        let enrolled: string[] = [];
        if (command === 'start' && stateBeforeStart === 'draft') {
          const campaign = await storage.getCampaign(id);
          if (!campaign) return res.sendStatus(404);
          const snapshot = await source.snapshot(campaign);
          enrolled = snapshot.senders
            .filter(
              (sender) =>
                sender.connected &&
                sender.campaignsAllowed &&
                !sender.safetyDisabled &&
                !sender.senderPaused &&
                !!sender.warmup &&
                (campaign.participatingInstances === 'all' || campaign.participatingInstances.includes(sender.id)),
            )
            .map((sender) => sender.id);
        }
        if (command === 'start' && key !== undefined) {
          if (!key.trim() || key.length > 255) return res.status(400).json({ message: 'Invalid idempotency key' });
          if (!storage.startIdempotent) return res.status(503).json({ message: 'Idempotent start unavailable' });
          const result = await storage.startIdempotent(id, key, enrolled);
          if (result === 'missing') return res.status(404).json({ message: 'Campaign not found' });
          if (result === 'conflict') {
            const current = await storage.getCampaign(id);
            if (current && campaignHasMedia(current) && !campaignMediaDispatchEnabled())
              return res.status(409).json(mediaUnavailable);
            return res.status(409).json({ message: 'Invalid lifecycle transition' });
          }
          return res.json({ campaignId: id, state: 'running' });
        }
        const state = await storage.getLifecycle(id);
        if (!state) return res.status(404).json({ message: 'Campaign not found' });
        const target = nextCampaignState(state, command);
        if (!target) return res.status(409).json({ message: 'Invalid lifecycle transition', state });
        if (!(await storage.transitionLifecycle(id, state, command, enrolled))) {
          const current = await storage.getCampaign(id);
          if (
            (command === 'start' || command === 'resume') &&
            current &&
            campaignHasMedia(current) &&
            !campaignMediaDispatchEnabled()
          )
            return res.status(409).json(mediaUnavailable);
          return res.status(409).json({ message: 'Campaign state changed concurrently' });
        }
        return res.json({ campaignId: id, state: target });
      } catch (error) {
        if (error instanceof CampaignMediaAssetUnavailableError)
          return res.status(409).json({
            message: error.message,
            reason: 'campaign_media_asset_unavailable',
          });
        if (error instanceof CampaignMediaStorageUnavailableError)
          return res.status(503).json({
            message: error.message,
            reason: 'campaign_media_storage_unavailable',
          });
        next(error);
      }
    });
  }
  // Both representations and statistics use the same recipient-level projection.
  async function resultRows(campaign: CampaignDefinition) {
    if (!storage.listOutcomes) throw new Error('Campaign outcome storage unavailable');
    const snapshot = await source.snapshot(campaign);
    const recipients = selectAudience(campaign, [
      ...(await storage.listRecipients(campaign.id)),
      ...snapshot.recipients,
    ]);
    const sends = await storage.listSends(campaign.id);
    const replies = await storage.listReplies(campaign.id);
    const statuses = effectiveOutcomeStatuses(campaign);
    const phones = [...new Set([...recipients.map((row) => row.phone), ...sends.map((row) => row.phone)])].sort();
    return Promise.all(
      phones.map(async (phone) => {
        const send = sends.find((row) => row.phone === phone && row.state !== 'released');
        const recipient = recipients.find((row) => row.phone === phone);
        const sentAt =
          send && confirmedSend(send)
            ? ((await messageTimestamp?.(send.instanceId, phone, send.messageId!, true)) ??
              send.sentAt ??
              (send.state === 'sent' ? send.updatedAt : null))
            : null;
        const inbound = send ? replies.filter((row) => attributedInbound(send, row)) : [];
        const replyTimes = await Promise.all(
          inbound.map(async (row) => {
            const archived = await messageTimestamp?.(row.instanceId, phone, row.messageId, false);
            return validInstant(archived) !== undefined ? archived! : row.createdAt;
          }),
        );
        const sentTime = validInstant(sentAt);
        const firstReply = replyTimes
          .filter((at) => validInstant(at) !== undefined && (sentTime === undefined || validInstant(at)! >= sentTime))
          .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
        const activityAt =
          send && confirmedSend(send) && !inbound.length
            ? await source.lastInboundAt?.(phone, send.instanceId).catch(() => undefined)
            : undefined;
        const replyEvidence = campaignReplyEvidence(send, inbound, activityAt);
        const optOut = await storage.getOptOut(phone);
        const history = await storage.listOutcomes!(campaign.id, phone);
        const effective = effectiveCampaignOutcome(history);
        const outcome = effective.current;
        const status = statuses.find((item) => item.id === outcome?.statusId);
        // Actual durable media admission/acknowledgement evidence only. Do not
        // infer a historical caption, type, filename or delivery from today's
        // template/asset; the original provider ID may legitimately be absent.
        const admittedMedia =
          send &&
          typeof send.mediaReferenceId === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(send.mediaReferenceId) &&
          typeof send.mediaSha256 === 'string' &&
          /^[0-9a-f]{64}$/.test(send.mediaSha256);
        return {
          ...(admittedMedia
            ? {
                mediaReferenceId: send.mediaReferenceId,
                mediaSha256: send.mediaSha256,
                contentRevision: send.contentRevision ?? null,
                messageId: typeof send.messageId === 'string' && send.messageId.trim() ? send.messageId : null,
              }
            : {}),
          phone,
          language: send?.language ?? recipient?.explicitLanguage ?? null,
          instanceId: send?.instanceId ?? null,
          sendStatus: send?.state ?? 'pending',
          source: send?.source ?? null,
          assignedAt: send?.createdAt ?? null,
          sentAt,
          delivered: Boolean(send && (send.deliveredAt || send.readAt || ['delivered', 'read'].includes(send.state))),
          read: Boolean(send && (send.readAt || send.state === 'read')),
          replied: replyEvidence !== null,
          replyEvidence,
          // Core activity proves a reply occurred, not the first message timestamp.
          firstReplyAt: firstReply ?? null,
          optedOut: Boolean(optOut),
          optedOutAt: optOut?.optedOutAt ?? null,
          outcomeStatusId: outcome?.statusId ?? null,
          outcomeStatusName: status?.name ?? null,
          outcomeStatusSource: effective.source,
          note: outcome?.note ?? null,
          markedBy: outcome?.markedBy ?? null,
          markedAt: outcome?.markedAt ?? null,
          countsAsSuccess: status?.countsAsSuccess ?? false,
        };
      }),
    );
  }

  router.get('/:id/results', async (req, res, next) => {
    try {
      const campaign = await storage.getCampaign(req.params.id);
      if (!campaign) return res.sendStatus(404);
      if (!storage.listOutcomes) return res.sendStatus(503);
      const format = req.query.format ?? 'json';
      if (format !== 'json' && format !== 'csv') return res.sendStatus(400);
      const rows = await resultRows(campaign);
      if (format === 'json') return res.json({ rows });
      const columns = [
        'phone',
        'language',
        'instanceId',
        'sendStatus',
        'source',
        'assignedAt',
        'sentAt',
        'delivered',
        'read',
        'replied',
        'firstReplyAt',
        'optedOut',
        'optedOutAt',
        'outcomeStatusId',
        'outcomeStatusName',
        'note',
        'markedBy',
        'markedAt',
        'countsAsSuccess',
      ] as const;
      const csvCell = (value: unknown) => {
        const raw = String(value ?? '');
        const safe = typeof value === 'string' && /^(?:\s*[=+@-]|[\t\r\n])/.test(raw) ? "'" + raw : raw;
        return '"' + safe.replace(/"/g, '""') + '"';
      };
      return res
        .type('text/csv')
        .send(
          [columns.join(','), ...rows.map((row) => columns.map((column) => csvCell(row[column])).join(','))].join(
            '\r\n',
          ),
        );
    } catch (error) {
      next(error);
    }
  });

  router.get('/:id/stats', async (req, res, next) => {
    try {
      const campaign = await storage.getCampaign(req.params.id);
      if (!campaign) return res.sendStatus(404);
      if (!storage.listOutcomes) return res.sendStatus(503);
      const rows = await resultRows(campaign);
      const summarize = (items: typeof rows) => {
        const recipients = items.length;
        const rate = (count: number) => (recipients ? count / recipients : 0);
        const sent = items.filter((row) => ['sent', 'delivered', 'read', 'replied'].includes(row.sendStatus)).length;
        const delivered = items.filter((row) => row.delivered).length;
        const read = items.filter((row) => row.read).length;
        const failed = items.filter((row) => row.sendStatus === 'failed').length;
        const replied = items.filter((row) => row.replied).length;
        const optOuts = items.filter((row) => row.optedOut).length;
        const successes = items.filter((row) => row.countsAsSuccess).length;
        return {
          recipients,
          sent,
          delivered,
          read,
          failed,
          replied,
          optOuts,
          successes,
          replyRate: rate(replied),
          optOutRate: rate(optOuts),
          successRate: rate(successes),
        };
      };
      const breakdown = (field: 'instanceId' | 'language') =>
        [...new Set(rows.map((row) => row[field]))].map((value) => ({
          [field]: value,
          ...summarize(rows.filter((row) => row[field] === value)),
        }));
      const statuses = effectiveOutcomeStatuses(campaign);
      const outcomes = [
        ...statuses.map((status) => ({ statusId: status.id, name: status.name, color: status.color })),
        { statusId: null, name: 'Unmarked', color: null },
      ].map((status) => {
        const count = rows.filter((row) => row.outcomeStatusId === status.statusId).length;
        return { ...status, count, rate: rows.length ? count / rows.length : 0 };
      });
      const buckets = new Map<
        string,
        { date: string; sent: number; replied: number; optOuts: number; successes: number }
      >();
      const add = (at: string | null, metric: 'sent' | 'replied' | 'optOuts' | 'successes') => {
        if (!at || !Number.isFinite(Date.parse(at))) return;
        const date = new Date(at).toISOString().slice(0, 10);
        const bucket = buckets.get(date) ?? { date, sent: 0, replied: 0, optOuts: 0, successes: 0 };
        bucket[metric]++;
        buckets.set(date, bucket);
      };
      for (const row of rows) {
        add(row.sentAt, 'sent');
        add(row.firstReplyAt, 'replied');
        add(row.optedOutAt, 'optOuts');
        if (row.countsAsSuccess) add(row.markedAt, 'successes');
      }
      return res.json({
        totals: summarize(rows),
        outcomes,
        byInstance: breakdown('instanceId'),
        byLanguage: breakdown('language'),
        timeSeries: [...buckets.values()].sort((a, b) => a.date.localeCompare(b.date)),
      });
    } catch (error) {
      next(error);
    }
  });

  for (const action of ['preview', 'approve'] as const) {
    router.post(`/:id/retro-match/${action}`, async (req, res, next) => {
      try {
        const campaign = await storage.getCampaign(req.params.id);
        if (!campaign) return res.sendStatus(404);
        if (campaignHasMedia(campaign)) return res.status(409).json(mediaUnavailable);
        if (!retroMatchSource || !storage.recordRetroMatch) return res.sendStatus(503);
        const { days, threshold, approved } = req.body ?? {};
        if (
          !Number.isInteger(days) ||
          days < 1 ||
          days > 30 ||
          typeof threshold !== 'number' ||
          !Number.isFinite(threshold) ||
          threshold < 0 ||
          threshold > 100 ||
          (action === 'approve' && !Array.isArray(approved))
        )
          return res.sendStatus(400);
        const since = new Date(Date.now() - days * 86400000);
        const existing = new Set(
          (await storage.listSends(campaign.id)).filter((row) => row.state !== 'released').map((row) => row.phone),
        );
        const candidates = (await retroMatchSource(campaign, since, threshold))
          .filter((row) => !existing.has(row.phone) && row.similarity >= threshold)
          .sort((a, b) => b.similarity - a.similarity || b.sentAt.localeCompare(a.sentAt));
        const unique = [...new Map(candidates.reverse().map((row) => [row.phone, row])).values()];
        if (action === 'preview') return res.json({ candidates: unique });
        let added = 0;
        for (const row of unique) {
          if (
            !approved.some(
              (item: unknown) =>
                object(item) &&
                item.phone === row.phone &&
                item.instanceId === row.instanceId &&
                item.messageId === row.messageId,
            )
          )
            continue;
          if (
            await storage.recordRetroMatch({
              id: randomUUID(),
              campaignId: campaign.id,
              phone: row.phone,
              instanceId: row.instanceId,
              language: row.language,
              state: 'sent',
              source: 'retro-matched',
              sentAt: row.sentAt,
              messageId: row.messageId,
              createdAt: row.sentAt,
              updatedAt: row.sentAt,
            })
          )
            added++;
        }
        return res.json({ added });
      } catch (error) {
        next(error);
      }
    });
  }

  router.get('/:id/webhook/attempts', async (req, res, next) => {
    try {
      if (!(await storage.getCampaign(req.params.id))) return res.sendStatus(404);
      if (!storage.listWebhookAttempts) return res.sendStatus(503);
      return res.json({ attempts: await storage.listWebhookAttempts(req.params.id) });
    } catch (error) {
      next(error);
    }
  });
  router.get('/:id/webhook/events', async (req, res, next) => {
    try {
      if (!(await storage.getCampaign(req.params.id))) return res.sendStatus(404);
      if (!storage.listWebhookEvents) return res.sendStatus(503);
      return res.json({ events: await storage.listWebhookEvents(req.params.id) });
    } catch (error) {
      next(error);
    }
  });
  router.get('/:id/outcome-statuses', async (req, res, next) => {
    try {
      const campaign = await storage.getCampaign(req.params.id);
      if (!campaign) return res.sendStatus(404);
      return res.json(effectiveOutcomeStatuses(campaign));
    } catch (error) {
      next(error);
    }
  });
  // Resolve reply variables only from the campaign's persisted recipient and confirmed send.
  router.get('/:id/recipients/:phone/reply-variables', async (req, res, next) => {
    try {
      const campaign = await storage.getCampaign(req.params.id);
      if (!campaign) return res.sendStatus(404);
      const recipient = (await storage.listRecipients(campaign.id)).find((row) => row.phone === req.params.phone);
      const sends = (await storage.listSends(campaign.id)).filter(
        (row) => row.phone === req.params.phone && confirmedSend(row),
      );
      if (!recipient || sends.length !== 1) return res.sendStatus(404);
      if (!source.variablesFor) return res.sendStatus(503);
      const send = sends[0];
      const fields = await source.variablesFor(recipient.phone, send.instanceId, send.language, recipient.timezone);
      const [recipientContext, senderName] = await Promise.all([
        source.contextFor ? source.contextFor(recipient.phone).catch(() => undefined) : undefined,
        source.senderNameFor ? source.senderNameFor(send.instanceId).catch(() => undefined) : undefined,
      ]);
      const catalog = discoverVariableFields();
      const names = catalog.map((field) => '{{' + field.name + '}}').join(' ');
      const resolved = resolveCampaignVariables(
        { ...campaign, templates: { catalog: { text: names } }, variableDefaults: {} },
        recipient,
        fields,
        { region: recipientContext?.region, senderName },
      );
      const values = Object.fromEntries(catalog.map((field) => [field.name, resolved.values[field.name] ?? '']));
      let timezoneKnown = false;
      try {
        if (recipient.timezone) {
          new Intl.DateTimeFormat('en', { timeZone: recipient.timezone });
          timezoneKnown = true;
        }
      } catch {
        // Invalid stored timezones remain unavailable.
      }
      if (!timezoneKnown) values['recipient.lastWroteToUs'] = '';
      const imported = Object.fromEntries(
        Object.entries(recipient.variables).filter(
          ([key]) => isAllowedCustomVariable(key) && recipient.variableOrigins?.[key] === 'custom',
        ),
      );
      return res.json({ values, imported, timezoneKnown });
    } catch (error) {
      next(error);
    }
  });
  router.get('/:id/recipients/:phone/outcome', async (req, res, next) => {
    try {
      if (!(await storage.getCampaign(req.params.id))) return res.sendStatus(404);
      if (!storage.listOutcomes) return res.sendStatus(503);
      const history = await storage.listOutcomes(req.params.id, req.params.phone);
      const effective = effectiveCampaignOutcome(history);
      return res.json({
        current: effective.current,
        effectiveCurrent: effective.current,
        history,
        outcomeStatusSource: effective.source,
        outcomeLabelPending: Boolean(await storage.getOutcomeLabelClaim?.(req.params.id, req.params.phone)),
      });
    } catch (error) {
      next(error);
    }
  });
  router.post('/:id/recipients/:phone/outcome', async (req, res, next) => {
    try {
      const campaign = await storage.getCampaign(req.params.id);
      if (!campaign) return res.sendStatus(404);
      if (!storage.appendOutcome || !storage.listOutcomes) return res.sendStatus(503);
      const phone = req.params.phone;
      const body: unknown = req.body;
      if (
        !object(body) ||
        !string(body.statusId) ||
        !string(body.markedBy) ||
        (body.note !== undefined && typeof body.note !== 'string')
      )
        return res.sendStatus(400);
      const markedBy = body.markedBy;
      const requestedStatusId = body.statusId;
      if (!effectiveOutcomeStatuses(campaign).some((item) => item.id === requestedStatusId)) return res.sendStatus(400);
      const sends = (await storage.listSends(campaign.id)).filter((row) => row.phone === phone && confirmedSend(row));
      const recipients = await storage.listRecipients(campaign.id);
      if (!sends.length && !recipients.some((row) => row.phone === phone)) return res.sendStatus(404);
      const suppliedKey = req.get('Idempotency-Key');
      if (suppliedKey !== undefined && (!suppliedKey.trim() || suppliedKey.length > 255)) return res.sendStatus(400);
      const outcomeId =
        suppliedKey === undefined
          ? randomUUID()
          : 'key:' +
            createHash('sha256')
              .update(JSON.stringify([campaign.id, phone, suppliedKey]))
              .digest('hex');
      if (!storage.withOutcomeLock) return res.sendStatus(503);
      const prepared = await storage.withOutcomeLock(campaign.id, phone, async (locked) => {
        if (!locked.getOutcomeLabelClaim || !locked.claimOutcomeLabel || !locked.appendOutcome || !locked.listOutcomes)
          return { code: 503 as const };
        const lockedCampaign = await locked.getCampaign(campaign.id);
        if (!lockedCampaign) return { code: 404 as const };
        const statuses = effectiveOutcomeStatuses(lockedCampaign);
        const status = statuses.find((item) => item.id === requestedStatusId);
        if (!status) return { code: 400 as const };
        const history = await locked.listOutcomes(campaign.id, phone);
        const existing = history.find((item) => item.id === outcomeId);
        if (existing) {
          if (existing.statusId !== status.id || existing.markedBy !== markedBy || existing.note !== body.note)
            return { code: 409 as const };
          return { code: 201 as const, change: existing };
        }
        if (await locked.getOutcomeLabelClaim(campaign.id, phone)) return { code: 409 as const, pending: true };
        const previous = statuses.find((item) => item.id === history[history.length - 1]?.statusId);
        const sender = sends[0]?.instanceId;
        const change = {
          id: outcomeId,
          campaignId: campaign.id,
          phone,
          statusId: status.id,
          note: typeof body.note === 'string' ? body.note : undefined,
          markedBy,
          markedAt: new Date().toISOString(),
          source: 'operator' as const,
        };
        if (sender && status.labelId !== previous?.labelId && (status.labelId || previous?.labelId)) {
          if (!outcomeLabel) return { code: 503 as const };
          const claim = {
            claimId: randomUUID(),
            change,
            instanceId: sender,
            addLabelId: status.labelId,
            removeLabelId: previous?.labelId,
          };
          if (!(await locked.claimOutcomeLabel(claim))) return { code: 409 as const, pending: true };
          return { code: 202 as const, claim };
        }
        return { code: 201 as const, change: await locked.appendOutcome(change) };
      });
      if (prepared.code !== 202) {
        if (prepared.code === 201) return res.status(201).json(prepared.change);
        if (prepared.code === 409 && prepared.pending)
          return res.status(409).json({ message: 'Outcome label pending or requires reconciliation' });
        return res.sendStatus(prepared.code);
      }
      const { claim } = prepared;
      try {
        if (claim.addLabelId) await outcomeLabel!(claim.instanceId, phone, claim.addLabelId, 'add');
        if (claim.removeLabelId) await outcomeLabel!(claim.instanceId, phone, claim.removeLabelId, 'remove');
      } catch {
        return res.status(503).json({ message: 'Outcome label requires reconciliation; retry suppressed' });
      }
      const result = await storage.withOutcomeLock(campaign.id, phone, async (locked) => {
        if (!locked.getOutcomeLabelClaim || !locked.releaseOutcomeLabel || !locked.appendOutcome)
          throw new Error('Campaign outcome claim storage unavailable');
        const pending = await locked.getOutcomeLabelClaim(campaign.id, phone);
        if (!pending || pending.change.id !== claim.change.id || outcomeLabelClaimId(pending) !== claim.claimId)
          throw new Error('Campaign outcome label claim changed');
        const saved = await locked.appendOutcome(claim.change);
        if (!(await locked.releaseOutcomeLabel(campaign.id, phone, claim.change.id, claim.claimId)))
          throw new Error('Campaign outcome label claim release failed');
        return saved;
      });
      return res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  });
  // Operators must stop the original caller and independently verify provider state before resolving a claim.
  router.get('/:id/recipients/:phone/outcome-label-claim', async (req, res, next) => {
    try {
      if (!(await storage.getCampaign(req.params.id))) return res.sendStatus(404);
      if (!storage.getOutcomeLabelClaim) return res.sendStatus(503);
      const claim = await storage.getOutcomeLabelClaim(req.params.id, req.params.phone);
      if (!claim) return res.sendStatus(404);
      return res.json({ ...claim, claimId: outcomeLabelClaimId(claim) });
    } catch (error) {
      next(error);
    }
  });
  router.post('/:id/recipients/:phone/outcome-label-claim/resolve', async (req, res, next) => {
    try {
      if (!(await storage.getCampaign(req.params.id))) return res.sendStatus(404);
      const body: unknown = req.body;
      if (
        !object(body) ||
        !string(body.claimId) ||
        !string(body.outcomeId) ||
        !string(body.operator) ||
        !string(body.evidence) ||
        body.callersStopped !== true ||
        (body.resolution !== 'applied' && body.resolution !== 'retryable')
      )
        return res.sendStatus(400);
      const { claimId, outcomeId, operator, evidence, resolution } = body;
      if (!storage.withOutcomeLock) return res.sendStatus(503);
      const result = await storage.withOutcomeLock(req.params.id, req.params.phone, async (locked) => {
        if (
          !locked.getOutcomeLabelClaim ||
          !locked.releaseOutcomeLabel ||
          !locked.appendOutcome ||
          !locked.recordOutcomeLabelResolution
        )
          return { code: 503 as const };
        const claim = await locked.getOutcomeLabelClaim(req.params.id, req.params.phone);
        if (!claim || outcomeLabelClaimId(claim) !== claimId || claim.change.id !== outcomeId)
          return { code: 409 as const };
        if (
          resolution === 'applied' &&
          ((claim.addLabelId && body.verifiedAdd !== true) || (claim.removeLabelId && body.verifiedRemove !== true))
        )
          return { code: 400 as const };
        if (resolution === 'retryable' && body.verifiedNoActionsApplied !== true) return { code: 400 as const };
        const change = resolution === 'applied' ? await locked.appendOutcome(claim.change) : undefined;
        await locked.recordOutcomeLabelResolution(req.params.id, {
          claimId,
          outcomeId,
          phone: req.params.phone,
          resolution,
          operator,
          evidence,
          resolvedAt: new Date().toISOString(),
        });
        if (!(await locked.releaseOutcomeLabel(req.params.id, req.params.phone, outcomeId, claimId)))
          throw new Error('Campaign outcome label claim release failed');
        return { code: 200 as const, resolution, change };
      });
      return result.code === 200 ? res.json(result) : res.sendStatus(result.code);
    } catch (error) {
      next(error);
    }
  });
  // Backward-compatible endpoint for older managers. A received reply is a
  // neutral read projection, not an operator outcome or a provider label.
  router.post('/:id/replies/initialize-outcomes', async (req, res, next) => {
    try {
      if (!(await storage.getCampaign(req.params.id))) return res.status(404).json({ message: 'Campaign not found' });
      return res.sendStatus(204);
    } catch (error) {
      next(error);
    }
  });
  router.get('/:id/replies', async (req, res, next) => {
    try {
      const id = req.params.id;
      const campaign = await storage.getCampaign(id);
      if (!campaign) return res.status(404).json({ message: 'Campaign not found' });
      const statuses = effectiveOutcomeStatuses(campaign);
      const sends = (await storage.listSends(id)).filter(confirmedSend);
      const replies = await storage.listReplies(id);
      const people = new Map((await storage.listRecipients(id)).map((person) => [person.phone, person]));
      const names = new Map<string, string[]>();
      const activity = new Map<string, string>();
      // A tag belongs only to the independently attributed sending instance.
      // Global suppression remains a separate recipient-wide fact.
      const optOutTags = new Map<string, ReadonlySet<string>>();
      await Promise.all(
        [...new Set(sends.map((send) => send.instanceId))].map(async (instanceId) => {
          optOutTags.set(
            instanceId,
            projectCampaignOptOutTag(instanceId, await storage.listOptOutEvidence(instanceId)),
          );
        }),
      );
      for (let offset = 0; offset < sends.length; offset += 10) {
        await Promise.all(
          sends.slice(offset, offset + 10).map(async (send) => {
            const key = `${send.instanceId}:${send.phone}`;
            const [fields, lastInboundAt] = await Promise.all([
              source
                .variablesFor?.(send.phone, send.instanceId, send.language, people.get(send.phone)?.timezone)
                .catch(() => undefined),
              // Existing core engagement covers historical, delayed and non-exclusively attributed replies.
              source.lastInboundAt?.(send.phone, send.instanceId).catch(() => undefined),
            ]);
            const aliases = [fields?.['contact.pushName'], fields?.['chat.name'], fields?.['contact.username']]
              .map((value) => value?.trim())
              .filter((value): value is string => Boolean(value));
            if (aliases.length) names.set(key, aliases);
            if (validInstant(lastInboundAt) !== undefined) activity.set(key, lastInboundAt!);
          }),
        );
      }
      const conversations = await Promise.all(
        sends.map(async (send) => {
          const key = `${send.instanceId}:${send.phone}`;
          const effective = effectiveCampaignOutcome((await storage.listOutcomes?.(id, send.phone)) ?? []);
          const outcomeStatusId = effective.current?.statusId ?? null;
          const conversationReplies = replies
            .filter((reply) => reply.phone === send.phone && reply.instanceId === send.instanceId)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
          const replyEvidence = campaignReplyEvidence(send, conversationReplies, activity.get(key));
          return {
            campaignId: id,
            phone: send.phone,
            instanceId: send.instanceId,
            historyUrl: `/campaigns/${encodeURIComponent(id)}/replies/${encodeURIComponent(send.phone)}/history`,
            language: send.language,
            name:
              names.get(`${send.instanceId}:${send.phone}`)?.[0] ??
              (people.get(send.phone)?.variableOrigins?.['contact.pushName'] === 'database'
                ? (people.get(send.phone)?.variables?.['contact.pushName'] ?? null)
                : null),
            searchNames: [
              ...new Set([
                ...(names.get(`${send.instanceId}:${send.phone}`) ?? []),
                ...['name', 'full_name', 'first_name', 'last_name', 'firstName', 'lastName']
                  .map((key) => people.get(send.phone)?.variables?.[key]?.trim())
                  .filter((value): value is string => Boolean(value)),
              ]),
            ],
            outcomeStatusId,
            outcomeStatusName: statuses.find((status) => status.id === outcomeStatusId)?.name ?? null,
            outcomeStatusSource: effective.source,
            outcomeLabelPending: Boolean(await storage.getOutcomeLabelClaim?.(id, send.phone)),
            optedOut: Boolean(await storage.getOptOut(send.phone)),
            optOutTagApplied: optOutTags.get(send.instanceId)?.has(send.phone) === true,
            replied: replyEvidence !== null,
            replyEvidence,
            replies: conversationReplies,
          };
        }),
      );
      return res.json({ conversations });
    } catch (error) {
      next(error);
    }
  });
  router.get('/:id/replies/:phone/history', async (req, res, next) => {
    try {
      if (!(await storage.getCampaign(req.params.id))) return res.status(404).json({ message: 'Campaign not found' });
      const phone = req.params.phone;
      if (!/^\+[1-9][0-9]{1,14}$/.test(phone)) return res.status(400).json({ message: 'Invalid phone' });
      const sends = (await storage.listSends(req.params.id)).filter((row) => row.phone === phone && confirmedSend(row));
      if (sends.length !== 1) return res.status(404).json({ message: 'Campaign conversation not found' });
      if (!threadReader) return res.status(503).json({ message: 'Campaign history unavailable' });
      const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        (req.query.cursor !== undefined && (typeof req.query.cursor !== 'string' || req.query.cursor.length > 1024))
      )
        return res.status(400).json({ message: 'Invalid pagination' });
      try {
        return res.json(
          await threadReader(
            sends[0].instanceId,
            phone,
            sends[0].messageId!,
            limit,
            req.query.cursor as string | undefined,
          ),
        );
      } catch (error) {
        if (error instanceof Error && error.message === 'Invalid thread cursor')
          return res.status(400).json({ message: error.message });
        throw error;
      }
    } catch (error) {
      next(error);
    }
  });
  router.post('/:id/replies', async (req, res, next) => {
    try {
      const id = req.params.id;
      if (!(await storage.getCampaign(id)))
        return res.status(404).json({ code: 'campaign_reply_campaign_not_found', message: 'Campaign not found' });
      const body: unknown = req.body;
      if (!object(body) || !string(body.phone) || !string(body.text) || !/^\+[1-9][0-9]{1,14}$/.test(body.phone)) {
        return res.status(400).json({ code: 'campaign_reply_invalid', message: 'Invalid reply' });
      }
      const { phone, text } = body;
      const sends = (await storage.listSends(id)).filter((row) => row.phone === phone && confirmedSend(row));
      if (sends.length !== 1)
        return res
          .status(404)
          .json({ code: 'campaign_reply_conversation_not_found', message: 'Campaign conversation not found' });
      const original = sends[0];
      if (body.instanceId !== undefined && body.instanceId !== original.instanceId) {
        return res
          .status(403)
          .json({ code: 'campaign_reply_wrong_sender', message: 'Reply must use the original sending number' });
      }
      if (await storage.getOptOut(phone))
        return res.status(409).json({ code: 'campaign_reply_opted_out', message: 'Recipient opted out' });
      if (!replyTransport)
        return res.status(503).json({
          code: 'campaign_reply_transport_unavailable',
          message: 'Campaign reply transport unavailable',
          retryable: true,
        });
      const { messageId } = await replyTransport.send(original.instanceId, phone, text);
      const reply: CampaignReply = {
        id: randomUUID(),
        campaignId: id,
        phone,
        instanceId: original.instanceId,
        messageId,
        direction: 'outbound',
        text,
        createdAt: new Date().toISOString(),
      };
      // The provider already acknowledged this transport. A failed or duplicate
      // local history write is not evidence that the reply was not sent.
      let recorded = false;
      try {
        recorded = await storage.saveReply(reply);
      } catch {
        // Keep the accepted provider ID available for reconciliation; never retry the send here.
      }
      if (!recorded) {
        // A provider acknowledgement can be repeated, or a committed insert can
        // lose its local receipt. Reuse only the one exact stored outbound row.
        // This reconciles the ledger; it never invokes transport or writes again.
        try {
          const matching = (await storage.listReplies(id)).filter(
            (row) => row.campaignId === id && row.instanceId === original.instanceId && row.messageId === messageId,
          );
          const existing = matching.length === 1 ? matching[0] : undefined;
          if (
            existing &&
            existing.direction === 'outbound' &&
            existing.phone === phone &&
            existing.text === text &&
            string(existing.id) &&
            validInstant(existing.createdAt) !== undefined
          )
            return res.status(201).json({
              id: existing.id,
              campaignId: existing.campaignId,
              phone: existing.phone,
              instanceId: existing.instanceId,
              messageId: existing.messageId,
              direction: existing.direction,
              text: existing.text,
              createdAt: existing.createdAt,
            });
        } catch {
          // A failed readback is not proof of no delivery; retain the explicit uncertainty.
        }
        return res.status(409).json({
          code: 'campaign_reply_history_unconfirmed',
          message:
            'Reply accepted by the provider, but local history could not be confirmed. Reconcile before any retry.',
          providerAccepted: true,
          messageId,
          retryable: false,
        });
      }
      return res.status(201).json(reply);
    } catch (error) {
      if (error instanceof CampaignReplyTransportError)
        return res.status(error.status).json({
          code: error.code,
          message: error.message,
          retryable: error.retryable,
          ...(error.code === 'campaign_reply_unexpected_queue'
            ? { queued: true, ...(error.queueId ? { queueId: error.queueId } : {}) }
            : {}),
        });
      next(error);
    }
  });
  router.get('/:id/preview', async (req, res, next) => {
    try {
      const campaign = await storage.getCampaign(req.params.id);
      if (!campaign) return res.status(404).json({ message: 'Campaign not found' });
      const hasMedia = campaignHasMedia(campaign);
      if (hasMedia) {
        const media = await validateDefinitionMedia(campaign);
        if (media === 'unavailable') return res.status(503).json({ message: 'Campaign media storage unavailable' });
        if (media === 'invalid')
          return res
            .status(409)
            .json({ message: 'Invalid campaign media reference', reason: 'invalid_media_reference' });
      }
      const mediaPreviewIssues: Array<{ phone: string; language: string; reason: 'invalid_media_caption' }> = [];
      const snapshot = await source.snapshot(campaign);
      const state = await storage.getLifecycle(campaign.id);
      if (state !== 'draft')
        snapshot.senders = snapshot.senders.map((sender) => ({
          ...sender,
          enrollmentPending: !campaign.enrolledInstanceIds?.includes(sender.id),
        }));
      const recipients = [...(await storage.listRecipients(campaign.id)), ...snapshot.recipients];
      if (campaign.cooldownDays > 0 && !storage.listCampaigns) return res.sendStatus(503);
      const otherCampaigns =
        campaign.cooldownDays > 0 ? (await storage.listCampaigns!()).filter((row) => row.id !== campaign.id) : [];
      const prior = latestPriorCampaignTimes(
        campaign.id,
        (await Promise.all(otherCampaigns.map((row) => storage.listSends(row.id)))).flat(),
      );
      const contexts = new Map(snapshot.contexts);
      for (const recipient of recipients) {
        const context = {
          ...resolveRecipientHints(
            recipient.phone,
            contexts.get(recipient.phone) ??
              (source.contextFor ? await source.contextFor(recipient.phone) : { region: '' }),
          ),
        };
        const lastCampaignAt = prior.get(recipient.phone);
        if (lastCampaignAt) context.lastCampaignAt = lastCampaignAt;
        if (await storage.getOptOut(recipient.phone)) context.optedOut = true;
        contexts.set(recipient.phone, context);
      }
      const now = new Date();
      const processedPhones = new Set(
        (await storage.listSends(campaign.id)).filter((send) => send.state !== 'released').map((send) => send.phone),
      );
      const plan = planCampaignWithQuota(campaign, recipients, contexts, snapshot.senders, now, processedPhones);
      const assignments = plan.assignments.map((assignment) => {
        const previousInstanceId = contexts.get(assignment.phone)?.previousInstanceId ?? null;
        return {
          ...assignment,
          previousInstanceId,
          sticky: previousInstanceId !== null,
          stickinessSatisfied:
            previousInstanceId !== null && 'instanceId' in assignment && assignment.instanceId === previousInstanceId,
        };
      });
      const variableSources: Record<
        string,
        {
          custom: number;
          database: number;
          default: number;
          unknownStored: number;
          missing: number;
          unassigned: number;
        }
      > = Object.create(null);
      for (const name of campaignVariableNames(campaign).filter(isAllowedCampaignVariable))
        variableSources[name] = { custom: 0, database: 0, default: 0, unknownStored: 0, missing: 0, unassigned: 0 };
      const audience = new Map(selectAudience(campaign, recipients).map((row) => [row.phone, row]));
      // Bound concurrent core reads; preview never reserves recipients or sender capacity.
      for (let offset = 0; offset < assignments.length; offset += 10) {
        await Promise.all(
          assignments.slice(offset, offset + 10).map(async (assignment) => {
            const person = audience.get(assignment.phone)!;
            if (!('instanceId' in assignment)) {
              for (const name of Object.keys(variableSources)) variableSources[name].unassigned++;
              return;
            }
            const database =
              source.variablesFor && Object.keys(variableSources).length
                ? await source.variablesFor(person.phone, assignment.instanceId, assignment.language, person.timezone)
                : {};
            const resolved = resolveCampaignVariables(campaign, person, database, {
              region: contexts.get(person.phone)?.region,
              senderName: snapshot.senders.find((sender) => sender.id === assignment.instanceId)?.name,
            });
            assignment.template = renderCampaignTemplate(
              campaign,
              {
                ...person,
                variables: { ...person.variables, ...resolved.values },
                variableOrigins: Object.fromEntries(
                  Object.entries(resolved.sources).filter(([, origin]) => origin !== 'missing'),
                ) as CampaignRecipient['variableOrigins'],
              },
              assignment.language,
            );
            if (assignment.template.media && !validRenderedCampaignMediaCaption(assignment.template.text))
              mediaPreviewIssues.push({
                phone: assignment.phone,
                language: assignment.language,
                reason: 'invalid_media_caption',
              });
            for (const [name, origin] of Object.entries(resolved.sources)) variableSources[name][origin]++;
          }),
        );
      }
      return res.json({
        ...(hasMedia
          ? {
              mediaDispatchAvailable: await mediaDispatchAvailable(),
              mediaPreviewIssues: mediaPreviewIssues.sort((a, b) => a.phone.localeCompare(b.phone)),
            }
          : {}),
        variableSources,
        asOf: now.toISOString(),
        recipientCount: assignments.length,
        assignedCount: assignments.filter((assignment) => 'instanceId' in assignment).length,
        numbers: plan.numbers,
        duration: forecastCampaignDuration(campaign, recipients, contexts, snapshot.senders, assignments, now),
        assignments,
      });
    } catch (error) {
      next(error);
    }
  });
  return router;
}
