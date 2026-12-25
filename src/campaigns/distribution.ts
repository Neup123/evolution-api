import { classifyOutreachRecipient } from '../utils/outreach-classification';
import { CampaignDefinition, CampaignRecipient, CampaignTemplate } from './model';

export interface SenderSnapshot {
  id: string;
  connected: boolean;
  campaignsAllowed: boolean;
  region: string;
  languages: readonly string[];
  privateDailyCap?: number;
  usedToday: number;
  dormantAfterDays?: number;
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
export function consumesColdOpening(sender: SenderSnapshot, context: RecipientContext, now: Date): boolean {
  const relationship = context.engagementByInstance?.[sender.id];
  const inbound = relationship?.lastInboundAt ? new Date(relationship.lastInboundAt) : undefined;
  const category = classifyOutreachRecipient(true, inbound, now, sender.dormantAfterDays ?? 180);
  if (category === 'ENGAGED' || relationship?.pendingCold) return false;
  const lastOutreach = relationship?.lastOutreachAt ? Date.parse(relationship.lastOutreachAt) : NaN;
  return !Number.isFinite(lastOutreach) || lastOutreach < now.getTime() - 86_400_000;
}

export type Assignment = { instanceId: string; language: string; template: CampaignTemplate } | { excluded: string };

export function selectAudience(campaign: CampaignDefinition, recipients: readonly CampaignRecipient[]) {
  const sources = [...new Set(campaign.audience.sources)];
  const unique = new Map<string, CampaignRecipient>();
  for (const recipient of recipients) {
    if (recipient.campaignId !== campaign.id) continue;
    const previous = unique.get(recipient.phone);
    unique.set(recipient.phone, {
      ...previous,
      ...recipient,
      sources: [...new Set([...(previous?.sources ?? []), ...recipient.sources])],
      variables: { ...previous?.variables, ...recipient.variables },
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
  const language = [
    recipient.explicitLanguage,
    context.previousLanguage,
    context.countryLanguage,
    campaign.fallbackLanguage,
  ].find((candidate) => candidate && Object.prototype.hasOwnProperty.call(campaign.templates, candidate));
  if (!language) return { excluded: 'missing_template' };
  const cap = (sender: SenderSnapshot) =>
    Math.min(sender.privateDailyCap ?? campaign.defaultDailyCap, campaign.defaultDailyCap);
  const rules = campaign.routingRules.filter(
    (rule) => rule.recipientValue === (rule.dimension === 'region' ? context.region : language),
  );
  const matches = (sender: SenderSnapshot, rule: (typeof rules)[number]) =>
    rule.dimension === 'region' ? sender.region === rule.senderValue : sender.languages.includes(rule.senderValue);
  const eligible = senders.filter(
    (sender) =>
      sender.connected &&
      sender.campaignsAllowed &&
      (campaign.participatingInstances === 'all' || campaign.participatingInstances.includes(sender.id)) &&
      (!consumesColdOpening(sender, context, now) || sender.usedToday < cap(sender)) &&
      rules.every((rule) => rule.enforcement !== 'mandatory' || matches(sender, rule)),
  );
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
  const template = campaign.templates[language];
  const render = (text: string) =>
    text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, name: string) => {
      const value = Object.prototype.hasOwnProperty.call(recipient.variables, name) ? recipient.variables[name] : '';
      return value?.trim()
        ? value
        : Object.prototype.hasOwnProperty.call(campaign.variableDefaults, name)
          ? campaign.variableDefaults[name]
          : '';
    });
  return {
    instanceId: selected.id,
    language,
    template: {
      text: render(template.text),
      ...(template.buttons
        ? { buttons: template.buttons.map((button) => ({ ...button, label: render(button.label) })) }
        : {}),
    },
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
  const snapshot = senders.map((sender) => ({ ...sender }));
  return selectAudience(campaign, recipients).map((recipient) => {
    const assignment = assignRecipient(
      campaign,
      recipient,
      contexts.get(recipient.phone) ?? { region: '' },
      snapshot,
      now,
    );
    if ('instanceId' in assignment) {
      const sender = snapshot.find((candidate) => candidate.id === assignment.instanceId);
      if (sender && consumesColdOpening(sender, contexts.get(recipient.phone) ?? { region: '' }, now))
        sender.usedToday++;
    }
    return { phone: recipient.phone, ...assignment };
  });
}
