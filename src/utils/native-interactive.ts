const str = (v: unknown, name: string, max = 256): string => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Error('Invalid interactive ' + name);
  return v;
};
function unique(ids: string[]) {
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate interactive IDs');
}
function rows(sections: any[]) {
  if (!Array.isArray(sections) || sections.length < 1 || sections.length > 10) throw new Error('Invalid list sections');
  const ids: string[] = [];
  const result = sections.map((section) => {
    if (!Array.isArray(section.rows) || !section.rows.length) throw new Error('Empty list section');
    return {
      title: str(section.title, 'section title'),
      rows: section.rows.map((row) => {
        const id = str(row.id ?? row.rowId, 'row ID');
        ids.push(id);
        return {
          id,
          title: str(row.title, 'row title'),
          description: row.description === undefined ? undefined : str(row.description, 'row description', 1024),
        };
      }),
    };
  });
  if (ids.length > 10) throw new Error('At most ten list rows');
  unique(ids);
  return result;
}
export function nativeButtons(data: any) {
  if (data.thumbnailUrl || data.buttons?.some((b) => b.type === 'pix'))
    throw new Error('Native thumbnail and PIX are not supported by this adapter');
  if (!Array.isArray(data.buttons) || data.buttons.length < 1) throw new Error('Buttons required');
  const replies = data.buttons.every((b) => b.type === 'reply');
  if ((!replies && data.buttons.some((b) => b.type === 'reply')) || data.buttons.length > (replies ? 10 : 3))
    throw new Error('Unsupported button mix or count');
  const ids: string[] = [];
  const buttons = data.buttons.map((b) => {
    const text = str(b.displayText, 'button text');
    if (b.type === 'reply') {
      const id = str(b.id, 'button ID');
      ids.push(id);
      return { type: 'quick_reply', text, id };
    }
    if (b.type === 'url') {
      const url = new URL(str(b.url, 'URL', 2048));
      if (url.protocol !== 'https:') throw new Error('HTTPS required');
      return { type: 'cta_url', text, url: url.href };
    }
    if (b.type === 'call') return { type: 'cta_call', text, phoneNumber: str(b.phoneNumber, 'phone number', 32) };
    if (b.type === 'copy') return { type: 'cta_copy', text, code: str(b.copyCode, 'copy code') };
    throw new Error('Unsupported native button type');
  });
  unique(ids);
  return {
    interactive: {
      body: str([data.title, data.description].filter(Boolean).join('\n\n'), 'body', 4096),
      footer: data.footer,
      nativeFlow: { buttons },
    },
  };
}
export function nativeList(data: any) {
  return {
    list: {
      title: str(data.title, 'title'),
      body: str(data.description || data.title, 'body', 4096),
      footer: data.footerText,
      buttonText: str(data.buttonText, 'button text'),
      sections: rows(data.sections),
    },
  };
}

// Exact content-bearing wrappers recognized by Baileys 7.4.0's
// Utils/future-proof-message.js and device/forward paths. Do not descend into
// arbitrary properties, contextInfo/quotedMessage, or historical quote options.
const OUTBOUND_CONTENT_WRAPPERS = [
  'ephemeralMessage',
  'viewOnceMessage',
  'documentWithCaptionMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'editedMessage',
  'groupMentionedMessage',
  'botInvokeMessage',
  'lottieStickerMessage',
  'associatedChildMessage',
  'pollCreationOptionImageMessage',
  'pollCreationMessageV4',
  'groupStatusMessage',
  'groupStatusMessageV2',
  'limitSharingMessage',
  'questionMessage',
  'botForwardedMessage',
  'questionReplyMessage',
  'newsletterAdminProfileMessage',
  'spoilerMessage',
  'newsletterAdminProfileStatusMessage',
  'newsletterScheduledMessage',
  'acp2SettingMessage',
  'audioStickerMessage',
  'botGroupParticipantMessage',
  'audioStickerPackMessage',
  'forwardedInteractiveA2UiMessage',
  'deviceSentMessage',
  'forward',
] as const;

// These native 7.4 high-level additions were not in the reviewed generic
// 7.3.1 PollMessageOptions/AnyRegularMessageContent request. Also stop their
// identifiable raw equivalents so the new closed individual route cannot
// be bypassed with a raw V6/quiz or an event-parent replacement.
const ADVANCED_POLL_FIELDS = ['allowAddOption', 'correctAnswer', 'hideParticipantName'] as const;
const RAW_POLL_VARIANTS = [
  'pollCreationMessage',
  'pollCreationMessageV2',
  'pollCreationMessageV3',
  'pollCreationMessageV5',
  'pollCreationMessageV6',
] as const;

function hasUnadmittedTypedPublication(content: Record<string, any>): boolean {
  const hasAdvancedPoll = (poll: unknown) =>
    !!poll &&
    typeof poll === 'object' &&
    ADVANCED_POLL_FIELDS.some((field) => Object.prototype.hasOwnProperty.call(poll, field));
  if (
    hasAdvancedPoll(content.poll) ||
    ['eventEdit', 'editCaption', 'comment'].some((field) => Object.prototype.hasOwnProperty.call(content, field))
  )
    return true;
  for (const variant of RAW_POLL_VARIANTS) {
    const poll = content[variant];
    if (
      poll &&
      typeof poll === 'object' &&
      (poll.correctAnswer != null ||
        (poll.allowAddOption != null && poll.allowAddOption !== false) ||
        (poll.hideParticipantName != null && poll.hideParticipantName !== false) ||
        poll.pollType === 1 ||
        poll.pollType === 'QUIZ' ||
        poll.pollType === '1')
    )
      return true;
  }
  // Exact native buildEventEditMessage wraps an encrypted EVENT_EDIT (enum
  // value 1). Do not decode it or accept a plaintext parent-event replacement.
  const type = content.secretEncryptedMessage?.secretEncType;
  return (
    type === 1 ||
    type === '1' ||
    type === 'EVENT_EDIT' ||
    content.protocolMessage?.editedMessage?.eventMessage != null ||
    content.editedMessage?.message?.eventMessage != null
  );
}

function removedOutgoingFields(value: unknown): { buttons: boolean; list: boolean; typedPublication: boolean } {
  const pending = [value];
  const seen = new Set<object>();
  let buttons = false;
  let list = false;
  let typedPublication = false;
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    const content = item as Record<string, any>;
    buttons ||= content.buttonsMessage != null;
    list ||= content.listMessage != null;
    typedPublication ||= hasUnadmittedTypedPublication(content);
    if (buttons && list && typedPublication) break;
    for (const wrapper of OUTBOUND_CONTENT_WRAPPERS) pending.push(content[wrapper]?.message);
    // Native edit relays carry replacement content directly at this path, not
    // in the quote or an arbitrary nested object.
    pending.push(content.protocolMessage?.editedMessage);
  }
  return { buttons, list, typedPublication };
}

/** Inspect outbound protocol content, not quoted historical messages. */
export function hasRemovedButtonsMessage(value: unknown): boolean {
  return removedOutgoingFields(value).buttons;
}

/** Migration error for the existing generic send/relay ingress only. */
export function outgoingInteractiveError(method: 'sendMessage' | 'relayMessage', value: unknown): string | undefined {
  // 7.4 adds an unreviewed content.raw path *before* its native buttons guard.
  // The generic JSON schema is permissive for typed content, so reject this
  // new option explicitly rather than accidentally expanding our public API.
  if (
    method === 'sendMessage' &&
    value &&
    typeof value === 'object' &&
    Object.prototype.hasOwnProperty.call(value, 'raw')
  )
    return 'raw is not an approved sendMessage option; use typed content such as replyButtons, interactive or list';
  const { buttons, list, typedPublication } = removedOutgoingFields(value);
  if (buttons) return 'buttonsMessage is no longer sent; use replyButtons or interactive';
  if (list)
    return 'Raw listMessage is not accepted; use typed list or interactive, or the existing /message/sendList route';
  if (typedPublication)
    return 'New typed poll or parent-publication options are not admitted on generic sendMessage/relayMessage; use the reviewed individual routes';
  return undefined;
}
