import { classifyOutreachRecipient } from '../utils/outreach-classification';
import { numberCapWithWarmup, OutreachWarmup, warmupCap } from '../utils/outreach-warmup';
import { validCampaignQuickReplies } from './interactive-template';
import { validCampaignTemplateMedia, validRenderedCampaignMediaCaption } from './media';
import { CampaignDefinition, CampaignRecipient, CampaignSendRecord, CampaignTemplate } from './model';
import {
  appendOptOutLine,
  optOutLine,
  safeRenderedOptOutLine,
  standardOptOutLine,
  validStoredOptOutLine,
} from './opt-out-lines';
import { isAllowedCampaignVariable, isContextOnlyVariable } from './variable-fields';

export interface SenderSnapshot {
  id: string;
  name?: string;
  connected: boolean;
  campaignsAllowed: boolean;
  safetyDisabled?: boolean;
  warmupMissing?: boolean;
  enrollmentPending?: boolean;
  senderPaused?: boolean;
  region: string;
  languages: readonly string[];
  privateDailyCap?: number;
  numberHourlyCap?: number;
  hourlyUsed?: number;
  usedToday: number;
  dormantAfterDays?: number;
  warmup?: OutreachWarmup;
}

export interface RecipientContext {
  region: string;
  previousInstanceId?: string;
  previousLanguage?: string;
  countryLanguage?: string;
  optedOut?: boolean;
  lastCampaignAt?: string;
  engagementByInstance?: Readonly<
    Record<string, { lastInboundAt?: string; lastOutreachAt?: string; pendingCold?: boolean }>
  >;
}

/** An active reply or a cold recipient already counted in the rolling day consumes no new slot. */
export function outreachCategory(sender: SenderSnapshot, context: RecipientContext, now: Date) {
  const relationship = context.engagementByInstance?.[sender.id];
  const inbound = relationship?.lastInboundAt ? new Date(relationship.lastInboundAt) : undefined;
  return classifyOutreachRecipient(true, inbound, now, sender.dormantAfterDays ?? 180);
}

export function consumesColdOpening(sender: SenderSnapshot, context: RecipientContext, now: Date): boolean {
  const relationship = context.engagementByInstance?.[sender.id];
  const category = outreachCategory(sender, context, now);
  if (category === 'ENGAGED' || relationship?.pendingCold) return false;
  const lastOutreach = relationship?.lastOutreachAt ? Date.parse(relationship.lastOutreachAt) : NaN;
  return !Number.isFinite(lastOutreach) || lastOutreach < now.getTime() - 86_400_000;
}

export type Assignment = { instanceId: string; language: string; template: CampaignTemplate } | { excluded: string };

/** Match dispatch cooldown semantics: other campaigns' non-released, non-failed attempts count. */
export function latestPriorCampaignTimes(campaignId: string, sends: readonly CampaignSendRecord[]) {
  const latest = new Map<string, string>();
  for (const send of sends) {
    if (send.campaignId === campaignId || send.state === 'released' || send.state === 'failed') continue;
    if (!latest.has(send.phone) || send.updatedAt > latest.get(send.phone)!) latest.set(send.phone, send.updatedAt);
  }
  return latest;
}

export function effectiveColdCap(campaign: CampaignDefinition, sender: SenderSnapshot, now: Date): number {
  const numberCap = numberCapWithWarmup(sender.privateDailyCap, sender.warmup, now);
  const campaignCap = numberCapWithWarmup(campaign.defaultDailyCap, campaign.warmup, now)!;
  return Math.min(numberCap ?? campaignCap, campaignCap);
}

type PreviewBlocker = {
  tier: 'global' | 'campaign' | 'number' | 'availability';
  reason: string;
  instanceId?: string;
  dimension?: 'region' | 'language';
};

function recipientLanguage(campaign: CampaignDefinition, recipient: CampaignRecipient, context: RecipientContext) {
  return [
    recipient.explicitLanguage,
    context.previousLanguage,
    context.countryLanguage,
    campaign.fallbackLanguage,
  ].find((candidate) => candidate && Object.prototype.hasOwnProperty.call(campaign.templates, candidate));
}

/** Use the same hard eligibility checks for selection and preview explanations. */
function senderBlockers(
  campaign: CampaignDefinition,
  context: RecipientContext,
  sender: SenderSnapshot,
  language: string,
  now: Date,
): PreviewBlocker[] {
  const blockers: PreviewBlocker[] = [];
  const add = (tier: PreviewBlocker['tier'], reason: string, dimension?: PreviewBlocker['dimension']) =>
    blockers.push({ tier, reason, instanceId: sender.id, ...(dimension ? { dimension } : {}) });
  if (!sender.connected) add('availability', 'disconnected');
  if (!sender.campaignsAllowed && !sender.safetyDisabled && !sender.warmupMissing) add('number', 'campaigns_forbidden');
  if (sender.safetyDisabled) add('number', 'safety_tracking_disabled');
  if (sender.warmupMissing) add('number', 'campaign_warmup_required');
  if (sender.enrollmentPending) add('number', 'sender_enrollment_required');
  if (sender.senderPaused) add('number', 'sender_opt_out_paused');
  if (campaign.participatingInstances !== 'all' && !campaign.participatingInstances.includes(sender.id))
    add('campaign', 'number_not_selected');
  if (consumesColdOpening(sender, context, now)) {
    const numberCap = numberCapWithWarmup(sender.privateDailyCap, sender.warmup, now);
    if (numberCap !== undefined && sender.usedToday >= numberCap) add('number', 'cold_opening_cap');
    if (sender.usedToday >= numberCapWithWarmup(campaign.defaultDailyCap, campaign.warmup, now)!)
      add('campaign', 'cold_opening_cap');
  }
  for (const rule of campaign.routingRules) {
    const recipientValue = rule.dimension === 'region' ? context.region : language;
    const matches =
      rule.dimension === 'region' ? sender.region === rule.senderValue : sender.languages.includes(rule.senderValue);
    if (rule.enforcement === 'mandatory' && rule.recipientValue === recipientValue && !matches)
      add('campaign', 'mandatory_routing', rule.dimension);
  }
  return blockers;
}

export function selectAudience(campaign: CampaignDefinition, recipients: readonly CampaignRecipient[]) {
  const sources = [...new Set(campaign.audience.sources)];
  const unique = new Map<string, CampaignRecipient>();
  for (const recipient of recipients) {
    if (recipient.campaignId !== campaign.id) continue;
    const previous = unique.get(recipient.phone);
    unique.set(recipient.phone, {
      ...previous,
      ...recipient,
      ...(recipient.location === null && previous?.location ? { location: previous.location } : {}),
      ...(previous?.timezoneSource === 'provided' && recipient.timezoneSource !== 'provided'
        ? { timezone: previous.timezone, timezoneSource: previous.timezoneSource }
        : {}),
      sources: [...new Set([...(previous?.sources ?? []), ...recipient.sources])],
      variables: { ...previous?.variables, ...recipient.variables },
      variableOrigins: { ...previous?.variableOrigins, ...recipient.variableOrigins },
    });
  }
  return [...unique.values()].filter((recipient) => {
    if (!sources.length) return false;
    const matches = (source: CampaignRecipient['sources'][number]) => recipient.sources.includes(source);
    return campaign.audience.combine === 'AND' ? sources.every(matches) : sources.some(matches);
  });
}

/** Resolve missing configured defaults without changing explicit nonblank values. */
export function resolveVariableDefaults(campaign: CampaignDefinition, recipient: CampaignRecipient) {
  return Object.fromEntries(
    Object.entries(campaign.variableDefaults).map(([name, fallback]) => [
      name,
      Object.prototype.hasOwnProperty.call(recipient.variables, name) && recipient.variables[name]?.trim()
        ? recipient.variables[name]
        : fallback,
    ]),
  );
}

export function assignRecipient(
  campaign: CampaignDefinition,
  recipient: CampaignRecipient,
  context: RecipientContext,
  senders: readonly SenderSnapshot[],
  now: Date,
): Assignment {
  if (context.optedOut) return { excluded: 'opted_out' };
  if (context.lastCampaignAt && now.getTime() - Date.parse(context.lastCampaignAt) < campaign.cooldownDays * 86400000)
    return { excluded: 'cooldown' };
  const language = recipientLanguage(campaign, recipient, context);
  if (!language) return { excluded: 'missing_template' };
  if (!validStoredOptOutLine(campaign, language)) return { excluded: 'invalid_opt_out_line' };
  if (!validCampaignTemplateMedia(campaign.templates[language])) return { excluded: 'invalid_media_reference' };
  const cap = (sender: SenderSnapshot) => effectiveColdCap(campaign, sender, now);
  const rules = campaign.routingRules.filter(
    (rule) => rule.recipientValue === (rule.dimension === 'region' ? context.region : language),
  );
  const matches = (sender: SenderSnapshot, rule: (typeof rules)[number]) =>
    rule.dimension === 'region' ? sender.region === rule.senderValue : sender.languages.includes(rule.senderValue);
  const eligible = senders.filter((sender) => senderBlockers(campaign, context, sender, language, now).length === 0);
  const score = (sender: SenderSnapshot) =>
    rules.filter((rule) => rule.enforcement === 'prefer' && matches(sender, rule)).length;
  const selected = context.previousInstanceId
    ? eligible.find((sender) => sender.id === context.previousInstanceId)
    : eligible.sort(
        (a, b) =>
          score(b) - score(a) ||
          Number(b.region === context.region) - Number(a.region === context.region) ||
          Number(b.languages.includes(language)) - Number(a.languages.includes(language)) ||
          a.usedToday / Math.max(1, cap(a)) - b.usedToday / Math.max(1, cap(b)) ||
          a.id.localeCompare(b.id),
      )[0];
  if (!selected) return { excluded: context.previousInstanceId ? 'sticky_sender_unavailable' : 'no_eligible_sender' };
  if (!validCampaignQuickReplies(campaign.templates[language])) return { excluded: 'invalid_quick_replies' };
  const template = renderCampaignTemplate(campaign, recipient, language);
  if (template.media && !validRenderedCampaignMediaCaption(template.text)) return { excluded: 'invalid_media_caption' };
  if (!validCampaignQuickReplies(template)) return { excluded: 'invalid_quick_replies' };
  return { instanceId: selected.id, language, template };
}

export function renderCampaignTemplate(
  campaign: CampaignDefinition,
  recipient: CampaignRecipient,
  language: string,
): CampaignTemplate & { optOutLine: string } {
  const template = campaign.templates[language];
  const render = (text: string) =>
    text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, name: string) => {
      if (!isAllowedCampaignVariable(name)) return '';
      const value = Object.prototype.hasOwnProperty.call(recipient.variables, name) ? recipient.variables[name] : '';
      if (isContextOnlyVariable(name))
        return recipient.variableOrigins?.[name] === 'database' && value?.trim() ? value : '';
      return value?.trim()
        ? value
        : Object.prototype.hasOwnProperty.call(campaign.variableDefaults, name)
          ? campaign.variableDefaults[name]
          : '';
    });
  const renderedLine = render(optOutLine(campaign, language))
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .trim();
  const line = safeRenderedOptOutLine(campaign, language, renderedLine);
  const text = appendOptOutLine(render(template.text), line, renderedLine === line ? undefined : renderedLine, [
    standardOptOutLine(campaign, language),
  ]);
  if (template.type !== undefined && template.type !== 'text') {
    // Media descriptors are sealed; captions render once per recipient, never re-upload or fall back to text.
    return { text, optOutLine: line, type: template.type, media: template.media };
  }
  return {
    text,
    optOutLine: line,
    ...(template.linkPreview === undefined ? {} : { linkPreview: template.linkPreview }),
    ...(template.buttons
      ? { buttons: template.buttons.map((button) => ({ ...button, label: render(button.label) })) }
      : {}),
    ...(template.list
      ? {
          list: {
            ...template.list,
            title: render(template.list.title),
            buttonText: render(template.list.buttonText),
            sections: template.list.sections.map((section) => ({
              ...section,
              title: render(section.title),
              rows: section.rows.map((row) => ({
                ...row,
                title: render(row.title),
                ...(row.description === undefined ? {} : { description: render(row.description) }),
              })),
            })),
          },
        }
      : {}),
  };
}

/** Pure preview: only local copies of counters are updated. */
export function planCampaign(
  campaign: CampaignDefinition,
  recipients: readonly CampaignRecipient[],
  contexts: ReadonlyMap<string, RecipientContext>,
  senders: readonly SenderSnapshot[],
  now: Date,
) {
  return planCampaignWithQuota(campaign, recipients, contexts, senders, now).assignments;
}

/** Planning uses a snapshot only: projected cold openings never reserve production capacity. */
export function planCampaignWithQuota(
  campaign: CampaignDefinition,
  recipients: readonly CampaignRecipient[],
  contexts: ReadonlyMap<string, RecipientContext>,
  senders: readonly SenderSnapshot[],
  now: Date,
  processedPhones: ReadonlySet<string> = new Set(),
) {
  const snapshot = senders.map((sender) => ({ ...sender }));
  const breakdowns = new Map<string, Map<string, { language: string; region: string | null; recipients: number }>>();
  const assignments = selectAudience(campaign, recipients).map((recipient) => {
    if (processedPhones.has(recipient.phone))
      return {
        phone: recipient.phone,
        excluded: 'already_processed',
        capBlocks: [],
        blockers: [{ tier: 'campaign', reason: 'already_processed' }],
      };
    const context = contexts.get(recipient.phone) ?? { region: '' };
    const assignment = assignRecipient(campaign, recipient, context, snapshot, now);
    const assignedSender =
      'instanceId' in assignment ? snapshot.find((candidate) => candidate.id === assignment.instanceId) : undefined;
    const category = assignedSender ? outreachCategory(assignedSender, context, now) : undefined;
    if ('instanceId' in assignment) {
      const region = context.region || null;
      const entries = breakdowns.get(assignment.instanceId) ?? new Map();
      const key = JSON.stringify([assignment.language, region]);
      const entry = entries.get(key) ?? { language: assignment.language, region, recipients: 0 };
      entry.recipients++;
      entries.set(key, entry);
      breakdowns.set(assignment.instanceId, entries);
      const sender = snapshot.find((candidate) => candidate.id === assignment.instanceId);
      if (sender && consumesColdOpening(sender, context, now)) sender.usedToday++;
    }
    const capBlocks =
      'excluded' in assignment && ['no_eligible_sender', 'sticky_sender_unavailable'].includes(assignment.excluded)
        ? snapshot
            .filter(
              (sender) =>
                sender.connected &&
                sender.campaignsAllowed &&
                (campaign.participatingInstances === 'all' || campaign.participatingInstances.includes(sender.id)) &&
                (!context.previousInstanceId || context.previousInstanceId === sender.id) &&
                consumesColdOpening(sender, context, now) &&
                sender.usedToday >= effectiveColdCap(campaign, sender, now),
            )
            .map((sender) => ({
              instanceId: sender.id,
              category: outreachCategory(sender, context, now),
              tiers: [
                ...(numberCapWithWarmup(sender.privateDailyCap, sender.warmup, now) !== undefined &&
                sender.usedToday >= numberCapWithWarmup(sender.privateDailyCap, sender.warmup, now)!
                  ? ['number']
                  : []),
                ...(sender.usedToday >= numberCapWithWarmup(campaign.defaultDailyCap, campaign.warmup, now)!
                  ? ['campaign']
                  : []),
              ],
            }))
        : [];
    let blockers: PreviewBlocker[] = [];
    if ('excluded' in assignment) {
      const { excluded } = assignment;
      if (excluded === 'opted_out') blockers = [{ tier: 'global', reason: excluded }];
      else if (
        [
          'cooldown',
          'missing_template',
          'invalid_media_reference',
          'invalid_media_caption',
          'invalid_quick_replies',
        ].includes(excluded)
      )
        blockers = [{ tier: 'campaign', reason: excluded }];
      else {
        const candidates = context.previousInstanceId
          ? snapshot.filter((sender) => sender.id === context.previousInstanceId)
          : snapshot;
        const language = recipientLanguage(campaign, recipient, context);
        blockers = language
          ? candidates.flatMap((sender) => senderBlockers(campaign, context, sender, language, now))
          : [];
        if (!candidates.length)
          blockers = [
            {
              tier: 'availability',
              reason: context.previousInstanceId ? 'sticky_sender_unavailable' : 'no_senders',
              ...(context.previousInstanceId ? { instanceId: context.previousInstanceId } : {}),
            },
          ];
      }
    }
    return {
      phone: recipient.phone,
      country: recipient.country ?? null,
      timezone: recipient.timezone ?? null,
      timezoneSource: recipient.timezoneSource ?? 'unknown',
      sendBlockers: [
        ...(!recipient.timezone ? ['timezone_unknown'] : []),
        ...(!recipient.location ? ['coordinates_missing'] : []),
      ],
      ...assignment,
      ...(category ? { outreachCategory: category } : {}),
      capBlocks,
      ...('excluded' in assignment ? { blockers } : {}),
    };
  });
  return {
    assignments,
    numbers: snapshot
      .filter(
        (sender) =>
          !sender.safetyDisabled && !sender.senderPaused && !sender.warmupMissing && !sender.enrollmentPending,
      )
      .map((sender) => {
        const used = senders.find((entry) => entry.id === sender.id)!.usedToday;
        const effectiveCap = effectiveColdCap(campaign, sender, now);
        const breakdown = [...(breakdowns.get(sender.id)?.values() ?? [])].sort(
          (a, b) => a.language.localeCompare(b.language) || (a.region ?? '').localeCompare(b.region ?? ''),
        );
        return {
          instanceId: sender.id,
          plannedRecipients: breakdown.reduce((count, row) => count + row.recipients, 0),
          breakdown,
          privateDailyCap: sender.privateDailyCap ?? null,
          ...(sender.warmup ? { warmupDailyCap: warmupCap(sender.warmup, now) ?? null } : {}),
          campaignDailyCap: campaign.defaultDailyCap,
          campaignWarmupDailyCap: warmupCap(campaign.warmup, now) ?? null,
          numberHourlyCap: sender.numberHourlyCap ?? null,
          campaignHourlyCap: campaign.hourlyCap ?? null,
          effectiveHourlyCap:
            Math.min(sender.numberHourlyCap ?? Infinity, campaign.hourlyCap ?? Infinity) === Infinity
              ? null
              : Math.min(sender.numberHourlyCap ?? Infinity, campaign.hourlyCap ?? Infinity),
          hourlyUsed: sender.hourlyUsed ?? null,
          effectiveCap,
          coldOpeningsUsed: used,
          remaining: Math.max(0, effectiveCap - used),
          projectedColdOpenings: sender.usedToday - used,
          projectedRemaining: Math.max(0, effectiveCap - sender.usedToday),
        };
      }),
  };
}
