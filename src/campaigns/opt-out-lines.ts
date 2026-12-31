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
  return validOptOutCopy(campaign, language, optOutLine(campaign, language));
}
/** Validate an already selected raw line without substituting a later default. */
export function validOptOutCopy(campaign: CampaignDefinition, language: string, line: string): boolean {
  return (
    typeof line === 'string' &&
    line.trim().length > 0 &&
    !/[\r\n\u2028\u2029]/.test(line) &&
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

/** The standard line is also a known complete duplicate when a custom line is used. */
export function standardOptOutLine(campaign: CampaignDefinition, language: string): string {
  return languageDefault(campaign, language).text;
}
const sentenceEnd = /^[.!?;…׃。！？؛]+/u;
const lineBreak = /[\n\r\u2028\u2029]/u;
const wordSpans = (text: string) =>
  [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)]
    .map((match) => ({
      word: normalizeOptOutPhrase(match[0]),
      start: match.index!,
      end: match.index! + match[0].length,
    }))
    .filter((token) => !!token.word);

/** Remove only complete known footer copies, never arbitrary opt-out keywords
 * or semantically similar operator prose. Keep word boundaries and exact
 * source offsets so unrelated text and formatting are not normalized.
 */
export function stripKnownOptOutCopies(text: string, sentences: readonly string[]): string {
  const known = sentences.map((sentence) => sentence.trim()).filter(Boolean);
  const normalized = new Set(known.map(normalizeOptOutPhrase).filter(Boolean));
  const body = text
    .split(/\r\n|[\n\r\u2028\u2029]/)
    .filter((part) => !normalized.has(normalizeOptOutPhrase(part)))
    .join('\n');
  // A one-word configured footer is removable as a whole line only; a bare
  // occurrence of STOP (or a translated keyword) can be ordinary message text.
  const patterns = known
    .map((literal) => ({ words: wordSpans(literal).map((token) => token.word) }))
    .filter((pattern) => pattern.words.length > 1)
    .sort((a, b) => b.words.length - a.words.length);
  const words = wordSpans(body);
  const ranges: { start: number; end: number }[] = [];
  for (let index = 0; index < words.length; index++) {
    for (const pattern of patterns) {
      if (!pattern.words.every((word, offset) => words[index + offset]?.word === word)) continue;
      const start = words[index].start;
      let end = words[index + pattern.words.length - 1].end;
      const ending = sentenceEnd.exec(body.slice(end))?.[0] ?? '';
      end += ending.length;
      const preceding = body.slice(0, start);
      const next = body.slice(end);
      const lineStart = Math.max(preceding.lastIndexOf('\n'), preceding.lastIndexOf('\r')) + 1;
      const breakAfter = next.search(lineBreak);
      const lineEnd = breakAfter < 0 ? body.length : end + breakAfter;
      const beforeLine = body.slice(lineStart, start);
      const afterLine = body.slice(end, lineEnd);
      // Known complete sentences, exact or normalized, can be removed inline
      // only at recognizable sentence boundaries, never inside unrelated prose.
      const startsSentence = !beforeLine.trim() || /[.!?;…׃。！？؛][\s"'’”»)\]]*$/u.test(beforeLine);
      const endsSentence = !!ending || !afterLine.trim();
      if (!startsSentence || !endsSentence) continue;
      if (!beforeLine.trim() && !afterLine.trim()) {
        // A pasted/line-wrapped footer occupies complete lines. Remove just
        // those lines and their following separator, retaining other paragraphs.
        ranges.push({ start: lineStart, end: lineEnd < body.length ? lineEnd + 1 : lineEnd });
      } else {
        const spacesAfter = /^[ \t]*/.exec(next)?.[0].length ?? 0;
        const spacesBefore = !afterLine.trim() ? (/[ \t]*$/.exec(beforeLine)?.[0].length ?? 0) : 0;
        ranges.push({ start: start - spacesBefore, end: end + spacesAfter });
      }
      index += pattern.words.length - 1;
      break;
    }
  }
  // Adjacent copies may share the horizontal whitespace at a boundary.
  // Merge against original offsets before deleting to avoid touching other body text.
  const merged: { start: number; end: number }[] = [];
  for (const range of ranges.sort((a, b) => a.start - b.start)) {
    const prior = merged[merged.length - 1];
    if (prior && range.start <= prior.end) prior.end = Math.max(prior.end, range.end);
    else merged.push({ ...range });
  }
  let result = body;
  for (const { start, end } of merged.reverse()) {
    // Merging two adjacent copies can move the start back to the first
    // sentence. If the combined deletion reaches the line ending, remove
    // the horizontal padding before that first sentence as well.
    const lineEnding = end === body.length || lineBreak.test(body[end]);
    const padding = lineEnding ? (/[ \t]*$/.exec(body.slice(0, start))?.[0].length ?? 0) : 0;
    result = result.slice(0, start - padding) + result.slice(end);
  }
  return result.trimEnd();
}

export function appendOptOutLine(
  text: string,
  line: string,
  previousLine?: string,
  otherKnownLines: readonly string[] = [],
): string {
  const clean = line.trim();
  const previous = previousLine?.trim();
  // Unsafe historical rendered fragments are stripped only as exact complete
  // lines, as before; do not broaden them into an inline deletion pattern.
  const body = stripKnownOptOutCopies(
    text
      .split(/\r\n|[\n\r\u2028\u2029]/)
      .filter((part) => !previous || part.trim() !== previous)
      .join('\n'),
    [clean, ...otherKnownLines],
  );
  return body ? body + '\n' + clean : clean;
}

/** A queued payload's already protected suffix is authoritative. Canonicalize
 * only complete copies of that exact known footer immediately before delivery;
 * malformed/missing suffix metadata must keep the queue item held.
 */
export function canonicalQueuedOptOutText(text: unknown, line: unknown): { text: string; line: string } | undefined {
  if (
    typeof text !== 'string' ||
    typeof line !== 'string' ||
    !line.trim() ||
    lineBreak.test(line) ||
    !text.endsWith(line)
  )
    return undefined;
  // Metadata is a complete final line, not merely a string suffix inside prose.
  const before = text.slice(0, text.length - line.length);
  if (before && !lineBreak.test(before.slice(-1))) return undefined;
  const clean = line.trim();
  return { text: appendOptOutLine(text, clean), line: clean };
}
export function advertisedOptOutKeywords(campaign: CampaignDefinition): string[] {
  const languages = new Set([
    ...Object.keys(campaign.templates),
    ...Object.keys(campaign.inboundTrigger?.templates ?? {}),
  ]);
  return [...new Set([...languages].flatMap((language) => optOutKeywords(campaign, language)))];
}
