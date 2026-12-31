import type { PrismaRepository } from '@api/repository/repository.service';
import { parsePhoneNumberFromString } from 'libphonenumber-js';

import type { OutreachWarmup } from '../utils/outreach-warmup';
import { RecipientContext, SenderSnapshot } from './distribution';
import { CampaignDefinition, CampaignRecipient } from './model';
import type { CampaignPlanningSource } from './router';
import { singleZoneCountries } from './single-zone-countries';
import { discoverVariableFields } from './variable-fields';

export interface CampaignSenderPolicy {
  campaignsAllowed: boolean;
  safetyDisabled?: boolean;
  warmupMissing?: boolean;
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

/** Only canonical individual phone JIDs are accepted; groups and LIDs are not phone numbers. */
export function phoneFromJid(jid: string): string | undefined {
  const match = /^([1-9][0-9]{6,14})@s\.whatsapp\.net$/.exec(jid);
  return match ? '+' + match[1] : undefined;
}

/** Calling code is a routing hint, not proof of residence or spoken language. */
export function resolveRecipientHints(phone: string, context: RecipientContext): RecipientContext {
  const number = parsePhoneNumberFromString(phone);
  if (!number?.isValid()) return context;
  const country = number.country;
  const languages: Readonly<Record<string, string>> = { GR: 'el', CY: 'el', IL: 'he', GB: 'en', US: 'en' };
  return {
    ...context,
    region: context.region || '+' + number.countryCallingCode,
    countryLanguage: context.countryLanguage ?? (country ? languages[country] : undefined),
  };
}

/** Core read boundary: no campaign tables are joined to core tables. */
export class CoreCampaignPlanningSource implements CampaignPlanningSource {
  constructor(
    private readonly prisma: PrismaRepository,
    private readonly connected: (instanceName: string) => boolean,
    private readonly senderPolicy: (instanceId: string) => Promise<CampaignSenderPolicy | undefined>,
    private readonly recipientContext: (phone: string) => Promise<RecipientContext>,
  ) {}

  async senderNameFor(instanceId: string): Promise<string | undefined> {
    const instance = await this.prisma.instance.findUnique({ where: { id: instanceId }, select: { name: true } });
    return instance?.name?.trim() || undefined;
  }

  async contextFor(phone: string): Promise<RecipientContext> {
    return resolveRecipientHints(phone, await this.recipientContext(phone));
  }

  /** Post-send conversation activity, independent of optional archive storage. No campaign attribution inferred. */
  async lastInboundAt(phone: string, instanceId: string): Promise<string | undefined> {
    const row = await this.prisma.recipientEngagement.findUnique({
      where: { instanceId_recipient: { instanceId, recipient: phone.slice(1) + '@s.whatsapp.net' } },
      select: { lastInboundAt: true },
    });
    return row?.lastInboundAt?.toISOString();
  }

  /** Read only schema-approved values on the selected instance, never from another sender. */
  async variablesFor(
    phone: string,
    instanceId: string,
    language = 'en',
    timezone?: string,
  ): Promise<Record<string, string>> {
    const remoteJid = phone.slice(1) + '@s.whatsapp.net';
    const [contact, chat, engagement] = await Promise.all([
      this.prisma.contact.findUnique({ where: { remoteJid_instanceId: { remoteJid, instanceId } } }),
      this.prisma.chat.findUnique({ where: { instanceId_remoteJid: { instanceId, remoteJid } } }),
      this.prisma.recipientEngagement.findUnique({
        where: { instanceId_recipient: { instanceId, recipient: remoteJid } },
      }),
    ]);
    const rows: Record<string, unknown> = { Contact: contact, Chat: chat, RecipientEngagement: engagement };
    const values: Record<string, string> = {};
    for (const field of discoverVariableFields().filter((field) => field.source === 'database')) {
      const row = rows[field.model] as Record<string, unknown> | null;
      const value = row?.[field.field];
      if (value === null || value === undefined) continue;
      const text = value instanceof Date ? value.toISOString() : String(value);
      if (text.trim()) values[field.name] = text;
    }
    if (engagement?.lastInboundAt && timezone) {
      try {
        const locale = ['he', 'el', 'en'].includes(language.toLowerCase().split('-')[0])
          ? language.toLowerCase().split('-')[0]
          : 'en';
        values['recipient.lastWroteToUs'] = new Intl.DateTimeFormat(locale, {
          dateStyle: 'medium',
          timeZone: timezone,
        }).format(engagement.lastInboundAt);
      } catch {
        // Missing or invalid timezone must not silently use the server timezone.
      }
    }
    return values;
  }

  async snapshot(campaign: CampaignDefinition) {
    const instances = await this.prisma.instance.findMany({
      select: { id: true, name: true },
      orderBy: { id: 'asc' },
    });
    const senders: SenderSnapshot[] = [];
    for (const instance of instances) {
      const policy = await this.senderPolicy(instance.id);
      // Unknown participation, restrictions or usage must not be interpreted as permission.
      if (!policy) continue;
      senders.push({
        ...policy,
        id: instance.id,
        name: instance.name,
        connected: this.connected(instance.name),
      });
    }
    const recipients: CampaignRecipient[] = [];
    const contexts = new Map<string, RecipientContext>();
    if (campaign.audience.sources.includes('contacts')) {
      const [contacts, chats] = await Promise.all([
        this.prisma.contact.findMany({ select: { remoteJid: true } }),
        this.prisma.chat.findMany({ select: { remoteJid: true } }),
      ]);
      for (const row of [...contacts, ...chats]) {
        const phone = phoneFromJid(row.remoteJid);
        if (!phone || contexts.has(phone)) continue;
        contexts.set(phone, await this.contextFor(phone));
        const parsed = parsePhoneNumberFromString(phone);
        const country = parsed?.isValid() ? parsed.country : undefined;
        const timezone = country ? singleZoneCountries[country] : undefined;
        recipients.push({
          campaignId: campaign.id,
          phone,
          sources: ['contacts'],
          variables: {},
          country: country ?? null,
          timezoneSource: timezone ? 'phone-prefix' : 'unknown',
          ...(timezone ? { timezone } : {}),
          location: null,
        });
      }
    }
    return { recipients, contexts, senders };
  }
}
