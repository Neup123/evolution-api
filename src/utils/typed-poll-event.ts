import type { SendEventDto, SendPollDto, SendTypedPollDto } from '@api/dto/sendMessage.dto';

import { MAX_TYPING_DURATION_MS } from './typing-duration';

// Ordinary typed recipients are already resolved addresses. Never turn a
// display number, username, newsletter or status target into an ordinary JID.
// A new typed creation does not accept a historical/cached LID as current
// recipient authority. Existing legacy LID paths are not changed here.
export const TYPED_ORDINARY_RECIPIENT_PATTERN = '^(?:[1-9][0-9]{1,14}@s\\.whatsapp\\.net|[0-9]+(?:-[0-9]+)?@g\\.us)$';
export const TYPED_NEWSLETTER_RECIPIENT_PATTERN = '^[0-9]+@newsletter$';
export const TYPED_EVENT_DATE_PATTERN =
  '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.0{1,3})?(?:Z|[+-]\\d{2}:\\d{2})$';

const ordinaryRecipient = new RegExp(TYPED_ORDINARY_RECIPIENT_PATTERN);
const newsletterRecipient = new RegExp(TYPED_NEWSLETTER_RECIPIENT_PATTERN);
const eventDatePattern = new RegExp(TYPED_EVENT_DATE_PATTERN);
const eventFields = new Set([
  'number',
  'name',
  'startDate',
  'endDate',
  'description',
  'extraGuestsAllowed',
  'reminderOffsetSec',
  'delay',
  'settingsTemplateId',
]);
const advancedPollFields = new Set([
  'number',
  'name',
  'selectableCount',
  'values',
  'allowAddOption',
  'correctAnswer',
  'contentType',
  'delay',
  'settingsTemplateId',
]);

const checkedTextPollFields = new Set([
  'number',
  'name',
  'selectableCount',
  'values',
  'allowAddOption',
  'delay',
  'settingsTemplateId',
]);

const hasOwn = (value: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(value, key);
const own = (value: Record<string, unknown>, key: string): unknown => (hasOwn(value, key) ? value[key] : undefined);

function invalidPoll(): never {
  throw new Error('Invalid typed poll request');
}
function invalidEvent(): never {
  throw new Error('Invalid typed event request');
}

function requestRecord(value: unknown, plainOnly: boolean): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  if (plainOnly && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    return undefined;
  for (const key of Reflect.ownKeys(value)) {
    if (
      typeof key !== 'string' ||
      hasOwn(Object.prototype, key) ||
      !Object.getOwnPropertyDescriptor(value, key)?.enumerable ||
      !hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value')
    )
      return undefined;
  }
  return value as Record<string, unknown>;
}

function exactString(value: unknown, maxLength: number, allowEmpty = false, multiline = false): value is string {
  if (typeof value !== 'string' || value.length > maxLength || (!allowEmpty && !value.trim())) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if ((code < 32 && !(multiline && (code === 9 || code === 10))) || code === 127) return false;
  }
  return true;
}

function exactRecipient(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && value.length <= 100 && value === value.trim() && pattern.test(value);
}

export function isTypedOrdinaryRecipient(value: unknown): value is string {
  return exactRecipient(value, ordinaryRecipient);
}

export function isTypedNewsletterRecipient(value: unknown): value is string {
  return exactRecipient(value, newsletterRecipient);
}

function safeIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function typedMetadataValid(data: Record<string, unknown>): boolean {
  const delay = own(data, 'delay');
  const template = own(data, 'settingsTemplateId');
  return (
    (delay === undefined || safeIntegerIn(delay, 0, MAX_TYPING_DURATION_MS)) &&
    (template === undefined || exactString(template, 128))
  );
}

function validValues(value: unknown): value is string[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length < 2 ||
    value.length > 10 ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return false;
  const labels = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
    if (!descriptor?.enumerable || !hasOwn(descriptor, 'value') || !exactString(descriptor.value, 100)) return false;
    // Do not change the selected text on the wire. Reject only ambiguous
    // display labels; a matching answer must still equal the exact option.
    const visible = descriptor.value.trim();
    if (labels.has(visible)) return false;
    labels.add(visible);
  }
  return true;
}

/** Raw HTTP body boundary, before RouterBroker copies its properties into a DTO.
 * New options are JSON-only; callers passing legacy forms without those options
 * still use the existing coercion and validation path.
 */
export function hasTypedPollRequestFields(value: unknown): boolean {
  const data = requestRecord(value, true);
  if (!data) invalidPoll();
  return hasOwn(data, 'allowAddOption') || hasOwn(data, 'correctAnswer');
}

/** Explicit false preserves the old poll branch. A quiz is always advanced. */
export function hasTypedPollOptions(value: unknown): boolean {
  const data = requestRecord(value, false);
  return Boolean(data && (own(data, 'allowAddOption') === true || own(data, 'correctAnswer') !== undefined));
}

/** Shared controller/service check. Existing text/image polls keep their
 * required selectableCount, 2–10 options, metadata, transport and response.
 * New options are deliberately text-only and closed against raw addons.
 */
export function validateTypedPollRequest(value: unknown): asserts value is SendPollDto {
  const data = requestRecord(value, false);
  if (
    !data ||
    [
      ...advancedPollFields,
      'messageId',
      'optionImageHashes',
      'messageSecret',
      'quoted',
      'linkPreview',
      'mentioned',
      'mentionsEveryOne',
      'everyOne',
    ].some((key) => key in data && !hasOwn(data, key))
  )
    invalidPoll();
  const number = own(data, 'number');
  const name = own(data, 'name');
  const count = own(data, 'selectableCount');
  const values = own(data, 'values');
  const allow = own(data, 'allowAddOption');
  const answer = own(data, 'correctAnswer');
  if (
    typeof number !== 'string' ||
    !number.trim() ||
    !exactString(name, 255, false, true) ||
    !validValues(values) ||
    !safeIntegerIn(count, 0, values.length) ||
    (allow !== undefined && typeof allow !== 'boolean') ||
    (answer !== undefined && !exactString(answer, 100))
  )
    invalidPoll();

  if (!hasTypedPollOptions(data)) return;
  if (
    Object.keys(data).some((key) => !advancedPollFields.has(key)) ||
    !typedMetadataValid(data) ||
    (own(data, 'contentType') !== undefined && own(data, 'contentType') !== 'TEXT')
  )
    invalidPoll();

  if (answer !== undefined) {
    if (!isTypedNewsletterRecipient(number) || allow === true || count !== 1 || !values.includes(answer as string))
      invalidPoll();
  } else if (allow !== true || !isTypedOrdinaryRecipient(number)) {
    invalidPoll();
  }
}

export function buildTypedPollContent(value: unknown) {
  validateTypedPollRequest(value);
  return {
    poll: {
      name: value.name,
      selectableCount: value.selectableCount,
      values: [...value.values],
      ...(value.allowAddOption === true ? { allowAddOption: true } : {}),
      ...(value.correctAnswer !== undefined ? { correctAnswer: value.correctAnswer } : {}),
    },
  };
}

// An unpaired surrogate would be replaced during native UTF-8 conversion.
// In a new checked poll, distinct malformed JS labels must not collapse to
// the same bytes (and thus the same native option hash). Keep legacy unchanged.
function wellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (++index >= value.length) return false;
      const low = value.charCodeAt(index);
      if (low < 0xdc00 || low > 0xdfff) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/** Closed, checked standard or add-option text poll. Unlike the legacy route,
 * omitted/false allowAddOption still uses the checked exact-recipient lane.
 * Reuse the common bounded labels/count and native poll content checks without
 * carrying legacy metadata, a quiz, image/linked fields or a caller secret.
 */
export function parseTypedTextPollRequest(value: unknown): Readonly<SendTypedPollDto> {
  const data = requestRecord(value, true);
  if (!data || Object.keys(data).some((key) => !checkedTextPollFields.has(key) || data[key] === undefined))
    invalidPoll();

  validateTypedPollRequest(data);
  if (
    !isTypedOrdinaryRecipient(data.number) ||
    !typedMetadataValid(data) ||
    !wellFormedUtf16(data.name) ||
    data.values.some((label) => !wellFormedUtf16(label)) ||
    (data.settingsTemplateId !== undefined && !wellFormedUtf16(data.settingsTemplateId))
  )
    invalidPoll();

  const values = [...data.values];
  Object.freeze(values);
  return Object.freeze({
    number: data.number,
    name: data.name,
    selectableCount: data.selectableCount,
    values,
    ...(data.allowAddOption !== undefined ? { allowAddOption: data.allowAddOption } : {}),
    ...(data.delay !== undefined ? { delay: data.delay } : {}),
    ...(data.settingsTemplateId !== undefined ? { settingsTemplateId: data.settingsTemplateId } : {}),
  });
}

export function buildTypedTextPollContent(value: unknown) {
  return buildTypedPollContent(parseTypedTextPollRequest(value));
}

/** Explicit RFC3339 zone, whole-second instant, real Gregorian date.
 * Reject unknown offsets and rollover; do not silently drop sub-second time.
 * The provider stores event times as whole nonnegative seconds.
 */
export function typedEventDate(value: unknown): Date | undefined {
  if (typeof value !== 'string' || value !== value.trim() || !eventDatePattern.test(value)) return undefined;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const hour = Number(value.slice(11, 13));
  const minute = Number(value.slice(14, 16));
  const second = Number(value.slice(17, 19));
  const zone = value.endsWith('Z') ? 'Z' : value.slice(-6);
  if (
    year < 1970 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate() ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    zone === '-00:00'
  )
    return undefined;

  let offset = 0;
  if (zone !== 'Z') {
    const hours = Number(zone.slice(1, 3));
    const minutes = Number(zone.slice(4, 6));
    if (hours > 14 || minutes > 59 || (hours === 14 && minutes !== 0)) return undefined;
    offset = (hours * 60 + minutes) * (zone[0] === '+' ? 1 : -1);
  }
  const timestamp = Date.UTC(year, month - 1, day, hour, minute, second) - offset * 60_000;
  return Number.isSafeInteger(timestamp) && timestamp >= 0 ? new Date(timestamp) : undefined;
}

/** No raw proto, location, call, scheduling, quote, edit or message secret.
 * The snapshot is immutable and only exact supplied, typed fields survive.
 */
export function parseTypedEventRequest(value: unknown): Readonly<SendEventDto> {
  const data = requestRecord(value, true);
  if (!data || Object.keys(data).some((key) => !eventFields.has(key) || data[key] === undefined)) invalidEvent();
  const number = own(data, 'number');
  const name = own(data, 'name');
  const starts = own(data, 'startDate');
  const ends = own(data, 'endDate');
  const start = typedEventDate(starts);
  const end = ends === undefined ? undefined : typedEventDate(ends);
  const description = own(data, 'description');
  const extraGuestsAllowed = own(data, 'extraGuestsAllowed');
  const reminderOffsetSec = own(data, 'reminderOffsetSec');
  if (
    !isTypedOrdinaryRecipient(number) ||
    !exactString(name, 100) ||
    !start ||
    (ends !== undefined && (!end || end.getTime() < start.getTime())) ||
    (description !== undefined && !exactString(description, 2048, true, true)) ||
    (extraGuestsAllowed !== undefined && typeof extraGuestsAllowed !== 'boolean') ||
    (reminderOffsetSec !== undefined && !safeIntegerIn(reminderOffsetSec, 0, Number.MAX_SAFE_INTEGER)) ||
    !typedMetadataValid(data)
  )
    invalidEvent();

  return Object.freeze({
    number,
    name,
    startDate: starts as string,
    ...(ends !== undefined ? { endDate: ends as string } : {}),
    ...(description !== undefined ? { description: description as string } : {}),
    ...(extraGuestsAllowed !== undefined ? { extraGuestsAllowed: extraGuestsAllowed as boolean } : {}),
    ...(reminderOffsetSec !== undefined ? { reminderOffsetSec: reminderOffsetSec as number } : {}),
    ...(own(data, 'delay') !== undefined ? { delay: data.delay as number } : {}),
    ...(own(data, 'settingsTemplateId') !== undefined ? { settingsTemplateId: data.settingsTemplateId as string } : {}),
  });
}

export function buildTypedEventContent(value: unknown) {
  const event = parseTypedEventRequest(value);
  return {
    event: {
      name: event.name,
      startDate: typedEventDate(event.startDate)!,
      ...(event.endDate !== undefined ? { endDate: typedEventDate(event.endDate)! } : {}),
      ...(event.description !== undefined ? { description: event.description } : {}),
      ...(event.extraGuestsAllowed !== undefined ? { extraGuestsAllowed: event.extraGuestsAllowed } : {}),
      ...(event.reminderOffsetSec !== undefined ? { reminderOffsetSec: event.reminderOffsetSec } : {}),
    },
  };
}
