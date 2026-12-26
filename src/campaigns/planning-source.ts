import type { PrismaRepository } from '@api/repository/repository.service';
import { parsePhoneNumberFromString } from 'libphonenumber-js';

import type { OutreachWarmup } from '../utils/outreach-warmup';
import { RecipientContext, SenderSnapshot } from './distribution';
import { CampaignDefinition, CampaignRecipient } from './model';
import type { CampaignPlanningSource } from './router';

export interface CampaignSenderPolicy {
  campaignsAllowed: boolean;
  region: string;
  languages: readonly string[];
  privateDailyCap?: number;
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

  async contextFor(phone: string): Promise<RecipientContext> {
    return resolveRecipientHints(phone, await this.recipientContext(phone));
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
        recipients.push({ campaignId: campaign.id, phone, sources: ['contacts'], variables: {} });
      }
    }
    return { recipients, contexts, senders };
  }
}
