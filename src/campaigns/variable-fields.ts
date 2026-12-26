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
