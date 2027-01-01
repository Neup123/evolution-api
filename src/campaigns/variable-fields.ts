import { campaignInteractiveTexts } from './interactive-template';

export interface VariableField {
  name: string;
  model: string;
  field: string;
  type: string;
  nullable: boolean;
  group: 'recipient' | 'advanced';
  label: { en: string; he: string; el: string };
  example: { en: string; he: string; el: string };
  source: 'database' | 'derived';
  contextOnly?: boolean;
}

/** The only built-in variable catalog: used by lookup, validation and the manager API. */
const variableFields: readonly VariableField[] = [
  {
    name: 'contact.pushName',
    model: 'Contact',
    field: 'pushName',
    type: 'String',
    nullable: true,
    source: 'database',
    group: 'recipient',
    label: { en: 'WhatsApp name', he: 'שם בוואטסאפ', el: 'Όνομα WhatsApp' },
    example: { en: 'David Cohen', he: 'דוד כהן', el: 'Δαβίδ Κοέν' },
  },
  {
    name: 'recipient.firstName',
    model: 'Recipient',
    field: 'firstName',
    type: 'String',
    nullable: true,
    source: 'derived',
    group: 'recipient',
    label: { en: 'First name', he: 'שם פרטי', el: 'Μικρό όνομα' },
    example: { en: 'David', he: 'דוד', el: 'Δαβίδ' },
  },
  {
    name: 'recipient.phone',
    model: 'Recipient',
    field: 'phone',
    type: 'String',
    nullable: false,
    source: 'derived',
    group: 'recipient',
    contextOnly: true,
    label: { en: 'Phone', he: 'טלפון', el: 'Τηλέφωνο' },
    example: { en: '+306900000000', he: '+306900000000', el: '+306900000000' },
  },
  {
    name: 'chat.name',
    model: 'Chat',
    field: 'name',
    type: 'String',
    nullable: true,
    source: 'database',
    group: 'advanced',
    label: { en: 'Saved chat name', he: 'שם שיחה שמור', el: 'Αποθηκευμένο όνομα συνομιλίας' },
    example: { en: 'David', he: 'דוד', el: 'Δαβίδ' },
  },
  {
    name: 'contact.username',
    model: 'Contact',
    field: 'username',
    type: 'String',
    nullable: true,
    source: 'database',
    group: 'advanced',
    label: { en: 'WhatsApp username', he: 'שם משתמש בוואטסאפ', el: 'Όνομα χρήστη WhatsApp' },
    example: { en: 'david', he: 'david', el: 'david' },
  },
  {
    name: 'recipient.lastWroteToUs',
    model: 'Recipient',
    field: 'lastWroteToUs',
    type: 'String',
    nullable: true,
    source: 'derived',
    group: 'advanced',
    contextOnly: true,
    label: { en: 'Last wrote to us', he: 'כתב לנו לאחרונה', el: 'Τελευταίο μήνυμα προς εμάς' },
    example: { en: '1 Jan 2027', he: '1 בינו׳ 2027', el: '1 Ιαν 2027' },
  },
  {
    name: 'recipient.language',
    model: 'Recipient',
    field: 'language',
    type: 'String',
    nullable: true,
    source: 'derived',
    group: 'recipient',
    contextOnly: true,
    label: { en: 'Recipient language', he: 'שפת הנמען', el: 'Γλώσσα παραλήπτη' },
    example: { en: 'he', he: 'he', el: 'he' },
  },
  {
    name: 'recipient.region',
    model: 'Recipient',
    field: 'region',
    type: 'String',
    nullable: true,
    source: 'derived',
    group: 'recipient',
    contextOnly: true,
    label: { en: 'Recipient routing region', he: 'אזור הניתוב של הנמען', el: 'Περιοχή δρομολόγησης παραλήπτη' },
    example: { en: '+30', he: '+30', el: '+30' },
  },
  {
    name: 'sender.name',
    model: 'Sender',
    field: 'name',
    type: 'String',
    nullable: true,
    source: 'derived',
    group: 'recipient',
    contextOnly: true,
    label: { en: 'Sender name', he: 'שם השולח', el: 'Όνομα αποστολέα' },
    example: { en: 'Athens', he: 'אתונה', el: 'Αθήνα' },
  },
  {
    name: 'campaign.name',
    model: 'Campaign',
    field: 'name',
    type: 'String',
    nullable: false,
    source: 'derived',
    group: 'recipient',
    contextOnly: true,
    label: { en: 'Campaign name', he: 'שם הקמפיין', el: 'Όνομα καμπάνιας' },
    example: { en: 'Community update', he: 'עדכון קהילתי', el: 'Ενημέρωση κοινότητας' },
  },
];

export function discoverVariableFields(): (VariableField & { defaultAllowed: boolean })[] {
  return variableFields.map((field) => ({
    ...field,
    defaultAllowed: field.contextOnly !== true,
    label: { ...field.label },
    example: { ...field.example },
  }));
}

const builtInNames = new Set(variableFields.map((field) => field.name));
/** Custom fields come from imports; core namespaces and internal identifiers are reserved. */
const reservedCustomParts = new Set([
  'contact',
  'chat',
  'recipientengagement',
  'recipient',
  'sender',
  'campaign',
  '__proto__',
  'prototype',
  'constructor',
  'jid',
  'remotejid',
  'remotejidalt',
  'instanceid',
  'timestamp',
  'unreadcount',
  'lastoutreachat',
  'lastinboundat',
  'lastwrotetous',
  'createdat',
  'updatedat',
]);
const customVariablePattern = /^[\w.-]+$/;

/** Additive metadata for editor validation; the server still validates every definition. */
export function discoverCustomVariablePolicy() {
  return { pattern: customVariablePattern.source, reservedParts: [...reservedCustomParts] };
}

export function isAllowedCustomVariable(name: string): boolean {
  return (
    customVariablePattern.test(name) &&
    name.split('.').every((part) => part && !reservedCustomParts.has(part.toLowerCase()))
  );
}
export function isContextOnlyVariable(name: string): boolean {
  return variableFields.some((field) => field.name === name && field.contextOnly === true);
}

export function isBuiltInCampaignVariable(name: string): boolean {
  return builtInNames.has(name);
}
export function isAllowedCampaignVariable(name: string): boolean {
  return builtInNames.has(name) || isAllowedCustomVariable(name);
}

/** Variable placeholders in all language templates and configured defaults. */
export function campaignVariableNames(campaign: import('./model').CampaignDefinition): string[] {
  const names = new Set(Object.keys(campaign.variableDefaults));
  for (const text of Object.values(campaign.optOutLines ?? {}))
    for (const match of text.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) names.add(match[1]);
  for (const template of [
    ...Object.values(campaign.templates),
    ...Object.values(campaign.inboundTrigger?.templates ?? {}),
  ]) {
    for (const text of [template.text, ...campaignInteractiveTexts(template)]) {
      for (const match of text.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) names.add(match[1]);
    }
  }
  return [...names].sort();
}

export function resolveCampaignVariables(
  campaign: import('./model').CampaignDefinition,
  recipient: import('./model').CampaignRecipient,
  database: Readonly<Record<string, string>>,
  context: { region?: string; senderName?: string } = {},
) {
  const values: Record<string, string> = Object.create(null);
  const sources: Record<string, 'custom' | 'database' | 'default' | 'unknownStored' | 'missing'> = Object.create(null);
  const pushName = database['contact.pushName']?.trim() ?? '';
  const firstName = pushName.split(/\s+/u).find((token) => token && !/^\p{N}+$/u.test(token)) ?? '';
  const contextual: Record<string, string> = {
    // The address is a canonical phone, never a provider JID or an imported/default identity.
    'recipient.phone': /^\+[1-9][0-9]{1,14}$/.test(recipient.phone) ? recipient.phone : '',
    'recipient.language': recipient.explicitLanguage?.trim() ?? '',
    'recipient.region': context.region?.trim() ?? '',
    'sender.name': context.senderName?.trim() ?? '',
    'campaign.name': campaign.name?.trim() ?? '',
  };
  const derived: Record<string, string> = { 'recipient.firstName': firstName };
  for (const name of campaignVariableNames(campaign)) {
    if (!isAllowedCampaignVariable(name)) continue;
    if (Object.prototype.hasOwnProperty.call(contextual, name)) {
      values[name] = contextual[name];
      sources[name] = values[name] ? 'database' : 'missing';
      continue;
    }
    if (name === 'recipient.lastWroteToUs') {
      const date = database[name]?.trim() ?? '';
      let timezoneKnown = false;
      try {
        if (recipient.timezone) {
          new Intl.DateTimeFormat('en', { timeZone: recipient.timezone });
          timezoneKnown = true;
        }
      } catch {
        /* Invalid timezone remains unavailable. */
      }
      values[name] = timezoneKnown && !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(date) ? date : '';
      sources[name] = values[name] ? 'database' : 'missing';
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(derived, name) && derived[name]) {
      values[name] = derived[name];
      sources[name] = 'database';
    } else if (
      isAllowedCustomVariable(name) &&
      Object.prototype.hasOwnProperty.call(recipient.variables, name) &&
      recipient.variables[name]?.trim()
    ) {
      values[name] = recipient.variables[name];
      sources[name] =
        recipient.variableOrigins && Object.prototype.hasOwnProperty.call(recipient.variableOrigins, name)
          ? recipient.variableOrigins[name]
          : 'unknownStored';
    } else if (Object.prototype.hasOwnProperty.call(database, name) && database[name]?.trim()) {
      values[name] = database[name];
      sources[name] = 'database';
    } else if (
      Object.prototype.hasOwnProperty.call(campaign.variableDefaults, name) &&
      campaign.variableDefaults[name]?.trim()
    ) {
      values[name] = campaign.variableDefaults[name];
      sources[name] = 'default';
    } else {
      values[name] = '';
      sources[name] = 'missing';
    }
  }
  return { values, sources };
}
