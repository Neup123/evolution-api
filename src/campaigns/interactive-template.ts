import { nativeButtons } from '../utils/native-interactive';

/** Validate campaign quick replies through the same native builder used to send.
 * Empty or omitted buttons retain the existing plain-text behavior. */
export function validCampaignQuickReplies(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const template = value as { text?: unknown; buttons?: unknown };
  if (template.buttons === undefined) return true;
  if (!Array.isArray(template.buttons)) return false;
  if (template.buttons.length === 0) return true;
  try {
    nativeButtons({
      title: template.text,
      buttons: template.buttons.map((button: unknown) => {
        if (!button || typeof button !== 'object' || Array.isArray(button)) throw new Error('Invalid button');
        const row = button as { id?: unknown; label?: unknown };
        return { type: 'reply', id: row.id, displayText: row.label };
      }),
    });
    return true;
  } catch {
    return false;
  }
}
