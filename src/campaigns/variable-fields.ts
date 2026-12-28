import { Prisma } from '@prisma/client';

export interface VariableFieldPolicy {
  models: readonly string[];
  types: readonly string[];
  excludedFields: readonly string[];
}

export interface VariableField {
  name: string;
  model: string;
  field: string;
  type: string;
  nullable: boolean;
}

// Exposure policy only: field names and types come from the generated database schema.
export const defaultVariableFieldPolicy: VariableFieldPolicy = {
  models: ['Contact', 'Chat', 'RecipientEngagement'],
  types: ['String', 'DateTime', 'Int', 'Boolean', 'Float', 'Decimal'],
  excludedFields: ['id', 'instanceId', 'profilePicUrl'],
};

export function discoverVariableFields(policy: VariableFieldPolicy = defaultVariableFieldPolicy): VariableField[] {
  return Prisma.dmmf.datamodel.models
    .filter((model) => policy.models.includes(model.name))
    .flatMap((model) =>
      model.fields
        .filter(
          (field) =>
            field.kind === 'scalar' &&
            !field.isList &&
            !field.isId &&
            policy.types.includes(field.type) &&
            !policy.excludedFields.includes(field.name),
        )
        .map((field) => ({
          name: model.name.toLowerCase() + '.' + field.name,
          model: model.name,
          field: field.name,
          type: field.type,
          nullable: !field.isRequired,
        })),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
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
  const firstName = pushName && !/^\p{N}+$/u.test(pushName) ? pushName.split(/\s+/u)[0] : '';
  const derived: Record<string, string> = { 'recipient.firstName': firstName, 'recipient.phone': recipient.phone };
  for (const name of campaignVariableNames(campaign)) {
    if (Object.prototype.hasOwnProperty.call(derived, name) && derived[name]) {
      values[name] = derived[name];
      sources[name] = 'database';
    } else if (Object.prototype.hasOwnProperty.call(recipient.variables, name) && recipient.variables[name]?.trim()) {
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
