import type { CampaignDefinition } from './model';
import defaults from './opt-out-lines.json';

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
export function optOutLine(campaign: CampaignDefinition, language: string) {
  const base = language.toLowerCase().split('-')[0];
  const fallback = defaults[base] ?? defaults.en;
  return campaign.optOutLines?.[language] ?? fallback.text;
}
export function optOutKeywords(campaign: CampaignDefinition, language: string): string[] {
  const base = language.toLowerCase().split('-')[0];
  return [defaults[base]?.keyword ?? defaults.en.keyword, ...(campaign.optOutKeywords[language] ?? [])];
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
