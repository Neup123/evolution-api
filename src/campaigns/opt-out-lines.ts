import type { CampaignDefinition } from './model';
import defaults from './opt-out-line-defaults.json';

export const defaultOptOutLines: Readonly<Record<string, { text: string; keyword: string }>> = defaults;

export const normalizeOptOutPhrase = (value: string) =>
  value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
/** Match a literal response phrase, without treating a placeholder as an empty word boundary. */
const containsLiteralPhrase = (line: string, phrase: string) => {
  const keyword = normalizeOptOutPhrase(phrase);
  if (!keyword) return false;
  const literals = line.split(/\{\{[^}]*\}\}/g);
  return literals.some((literal, index) => {
    const normalized = normalizeOptOutPhrase(literal);
    if (!normalized) return false;
    const raw = literal.normalize('NFKD');
    // A phrase at a placeholder edge must have a literal delimiter. A variable
    // can expand to letters or digits, so deleting it would fabricate a boundary.
    const leftBoundary = index === 0 || /^[^\p{L}\p{N}\p{M}]/u.test(raw);
    const rightBoundary = index === literals.length - 1 || /[^\p{L}\p{N}\p{M}]$/u.test(raw);
    return ((leftBoundary ? ' ' : '|') + normalized + (rightBoundary ? ' ' : '|')).includes(' ' + keyword + ' ');
  });
};
function languageDefault(campaign: CampaignDefinition, language: string) {
  const base = language.toLowerCase().split('-')[0];
  const fallback = campaign.fallbackLanguage.toLowerCase().split('-')[0];
  return defaults[base] ?? defaults[fallback] ?? defaults.en;
}
function inheritsFallbackLine(campaign: CampaignDefinition, language: string): boolean {
  const base = language.toLowerCase().split('-')[0];
  return (
    campaign.optOutLines?.[language] === undefined &&
    !Object.prototype.hasOwnProperty.call(defaults, base) &&
    campaign.optOutLines?.[campaign.fallbackLanguage] !== undefined
  );
}
export function optOutLine(campaign: CampaignDefinition, language: string) {
  return (
    campaign.optOutLines?.[language] ??
    (inheritsFallbackLine(campaign, language)
      ? campaign.optOutLines[campaign.fallbackLanguage]
      : languageDefault(campaign, language).text)
  );
}
export function optOutKeywords(campaign: CampaignDefinition, language: string): string[] {
  return [
    languageDefault(campaign, language).keyword,
    ...(campaign.optOutKeywords[language] ?? []),
    ...(inheritsFallbackLine(campaign, language) ? (campaign.optOutKeywords[campaign.fallbackLanguage] ?? []) : []),
  ];
}
const containsPhrase = (text: string, phrase: string) =>
  !!normalizeOptOutPhrase(phrase) &&
  (' ' + normalizeOptOutPhrase(text) + ' ').includes(' ' + normalizeOptOutPhrase(phrase) + ' ');

/** Strict validation for new/edited campaign definitions. */
export function validOptOutLine(campaign: CampaignDefinition, language: string): boolean {
  const line = optOutLine(campaign, language);
  return (
    typeof line === 'string' &&
    line.trim().length > 0 &&
    !/[\r\n]/.test(line) &&
    optOutKeywords(campaign, language).some((keyword) => containsLiteralPhrase(line, keyword))
  );
}

/** Previously accepted stored settings retain their eligibility during a draft upgrade. */
export function validStoredOptOutLine(campaign: CampaignDefinition, language: string): boolean {
  const line = optOutLine(campaign, language);
  return (
    typeof line === 'string' &&
    line.trim().length > 0 &&
    !/[\r\n]/.test(line) &&
    optOutKeywords(campaign, language).some((keyword) => containsPhrase(line.replace(/\{\{[^}]*\}\}/g, ''), keyword))
  );
}

/** Preserve a resolved legacy line if safe; otherwise use the same safe language default.
 * This only changes the emitted message, never its stored campaign definition.
 */
export function safeRenderedOptOutLine(campaign: CampaignDefinition, language: string, rendered: string): string {
  const advertised = optOutLine(campaign, language).replace(/\{\{[^}]*\}\}/g, '');
  if (
    optOutKeywords(campaign, language).some(
      (keyword) => containsPhrase(advertised, keyword) && containsPhrase(rendered, keyword),
    )
  )
    return rendered.trim();
  return languageDefault(campaign, language).text;
}

export function appendOptOutLine(text: string, line: string, previousLine?: string): string {
  const clean = line.trim();
  const previous = previousLine?.trim();
  const body = text
    .split(/\r\n|[\n\r\u2028\u2029]/)
    .filter((part) => part.trim() !== clean && (!previous || part.trim() !== previous))
    .join('\n')
    .trimEnd();
  return body ? body + '\n' + clean : clean;
}
export function advertisedOptOutKeywords(campaign: CampaignDefinition): string[] {
  const languages = new Set([
    ...Object.keys(campaign.templates),
    ...Object.keys(campaign.inboundTrigger?.templates ?? {}),
  ]);
  return [...new Set([...languages].flatMap((language) => optOutKeywords(campaign, language)))];
}
