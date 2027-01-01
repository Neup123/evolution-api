import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import ts from 'typescript';

// Reviewed compatibility boundary for a security-only provider upgrade.
// Never import/evaluate the native Baileys runtime or the generated TS module.
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const canonical = value => Array.isArray(value) ? value.map(canonical) :
  record(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

export function requestFingerprint(metadata) {
  const requests = Object.fromEntries(Object.keys(metadata).sort().map(method => [method, metadata[method].parameters]));
  return createHash('sha256').update(JSON.stringify(canonical(requests))).digest('hex');
}

export function readReviewedRequestPolicy(root) {
  const review = JSON.parse(fs.readFileSync(path.join(root, 'scripts/baileys-740-review.json'), 'utf8'));
  if (review.sourceRevision !== 'bd5204e75af93fdf7176f3e0b42297f4f9f9e25e' ||
      review.sourceGeneratedBlob !== 'e09131c48fad4baf688f2bb44627813f98b1fcab' ||
      review.sourceBaileysVersion !== '7.3.1' || review.targetBaileysVersion !== '7.4.0' ||
      !/^[a-f0-9]{64}$/.test(review.requestSha256) || !record(review.requestOverrides) ||
      !record(review.responseGenericBudget))
    throw new Error('Unreviewed Baileys 7.4 request compatibility policy');
  return review;
}

export function applyReviewedRequests(metadata, review, installedVersion) {
  if (installedVersion !== review.targetBaileysVersion) throw new Error('Wrong Baileys request policy version');
  for (const [method, previous] of Object.entries(review.requestOverrides)) {
    const current = metadata[method]?.parameters;
    if (!Array.isArray(previous) || !Array.isArray(current) || current.length < previous.length ||
        previous.some((old, i) => old.name !== current[i].name || old.rest !== current[i].rest ||
          (!old.required && current[i].required)) ||
        current.slice(previous.length).some(parameter => parameter.required || parameter.rest))
      throw new Error('Reviewed public request is incompatible with installed native signature: ' + method);
    // New provider options are not part of this security-only public API. The
    // old field schemas, names, order and requiredness are retained exactly.
    metadata[method].parameters = structuredClone(previous);
  }
  if (requestFingerprint(metadata) !== review.requestSha256)
    throw new Error('Unreviewed Baileys 7.4 public request schema drift');
  return metadata;
}

export function readGeneratedMethodMetadata(source, filename = 'baileys.generated.ts') {
  const parsed = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  if (parsed.parseDiagnostics.length) throw new Error('Invalid generated Baileys metadata syntax');
  const declarations = parsed.statements.filter(ts.isVariableStatement)
    .flatMap(statement => Array.from(statement.declarationList.declarations))
    .filter(declaration => ts.isIdentifier(declaration.name) && declaration.name.text === 'BAILEYS_METHOD_METADATA');
  if (declarations.length !== 1 || !declarations[0].initializer)
    throw new Error('Generated Baileys metadata declaration missing or ambiguous');
  function literal(node) {
    if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) return literal(node.expression);
    if (ts.isObjectLiteralExpression(node)) {
      const pairs = node.properties.map(property => {
        if (!ts.isPropertyAssignment(property) ||
            !(ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name) || ts.isNumericLiteral(property.name)))
          throw new Error('Nonliteral generated Baileys metadata property');
        return [property.name.text, literal(property.initializer)];
      });
      if (new Set(pairs.map(([key]) => key)).size !== pairs.length)
        throw new Error('Duplicate generated Baileys metadata property');
      return Object.fromEntries(pairs);
    }
    if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken &&
        ts.isNumericLiteral(node.operand)) return -Number(node.operand.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    throw new Error('Nonliteral generated Baileys metadata value');
  }
  return literal(declarations[0].initializer);
}

export function genericResponseCount(value) {
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + genericResponseCount(item), 0);
  if (!record(value)) return 0;
  return (value.description === 'any' || value.description === 'unknown' ? 1 : 0) +
    Object.values(value).reduce((sum, child) => sum + genericResponseCount(child), 0);
}

export function assertReviewedResponseShapes(metadata, review) {
  for (const [method, value] of Object.entries(metadata)) {
    const budget = own(review.responseGenericBudget, method) ? review.responseGenericBudget[method] : 0;
    if (!Number.isSafeInteger(budget) || budget < 0 || !record(value.response) ||
        genericResponseCount(value.response) > budget)
      throw new Error('Unreviewed generic Baileys response degradation: ' + method);
  }
  // 7.4's explicit ParticipantUpdateResult is an intersection of native
  // record types. The old walker collapsed it to a description-only object.
  for (const method of ['groupParticipantsUpdate', 'communityParticipantsUpdate']) {
    const schema = metadata[method]?.response;
    const items = schema?.items;
    if (schema?.type !== 'array' || items?.type !== 'object' ||
        !['status', 'jid', 'content', 'addOutcome', 'requestError'].every(key => own(items.properties ?? {}, key)))
      throw new Error('Incomplete reviewed native participant response: ' + method);
  }
  // BinaryNode's actual native content can be a string, bytes, or child nodes.
  // Never claim that these typed 7.4 responses are merely generic/any objects.
  for (const method of ['query', 'issuePrivacyTokens', 'newsletterFetchMessages', 'sendWAMBuffer',
    'updateBussinesProfile', 'removeCoverPhoto']) {
    const schema = metadata[method]?.response, content = schema?.properties?.content;
    if (schema?.type !== 'object' || !own(schema.properties ?? {}, 'tag') || !own(schema.properties ?? {}, 'attrs') ||
        !Array.isArray(content?.anyOf) || !content.anyOf.some(member => member.type === 'array') ||
        !content.anyOf.some(member => member.type === 'string') ||
        !content.anyOf.some(member => member.oneOf?.some(binary => binary.properties?.$base64)))
      throw new Error('Incomplete reviewed native BinaryNode response: ' + method);
  }
}

