import { nativeButtons, nativeList } from '../utils/native-interactive';
import type { CampaignTemplate } from './model';

/** Validate through the existing individual-message native builders. Omitted choices are plain text. */
export function validCampaignQuickReplies(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const template = value as CampaignTemplate;
  if (template.buttons !== undefined && !Array.isArray(template.buttons)) return false;
  if (template.list !== undefined && ((template.buttons?.length ?? 0) > 0 || template.linkPreview === true))
    return false;
  try {
    if (template.list !== undefined) {
      const list = template.list;
      if (
        !list ||
        typeof list !== 'object' ||
        Array.isArray(list) ||
        Object.keys(list).some((key) => !['title', 'buttonText', 'sections'].includes(key)) ||
        !Array.isArray(list.sections) ||
        list.sections.some(
          (section) =>
            !section ||
            typeof section !== 'object' ||
            Array.isArray(section) ||
            Object.keys(section).some((key) => !['title', 'rows'].includes(key)) ||
            !Array.isArray(section.rows) ||
            section.rows.some(
              (row) =>
                !row ||
                typeof row !== 'object' ||
                Array.isArray(row) ||
                Object.keys(row).some((key) => !['id', 'title', 'description'].includes(key)),
            ),
        )
      )
        return false;
      nativeList({
        title: list.title,
        buttonText: list.buttonText,
        description: template.text,
        sections: list.sections,
      });
    }
    if (template.buttons?.length) {
      nativeButtons({
        title: template.text,
        buttons: template.buttons.map((button) => {
          if (!button || typeof button !== 'object' || Array.isArray(button)) throw new Error('Invalid button');
          return { type: 'reply', id: button.id, displayText: button.label };
        }),
      });
    }
    return true;
  } catch {
    return false;
  }
}

/** All user-editable fields which may contain a campaign variable. */
export function campaignInteractiveTexts(template: CampaignTemplate): string[] {
  const texts = (template.buttons ?? []).map((button) => button.label);
  if (template.list) {
    texts.push(template.list.title, template.list.buttonText);
    for (const section of template.list.sections) {
      texts.push(section.title);
      for (const row of section.rows) {
        texts.push(row.title);
        if (row.description !== undefined) texts.push(row.description);
      }
    }
  }
  return texts;
}
