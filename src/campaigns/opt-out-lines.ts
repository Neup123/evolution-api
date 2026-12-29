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
const containsPhrase = (text: string, phrase: string) =>
  !!normalizeOptOutPhrase(phrase) &&
  (' ' + normalizeOptOutPhrase(text) + ' ').includes(' ' + normalizeOptOutPhrase(phrase) + ' ');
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
export function validOptOutLine(campaign: CampaignDefinition, language: string): boolean {
  const line = optOutLine(campaign, language);
  return (
    typeof line === 'string' &&
    line.trim().length > 0 &&
    !/[\r\n]/.test(line) &&
    optOutKeywords(campaign, language).some((keyword) => containsPhrase(line.replace(/\{\{[^}]*\}\}/g, ''), keyword))
  );
}
export function appendOptOutLine(text: string, line: string): string {
  const clean = line.trim();
  const body = text
    .split(/\r?\n/)
    .filter((part) => part.trim() !== clean)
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
