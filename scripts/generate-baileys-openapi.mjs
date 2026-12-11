import fs from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import YAML from 'yaml';
import prettier from 'prettier';

const root = process.cwd();
const methodsPath = path.join(root, 'src/api/integrations/channel/whatsapp/baileys.methods.ts');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const packageRoot = path.join(root, 'node_modules/baileys');
const installed = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
if (installed.version !== manifest.dependencies.baileys) throw new Error('Installed Baileys does not match exact package pin');
const socketPath = path.resolve(packageRoot, installed.types ?? installed.typings ?? 'lib/index.d.ts');
if (!socketPath.startsWith(packageRoot + path.sep)) throw new Error('Invalid declaration path');
const generatedPath = path.join(root, 'src/api/integrations/channel/whatsapp/baileys.generated.ts');
const openApiPath = path.join(root, 'docs/openapi.yaml');
const archiveOpenApiPath = path.join(root, 'docs/archive.openapi.yaml');

const groupLabels = {
  communities: ['Communities', 'Community creation, membership, invitations, and settings.'],
  business: ['Business & catalog', 'Business profiles, catalogs, collections, and products.'],
  messages: ['Calls & messages', 'Messages, receipts, calls, media, and history.'],
  newsletters: ['Newsletters', 'Newsletter lifecycle, subscribers, content, and reactions.'],
  groups: ['Groups', 'Group creation, membership, invitations, and settings.'],
  account: ['Account & privacy', 'Account, presence, profile, privacy, contacts, labels, and quick replies.'],
  advanced: ['Advanced protocol', 'Low-level protocol, cryptographic, query, and binary operations.'],
};

const methodDescriptions = {
  communityMetadata:
    'Get a parent community name, description, participants, and settings. Use Group Metadata for regular groups.',
  communityCreate: 'Create a WhatsApp community with a subject and description.',
  communityCreateGroup: 'Create a group inside an existing community and add participants.',
  communityFetchLinkedGroups:
    'List groups linked to a community and enrich partial WhatsApp rows with cached full group metadata.',
  communityRequestParticipantsList:
    'List membership approval requests reported for a community. Group and subgroup join queues use the Group operation.',
  groupMetadata: 'Get the subject, description, owner, participants, and settings of a group.',
  groupCreate: 'Create a WhatsApp group and add the supplied participants.',
  groupParticipantsUpdate: 'Add, remove, promote, or demote participants in a group.',
  groupRequestParticipantsList:
    'List pending requests with the authoritative participant JID/LID used for moderation and the username used for display when WhatsApp supplies it.',
  groupRequestParticipantsUpdate: 'Approve or reject pending group join requests.',
  groupFetchAllParticipating:
    'List every group and community in which the connected account participates, optionally omitting participant arrays.',
  newsletterCreate: 'Create a WhatsApp newsletter (channel).',
  newsletterMetadata: 'Get newsletter details using its JID or invite code.',
  newsletterFetchMessages: 'Load messages published by a newsletter.',
  newsletterReactMessage: 'Add or remove an emoji reaction on a newsletter message.',
  sendMessage:
    'Send a Baileys message payload directly to a chat or group. An @lid returned by this instance in a join-request record is authoritative and can be used without a phone-number mapping.',
  readMessages: 'Mark one or more WhatsApp messages as read.',
  sendReceipt: 'Send a delivery, read, played, or other receipt for a message.',
  sendReceipts: 'Send the same receipt for multiple messages.',
  relayMessage: 'Relay an already constructed protocol message to a WhatsApp JID.',
  fetchMessageHistory: 'Request older messages for a chat from linked WhatsApp devices.',
  updateMediaMessage: 'Re-upload or refresh media data for a message whose media is unavailable.',
  fetchBlocklist: 'Get all WhatsApp accounts blocked by the connected account.',
  updateBlockStatus: 'Block or unblock a WhatsApp contact.',
  fetchPrivacySettings: 'Get the connected account privacy settings.',
  getCatalog:
    'Get products from a WhatsApp Business catalog owner. Omit the owner JID for the connected account; group JIDs are invalid.',
  getCollections:
    'Get the named product collections of a WhatsApp Business catalog owner. These are catalog collections, not chat groups.',
  chatModify: 'Archive, unarchive, mute, pin, clear, or delete a chat.',
  sendPresenceUpdate: 'Set account presence, such as available, unavailable, composing, or recording.',
  presenceSubscribe: 'Subscribe to live presence updates for a contact.',
  requestPairingCode: 'Generate a pairing code for linking without scanning a QR code.',
  query: 'Send a low-level WhatsApp binary query. Intended for advanced protocol integrations.',
  sendRawMessage: 'Send a low-level raw WhatsApp message. Intended for advanced protocol integrations.',
};

function readableName(value) {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (character) => character.toUpperCase());
}

function operationName(method, group) {
  const prefix = { communities: 'community', groups: 'group', newsletters: 'newsletter' }[group];
  const concise = prefix && method.startsWith(prefix) ? method.slice(prefix.length) : method;
  return readableName(concise || method);
}

function describeMethod(method) {
  if (methodDescriptions[method]) return methodDescriptions[method];
  const concise = method.replace(/^(community|group|newsletter)/, '');
  const readable = readableName(concise).toLowerCase();
  const actions = [
    [/^(fetch|get|extract|metadata|subscribers|adminCount)/, 'Retrieve'],
    [/^(create|add|link|follow|accept|request)/, 'Create or request'],
    [/^(update|set|modify|toggle|rotate|resync|star|mute|unmute)/, 'Update'],
    [/^(remove|delete|clean|leave|unlink|unfollow|reject|revoke)/, 'Remove or revoke'],
    [/^(send|relay|issue|read|presence|assert|generate)/, 'Send or apply'],
  ];
  const match = actions.find(([pattern]) => pattern.test(concise));
  const subject = readable.replace(
    /^(fetch|get|extract|create|add|update|set|modify|remove|delete|clean|send|relay|issue) /,
    '',
  );
  if (match) return `${match[1]} ${subject} using the connected WhatsApp account and return the server result.`;
  return `Execute the ${readable} WhatsApp capability and return its typed result.`;
}

function describeParameter(method, parameter) {
  const name = parameter.name;
  if (method === 'groupFetchAllParticipating' && name === 'includeParticipants') {
    return 'Include each group participant array. Set false for a compact response and fewer transferred fields.';
  }
  if (method === 'getCatalog' && name === 'options') {
    return 'Catalog query: optional business owner PN JID, page size limit, and opaque next-page cursor. Omit jid for the connected account.';
  }
  if (method === 'fetchPrivacySettings' && name === 'force') {
    return 'Bypass Baileys in-memory privacy state when true. Omit or false for its normal cached query behavior.';
  }
  if (name === 'limit') return 'Maximum items WhatsApp should return for this request.';
  if (name === 'cursor') return 'Opaque cursor returned by the previous page; omit for the first page.';
  if (['getCatalog', 'getCollections'].includes(method) && ['jid', 'id'].includes(name)) {
    return 'Optional WhatsApp Business catalog owner PN JID ending in @s.whatsapp.net. Omit it for the connected account.';
  }
  if (method.startsWith('community') && ['jid', 'communityJid', 'parentCommunityJid'].includes(name)) {
    return 'Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise.';
  }
  if (method.startsWith('group') && ['jid', 'id', 'groupJid'].includes(name)) {
    return 'WhatsApp group JID ending in @g.us.';
  }
  if (['jid', 'to', 'toJid'].includes(name)) {
    return 'Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us.';
  }
  if (method === 'groupRequestParticipantsUpdate' && name === 'participants') {
    return 'Authoritative participant JIDs from the join-request list. Both @lid and @s.whatsapp.net identifiers are accepted; a phone number is not required when WhatsApp supplies an @lid.';
  }
  if (/participants?/i.test(name)) return 'Participant WhatsApp JIDs, each including the @s.whatsapp.net suffix.';
  if (/inviteCode|^code$/i.test(name)) return 'Invite code only, without the chat.whatsapp.com URL prefix.';
  if (name === 'action') return `Action performed by ${readableName(method)}.`;
  return parameter.schema.description ?? `${readableName(name)} for ${readableName(method)}.`;
}

function guidedQuerySchema(schema) {
  if (schema?.enum || ['string', 'number', 'integer', 'boolean'].includes(schema?.type)) return schema;
  if (
    schema?.type === 'array' &&
    schema.items &&
    ['string', 'number', 'integer', 'boolean'].includes(schema.items.type)
  )
    return schema;
  return {
    type: 'string',
    description: `${schema?.description ?? 'Structured value'}. Enter valid JSON.`,
    example: schema?.type === 'array' ? '[]' : '{}',
  };
}

function readGroups() {
  const source = fs.readFileSync(methodsPath, 'utf8');
  const groupsBlock = source.match(/export const BAILEYS_METHOD_GROUPS = \{([\s\S]*?)\n\} as const;/)?.[1];
  if (!groupsBlock) throw new Error('Could not find BAILEYS_METHOD_GROUPS');

  return Object.fromEntries(
    [...groupsBlock.matchAll(/(\w+): \[([\s\S]*?)\n\s*\],/g)].map((match) => [
      match[1],
      [...match[2].matchAll(/'([^']+)'/g)].map((method) => method[1]),
    ]),
  );
}

function readUnsupportedMethods() {
  const source = fs.readFileSync(methodsPath, 'utf8');
  const block = source.match(/export const BAILEYS_UNSUPPORTED_API_METHODS = \[([\s\S]*?)\] as const;/)?.[1];
  if (!block) throw new Error('Could not find BAILEYS_UNSUPPORTED_API_METHODS');
  return [...block.matchAll(/'([^']+)'/g)].map((method) => method[1]);
}

const groups = readGroups();
const methods = Object.values(groups).flat();
const duplicateMethods = methods.filter((method, index) => methods.indexOf(method) !== index);
if (duplicateMethods.length)
  throw new Error(`Methods assigned to multiple groups: ${[...new Set(duplicateMethods)].join(', ')}`);
const unsupportedMethods = new Set(readUnsupportedMethods());
const exposedUnsupportedMethods = methods.filter((method) => unsupportedMethods.has(method));
if (exposedUnsupportedMethods.length) {
  throw new Error(`Unsupported methods cannot be exposed: ${exposedUnsupportedMethods.join(', ')}`);
}
const methodSet = new Set(methods);
const groupByMethod = Object.fromEntries(
  Object.entries(groups).flatMap(([group, names]) => names.map((name) => [name, group])),
);

const program = ts.createProgram([socketPath], {
  target: ts.ScriptTarget.ES2020,
  moduleResolution: ts.ModuleResolutionKind.NodeJs,
  skipLibCheck: true,
});
const checker = program.getTypeChecker();
const sourceFile = program.getSourceFile(socketPath);
if (!sourceFile) throw new Error(`Could not read ${socketPath}`);

function primitiveSchema(type) {
  if (type.flags & ts.TypeFlags.StringLike) return { type: 'string' };
  if (type.flags & ts.TypeFlags.NumberLike) return { type: 'number' };
  if (type.flags & ts.TypeFlags.BooleanLike) return { type: 'boolean' };
  if (type.flags & ts.TypeFlags.BigIntLike) return { type: 'integer' };
  if (type.flags & ts.TypeFlags.Null) return { type: 'null' };
  return undefined;
}

const fieldDescriptions = {
  id: 'Stable identifier in the namespace implied by its surrounding object.',
  jid: 'Full WhatsApp address including its @s.whatsapp.net, @lid, @g.us, or @newsletter suffix.',
  owner: 'Primary owner identifier returned by WhatsApp; it may be a LID.',
  ownerPn: 'Owner phone-number JID when WhatsApp exposes the LID-to-PN mapping.',
  ownerUsername: 'Owner username identifier when WhatsApp exposes one.',
  subject: 'Human-visible group, community, newsletter, or item title.',
  subjectOwner: 'Identifier of the account that last changed the subject.',
  subjectTime: 'Unix timestamp in seconds when the subject was last changed.',
  creation: 'Unix timestamp in seconds when the entity was created.',
  size: 'Number of participants or returned items reported by WhatsApp.',
  participants: 'Participant records. Identifier namespaces are explained in docs/baileys/identifiers.md.',
  phoneNumber: 'Full PN JID ending in @s.whatsapp.net, despite the historical field name.',
  lid: 'Privacy-preserving WhatsApp linked-identity JID ending in @lid.',
  username: 'Optional WhatsApp username identifier; absent when WhatsApp supplies no username.',
  admin: 'Participant role: admin, superadmin, or null for a regular member.',
  status: 'WhatsApp operation, delivery, membership, catalog, or account state for this record.',
  desc: 'Human-visible description text.',
  descId: 'WhatsApp identifier of the current description revision.',
  linkedParent: 'Parent community JID when this group is a community subgroup.',
  isCommunity: 'Whether the metadata represents a parent community.',
  isCommunityAnnounce: 'Whether this is the default announcements group of a community.',
  addressingMode: 'Identifier namespace WhatsApp expects for group addressing: pn or lid.',
  products: 'Catalog product records returned for this page.',
  collections: 'Named WhatsApp Business catalog collections.',
  nextPageCursor: 'Opaque cursor for requesting the next catalog page; null means no next page.',
  name: 'Human-visible name returned by WhatsApp.',
  price: 'Product or order price in the smallest unit defined by the currency contract.',
  currency: 'Currency code supplied by the catalog.',
};

function schemaForType(type, depth = 0, seen = new Set()) {
  const typeName = checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation);
  if (/\bWAMediaUpload\b/.test(typeName)) {
    return {
      anyOf: [
        { type: 'string' },
        { type: 'object', additionalProperties: true },
        {
          type: 'object',
          properties: { $base64: { type: 'string', format: 'byte' } },
          required: ['$base64'],
          additionalProperties: false,
        },
      ],
      description: typeName,
    };
  }

  if (/\b(Buffer|Uint8Array)\b/.test(typeName)) {
    return {
      oneOf: [
        { type: 'string' },
        {
          type: 'object',
          properties: { $base64: { type: 'string', format: 'byte' } },
          required: ['$base64'],
          additionalProperties: false,
        },
      ],
      description: typeName,
    };
  }

  if (type.isUnion()) {
    const members = type.types.filter((member) => !(member.flags & ts.TypeFlags.Undefined));
    const literals = members.map((member) => member.value).filter((value) => value !== undefined);
    if (literals.length === members.length && literals.length > 0) {
      const kind = literals.every((value) => typeof value === 'number') ? 'number' : 'string';
      return { type: kind, enum: literals, description: typeName };
    }
    const schemas = members.map((member) => schemaForType(member, depth, new Set(seen)));
    const primitiveTypes = [...new Set(schemas.map((schema) => schema.type).filter(Boolean))];
    if (primitiveTypes.length === 1 && schemas.every((schema) => schema.type === primitiveTypes[0])) {
      return { type: primitiveTypes[0], description: typeName };
    }
    return schemas.length === 1 ? schemas[0] : { anyOf: schemas, description: typeName };
  }

  const primitive = primitiveSchema(type);
  if (primitive) return { ...primitive, description: typeName };

  if (checker.isArrayType(type) || checker.isTupleType(type)) {
    const arguments_ = checker.getTypeArguments(type);
    return {
      type: 'array',
      items: arguments_.length === 1 ? schemaForType(arguments_[0], depth + 1, new Set(seen)) : {},
      description: typeName,
    };
  }

  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) {
    return { description: typeName };
  }

  if (type.flags & ts.TypeFlags.Object) {
    if (seen.has(type) || depth >= 3) return { type: 'object', additionalProperties: true, description: typeName };
    seen.add(type);
    const properties = checker.getPropertiesOfType(type).filter((property) => !property.getName().startsWith('__'));
    if (properties.length === 0 || properties.length > 60) {
      return { type: 'object', additionalProperties: true, description: typeName };
    }

    const objectProperties = {};
    const required = [];
    for (const property of properties) {
      const declaration = property.valueDeclaration ?? property.declarations?.[0] ?? sourceFile;
      const propertyType = checker.getTypeOfSymbolAtLocation(property, declaration);
      const propertySchema = schemaForType(propertyType, depth + 1, new Set(seen));
      const meaning = Object.prototype.hasOwnProperty.call(fieldDescriptions, property.getName())
        ? fieldDescriptions[property.getName()]
        : undefined;
      objectProperties[property.getName()] = meaning ? { ...propertySchema, description: meaning } : propertySchema;
      if (!(property.flags & ts.SymbolFlags.Optional)) required.push(property.getName());
    }
    return {
      type: 'object',
      properties: objectProperties,
      ...(required.length ? { required } : {}),
      additionalProperties: false,
      description: typeName,
    };
  }

  return { description: typeName };
}

function parameterName(symbol, declaration, index) {
  if (ts.isParameter(declaration) && ts.isBindingPattern(declaration.name)) return 'options';
  const name = symbol.getName();
  return name.startsWith('__') ? `argument${index + 1}` : name;
}

const signatures = {};
function registerSignature(method, callableType, node) {
    const signature = callableType.getCallSignatures()[0];
    if (!signature) throw new Error(`No call signature found for ${method}`);
    const parameters = signature.getParameters().map((symbol, index) => {
      const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0] ?? node;
      const type = checker.getTypeOfSymbolAtLocation(symbol, declaration);
      const isRest = Boolean(declaration.dotDotDotToken);
      return {
        name: parameterName(symbol, declaration, index),
        required:
          !isRest &&
          !(symbol.flags & ts.SymbolFlags.Optional) &&
          !(ts.isParameter(declaration) && (declaration.questionToken || declaration.initializer)),
        rest: isRest,
        schema: schemaForType(type),
      };
    });
    const returnType = checker.getReturnTypeOfSignature(signature);
    const resolvedReturn = checker.getPromisedTypeOfPromise(returnType) ?? returnType;
    signatures[method] = {
      parameters,
      response: schemaForType(resolvedReturn),
    };
}

const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
if (!moduleSymbol) throw new Error('Baileys package declarations have no exports');
let factory = checker.getExportsOfModule(moduleSymbol).find(symbol => symbol.getName() === 'makeWASocket')
  ?? checker.getExportsOfModule(moduleSymbol).find(symbol => symbol.getName() === 'default');
if (!factory) throw new Error('Missing makeWASocket declaration');
if (factory.flags & ts.SymbolFlags.Alias) factory = checker.getAliasedSymbol(factory);
const factoryType = checker.getTypeOfSymbolAtLocation(factory, factory.valueDeclaration ?? factory.declarations?.[0] ?? sourceFile);
const factorySignature = factoryType.getCallSignatures()[0];
if (!factorySignature) throw new Error('Missing socket factory signature');
const socketType = checker.getReturnTypeOfSignature(factorySignature);
for (const method of methods) {
  const member = checker.getPropertyOfType(socketType, method);
  if (!member) throw new Error(`Allowlisted method unavailable: ${method}`);
  const declaration = member.valueDeclaration ?? member.declarations?.[0] ?? sourceFile;
  registerSignature(method, checker.getTypeOfSymbolAtLocation(member, declaration), declaration);
}


// API-only presentation option handled before invoking the upstream socket.
signatures.groupFetchAllParticipating.parameters.push({
  name: 'includeParticipants',
  required: false,
  rest: false,
  schema: {
    type: 'boolean',
    default: true,
    description: 'Include the participant array for every group. Disable it for a compact group list.',
  },
});

function addEvolutionResponseFields(schema) {
  if (!schema || typeof schema !== 'object') return;
  const participantItems = schema.properties?.participants?.items;
  if (participantItems?.properties) {
    Object.assign(participantItems.properties, {
      phoneNumberDigits: {
        type: ['string', 'null'],
        description: 'Digits-only phone number when WhatsApp supplied a PN mapping.',
      },
      canonicalJid: {
        type: ['string', 'null'],
        description: 'PN JID when known, otherwise the LID or original participant id.',
      },
      identifierType: {
        type: 'string',
        enum: ['phone-number', 'lid', 'unknown'],
        description: 'Namespace used by the participant id field.',
      },
      identityResolved: {
        type: 'boolean',
        description: 'True only when WhatsApp supplied a verified PN JID for this participant.',
      },
    });
  }
  const linkedItems = schema.properties?.linkedGroups?.items;
  if (linkedItems?.properties) {
    linkedItems.properties.metadataComplete = {
      type: 'boolean',
      description: 'Whether Evolution successfully enriched the partial linked-group row with group metadata.',
    };
  }
  for (const child of Object.values(schema.properties ?? {})) addEvolutionResponseFields(child);
  if (schema.items) addEvolutionResponseFields(schema.items);
  for (const child of schema.anyOf ?? []) addEvolutionResponseFields(child);
  for (const child of schema.oneOf ?? []) addEvolutionResponseFields(child);
}

for (const signature of Object.values(signatures)) addEvolutionResponseFields(signature.response);

const missing = methods.filter((method) => !signatures[method]);
if (missing.length) throw new Error(`Missing signatures: ${missing.join(', ')}`);

const metadata = Object.fromEntries(
  methods.map((method) => [
    method,
    {
      group: groupByMethod[method],
      displayName: operationName(method, groupByMethod[method]),
      description: describeMethod(method),
      parameters: signatures[method].parameters.map((parameter) => ({
        ...parameter,
        schema: { ...parameter.schema, description: describeParameter(method, parameter) },
      })),
      response: signatures[method].response,
    },
  ]),
);
const generated =
  `// Generated by scripts/generate-baileys-openapi.mjs. Do not edit manually.\n` +
  `export const BAILEYS_METHOD_METADATA = ${JSON.stringify(metadata, null, 2)} as const;\n`;
const prettierConfig = (await prettier.resolveConfig(generatedPath)) ?? {};
fs.writeFileSync(
  generatedPath,
  await prettier.format(generated, { ...prettierConfig, parser: 'typescript', printWidth: 120, singleQuote: true }),
);

const instanceParameter = {
  name: 'instanceName',
  in: 'path',
  required: true,
  description: 'Connected Evolution API instance name.',
  schema: { type: 'string' },
};
const successResponse = {
  description: 'Baileys method result. Binary values use the $base64 envelope.',
  content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } },
};
const paths = {
  '/baileys/methods/{instanceName}': {
    get: {
      tags: ['Registry'],
      summary: 'List supported Baileys methods and grouped routes',
      operationId: 'listBaileysMethods',
      parameters: [instanceParameter],
      responses: { 200: successResponse },
    },
  },
};

const localFirstMethods = new Set([
  'communityMetadata',
  'communityFetchLinkedGroups',
  'communityRequestParticipantsList',
  'communityInviteCode',
  'communityGetInviteInfo',
  'communityFetchAllParticipating',
  'getOrderDetails',
  'getCatalog',
  'getCollections',
  'fetchPrivacySettings',
  'newsletterSubscribers',
  'newsletterMetadata',
  'newsletterFetchMessages',
  'newsletterAdminCount',
  'groupMetadata',
  'groupRequestParticipantsList',
  'groupInviteCode',
  'groupGetInviteInfo',
  'groupFetchAllParticipating',
  'getBotListV2',
  'fetchBlocklist',
  'fetchStatus',
  'fetchDisappearingDuration',
  'getBusinessProfile',
  'fetchAccountReachoutTimelock',
  'fetchNewChatMessageCap',
]);

const webhookEndpointSchema = {
  type: 'object',
  required: ['enabled', 'url'],
  properties: {
    enabled: { type: 'boolean', description: 'Whether this destination receives events.' },
    url: { type: 'string', format: 'uri', description: 'HTTPS or HTTP destination URL.' },
    events: {
      type: 'array',
      description: 'Events to deliver. Omit or pass an empty array to enable every supported event.',
      items: {
        type: 'string',
        enum: [
          'APPLICATION_STARTUP',
          'QRCODE_UPDATED',
          'MESSAGES_SET',
          'MESSAGES_UPSERT',
          'MESSAGES_EDITED',
          'MESSAGES_UPDATE',
          'MESSAGES_DELETE',
          'MESSAGES_MEDIA_UPDATE',
          'MESSAGES_REACTION',
          'MESSAGE_RECEIPT_UPDATE',
          'SEND_MESSAGE',
          'SEND_MESSAGE_UPDATE',
          'CONTACTS_SET',
          'CONTACTS_UPSERT',
          'CONTACTS_UPDATE',
          'PRESENCE_UPDATE',
          'CHATS_SET',
          'CHATS_UPSERT',
          'CHATS_UPDATE',
          'CHATS_DELETE',
          'CHATS_LOCK',
          'GROUPS_UPSERT',
          'GROUPS_UPDATE',
          'GROUP_PARTICIPANTS_UPDATE',
          'GROUP_JOIN_REQUEST',
          'GROUP_MEMBER_TAG_UPDATE',
          'CONNECTION_UPDATE',
          'CREDS_UPDATE',
          'MESSAGING_HISTORY_SET',
          'MESSAGING_HISTORY_STATUS',
          'LID_MAPPING_UPDATE',
          'BLOCKLIST_SET',
          'BLOCKLIST_UPDATE',
          'NEWSLETTER_REACTION',
          'NEWSLETTER_VIEW',
          'NEWSLETTER_PARTICIPANTS_UPDATE',
          'NEWSLETTER_SETTINGS_UPDATE',
          'MESSAGE_CAPPING_UPDATE',
          'SETTINGS_UPDATE',
          'LABELS_EDIT',
          'LABELS_ASSOCIATION',
          'CALL',
          'TYPEBOT_START',
          'TYPEBOT_CHANGE_STATUS',
          'REMOVE_INSTANCE',
          'LOGOUT_INSTANCE',
          'INSTANCE_CREATE',
          'INSTANCE_DELETE',
          'STATUS_INSTANCE',
        ],
      },
    },
    headers: {
      type: 'object',
      additionalProperties: { type: 'string' },
      description: 'Headers sent to this destination.',
    },
    byEvents: { type: 'boolean', description: 'Append the kebab-case event name to the URL.' },
    base64: { type: 'boolean', description: 'Preserve base64 media payloads when supported by the event.' },
  },
  additionalProperties: false,
};

paths['/baileys/groups/shareSelectedHistory/{instanceName}'] = {
  post: {
    tags: ['Baileys groups'],
    summary: 'Share explicitly selected recent text messages with one group member',
    description: 'Experimental, disabled by default. Requires current group administrator, another current group member as recipient and same-instance, same-group local messages. No automatic history import or sharing.',
    operationId: 'shareSelectedGroupHistory',
    parameters: [instanceParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['groupJid', 'recipient', 'messageIds', 'confirm'],
            properties: {
              groupJid: { type: 'string', pattern: '^\\d+(?:-\\d+)?@g\\.us$' },
              recipient: { type: 'string', pattern: '^\\d+@(lid|s\\.whatsapp\\.net)$' },
              messageIds: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 100 } },
              confirm: { type: 'boolean', enum: [true] },
            },
          },
        },
      },
    },
    responses: {
      200: { description: 'Native operation completed; delivery is not independently confirmed.' },
      400: { description: 'Experimental flag disabled, invalid selection, or group authorization failed.' },
      429: { description: 'Outbound safety limit or cooldown.' },
    },
  },
};

paths['/baileys/groups/importSelectedHistory/{instanceName}'] = {
  post: {
    tags: ['Baileys groups'],
    summary: 'Import an explicitly selected received group history bundle',
    description: 'Experimental, disabled by default. Requires current group membership, a stored same-instance and same-group bundle addressed to this account, and a durable unique claim. DISPATCHED does not verify asynchronous persistence.',
    operationId: 'importSelectedGroupHistory',
    parameters: [instanceParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['groupJid', 'messageId', 'confirm'],
            properties: {
              groupJid: { type: 'string', pattern: '^\\d+(?:-\\d+)?@g\\.us
  post: {
    tags: ['Webhooks'],
    summary: 'Replace an instance webhook destination list',
    description:
      'Atomically replaces all local webhook destinations for an instance. The legacy /webhook/set route remains available for one destination.',
    operationId: 'setManyWebhooks',
    parameters: [instanceParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['webhooks'],
            properties: { webhooks: { type: 'array', minItems: 1, items: webhookEndpointSchema } },
            additionalProperties: false,
          },
        },
      },
    },
    responses: {
      201: { description: 'Saved webhook destinations.' },
      400: { description: 'Invalid destination configuration.' },
    },
  },
};

paths['/webhook/find-all/{instanceName}'] = {
  get: {
    tags: ['Webhooks'],
    summary: 'List an instance webhook destinations',
    operationId: 'listWebhooks',
    parameters: [instanceParameter],
    responses: { 200: { description: 'Webhook destinations.' } },
  },
};

const instanceSettingsSchema = {
  type: 'object',
  required: ['rejectCall', 'groupsIgnore', 'alwaysOnline', 'readMessages', 'readStatus', 'syncFullHistory'],
  properties: {
    rejectCall: { type: 'boolean', description: 'Reject incoming WhatsApp calls.' },
    msgCall: { type: 'string', description: 'Optional message sent when an incoming call is rejected.' },
    groupsIgnore: { type: 'boolean', description: 'Ignore incoming messages from groups.' },
    alwaysOnline: { type: 'boolean', description: 'Keep the connected account presence online.' },
    readMessages: { type: 'boolean', description: 'Automatically mark incoming messages as read.' },
    readStatus: { type: 'boolean', description: 'Automatically mark viewed status posts as read.' },
    syncFullHistory: { type: 'boolean', description: 'Ask WhatsApp for the available full history during pairing.' },
    wavoipToken: { type: 'string', description: 'Optional WA VoIP integration token.' },
    localReadTtlSeconds: {
      type: ['integer', 'null'],
      minimum: 0,
      maximum: 2592000,
      description:
        'Instance default lifetime of local read-through snapshots in seconds; null uses environment defaults.',
    },
    localReadTtlOverrides: {
      type: ['object', 'null'],
      description: 'Per-method snapshot lifetimes in seconds. Exact method names override the instance default.',
      additionalProperties: { type: 'integer', minimum: 0, maximum: 2592000 },
    },
  },
  additionalProperties: false,
};

paths['/settings/find/{instanceName}'] = {
  get: {
    tags: ['Instance settings'],
    summary: 'Get instance behavior and local-read TTL settings',
    operationId: 'findInstanceSettings',
    parameters: [instanceParameter],
    responses: {
      200: {
        description: 'Persisted instance settings.',
        content: { 'application/json': { schema: instanceSettingsSchema } },
      },
    },
  },
};
paths['/settings/set/{instanceName}'] = {
  post: {
    tags: ['Instance settings'],
    summary: 'Set instance behavior and local-read TTL settings',
    operationId: 'setInstanceSettings',
    parameters: [instanceParameter],
    requestBody: { required: true, content: { 'application/json': { schema: instanceSettingsSchema } } },
    responses: { 201: { description: 'Settings persisted for the instance.' } },
  },
};

const operationalMessageSchema = {
  type: 'object',
  required: [
    'id',
    'key',
    'messageType',
    'message',
    'messageTimestamp',
    'instanceId',
    'status',
    'archiveOrigin',
    'archiveState',
    'MessageUpdate',
  ],
  properties: {
    id: { type: 'string', description: 'Evolution database row ID. Do not use it as the WhatsApp message identity.' },
    waMessageId: {
      type: ['string', 'null'],
      description:
        'Stable WhatsApp message ID, unique within the instance. Null is possible only for ambiguous legacy rows.',
    },
    key: {
      type: 'object',
      description:
        'Original Baileys message key. Existing integrations may continue reading id, remoteJid, remoteJidAlt, fromMe, and participant here.',
      additionalProperties: true,
    },
    remoteJid: { type: ['string', 'null'], description: 'First observed chat JID for the canonical message.' },
    remoteJidAlt: {
      type: ['string', 'null'],
      description: 'Alternate PN or LID address observed for the same WhatsApp message. It never replaces remoteJid.',
    },
    pushName: { type: ['string', 'null'] },
    messageType: { type: 'string' },
    message: { type: 'object', additionalProperties: true, description: 'Baileys message content.' },
    messageTimestamp: { type: 'integer', description: 'WhatsApp message time as Unix seconds.' },
    instanceId: { type: 'string' },
    source: { type: ['string', 'null'] },
    contextInfo: { type: ['object', 'null'], additionalProperties: true },
    status: {
      type: ['string', 'null'],
      description: 'Highest non-regressing Baileys acknowledgement observed for this message.',
    },
    archiveOrigin: {
      type: 'string',
      enum: ['LOCAL_OUTBOUND', 'WHATSAPP_EVENT', 'HISTORY_SYNC', 'LEGACY'],
      description: 'Where Evolution first learned about this operational message.',
    },
    archiveState: {
      type: 'string',
      enum: ['PROVISIONAL', 'SERVER_ACCEPTED', 'AUTHORITATIVE', 'DELIVERED', 'READ', 'PLAYED', 'FAILED'],
      description: 'Monotonic evidence state. PROVISIONAL is local only; SERVER_ACCEPTED is not delivery proof.',
    },
    serverAcceptedAt: { type: ['string', 'null'], format: 'date-time' },
    deliveredAt: { type: ['string', 'null'], format: 'date-time' },
    readAt: { type: ['string', 'null'], format: 'date-time' },
    MessageUpdate: {
      type: 'array',
      description: 'Distinct acknowledgement observations. Use DELIVERY_ACK, READ, or PLAYED as delivery evidence.',
      items: {
        type: 'object',
        required: ['status'],
        properties: { status: { type: 'string' } },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

paths['/chat/findMessages/{instanceName}'] = {
  post: {
    tags: ['Operational message archive'],
    summary: 'Search canonical locally stored messages',
    description:
      'Reads the local database only. PN and LID filters match both the primary and alternate JID. New messages are idempotent by instance plus WhatsApp message ID.',
    operationId: 'findMessages',
    parameters: [instanceParameter],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              where: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  source: { type: 'string' },
                  messageType: { type: 'string' },
                  messageTimestamp: {
                    type: 'object',
                    properties: {
                      gte: { type: 'string', format: 'date-time' },
                      lte: { type: 'string', format: 'date-time' },
                    },
                    additionalProperties: false,
                  },
                  key: {
                    type: 'object',
                    properties: {
                      id: { type: 'string' },
                      fromMe: { type: 'boolean' },
                      remoteJid: { type: 'string' },
                      remoteJidAlt: { type: 'string' },
                      participant: { type: 'string' },
                    },
                    additionalProperties: false,
                  },
                },
                additionalProperties: false,
              },
              page: { type: 'integer', minimum: 1, default: 1 },
              offset: { type: 'integer', minimum: 1, default: 50, description: 'Rows per page.' },
            },
            additionalProperties: false,
          },
        },
      },
    },
    responses: {
      200: {
        description: 'Paginated canonical message rows and acknowledgement evidence.',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['messages'],
              properties: {
                messages: {
                  type: 'object',
                  required: ['total', 'pages', 'currentPage', 'records'],
                  properties: {
                    total: { type: 'integer' },
                    pages: { type: 'integer' },
                    currentPage: { type: 'integer' },
                    records: { type: 'array', items: operationalMessageSchema },
                  },
                  additionalProperties: false,
                },
              },
              additionalProperties: false,
            },
          },
        },
      },
    },
  },
};

for (const [method, definition] of Object.entries(metadata)) {
  paths[`/baileys/${definition.group}/${method}/{instanceName}`] = {
    post: {
      tags: [groupLabels[definition.group][0]],
      summary: definition.displayName,
      description: `${describeMethod(method)} Complete the named fields below. Structured fields accept JSON. JSON request bodies remain supported for API clients.`,
      operationId: `baileys_${method}`,
      parameters: [
        instanceParameter,
        ...(localFirstMethods.has(method)
          ? [
              {
                name: 'live',
                in: 'query',
                required: false,
                description: 'Bypass the local snapshot and query WhatsApp now.',
                schema: { type: 'boolean', default: false },
              },
            ]
          : []),
        ...definition.parameters.map((parameter) => ({
          name: parameter.name,
          in: 'query',
          required: parameter.required,
          description: describeParameter(method, parameter),
          schema: guidedQuerySchema(parameter.schema),
          ...(parameter.schema.type === 'array' ? { style: 'form', explode: true } : {}),
        })),
      ],
      responses: {
        200: {
          description: `${definition.displayName} result.`,
          headers: {
            'X-Evolution-Data-Source': {
              description: 'local when served from PostgreSQL, live when WhatsApp was queried.',
              schema: { type: 'string', enum: ['local', 'live'] },
            },
            'X-Evolution-Data-Age': {
              description: 'Age of the local snapshot in seconds. Present only for local responses.',
              schema: { type: 'integer' },
            },
          },
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['method', 'result'],
                properties: {
                  method: { type: 'string', const: method, description: 'Baileys socket method that ran.' },
                  result: definition.response,
                  diagnostics: {
                    type: 'object',
                    description: 'Non-fatal explanation attached when an otherwise successful result is ambiguous.',
                    additionalProperties: true,
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        400: { description: 'Invalid method parameters or a rejected WhatsApp operation.' },
      },
    },
  };
}

const archiveContract = YAML.parse(fs.readFileSync(archiveOpenApiPath, 'utf8'));

const document = {
  openapi: '3.1.0',
  info: {
    title: 'Evolution API – Baileys 7',
    version: `${manifest.version}-baileys-${installed.version}`,
    description:
      'Typed, grouped HTTP routes for the Baileys WASocket API. Named request fields are generated from the installed Baileys TypeScript declarations. Before using Try it out, click Authorize and enter the Evolution API global API key; Swagger sends it in the apikey header.',
  },
  servers: [{ url: '/', description: 'Current Evolution API server' }],
  security: [{ ApiKeyAuth: [] }],
  tags: [
    { name: 'Registry', description: 'Runtime method discovery.' },
    { name: 'Instance settings', description: 'Per-instance WhatsApp behavior and local database snapshot TTL.' },
    { name: 'Webhooks', description: 'Instance event delivery configuration, including multiple destinations.' },
    {
      name: 'Operational message archive',
      description: 'Canonical local messages, PN/LID identity, provenance, and acknowledgement evidence.',
    },
    ...archiveContract.tags,
    ...Object.values(groupLabels).map(([name, description]) => ({ name, description })),
  ],
  paths: { ...paths, ...archiveContract.paths },
  components: {
    securitySchemes: {
      ApiKeyAuth: {
        type: 'apiKey',
        in: 'header',
        name: 'apikey',
        description: 'Enter the Evolution API global API key configured as AUTHENTICATION_API_KEY.',
      },
    },
    schemas: {
      BinaryValue: {
        oneOf: [
          { type: 'string', description: 'A normal string when the Baileys type permits it.' },
          {
            type: 'object',
            properties: { $base64: { type: 'string', format: 'byte' } },
            required: ['$base64'],
            additionalProperties: false,
          },
        ],
      },
    },
    ...archiveContract.components,
  },
};

fs.writeFileSync(openApiPath, YAML.stringify(document, { lineWidth: 0 }));

const docsDirectory = path.join(root, 'docs/baileys');
fs.mkdirSync(docsDirectory, { recursive: true });
const mdEscape = (value) =>
  String(value ?? '')
    .replaceAll('|', '\\|')
    .replaceAll('\n', ' ');
const renderSchema = (schema) => `\`\`\`json\n${JSON.stringify(schema, null, 2)}\n\`\`\``;
const indexLines = [
  '# Baileys method contracts',
  '',
  'These files are generated from the installed Baileys TypeScript declarations. Every route returns `{ method, result }`; local-first routes also set `X-Evolution-Data-Source` and may set `X-Evolution-Data-Age`.',
  '',
  ...Object.keys(groups).map((group) => `- [${groupLabels[group][0]}](./${group}.md)`),
  '',
  '## Identifier model',
  '',
  "Before storing or joining contacts, group members, messages, or channels, read [WhatsApp identifiers, contacts, groups, and channels](./identifiers.md). It explains PN (`@s.whatsapp.net`) versus LID (`@lid`), group (`@g.us`) and newsletter (`@newsletter`) conversation IDs, message `remoteJid`/`participant` fields, Evolution database IDs, and this fork's normalized participant fields.",
  '',
  'In particular, group membership does **not** create a new person ID. The same WhatsApp person may appear through either their PN JID or LID depending on WhatsApp addressing and available mappings.',
  '',
];
fs.writeFileSync(path.join(docsDirectory, 'README.md'), indexLines.join('\n'));
for (const [group, groupMethods] of Object.entries(groups)) {
  const lines = [`# ${groupLabels[group][0]}`, '', groupLabels[group][1], ''];
  for (const method of groupMethods) {
    const definition = metadata[method];
    lines.push(`## ${definition.displayName} (\`${method}\`)`, '', definition.description, '');
    lines.push(`\`POST /baileys/${group}/${method}/{instanceName}\``, '');
    if (definition.parameters.length) {
      lines.push('| Field | Required | Meaning |', '|---|---:|---|');
      for (const parameter of definition.parameters) {
        lines.push(
          `| \`${parameter.name}\` | ${parameter.required ? 'yes' : 'no'} | ${mdEscape(parameter.schema.description)} |`,
        );
      }
      lines.push('');
    } else lines.push('Request body: `{}`.', '');
    lines.push('Response `result` structure:', '', renderSchema(definition.response), '');
  }
  fs.writeFileSync(path.join(docsDirectory, `${group}.md`), lines.join('\n'));
}
fs.writeFileSync(path.join(root,'docs/baileys/contract-version.json'), JSON.stringify({evolution:manifest.version,baileys:installed.version,methods:[...methods].sort(),unsupportedMethods:[...unsupportedMethods].sort()},null,2)+'\n');
console.log(`Generated ${methods.length} typed Baileys operations from ${installed.version}.`);
 },
              messageId: { type: 'string', minLength: 1, maxLength: 100 },
              confirm: { type: 'boolean', enum: [true] },
            },
          },
        },
      },
    },
    responses: {
      200: { description: 'Native dispatch completed or prior dispatch recorded; persistence is not independently confirmed.' },
      400: { description: 'Experimental flag disabled, invalid bundle, authorization failed, or import outcome unknown.' },
    },
  },
};

paths['/baileys/groups/setHistoryPolicy/{instanceName}'] = {
  post: {
    tags: ['Baileys groups'],
    summary: 'Explicitly change a group history sharing policy',
    description: 'Experimental, disabled by default. Requires current group administrator and confirmation. Supply mode for member-share-mode or enabled for default-share. Enabling default sharing changes behavior when adding members.',
    operationId: 'setGroupHistoryPolicy',
    parameters: [instanceParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['groupJid', 'kind', 'confirm'],
            properties: {
              groupJid: { type: 'string', pattern: '^\\d+(?:-\\d+)?@g\\.us
  post: {
    tags: ['Webhooks'],
    summary: 'Replace an instance webhook destination list',
    description:
      'Atomically replaces all local webhook destinations for an instance. The legacy /webhook/set route remains available for one destination.',
    operationId: 'setManyWebhooks',
    parameters: [instanceParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['webhooks'],
            properties: { webhooks: { type: 'array', minItems: 1, items: webhookEndpointSchema } },
            additionalProperties: false,
          },
        },
      },
    },
    responses: {
      201: { description: 'Saved webhook destinations.' },
      400: { description: 'Invalid destination configuration.' },
    },
  },
};

paths['/webhook/find-all/{instanceName}'] = {
  get: {
    tags: ['Webhooks'],
    summary: 'List an instance webhook destinations',
    operationId: 'listWebhooks',
    parameters: [instanceParameter],
    responses: { 200: { description: 'Webhook destinations.' } },
  },
};

const instanceSettingsSchema = {
  type: 'object',
  required: ['rejectCall', 'groupsIgnore', 'alwaysOnline', 'readMessages', 'readStatus', 'syncFullHistory'],
  properties: {
    rejectCall: { type: 'boolean', description: 'Reject incoming WhatsApp calls.' },
    msgCall: { type: 'string', description: 'Optional message sent when an incoming call is rejected.' },
    groupsIgnore: { type: 'boolean', description: 'Ignore incoming messages from groups.' },
    alwaysOnline: { type: 'boolean', description: 'Keep the connected account presence online.' },
    readMessages: { type: 'boolean', description: 'Automatically mark incoming messages as read.' },
    readStatus: { type: 'boolean', description: 'Automatically mark viewed status posts as read.' },
    syncFullHistory: { type: 'boolean', description: 'Ask WhatsApp for the available full history during pairing.' },
    wavoipToken: { type: 'string', description: 'Optional WA VoIP integration token.' },
    localReadTtlSeconds: {
      type: ['integer', 'null'],
      minimum: 0,
      maximum: 2592000,
      description:
        'Instance default lifetime of local read-through snapshots in seconds; null uses environment defaults.',
    },
    localReadTtlOverrides: {
      type: ['object', 'null'],
      description: 'Per-method snapshot lifetimes in seconds. Exact method names override the instance default.',
      additionalProperties: { type: 'integer', minimum: 0, maximum: 2592000 },
    },
  },
  additionalProperties: false,
};

paths['/settings/find/{instanceName}'] = {
  get: {
    tags: ['Instance settings'],
    summary: 'Get instance behavior and local-read TTL settings',
    operationId: 'findInstanceSettings',
    parameters: [instanceParameter],
    responses: {
      200: {
        description: 'Persisted instance settings.',
        content: { 'application/json': { schema: instanceSettingsSchema } },
      },
    },
  },
};
paths['/settings/set/{instanceName}'] = {
  post: {
    tags: ['Instance settings'],
    summary: 'Set instance behavior and local-read TTL settings',
    operationId: 'setInstanceSettings',
    parameters: [instanceParameter],
    requestBody: { required: true, content: { 'application/json': { schema: instanceSettingsSchema } } },
    responses: { 201: { description: 'Settings persisted for the instance.' } },
  },
};

const operationalMessageSchema = {
  type: 'object',
  required: [
    'id',
    'key',
    'messageType',
    'message',
    'messageTimestamp',
    'instanceId',
    'status',
    'archiveOrigin',
    'archiveState',
    'MessageUpdate',
  ],
  properties: {
    id: { type: 'string', description: 'Evolution database row ID. Do not use it as the WhatsApp message identity.' },
    waMessageId: {
      type: ['string', 'null'],
      description:
        'Stable WhatsApp message ID, unique within the instance. Null is possible only for ambiguous legacy rows.',
    },
    key: {
      type: 'object',
      description:
        'Original Baileys message key. Existing integrations may continue reading id, remoteJid, remoteJidAlt, fromMe, and participant here.',
      additionalProperties: true,
    },
    remoteJid: { type: ['string', 'null'], description: 'First observed chat JID for the canonical message.' },
    remoteJidAlt: {
      type: ['string', 'null'],
      description: 'Alternate PN or LID address observed for the same WhatsApp message. It never replaces remoteJid.',
    },
    pushName: { type: ['string', 'null'] },
    messageType: { type: 'string' },
    message: { type: 'object', additionalProperties: true, description: 'Baileys message content.' },
    messageTimestamp: { type: 'integer', description: 'WhatsApp message time as Unix seconds.' },
    instanceId: { type: 'string' },
    source: { type: ['string', 'null'] },
    contextInfo: { type: ['object', 'null'], additionalProperties: true },
    status: {
      type: ['string', 'null'],
      description: 'Highest non-regressing Baileys acknowledgement observed for this message.',
    },
    archiveOrigin: {
      type: 'string',
      enum: ['LOCAL_OUTBOUND', 'WHATSAPP_EVENT', 'HISTORY_SYNC', 'LEGACY'],
      description: 'Where Evolution first learned about this operational message.',
    },
    archiveState: {
      type: 'string',
      enum: ['PROVISIONAL', 'SERVER_ACCEPTED', 'AUTHORITATIVE', 'DELIVERED', 'READ', 'PLAYED', 'FAILED'],
      description: 'Monotonic evidence state. PROVISIONAL is local only; SERVER_ACCEPTED is not delivery proof.',
    },
    serverAcceptedAt: { type: ['string', 'null'], format: 'date-time' },
    deliveredAt: { type: ['string', 'null'], format: 'date-time' },
    readAt: { type: ['string', 'null'], format: 'date-time' },
    MessageUpdate: {
      type: 'array',
      description: 'Distinct acknowledgement observations. Use DELIVERY_ACK, READ, or PLAYED as delivery evidence.',
      items: {
        type: 'object',
        required: ['status'],
        properties: { status: { type: 'string' } },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

paths['/chat/findMessages/{instanceName}'] = {
  post: {
    tags: ['Operational message archive'],
    summary: 'Search canonical locally stored messages',
    description:
      'Reads the local database only. PN and LID filters match both the primary and alternate JID. New messages are idempotent by instance plus WhatsApp message ID.',
    operationId: 'findMessages',
    parameters: [instanceParameter],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              where: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  source: { type: 'string' },
                  messageType: { type: 'string' },
                  messageTimestamp: {
                    type: 'object',
                    properties: {
                      gte: { type: 'string', format: 'date-time' },
                      lte: { type: 'string', format: 'date-time' },
                    },
                    additionalProperties: false,
                  },
                  key: {
                    type: 'object',
                    properties: {
                      id: { type: 'string' },
                      fromMe: { type: 'boolean' },
                      remoteJid: { type: 'string' },
                      remoteJidAlt: { type: 'string' },
                      participant: { type: 'string' },
                    },
                    additionalProperties: false,
                  },
                },
                additionalProperties: false,
              },
              page: { type: 'integer', minimum: 1, default: 1 },
              offset: { type: 'integer', minimum: 1, default: 50, description: 'Rows per page.' },
            },
            additionalProperties: false,
          },
        },
      },
    },
    responses: {
      200: {
        description: 'Paginated canonical message rows and acknowledgement evidence.',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['messages'],
              properties: {
                messages: {
                  type: 'object',
                  required: ['total', 'pages', 'currentPage', 'records'],
                  properties: {
                    total: { type: 'integer' },
                    pages: { type: 'integer' },
                    currentPage: { type: 'integer' },
                    records: { type: 'array', items: operationalMessageSchema },
                  },
                  additionalProperties: false,
                },
              },
              additionalProperties: false,
            },
          },
        },
      },
    },
  },
};

for (const [method, definition] of Object.entries(metadata)) {
  paths[`/baileys/${definition.group}/${method}/{instanceName}`] = {
    post: {
      tags: [groupLabels[definition.group][0]],
      summary: definition.displayName,
      description: `${describeMethod(method)} Complete the named fields below. Structured fields accept JSON. JSON request bodies remain supported for API clients.`,
      operationId: `baileys_${method}`,
      parameters: [
        instanceParameter,
        ...(localFirstMethods.has(method)
          ? [
              {
                name: 'live',
                in: 'query',
                required: false,
                description: 'Bypass the local snapshot and query WhatsApp now.',
                schema: { type: 'boolean', default: false },
              },
            ]
          : []),
        ...definition.parameters.map((parameter) => ({
          name: parameter.name,
          in: 'query',
          required: parameter.required,
          description: describeParameter(method, parameter),
          schema: guidedQuerySchema(parameter.schema),
          ...(parameter.schema.type === 'array' ? { style: 'form', explode: true } : {}),
        })),
      ],
      responses: {
        200: {
          description: `${definition.displayName} result.`,
          headers: {
            'X-Evolution-Data-Source': {
              description: 'local when served from PostgreSQL, live when WhatsApp was queried.',
              schema: { type: 'string', enum: ['local', 'live'] },
            },
            'X-Evolution-Data-Age': {
              description: 'Age of the local snapshot in seconds. Present only for local responses.',
              schema: { type: 'integer' },
            },
          },
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['method', 'result'],
                properties: {
                  method: { type: 'string', const: method, description: 'Baileys socket method that ran.' },
                  result: definition.response,
                  diagnostics: {
                    type: 'object',
                    description: 'Non-fatal explanation attached when an otherwise successful result is ambiguous.',
                    additionalProperties: true,
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        400: { description: 'Invalid method parameters or a rejected WhatsApp operation.' },
      },
    },
  };
}

const archiveContract = YAML.parse(fs.readFileSync(archiveOpenApiPath, 'utf8'));

const document = {
  openapi: '3.1.0',
  info: {
    title: 'Evolution API – Baileys 7',
    version: `${manifest.version}-baileys-${installed.version}`,
    description:
      'Typed, grouped HTTP routes for the Baileys WASocket API. Named request fields are generated from the installed Baileys TypeScript declarations. Before using Try it out, click Authorize and enter the Evolution API global API key; Swagger sends it in the apikey header.',
  },
  servers: [{ url: '/', description: 'Current Evolution API server' }],
  security: [{ ApiKeyAuth: [] }],
  tags: [
    { name: 'Registry', description: 'Runtime method discovery.' },
    { name: 'Instance settings', description: 'Per-instance WhatsApp behavior and local database snapshot TTL.' },
    { name: 'Webhooks', description: 'Instance event delivery configuration, including multiple destinations.' },
    {
      name: 'Operational message archive',
      description: 'Canonical local messages, PN/LID identity, provenance, and acknowledgement evidence.',
    },
    ...archiveContract.tags,
    ...Object.values(groupLabels).map(([name, description]) => ({ name, description })),
  ],
  paths: { ...paths, ...archiveContract.paths },
  components: {
    securitySchemes: {
      ApiKeyAuth: {
        type: 'apiKey',
        in: 'header',
        name: 'apikey',
        description: 'Enter the Evolution API global API key configured as AUTHENTICATION_API_KEY.',
      },
    },
    schemas: {
      BinaryValue: {
        oneOf: [
          { type: 'string', description: 'A normal string when the Baileys type permits it.' },
          {
            type: 'object',
            properties: { $base64: { type: 'string', format: 'byte' } },
            required: ['$base64'],
            additionalProperties: false,
          },
        ],
      },
    },
    ...archiveContract.components,
  },
};

fs.writeFileSync(openApiPath, YAML.stringify(document, { lineWidth: 0 }));

const docsDirectory = path.join(root, 'docs/baileys');
fs.mkdirSync(docsDirectory, { recursive: true });
const mdEscape = (value) =>
  String(value ?? '')
    .replaceAll('|', '\\|')
    .replaceAll('\n', ' ');
const renderSchema = (schema) => `\`\`\`json\n${JSON.stringify(schema, null, 2)}\n\`\`\``;
const indexLines = [
  '# Baileys method contracts',
  '',
  'These files are generated from the installed Baileys TypeScript declarations. Every route returns `{ method, result }`; local-first routes also set `X-Evolution-Data-Source` and may set `X-Evolution-Data-Age`.',
  '',
  ...Object.keys(groups).map((group) => `- [${groupLabels[group][0]}](./${group}.md)`),
  '',
  '## Identifier model',
  '',
  "Before storing or joining contacts, group members, messages, or channels, read [WhatsApp identifiers, contacts, groups, and channels](./identifiers.md). It explains PN (`@s.whatsapp.net`) versus LID (`@lid`), group (`@g.us`) and newsletter (`@newsletter`) conversation IDs, message `remoteJid`/`participant` fields, Evolution database IDs, and this fork's normalized participant fields.",
  '',
  'In particular, group membership does **not** create a new person ID. The same WhatsApp person may appear through either their PN JID or LID depending on WhatsApp addressing and available mappings.',
  '',
];
fs.writeFileSync(path.join(docsDirectory, 'README.md'), indexLines.join('\n'));
for (const [group, groupMethods] of Object.entries(groups)) {
  const lines = [`# ${groupLabels[group][0]}`, '', groupLabels[group][1], ''];
  for (const method of groupMethods) {
    const definition = metadata[method];
    lines.push(`## ${definition.displayName} (\`${method}\`)`, '', definition.description, '');
    lines.push(`\`POST /baileys/${group}/${method}/{instanceName}\``, '');
    if (definition.parameters.length) {
      lines.push('| Field | Required | Meaning |', '|---|---:|---|');
      for (const parameter of definition.parameters) {
        lines.push(
          `| \`${parameter.name}\` | ${parameter.required ? 'yes' : 'no'} | ${mdEscape(parameter.schema.description)} |`,
        );
      }
      lines.push('');
    } else lines.push('Request body: `{}`.', '');
    lines.push('Response `result` structure:', '', renderSchema(definition.response), '');
  }
  fs.writeFileSync(path.join(docsDirectory, `${group}.md`), lines.join('\n'));
}
fs.writeFileSync(path.join(root,'docs/baileys/contract-version.json'), JSON.stringify({evolution:manifest.version,baileys:installed.version,methods:[...methods].sort(),unsupportedMethods:[...unsupportedMethods].sort()},null,2)+'\n');
console.log(`Generated ${methods.length} typed Baileys operations from ${installed.version}.`);
 },
              kind: { type: 'string', enum: ['member-share-mode', 'default-share'] },
              mode: { type: 'string', enum: ['admin_share', 'all_member_share'] },
              enabled: { type: 'boolean' },
              confirm: { type: 'boolean', enum: [true] },
            },
          },
        },
      },
    },
    responses: {
      200: { description: 'Native operation acknowledged; remote state is not independently verified.' },
      400: { description: 'Experimental flag disabled, invalid policy, authorization failed, or outcome unknown.' },
    },
  },
};

paths['/webhook/set-many/{instanceName}'] = {
  post: {
    tags: ['Webhooks'],
    summary: 'Replace an instance webhook destination list',
    description:
      'Atomically replaces all local webhook destinations for an instance. The legacy /webhook/set route remains available for one destination.',
    operationId: 'setManyWebhooks',
    parameters: [instanceParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['webhooks'],
            properties: { webhooks: { type: 'array', minItems: 1, items: webhookEndpointSchema } },
            additionalProperties: false,
          },
        },
      },
    },
    responses: {
      201: { description: 'Saved webhook destinations.' },
      400: { description: 'Invalid destination configuration.' },
    },
  },
};

paths['/webhook/find-all/{instanceName}'] = {
  get: {
    tags: ['Webhooks'],
    summary: 'List an instance webhook destinations',
    operationId: 'listWebhooks',
    parameters: [instanceParameter],
    responses: { 200: { description: 'Webhook destinations.' } },
  },
};

const instanceSettingsSchema = {
  type: 'object',
  required: ['rejectCall', 'groupsIgnore', 'alwaysOnline', 'readMessages', 'readStatus', 'syncFullHistory'],
  properties: {
    rejectCall: { type: 'boolean', description: 'Reject incoming WhatsApp calls.' },
    msgCall: { type: 'string', description: 'Optional message sent when an incoming call is rejected.' },
    groupsIgnore: { type: 'boolean', description: 'Ignore incoming messages from groups.' },
    alwaysOnline: { type: 'boolean', description: 'Keep the connected account presence online.' },
    readMessages: { type: 'boolean', description: 'Automatically mark incoming messages as read.' },
    readStatus: { type: 'boolean', description: 'Automatically mark viewed status posts as read.' },
    syncFullHistory: { type: 'boolean', description: 'Ask WhatsApp for the available full history during pairing.' },
    wavoipToken: { type: 'string', description: 'Optional WA VoIP integration token.' },
    localReadTtlSeconds: {
      type: ['integer', 'null'],
      minimum: 0,
      maximum: 2592000,
      description:
        'Instance default lifetime of local read-through snapshots in seconds; null uses environment defaults.',
    },
    localReadTtlOverrides: {
      type: ['object', 'null'],
      description: 'Per-method snapshot lifetimes in seconds. Exact method names override the instance default.',
      additionalProperties: { type: 'integer', minimum: 0, maximum: 2592000 },
    },
  },
  additionalProperties: false,
};

paths['/settings/find/{instanceName}'] = {
  get: {
    tags: ['Instance settings'],
    summary: 'Get instance behavior and local-read TTL settings',
    operationId: 'findInstanceSettings',
    parameters: [instanceParameter],
    responses: {
      200: {
        description: 'Persisted instance settings.',
        content: { 'application/json': { schema: instanceSettingsSchema } },
      },
    },
  },
};
paths['/settings/set/{instanceName}'] = {
  post: {
    tags: ['Instance settings'],
    summary: 'Set instance behavior and local-read TTL settings',
    operationId: 'setInstanceSettings',
    parameters: [instanceParameter],
    requestBody: { required: true, content: { 'application/json': { schema: instanceSettingsSchema } } },
    responses: { 201: { description: 'Settings persisted for the instance.' } },
  },
};

const operationalMessageSchema = {
  type: 'object',
  required: [
    'id',
    'key',
    'messageType',
    'message',
    'messageTimestamp',
    'instanceId',
    'status',
    'archiveOrigin',
    'archiveState',
    'MessageUpdate',
  ],
  properties: {
    id: { type: 'string', description: 'Evolution database row ID. Do not use it as the WhatsApp message identity.' },
    waMessageId: {
      type: ['string', 'null'],
      description:
        'Stable WhatsApp message ID, unique within the instance. Null is possible only for ambiguous legacy rows.',
    },
    key: {
      type: 'object',
      description:
        'Original Baileys message key. Existing integrations may continue reading id, remoteJid, remoteJidAlt, fromMe, and participant here.',
      additionalProperties: true,
    },
    remoteJid: { type: ['string', 'null'], description: 'First observed chat JID for the canonical message.' },
    remoteJidAlt: {
      type: ['string', 'null'],
      description: 'Alternate PN or LID address observed for the same WhatsApp message. It never replaces remoteJid.',
    },
    pushName: { type: ['string', 'null'] },
    messageType: { type: 'string' },
    message: { type: 'object', additionalProperties: true, description: 'Baileys message content.' },
    messageTimestamp: { type: 'integer', description: 'WhatsApp message time as Unix seconds.' },
    instanceId: { type: 'string' },
    source: { type: ['string', 'null'] },
    contextInfo: { type: ['object', 'null'], additionalProperties: true },
    status: {
      type: ['string', 'null'],
      description: 'Highest non-regressing Baileys acknowledgement observed for this message.',
    },
    archiveOrigin: {
      type: 'string',
      enum: ['LOCAL_OUTBOUND', 'WHATSAPP_EVENT', 'HISTORY_SYNC', 'LEGACY'],
      description: 'Where Evolution first learned about this operational message.',
    },
    archiveState: {
      type: 'string',
      enum: ['PROVISIONAL', 'SERVER_ACCEPTED', 'AUTHORITATIVE', 'DELIVERED', 'READ', 'PLAYED', 'FAILED'],
      description: 'Monotonic evidence state. PROVISIONAL is local only; SERVER_ACCEPTED is not delivery proof.',
    },
    serverAcceptedAt: { type: ['string', 'null'], format: 'date-time' },
    deliveredAt: { type: ['string', 'null'], format: 'date-time' },
    readAt: { type: ['string', 'null'], format: 'date-time' },
    MessageUpdate: {
      type: 'array',
      description: 'Distinct acknowledgement observations. Use DELIVERY_ACK, READ, or PLAYED as delivery evidence.',
      items: {
        type: 'object',
        required: ['status'],
        properties: { status: { type: 'string' } },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

paths['/chat/findMessages/{instanceName}'] = {
  post: {
    tags: ['Operational message archive'],
    summary: 'Search canonical locally stored messages',
    description:
      'Reads the local database only. PN and LID filters match both the primary and alternate JID. New messages are idempotent by instance plus WhatsApp message ID.',
    operationId: 'findMessages',
    parameters: [instanceParameter],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              where: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  source: { type: 'string' },
                  messageType: { type: 'string' },
                  messageTimestamp: {
                    type: 'object',
                    properties: {
                      gte: { type: 'string', format: 'date-time' },
                      lte: { type: 'string', format: 'date-time' },
                    },
                    additionalProperties: false,
                  },
                  key: {
                    type: 'object',
                    properties: {
                      id: { type: 'string' },
                      fromMe: { type: 'boolean' },
                      remoteJid: { type: 'string' },
                      remoteJidAlt: { type: 'string' },
                      participant: { type: 'string' },
                    },
                    additionalProperties: false,
                  },
                },
                additionalProperties: false,
              },
              page: { type: 'integer', minimum: 1, default: 1 },
              offset: { type: 'integer', minimum: 1, default: 50, description: 'Rows per page.' },
            },
            additionalProperties: false,
          },
        },
      },
    },
    responses: {
      200: {
        description: 'Paginated canonical message rows and acknowledgement evidence.',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['messages'],
              properties: {
                messages: {
                  type: 'object',
                  required: ['total', 'pages', 'currentPage', 'records'],
                  properties: {
                    total: { type: 'integer' },
                    pages: { type: 'integer' },
                    currentPage: { type: 'integer' },
                    records: { type: 'array', items: operationalMessageSchema },
                  },
                  additionalProperties: false,
                },
              },
              additionalProperties: false,
            },
          },
        },
      },
    },
  },
};

for (const [method, definition] of Object.entries(metadata)) {
  paths[`/baileys/${definition.group}/${method}/{instanceName}`] = {
    post: {
      tags: [groupLabels[definition.group][0]],
      summary: definition.displayName,
      description: `${describeMethod(method)} Complete the named fields below. Structured fields accept JSON. JSON request bodies remain supported for API clients.`,
      operationId: `baileys_${method}`,
      parameters: [
        instanceParameter,
        ...(localFirstMethods.has(method)
          ? [
              {
                name: 'live',
                in: 'query',
                required: false,
                description: 'Bypass the local snapshot and query WhatsApp now.',
                schema: { type: 'boolean', default: false },
              },
            ]
          : []),
        ...definition.parameters.map((parameter) => ({
          name: parameter.name,
          in: 'query',
          required: parameter.required,
          description: describeParameter(method, parameter),
          schema: guidedQuerySchema(parameter.schema),
          ...(parameter.schema.type === 'array' ? { style: 'form', explode: true } : {}),
        })),
      ],
      responses: {
        200: {
          description: `${definition.displayName} result.`,
          headers: {
            'X-Evolution-Data-Source': {
              description: 'local when served from PostgreSQL, live when WhatsApp was queried.',
              schema: { type: 'string', enum: ['local', 'live'] },
            },
            'X-Evolution-Data-Age': {
              description: 'Age of the local snapshot in seconds. Present only for local responses.',
              schema: { type: 'integer' },
            },
          },
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['method', 'result'],
                properties: {
                  method: { type: 'string', const: method, description: 'Baileys socket method that ran.' },
                  result: definition.response,
                  diagnostics: {
                    type: 'object',
                    description: 'Non-fatal explanation attached when an otherwise successful result is ambiguous.',
                    additionalProperties: true,
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        400: { description: 'Invalid method parameters or a rejected WhatsApp operation.' },
      },
    },
  };
}

const archiveContract = YAML.parse(fs.readFileSync(archiveOpenApiPath, 'utf8'));

const document = {
  openapi: '3.1.0',
  info: {
    title: 'Evolution API – Baileys 7',
    version: `${manifest.version}-baileys-${installed.version}`,
    description:
      'Typed, grouped HTTP routes for the Baileys WASocket API. Named request fields are generated from the installed Baileys TypeScript declarations. Before using Try it out, click Authorize and enter the Evolution API global API key; Swagger sends it in the apikey header.',
  },
  servers: [{ url: '/', description: 'Current Evolution API server' }],
  security: [{ ApiKeyAuth: [] }],
  tags: [
    { name: 'Registry', description: 'Runtime method discovery.' },
    { name: 'Instance settings', description: 'Per-instance WhatsApp behavior and local database snapshot TTL.' },
    { name: 'Webhooks', description: 'Instance event delivery configuration, including multiple destinations.' },
    {
      name: 'Operational message archive',
      description: 'Canonical local messages, PN/LID identity, provenance, and acknowledgement evidence.',
    },
    ...archiveContract.tags,
    ...Object.values(groupLabels).map(([name, description]) => ({ name, description })),
  ],
  paths: { ...paths, ...archiveContract.paths },
  components: {
    securitySchemes: {
      ApiKeyAuth: {
        type: 'apiKey',
        in: 'header',
        name: 'apikey',
        description: 'Enter the Evolution API global API key configured as AUTHENTICATION_API_KEY.',
      },
    },
    schemas: {
      BinaryValue: {
        oneOf: [
          { type: 'string', description: 'A normal string when the Baileys type permits it.' },
          {
            type: 'object',
            properties: { $base64: { type: 'string', format: 'byte' } },
            required: ['$base64'],
            additionalProperties: false,
          },
        ],
      },
    },
    ...archiveContract.components,
  },
};

fs.writeFileSync(openApiPath, YAML.stringify(document, { lineWidth: 0 }));

const docsDirectory = path.join(root, 'docs/baileys');
fs.mkdirSync(docsDirectory, { recursive: true });
const mdEscape = (value) =>
  String(value ?? '')
    .replaceAll('|', '\\|')
    .replaceAll('\n', ' ');
const renderSchema = (schema) => `\`\`\`json\n${JSON.stringify(schema, null, 2)}\n\`\`\``;
const indexLines = [
  '# Baileys method contracts',
  '',
  'These files are generated from the installed Baileys TypeScript declarations. Every route returns `{ method, result }`; local-first routes also set `X-Evolution-Data-Source` and may set `X-Evolution-Data-Age`.',
  '',
  ...Object.keys(groups).map((group) => `- [${groupLabels[group][0]}](./${group}.md)`),
  '',
  '## Identifier model',
  '',
  "Before storing or joining contacts, group members, messages, or channels, read [WhatsApp identifiers, contacts, groups, and channels](./identifiers.md). It explains PN (`@s.whatsapp.net`) versus LID (`@lid`), group (`@g.us`) and newsletter (`@newsletter`) conversation IDs, message `remoteJid`/`participant` fields, Evolution database IDs, and this fork's normalized participant fields.",
  '',
  'In particular, group membership does **not** create a new person ID. The same WhatsApp person may appear through either their PN JID or LID depending on WhatsApp addressing and available mappings.',
  '',
];
fs.writeFileSync(path.join(docsDirectory, 'README.md'), indexLines.join('\n'));
for (const [group, groupMethods] of Object.entries(groups)) {
  const lines = [`# ${groupLabels[group][0]}`, '', groupLabels[group][1], ''];
  for (const method of groupMethods) {
    const definition = metadata[method];
    lines.push(`## ${definition.displayName} (\`${method}\`)`, '', definition.description, '');
    lines.push(`\`POST /baileys/${group}/${method}/{instanceName}\``, '');
    if (definition.parameters.length) {
      lines.push('| Field | Required | Meaning |', '|---|---:|---|');
      for (const parameter of definition.parameters) {
        lines.push(
          `| \`${parameter.name}\` | ${parameter.required ? 'yes' : 'no'} | ${mdEscape(parameter.schema.description)} |`,
        );
      }
      lines.push('');
    } else lines.push('Request body: `{}`.', '');
    lines.push('Response `result` structure:', '', renderSchema(definition.response), '');
  }
  fs.writeFileSync(path.join(docsDirectory, `${group}.md`), lines.join('\n'));
}
fs.writeFileSync(path.join(root,'docs/baileys/contract-version.json'), JSON.stringify({evolution:manifest.version,baileys:installed.version,methods:[...methods].sort(),unsupportedMethods:[...unsupportedMethods].sort()},null,2)+'\n');
console.log(`Generated ${methods.length} typed Baileys operations from ${installed.version}.`);
