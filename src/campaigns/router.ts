import { randomUUID } from 'node:crypto';

import { RequestHandler, Router } from 'express';

import { planCampaign, RecipientContext, SenderSnapshot } from './distribution';
import { CampaignCommand, CampaignState, nextCampaignState } from './lifecycle';
import { CampaignDefinition, CampaignRecipient } from './model';
import { resolveRecipientHints } from './planning-source';
import { CampaignStorage } from './storage';

export interface CampaignPlanningSource {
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
const dictionary = (value: unknown) => object(value) && Object.values(value).every((item) => typeof item === 'string');
const nonnegative = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function validDefinition(value: unknown): value is Omit<CampaignDefinition, 'id'> {
  if (!object(value) || !string(value.name) || !string(value.fallbackLanguage)) return false;
  const { audience, templates, variableDefaults, participatingInstances, routingRules, optOutKeywords } = value;
  if (!object(audience) || !strings(audience.sources) || !audience.sources.length) return false;
  if (!audience.sources.every((source) => source === 'imported' || source === 'contacts')) return false;
  if (audience.combine !== 'AND' && audience.combine !== 'OR') return false;
  if (!object(templates) || !Object.prototype.hasOwnProperty.call(templates, value.fallbackLanguage)) return false;
  if (
    !Object.values(templates).every((template) => {
      if (!object(template) || !string(template.text)) return false;
      return (
        template.buttons === undefined ||
        (Array.isArray(template.buttons) &&
          template.buttons.every((button) => object(button) && string(button.id) && string(button.label)))
      );
    })
  )
    return false;
  if (!dictionary(variableDefaults)) return false;
  if (participatingInstances !== 'all' && !strings(participatingInstances)) return false;
  if (!nonnegative(value.defaultDailyCap) || !nonnegative(value.cooldownDays)) return false;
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
  return object(optOutKeywords) && Object.values(optOutKeywords).every(strings);
}

/** Mount only behind the Evo global API-key guard, not an instance-scoped credential. */
export function createCampaignRouter(
  storage: CampaignStorage & {
    startIdempotent?(id: string, key: string): Promise<'started' | 'missing' | 'conflict'>;
    getLifecycle?(id: string): Promise<CampaignState | undefined>;
    transitionLifecycle?(id: string, expected: CampaignState, command: CampaignCommand): Promise<boolean>;
  },
  source: CampaignPlanningSource,
  auth: RequestHandler,
) {
  const router = Router();
  router.use(auth);
  router.post('/create', async (req, res, next) => {
    try {
      if (!validDefinition(req.body)) return res.status(400).json({ message: 'Invalid campaign definition' });
      const definition: CampaignDefinition = { ...req.body, id: randomUUID() };
      await storage.saveCampaign(definition);
      return res.status(201).json(definition);
    } catch (error) {
      next(error);
    }
  });
  router.get('/:id', async (req, res, next) => {
    try {
      const campaign = await storage.getCampaign(req.params.id);
      if (!campaign) return res.status(404).json({ message: 'Campaign not found' });
      return res.json(campaign);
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
  for (const command of ['start', 'pause', 'resume', 'cancel'] as const) {
    router.post(`/:id/${command}`, async (req, res, next) => {
      try {
        if (!storage.getLifecycle || !storage.transitionLifecycle) {
          return res.status(503).json({ message: 'Campaign lifecycle storage unavailable' });
        }
        const id = req.params.id;
        const key = req.get('Idempotency-Key');
        if (command === 'start' && key !== undefined) {
          if (!key.trim() || key.length > 255) return res.status(400).json({ message: 'Invalid idempotency key' });
          if (!storage.startIdempotent) return res.status(503).json({ message: 'Idempotent start unavailable' });
          const result = await storage.startIdempotent(id, key);
          if (result === 'missing') return res.status(404).json({ message: 'Campaign not found' });
          if (result === 'conflict') return res.status(409).json({ message: 'Invalid lifecycle transition' });
          return res.json({ campaignId: id, state: 'running' });
        }
        const state = await storage.getLifecycle(id);
        if (!state) return res.status(404).json({ message: 'Campaign not found' });
        const target = nextCampaignState(state, command);
        if (!target) return res.status(409).json({ message: 'Invalid lifecycle transition', state });
        if (!(await storage.transitionLifecycle(id, state, command))) {
          return res.status(409).json({ message: 'Campaign state changed concurrently' });
        }
        return res.json({ campaignId: id, state: target });
      } catch (error) {
        next(error);
      }
    });
  }
  router.get('/:id/preview', async (req, res, next) => {
    try {
      const campaign = await storage.getCampaign(req.params.id);
      if (!campaign) return res.status(404).json({ message: 'Campaign not found' });
      const snapshot = await source.snapshot(campaign);
      const recipients = [...(await storage.listRecipients(campaign.id)), ...snapshot.recipients];
      const contexts = new Map(snapshot.contexts);
      for (const recipient of recipients) {
        const context = resolveRecipientHints(recipient.phone, contexts.get(recipient.phone) ?? { region: '' });
        if (await storage.getOptOut(recipient.phone)) context.optedOut = true;
        contexts.set(recipient.phone, context);
      }
      const now = new Date();
      return res.json({
        asOf: now.toISOString(),
        assignments: planCampaign(campaign, recipients, contexts, snapshot.senders, now),
      });
    } catch (error) {
      next(error);
    }
  });
  return router;
}
