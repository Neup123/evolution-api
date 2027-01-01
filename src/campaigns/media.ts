import { createHash, randomUUID } from 'node:crypto';

import sharp from 'sharp';

import { validCampaignQuickReplies } from './interactive-template';
import type {
  CampaignDefinition,
  CampaignMediaAsset,
  CampaignMediaKind,
  CampaignMediaReference,
  CampaignSendRecord,
  CampaignTemplate,
} from './model';

const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = /^[0-9a-f]{64}$/;
export const campaignMediaCaptionLimit = 1024;
export const campaignMediaPolicy = Object.freeze({
  image: Object.freeze({
    maxBytes: 8 * 1024 * 1024,
    mimeTypes: Object.freeze(['image/jpeg', 'image/png']),
    extensions: Object.freeze(['.jpg', '.jpeg', '.png']),
  }),
  video: Object.freeze({
    maxBytes: 16 * 1024 * 1024,
    mimeTypes: Object.freeze(['video/mp4']),
    extensions: Object.freeze(['.mp4']),
  }),
  document: Object.freeze({
    maxBytes: 16 * 1024 * 1024,
    mimeTypes: Object.freeze(['application/pdf']),
    extensions: Object.freeze(['.pdf']),
  }),
});
export const campaignMediaMaxBytes = Math.max(...Object.values(campaignMediaPolicy).map((value) => value.maxBytes));

/** Reviewed source capability; never bypass the campaign lifecycle, dispatch flag, storage or transport safety. */
export function campaignMediaDispatchEnabled(): boolean {
  return true;
}

export function isCampaignMediaKind(value: unknown): value is CampaignMediaKind {
  return value === 'image' || value === 'video' || value === 'document';
}

export function campaignMediaFileName(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.trim() !== value ||
    value.length === 0 ||
    value.length > 120 ||
    Buffer.byteLength(value) > 240 ||
    value.startsWith('.')
  )
    return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (
      code <= 31 ||
      code === 47 ||
      code === 58 ||
      code === 92 ||
      code === 127 ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    )
      return false;
  }
  return true;
}

function expectedMime(type: CampaignMediaKind, name: string): string | undefined {
  const lower = name.toLowerCase();
  if (type === 'image') {
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.png')) return 'image/png';
  } else if (type === 'video' && lower.endsWith('.mp4')) return 'video/mp4';
  else if (type === 'document' && lower.endsWith('.pdf')) return 'application/pdf';
  return undefined;
}

export const validRenderedCampaignMediaCaption = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= campaignMediaCaptionLimit;

export function validCampaignMediaReference(value: unknown): value is CampaignMediaReference {
  if (
    !record(value) ||
    Object.keys(value).length !== 6 ||
    !['id', 'type', 'mimeType', 'fileName', 'sizeBytes', 'sha256'].every((key) => own(value, key))
  )
    return false;
  return (
    typeof value.id === 'string' &&
    uuid.test(value.id) &&
    isCampaignMediaKind(value.type) &&
    campaignMediaFileName(value.fileName) &&
    typeof value.mimeType === 'string' &&
    expectedMime(value.type, value.fileName) === value.mimeType &&
    typeof value.sizeBytes === 'number' &&
    Number.isSafeInteger(value.sizeBytes) &&
    value.sizeBytes > 0 &&
    value.sizeBytes <= campaignMediaPolicy[value.type].maxBytes &&
    typeof value.sha256 === 'string' &&
    sha.test(value.sha256)
  );
}

export function sameCampaignMediaReference(left: unknown, right: unknown): boolean {
  return (
    validCampaignMediaReference(left) &&
    validCampaignMediaReference(right) &&
    left.id === right.id &&
    left.type === right.type &&
    left.mimeType === right.mimeType &&
    left.fileName === right.fileName &&
    left.sizeBytes === right.sizeBytes &&
    left.sha256 === right.sha256
  );
}

function hasMediaTemplate(value: unknown): boolean {
  return record(value) && (own(value, 'media') || (own(value, 'type') && value.type !== 'text'));
}

function containsMedia(value: unknown): boolean {
  return record(value) && Object.values(value).some(hasMediaTemplate);
}

export function campaignHasMedia(campaign: Pick<CampaignDefinition, 'templates' | 'inboundTrigger'>): boolean {
  return containsMedia(campaign.templates) || containsMedia(campaign.inboundTrigger?.templates);
}

/** Strict transport shape: media cannot carry arbitrary URLs, binary data, buttons or link previews. */
export function validCampaignTemplateMedia(value: unknown): value is CampaignTemplate {
  if (!record(value)) return false;
  if (!hasMediaTemplate(value)) return !own(value, 'media') && (!own(value, 'type') || value.type === 'text');
  return (
    isCampaignMediaKind(value.type) &&
    validRenderedCampaignMediaCaption(value.text) &&
    validCampaignMediaReference(value.media) &&
    value.media.type === value.type &&
    (!own(value, 'linkPreview') || value.linkPreview === false) &&
    (!own(value, 'buttons') || (Array.isArray(value.buttons) && value.buttons.length === 0)) &&
    !own(value, 'list') &&
    (!own(value, 'optOutLine') || validRenderedCampaignMediaCaption(value.optOutLine)) &&
    Object.keys(value).every((key) => ['type', 'media', 'text', 'linkPreview', 'buttons', 'optOutLine'].includes(key))
  );
}

export async function campaignMediaReferencesValid(
  campaign: Pick<CampaignDefinition, 'templates' | 'inboundTrigger'>,
  lookup?: (id: string) => Promise<CampaignMediaReference | undefined>,
): Promise<boolean> {
  const templates = [...Object.values(campaign.templates), ...Object.values(campaign.inboundTrigger?.templates ?? {})];
  const stored = new Map<string, CampaignMediaReference | undefined>();
  const mediaCampaign = campaignHasMedia(campaign);
  for (const template of templates) {
    if (!validCampaignTemplateMedia(template)) return false;
    if (
      mediaCampaign &&
      (Object.keys(template).some(
        (key) => !['type', 'media', 'text', 'linkPreview', 'buttons', 'optOutLine'].includes(key),
      ) ||
        (own(template, 'optOutLine') && !validRenderedCampaignMediaCaption(template.optOutLine)))
    )
      return false;
    if (template.media) {
      if (!lookup) return false;
      if (!stored.has(template.media.id)) stored.set(template.media.id, await lookup(template.media.id));
      if (!sameCampaignMediaReference(template.media, stored.get(template.media.id))) return false;
    }
  }
  return true;
}

/** Explicit inbound mode must never silently select the wrong template group. */
function validMediaTriggerTemplates(trigger: CampaignDefinition['inboundTrigger']): boolean {
  if (trigger === undefined) return true;
  if (!record(trigger)) return false;
  const mode = trigger.messageMode;
  return (
    (mode === undefined || mode === 'same' || mode === 'different' || mode === 'none') &&
    !(mode === 'different' && trigger.templates === undefined) &&
    !((mode === 'same' || mode === 'none') && trigger.templates !== undefined) &&
    (trigger.templates === undefined || record(trigger.templates))
  );
}

/** A locked current campaign cannot activate from metadata-only evidence. */
export class CampaignMediaAssetUnavailableError extends Error {
  constructor() {
    super('Campaign media asset is unavailable or invalid');
    this.name = 'CampaignMediaAssetUnavailableError';
  }
}

/**
 * Verify every distinct immutable source asset against its actual private bytes.
 * Lookup errors remain errors (unavailable, not a forged missing reference).
 * This does not predict future variable-expanded captions or provider delivery.
 */
export async function campaignMediaReferencesReady(
  campaign: CampaignDefinition,
  lookup?: (id: string) => Promise<CampaignMediaAsset | undefined>,
): Promise<boolean> {
  if (
    !record(campaign.templates) ||
    !Object.keys(campaign.templates).length ||
    typeof campaign.fallbackLanguage !== 'string' ||
    !own(campaign.templates, campaign.fallbackLanguage)
  )
    return false;
  const trigger = campaign.inboundTrigger;
  if (!validMediaTriggerTemplates(trigger)) return false;
  if (trigger?.templates && !own(trigger.templates, campaign.fallbackLanguage)) return false;
  if (!campaignHasMedia(campaign)) return true;
  if (!lookup) return false;
  for (const language of Object.keys(campaign.templates)) {
    if (!campaignTemplateForSend(campaign, { language })) return false;
  }
  for (const language of Object.keys(trigger?.templates ?? {})) {
    if (!campaignTemplateForSend(campaign, { language, source: 'inbound-trigger' })) return false;
  }
  // Existing reference validation coalesces equal IDs across both template
  // groups; actual bytes are read and verified once per distinct ID.
  return campaignMediaReferencesValid(campaign, async (id) => {
    const asset = await lookup(id);
    return asset && verifyCampaignMediaAsset(asset) && asset.reference.id === id ? asset.reference : undefined;
  });
}

/** Exact already-selected source and locale, never infer a fallback at transport/queue admission. */
export function campaignTemplateForSend(
  campaign: CampaignDefinition,
  send: Pick<CampaignSendRecord, 'source' | 'language'>,
): CampaignTemplate | undefined {
  if (
    (send.source !== undefined && send.source !== 'inbound-trigger') ||
    typeof send.language !== 'string' ||
    !send.language.trim()
  )
    return undefined;
  if (!validMediaTriggerTemplates(campaign.inboundTrigger)) return undefined;
  if (send.source === 'inbound-trigger' && (!campaign.inboundTrigger || campaign.inboundTrigger.messageMode === 'none'))
    return undefined;
  const templates =
    send.source === 'inbound-trigger' && campaign.inboundTrigger?.templates
      ? campaign.inboundTrigger.templates
      : campaign.templates;
  if (!record(templates) || !own(templates, send.language)) return undefined;
  const template = templates[send.language];
  if (!validCampaignTemplateMedia(template) || typeof template.text !== 'string' || !template.text.trim())
    return undefined;
  if (!template.media) {
    // Existing legacy text behavior is unchanged outside media campaigns. In a
    // mixed definition, a malformed persisted template isn't text authority.
    if (
      Object.keys(template).some(
        (key) => !['type', 'text', 'linkPreview', 'buttons', 'list', 'optOutLine'].includes(key),
      ) ||
      !validCampaignQuickReplies(template) ||
      (own(template, 'linkPreview') && typeof template.linkPreview !== 'boolean') ||
      (own(template, 'optOutLine') && !validRenderedCampaignMediaCaption(template.optOutLine)) ||
      (own(template, 'buttons') &&
        (!Array.isArray(template.buttons) ||
          !template.buttons.every(
            (button) =>
              record(button) &&
              typeof button.id === 'string' &&
              !!button.id.trim() &&
              typeof button.label === 'string' &&
              !!button.label.trim(),
          ))) ||
      (template.linkPreview === true && !!template.buttons?.length)
    )
      return undefined;
  }
  return template;
}

/** Type/reference are sealed; an old admitted body revision remains valid only if still explicitly retained. */
export function campaignSendRevisionKnown(
  campaign: CampaignDefinition,
  send: Pick<CampaignSendRecord, 'source' | 'language' | 'contentRevision'>,
): boolean {
  if (!campaignTemplateForSend(campaign, send)) return false;
  const revision = send.contentRevision ?? null;
  if (revision !== null && (typeof revision !== 'string' || !revision.trim())) return false;
  if (revision === (campaign.contentRevision ?? null)) return true;
  return (
    Array.isArray(campaign.contentHistory) &&
    campaign.contentHistory.some((entry) => {
      if (!record(entry) || entry.revision !== revision) return false;
      const bodies =
        send.source === 'inbound-trigger' && campaign.inboundTrigger?.templates
          ? entry.inboundTemplates
          : entry.templates;
      if (!record(bodies) || !own(bodies, send.language)) return false;
      const body = bodies[send.language];
      return typeof body === 'string' && !!body.trim();
    })
  );
}

/** Existing text queue, never a media queue. Callers independently enforce lifecycle and the media activation gate. */
export function campaignQueuedTextEligible(
  campaign: CampaignDefinition,
  send: Pick<
    CampaignSendRecord,
    'campaignId' | 'source' | 'language' | 'contentRevision' | 'mediaReferenceId' | 'mediaSha256'
  >,
): boolean {
  const template = campaignTemplateForSend(campaign, send);
  return (
    !!template &&
    !template.media &&
    !template.buttons?.length &&
    !template.list &&
    send.campaignId === campaign.id &&
    send.mediaReferenceId === undefined &&
    send.mediaSha256 === undefined &&
    campaignSendRevisionKnown(campaign, send)
  );
}

/** An admitted template's transport kind/reference never follows a later body revision or locale fallback. */
export function campaignMediaReferenceForSend(
  campaign: CampaignDefinition,
  send: Pick<CampaignSendRecord, 'source' | 'language'>,
): CampaignMediaReference | undefined {
  return campaignTemplateForSend(campaign, send)?.media;
}

function mp4Structure(bytes: Buffer): boolean {
  let offset = 0;
  let ftyp = false,
    moov = false,
    mdat = false;
  while (offset + 8 <= bytes.length) {
    let size = bytes.readUInt32BE(offset);
    const kind = bytes.toString('ascii', offset + 4, offset + 8);
    let header = 8;
    if (size === 1) {
      if (offset + 16 > bytes.length) return false;
      const extended = bytes.readBigUInt64BE(offset + 8);
      if (extended > BigInt(bytes.length - offset)) return false;
      size = Number(extended);
      header = 16;
    } else if (size === 0) size = bytes.length - offset;
    if (size < header || offset + size > bytes.length) return false;
    if (offset === 0 && kind !== 'ftyp') return false;
    if (kind === 'ftyp') {
      if (ftyp || size < header + 8) return false;
      ftyp = true;
    }
    if (kind === 'moov') moov = true;
    if (kind === 'mdat' && size > header) mdat = true;
    offset += size;
  }
  return offset === bytes.length && ftyp && moov && mdat;
}

function signatureMatches(reference: CampaignMediaReference, bytes: Buffer): boolean {
  if (reference.mimeType === 'image/png')
    return bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (reference.mimeType === 'image/jpeg')
    return (
      bytes.length >= 4 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff &&
      bytes[bytes.length - 2] === 0xff &&
      bytes[bytes.length - 1] === 0xd9
    );
  if (reference.mimeType === 'video/mp4') return mp4Structure(bytes);
  if (reference.mimeType === 'application/pdf') {
    const tail = bytes.subarray(Math.max(0, bytes.length - 2048)).toString('latin1');
    return (
      /^%PDF-[12]\.\d(?:\r?\n|\r)/.test(bytes.subarray(0, 16).toString('latin1')) &&
      /startxref\s+\d+\s+%%EOF\s*$/.test(tail)
    );
  }
  return false;
}

/** Synchronous integrity check on private store readback: never trust caller metadata or altered bytes. */
export function verifyCampaignMediaAsset(asset: CampaignMediaAsset): boolean {
  return (
    !!asset &&
    validCampaignMediaReference(asset.reference) &&
    Buffer.isBuffer(asset.bytes) &&
    asset.bytes.length === asset.reference.sizeBytes &&
    createHash('sha256').update(asset.bytes).digest('hex') === asset.reference.sha256 &&
    signatureMatches(asset.reference, asset.bytes)
  );
}

const validated = new WeakSet<CampaignMediaAsset>();
export function isValidatedCampaignMediaAsset(asset: CampaignMediaAsset): boolean {
  return validated.has(asset) && verifyCampaignMediaAsset(asset);
}

/** Bounded, binary-only ingestion. No network, path, provider upload, or malware-scan claim. */
export async function validateCampaignMediaUpload(input: {
  type: unknown;
  fileName: unknown;
  mimeType: unknown;
  bytes: unknown;
}): Promise<CampaignMediaAsset | undefined> {
  if (
    !isCampaignMediaKind(input.type) ||
    !campaignMediaFileName(input.fileName) ||
    !Buffer.isBuffer(input.bytes) ||
    !input.bytes.length ||
    input.bytes.length > campaignMediaPolicy[input.type].maxBytes
  )
    return undefined;
  const mimeType = expectedMime(input.type, input.fileName);
  if (
    !mimeType ||
    (input.mimeType !== '' && input.mimeType !== 'application/octet-stream' && input.mimeType !== mimeType)
  )
    return undefined;
  const bytes = Buffer.from(input.bytes);
  const reference: CampaignMediaReference = {
    id: randomUUID(),
    type: input.type,
    mimeType,
    fileName: input.fileName,
    sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  if (!verifyCampaignMediaAsset({ reference, bytes })) return undefined;
  try {
    if (reference.type === 'image') {
      const image = sharp(bytes, { limitInputPixels: 16_000_000, failOn: 'error' });
      const metadata = await image.metadata();
      if (
        metadata.format !== (mimeType === 'image/png' ? 'png' : 'jpeg') ||
        !metadata.width ||
        !metadata.height ||
        metadata.width > 8192 ||
        metadata.height > 8192 ||
        metadata.width * metadata.height > 16_000_000 ||
        (metadata.pages ?? 1) !== 1
      )
        return undefined;
      // Decode actual pixels under the bounded input policy, rather than trusting a header.
      await image.resize({ width: 1, height: 1, fit: 'fill' }).raw().toBuffer();
    } else if (reference.type === 'video') {
      const MediaInfoFactory = (await import('mediainfo.js')).default;
      const info = await MediaInfoFactory({ format: 'JSON' });
      try {
        const raw = await info.analyzeData(
          () => bytes.length,
          (size, offset) => bytes.subarray(offset, offset + size),
        );
        const parsed = JSON.parse(raw) as { media?: { track?: Array<Record<string, unknown>> } };
        const tracks = parsed.media?.track;
        const video = tracks?.filter((track) => track['@type'] === 'Video');
        if (!tracks?.some((track) => track['@type'] === 'General' && track.Format === 'MPEG-4') || video?.length !== 1)
          return undefined;
        const width = Number(video[0].Width),
          height = Number(video[0].Height);
        const duration = Number(video[0].Duration ?? tracks.find((t) => t['@type'] === 'General')?.Duration);
        if (
          !Number.isFinite(width) ||
          !Number.isFinite(height) ||
          width < 1 ||
          height < 1 ||
          width > 4096 ||
          height > 4096 ||
          !Number.isFinite(duration) ||
          duration <= 0
        )
          return undefined;
      } finally {
        info.close();
      }
    }
  } catch {
    return undefined;
  }
  const asset = Object.freeze({ reference: Object.freeze(reference), bytes });
  validated.add(asset);
  return asset;
}
