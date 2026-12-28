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
    label: { en: 'Last wrote to us', he: 'כתב לנו לאחרונה', el: 'Τελευταίο μήνυμα προς εμάς' },
    example: { en: '1 Jan 2027', he: '1 בינו׳ 2027', el: '1 Ιαν 2027' },
  },
];

export function discoverVariableFields(): VariableField[] {
  return variableFields.map((field) => ({ ...field, label: { ...field.label }, example: { ...field.example } }));
}

const builtInNames = new Set(variableFields.map((field) => field.name));
/** Custom fields come from imports; core namespaces and internal identifiers are reserved. */
const reservedCustomParts = new Set([
  'contact',
  'chat',
  'recipientengagement',
  'recipient',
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
export function isAllowedCustomVariable(name: string): boolean {
  return (
    /^[\w.-]+$/.test(name) && name.split('.').every((part) => part && !reservedCustomParts.has(part.toLowerCase()))
  );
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
  for (const template of Object.values(campaign.templates)) {
    for (const text of [template.text, ...(template.buttons ?? []).map((button) => button.label)]) {
      for (const match of text.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) names.add(match[1]);
    }
  }
  return [...names].sort();
}

export function resolveCampaignVariables(
  campaign: import('./model').CampaignDefinition,
  recipient: import('./model').CampaignRecipient,
  database: Readonly<Record<string, string>>,
) {
  const values: Record<string, string> = Object.create(null);
  const sources: Record<string, 'custom' | 'database' | 'default' | 'unknownStored' | 'missing'> = Object.create(null);
  const pushName = database['contact.pushName']?.trim() ?? '';
  const firstName = pushName.split(/\s+/u).find((token) => token && !/^\p{N}+$/u.test(token)) ?? '';
  const derived: Record<string, string> = { 'recipient.firstName': firstName, 'recipient.phone': recipient.phone };
  for (const name of campaignVariableNames(campaign)) {
    if (!isAllowedCampaignVariable(name)) continue;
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
