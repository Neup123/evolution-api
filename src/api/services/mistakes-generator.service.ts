import { MistakesGeneratorSettings } from '@api/dto/settings.dto';

export type RandomSource = () => number;

const KEYBOARD_ROWS = [
  '1234567890',
  'qwertyuiop',
  'asdfghjkl',
  'zxcvbnm',
  'ёйцукенгшщзхъ',
  'фывапролджэ',
  'ячсмитьбю',
  'קראטוןםפ',
  'שדגכעיחלךף',
  'זסבהנמצתץ',
  'ضصثقفغعهخحج',
  'شسيبلاتنمكط',
  'ئءؤرلاىةوزظ',
];

const ADJACENT = new Map<string, string[]>();
for (const row of KEYBOARD_ROWS) {
  const letters = [...row];
  letters.forEach((letter, index) => {
    const neighbors = [letters[index - 1], letters[index + 1]].filter(Boolean);
    ADJACENT.set(letter, [...new Set([...(ADJACENT.get(letter) ?? []), ...neighbors])]);
  });
}

// Protect destinations and identifiers before selecting mutable letters. The bare-domain
// branch intentionally catches text such as "wikipedia.com" without requiring a scheme.
const PROTECTED_TOKEN =
  /(?:https?:\/\/|www\.)[^\s]+|\b(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}(?:\/[^\s]*)?|\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,63}\b|@[\p{L}\p{N}_.-]+|\+?\d[\d\s().-]{5,}\d/giu;

function protectedIndexes(text: string, suffix?: string): Set<number> {
  const protectedSet = new Set<number>();
  for (const match of text.matchAll(PROTECTED_TOKEN)) {
    const start = match.index ?? 0;
    for (let index = start; index < start + match[0].length; index += 1) protectedSet.add(index);
  }
  if (suffix && text.endsWith(suffix))
    for (let i = text.length - suffix.length; i < text.length; i++) protectedSet.add(i);
  return protectedSet;
}

export function generateNaturalMistakes(
  text: string,
  settings?: MistakesGeneratorSettings | null,
  random: RandomSource = Math.random,
  protectedSuffix?: string,
): string {
  if (
    !settings?.enabled ||
    settings.mode === 'cumulative' ||
    settings.probability <= 0 ||
    random() * 100 >= settings.probability
  )
    return text;

  const eligible = eligibleCharacters(text, protectedSuffix);
  if (!eligible.length) return text;
  const minimum = Math.max(0, Math.min(settings.minLetters, eligible.length));
  const maximum = Math.max(minimum, Math.min(settings.maxLetters, eligible.length));
  const count = minimum + Math.floor(random() * (maximum - minimum + 1));
  return replaceCharacters(text, eligible, count, random);
}

type Eligible = { index: number; neighbors: string[]; upper: boolean };
function eligibleCharacters(text: string, protectedSuffix?: string): Eligible[] {
  const protectedSet = protectedIndexes(text, protectedSuffix);
  const eligible: Eligible[] = [];
  let offset = 0;
  for (const character of text) {
    const lower = character.toLocaleLowerCase();
    const neighbors = ADJACENT.get(lower);
    if (neighbors?.length && !protectedSet.has(offset))
      eligible.push({ index: offset, neighbors, upper: character !== lower });
    offset += character.length;
  }
  return eligible;
}

function replaceCharacters(text: string, eligible: Eligible[], count: number, random: RandomSource): string {
  const pool = [...eligible];
  const replacements = new Map<number, string>();
  for (let changed = 0; changed < count && pool.length; changed++) {
    const candidate = pool.splice(Math.floor(random() * pool.length), 1)[0];
    let replacement = candidate.neighbors[Math.floor(random() * candidate.neighbors.length)];
    if (candidate.upper) replacement = replacement.toLocaleUpperCase();
    replacements.set(candidate.index, replacement);
  }
  let result = '';
  let offset = 0;
  for (const character of text) {
    result += replacements.get(offset) ?? character;
    offset += character.length;
  }
  return result;
}

export interface CumulativeMistakeState {
  characters: number;
  deferred: number;
}

/** Counts Unicode code points, including protected tokens; thresholds never move to the replacement position. */
export function applyCumulativeMistakes<T>(
  message: T,
  interval: number,
  state: CumulativeMistakeState,
  random: RandomSource = Math.random,
  protectedSuffix?: string,
): { message: T; state: CumulativeMistakeState } {
  if (
    !Number.isSafeInteger(interval) ||
    interval < 1 ||
    !Number.isSafeInteger(state.characters) ||
    state.characters < 0 ||
    !Number.isSafeInteger(state.deferred) ||
    state.deferred < 0
  )
    throw new Error('Invalid cumulative mistake state');
  const fields: { parent: any; key: string; text: string; eligible: Eligible[] }[] = [];
  const clone = (input: any): any => {
    if (!input || typeof input !== 'object') return input;
    const copy = { ...input };
    for (const key of ['conversation', 'caption', 'text'])
      if (typeof copy[key] === 'string')
        fields.push({ parent: copy, key, text: copy[key], eligible: eligibleCharacters(copy[key], protectedSuffix) });
    for (const key of ['extendedTextMessage', 'imageMessage', 'videoMessage', 'documentMessage'])
      if (copy[key] && typeof copy[key] === 'object') copy[key] = clone(copy[key]);
    if (copy.status?.content && typeof copy.status.content === 'object')
      copy.status = { ...copy.status, content: clone(copy.status.content) };
    // Native campaign buttons carry visible text in interactive.body; keep button IDs and URLs untouched.
    if (copy.interactive && typeof copy.interactive === 'object' && typeof copy.interactive.body === 'string') {
      copy.interactive = { ...copy.interactive };
      fields.push({
        parent: copy.interactive,
        key: 'body',
        text: copy.interactive.body,
        eligible: eligibleCharacters(copy.interactive.body, protectedSuffix),
      });
    }
    if (protectedSuffix && copy.list && typeof copy.list === 'object' && typeof copy.list.body === 'string') {
      copy.list = { ...copy.list };
      fields.push({
        parent: copy.list,
        key: 'body',
        text: copy.list.body,
        eligible: eligibleCharacters(copy.list.body, protectedSuffix),
      });
    }
    if (copy.interactiveMessage?.body && typeof copy.interactiveMessage.body.text === 'string') {
      copy.interactiveMessage = { ...copy.interactiveMessage, body: clone(copy.interactiveMessage.body) };
    }
    return copy;
  };
  const output = clone(message);
  const characters = state.characters + fields.reduce((sum, field) => sum + Array.from(field.text).length, 0);
  if (!Number.isSafeInteger(characters)) throw new Error('Cumulative mistake counter overflow');
  const due = state.deferred + Math.floor(characters / interval) - Math.floor(state.characters / interval);
  if (!Number.isSafeInteger(due)) throw new Error('Cumulative mistake counter overflow');
  const pool = fields.flatMap((field, segment) => field.eligible.map((candidate) => ({ segment, candidate })));
  const count = Math.min(due, pool.length);
  const selected: Eligible[][] = fields.map(() => []);
  for (let i = 0; i < count; i++) {
    const picked = pool.splice(Math.floor(random() * pool.length), 1)[0];
    selected[picked.segment].push(picked.candidate);
  }
  fields.forEach((field, i) => {
    field.parent[field.key] = replaceCharacters(field.text, selected[i], selected[i].length, random);
  });
  return { message: output, state: { characters, deferred: due - count } };
}

export function applyMistakesToMessage<T>(
  message: T,
  settings?: MistakesGeneratorSettings | null,
  protectedSuffix?: string,
): T {
  if (!settings?.enabled || settings.mode === 'cumulative' || !message || typeof message !== 'object') return message;
  const copy: any = { ...(message as any) };
  for (const key of ['conversation', 'caption', 'text']) {
    if (typeof copy[key] === 'string')
      copy[key] = generateNaturalMistakes(copy[key], settings, Math.random, protectedSuffix);
  }
  for (const key of ['extendedTextMessage', 'imageMessage', 'videoMessage', 'documentMessage']) {
    if (copy[key] && typeof copy[key] === 'object')
      copy[key] = applyMistakesToMessage(copy[key], settings, protectedSuffix);
  }
  if (protectedSuffix && copy.list && typeof copy.list === 'object' && typeof copy.list.body === 'string') {
    copy.list = { ...copy.list, body: generateNaturalMistakes(copy.list.body, settings, Math.random, protectedSuffix) };
  }
  if (copy.status?.content && typeof copy.status.content === 'object') {
    copy.status = { ...copy.status, content: applyMistakesToMessage(copy.status.content, settings, protectedSuffix) };
  }
  return copy;
}
