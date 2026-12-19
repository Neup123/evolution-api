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

/** Inspect outbound protocol content, not quoted historical messages. */
export function hasRemovedButtonsMessage(value: unknown): boolean {
  const pending = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    const content = item as Record<string, any>;
    if (content.buttonsMessage != null) return true;
    for (const wrapper of [
      'viewOnceMessage',
      'viewOnceMessageV2',
      'viewOnceMessageV2Extension',
      'ephemeralMessage',
      'documentWithCaptionMessage',
      'forward',
    ]) {
      pending.push(content[wrapper]?.message);
    }
  }
  return false;
}
