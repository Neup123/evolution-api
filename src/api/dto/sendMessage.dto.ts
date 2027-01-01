import { proto, WAPresence } from 'baileys';

import type { BaileysObservedMessageKey } from './baileys.dto';

export class Quoted {
  key: proto.IMessageKey;
  message: proto.IMessage;
}

export class Options {
  delay?: number;
  presence?: WAPresence;
  quoted?: Quoted;
  linkPreview?: boolean;
  encoding?: boolean;
  mentionsEveryOne?: boolean;
  mentioned?: string[];
  webhookUrl?: string;
  settingsTemplateId?: string;
}

export class MediaMessage {
  mediatype: MediaType;
  mimetype?: string;
  caption?: string;
  // for document
  fileName?: string;
  // url or base64
  media: string;
  gifPlayback?: boolean | string;
  gifAttribution?: number | string;
}

export class StatusMessage {
  type: string;
  content: string;
  statusJidList?: string[];
  allContacts?: boolean;
  caption?: string;
  backgroundColor?: string;
  font?: number;
}

export class Metadata {
  number: string;
  /** Highest-precedence Automation Safety & local-read settings template for this request. */
  settingsTemplateId?: string;
  delay?: number;
  quoted?: Quoted;
  linkPreview?: boolean;
  mentionsEveryOne?: boolean;
  mentioned?: string[];
  encoding?: boolean;
  notConvertSticker?: boolean;
}

export class SendTextDto extends Metadata {
  text: string;
}
export class SendPresence extends Metadata {
  text: string;
}

export class SendStatusDto extends Metadata {
  type: string;
  content: string;
  statusJidList?: string[];
  allContacts?: boolean;
  caption?: string;
  backgroundColor?: string;
  font?: number;
}

export class SendPollDto extends Metadata {
  contentType?: 'TEXT' | 'IMAGE';
  optionImageHashes?: string[];
  messageId?: string;
  name: string;
  selectableCount: number;
  values: string[];
  /** Explicitly opt into the ordinary text poll's native add-option capability. */
  allowAddOption?: boolean;
  /** Exact selected option for a channel quiz; no generated or inferred answer. */
  correctAnswer?: string;
  messageSecret?: Uint8Array;
}

/** Dedicated checked ordinary-chat text poll, including standard creation.
 * No linked/quiz/raw metadata is admitted by this contract.
 */
export class SendTypedPollDto {
  number: string;
  name: string;
  selectableCount: number;
  values: string[];
  allowAddOption?: boolean;
  delay?: number;
  settingsTemplateId?: string;
}

/** Dedicated bounded ordinary-chat event creation, not raw native content. */
export class SendEventDto {
  number: string;
  name: string;
  startDate: string;
  endDate?: string;
  description?: string;
  extraGuestsAllowed?: boolean;
  reminderOffsetSec?: number;
  delay?: number;
  settingsTemplateId?: string;
}

/** A native accepted message key, not delivery, readback or a participant RSVP. */
export type TypedMessageAcceptance = {
  key: BaileysObservedMessageKey;
  accepted: true;
  deliveryVerified: false;
};

export type MediaType = 'image' | 'document' | 'video' | 'audio' | 'ptv';

export type LinkedMediaAssociation = {
  type: 'MEDIA_ALBUM' | 'MEDIA_POLL' | 'HD_IMAGE_DUAL_UPLOAD' | 'HD_VIDEO_DUAL_UPLOAD';
  parent: proto.IMessageKey;
};

export class SendMediaDto extends Metadata {
  association?: LinkedMediaAssociation;
  albumParentKey?: proto.IMessageKey;
  album?: { expectedImageCount?: number; expectedVideoCount?: number };
  messageId?: string;
  mediatype: MediaType;
  mimetype?: string;
  caption?: string;
  // for document
  fileName?: string;
  // url or base64
  media: string;
  gifPlayback?: boolean | string;
  gifAttribution?: number | string;
}

export class SendPtvDto extends Metadata {
  video: string;
}

export class SendStickerDto extends Metadata {
  sticker: string;
}

export class SendAudioDto extends Metadata {
  audio: string;
}

export type TypeButton = 'reply' | 'copy' | 'url' | 'call' | 'pix';

export type KeyType = 'phone' | 'email' | 'cpf' | 'cnpj' | 'random';

export class Button {
  type: TypeButton;
  displayText?: string;
  id?: string;
  url?: string;
  copyCode?: string;
  phoneNumber?: string;
  currency?: string;
  name?: string;
  keyType?: KeyType;
  key?: string;
}

export class SendButtonsDto extends Metadata {
  thumbnailUrl?: string;
  title: string;
  description?: string;
  footer?: string;
  buttons: Button[];
}

export class SendLocationDto extends Metadata {
  latitude: number;
  longitude: number;
  name?: string;
  address?: string;
}

class Row {
  title: string;
  description: string;
  rowId: string;
}
class Section {
  title: string;
  rows: Row[];
}
export class SendListDto extends Metadata {
  title: string;
  description?: string;
  footerText?: string;
  buttonText: string;
  sections: Section[];
}

export class ContactMessage {
  fullName: string;
  wuid: string;
  phoneNumber: string;
  organization?: string;
  email?: string;
  url?: string;
}

export class SendTemplateDto extends Metadata {
  name: string;
  language: string;
  components: any;
  webhookUrl?: string;
}
export class SendContactDto extends Metadata {
  contact: ContactMessage[];
}

export class SendReactionDto {
  key: proto.IMessageKey;
  reaction: string;
}

/** Explicit location-sharing request bound to a verified current incoming archived message.
 * The service derives the recipient; no caller address or native payload is accepted.
 */
export class SendRequestLocationDto {
  messageId: string;
  confirmRequest: true;
}

/** Actual native submission ID only; not delivery or receipt of a location. */
export type StoredLocationRequestAcceptance = {
  nativeMessageId: string;
  submitted: true;
  deliveryVerified: false;
};
