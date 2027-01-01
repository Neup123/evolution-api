import { validCampaignTemplateMedia } from './media';
import type { CampaignDefinition, CampaignTemplate } from './model';
import { optOutLine, validOptOutLine } from './opt-out-lines';
import { isAllowedCampaignVariable } from './variable-fields';

export interface CampaignContentEdit {
  expectedRevision: string | null;
  templates: Readonly<Record<string, string>>;
  inboundTemplates?: Readonly<Record<string, string>>;
  /** Partial copy-only overrides for existing primary locales; never disable a line. */
  optOutLines?: Readonly<Record<string, string>>;
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const validText = (value: unknown): value is string =>
  typeof value === 'string' &&
  !!value.trim() &&
  [...value.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].every((match) => isAllowedCampaignVariable(match[1]));
const textDictionary = (value: unknown): value is Record<string, string> =>
  record(value) && Object.keys(value).length > 0 && Object.values(value).every(validText);

/** Strictly body text. Neither a routing/locale change nor a transport-shape change is allowed. */
export function validCampaignContentEdit(value: unknown): value is CampaignContentEdit {
  return (
    record(value) &&
    own(value, 'expectedRevision') &&
    (value.expectedRevision === null ||
      (typeof value.expectedRevision === 'string' && value.expectedRevision.trim().length > 0)) &&
    Object.keys(value).every((key) =>
      ['expectedRevision', 'templates', 'inboundTemplates', 'optOutLines'].includes(key),
    ) &&
    textDictionary(value.templates) &&
    (!own(value, 'inboundTemplates') || textDictionary(value.inboundTemplates)) &&
    (!own(value, 'optOutLines') || textDictionary(value.optOutLines))
  );
}

function replaceBodies(
  templates: CampaignDefinition['templates'],
  bodies: Readonly<Record<string, string>>,
): CampaignDefinition['templates'] | undefined {
  const keys = Object.keys(templates);
  if (keys.length !== Object.keys(bodies).length || !keys.every((key) => own(bodies, key))) return undefined;
  const updated = Object.fromEntries(keys.map((key) => [key, { ...templates[key], text: bodies[key] }]));
  return Object.values(updated).every(validCampaignTemplateMedia) ? updated : undefined;
}

const bodiesOf = (templates: Readonly<Record<string, CampaignTemplate>>) =>
  Object.fromEntries(Object.entries(templates).map(([key, template]) => [key, template.text]));

function selectedOptOutLines(campaign: CampaignDefinition): Readonly<Record<string, string>> {
  return Object.fromEntries(
    [...new Set([...Object.keys(campaign.templates), ...Object.keys(campaign.inboundTrigger?.templates ?? {})])].map(
      (language) => [language, optOutLine(campaign, language)],
    ),
  );
}
function alternateTemplates(campaign: CampaignDefinition) {
  const trigger = campaign.inboundTrigger;
  return trigger && (trigger.messageMode === 'different' || trigger.messageMode === undefined)
    ? trigger.templates
    : undefined;
}

/** Pure merge used by both the HTTP validation and the row-locked storage write.
 * Preserve every non-body field, including legacy supported/unknown template metadata.
 * Archived actual messages remain authoritative for history; the replaced raw
 * bodies additionally remain available for auditing the admitted revision.
 */
export function applyCampaignContentEdit(
  campaign: CampaignDefinition,
  edit: CampaignContentEdit,
  revision: string,
  at: string,
): CampaignDefinition | undefined {
  if (
    !validCampaignContentEdit(edit) ||
    (campaign.contentRevision !== undefined && typeof campaign.contentRevision !== 'string') ||
    (campaign.contentHistory !== undefined && !Array.isArray(campaign.contentHistory)) ||
    (campaign.contentRevision ?? null) !== edit.expectedRevision
  )
    return undefined;
  const templates = replaceBodies(campaign.templates, edit.templates);
  if (!templates) return undefined;
  const alternate = alternateTemplates(campaign);
  let inboundTemplates = alternate;
  if (edit.inboundTemplates !== undefined) {
    if (!alternate) return undefined;
    inboundTemplates = replaceBodies(alternate, edit.inboundTemplates);
    if (!inboundTemplates) return undefined;
  }
  const mainChanged = Object.keys(templates).some((key) => templates[key].text !== campaign.templates[key].text);
  const inboundChanged = !!(
    alternate &&
    inboundTemplates &&
    Object.keys(inboundTemplates).some((key) => inboundTemplates![key].text !== alternate[key].text)
  );
  const footerChanges = edit.optOutLines;
  let changedFooters = false;
  let nextWithFooters = campaign;
  if (footerChanges) {
    if (!Object.keys(footerChanges).every((language) => own(campaign.templates, language))) return undefined;
    changedFooters = Object.entries(footerChanges).some(
      ([language, line]) => campaign.optOutLines?.[language] !== line,
    );
    nextWithFooters = { ...campaign, optOutLines: { ...campaign.optOutLines, ...footerChanges } };
    if (
      !Object.keys(footerChanges).every(
        (language) => !/[\r\n\u2028\u2029]/.test(footerChanges[language]) && validOptOutLine(nextWithFooters, language),
      )
    )
      return undefined;
    // A changed fallback can affect an unedited locale with no own line. Never
    // change that locale's effective text invisibly, including inbound-only locales.
    const allLanguages = new Set([
      ...Object.keys(campaign.templates),
      ...Object.keys(campaign.inboundTrigger?.templates ?? {}),
    ]);
    for (const language of allLanguages)
      if (!own(footerChanges, language) && optOutLine(nextWithFooters, language) !== optOutLine(campaign, language))
        return undefined;
  }
  if (!mainChanged && !inboundChanged && !changedFooters) return campaign;
  const previousSelected = campaign.contentRevision
    ? campaign.contentSelectedOptOutLines
    : selectedOptOutLines(campaign);
  if (
    !record(previousSelected) ||
    !Object.values(previousSelected).every((line) => typeof line === 'string') ||
    !Object.keys(selectedOptOutLines(campaign)).every((language) => own(previousSelected, language))
  )
    return undefined;
  return {
    ...campaign,
    templates,
    ...(inboundChanged ? { inboundTrigger: { ...campaign.inboundTrigger!, templates: inboundTemplates } } : {}),
    ...(changedFooters ? { optOutLines: nextWithFooters.optOutLines } : {}),
    contentRevision: revision,
    contentSelectedOptOutLines: selectedOptOutLines(nextWithFooters),
    contentHistory: [
      ...(campaign.contentHistory ?? []),
      {
        revision: campaign.contentRevision ?? null,
        replacedAt: at,
        templates: bodiesOf(campaign.templates),
        ...(alternate ? { inboundTemplates: bodiesOf(alternate) } : {}),
        ...(campaign.optOutLines !== undefined ? { optOutLines: campaign.optOutLines } : {}),
        selectedOptOutLines: previousSelected,
      },
    ],
  };
}

/** Legacy queued items without protected-line metadata must use the footer
 * from the admitted revision, not a later edited definition. No mutable
 * campaign settings are consulted beyond the sealed fallback/keywords.
 */
export function campaignFooterAtRevision(
  campaign: CampaignDefinition,
  revision: string | null,
  language: string,
): { line: string; definition: CampaignDefinition; proven: boolean } | undefined {
  if ((campaign.contentRevision ?? null) === revision) {
    if (revision === null) {
      const line = optOutLine(campaign, language);
      return {
        line,
        definition: campaign,
        // A pre-revision packaged default is not an immutable admission snapshot.
        proven: campaign.optOutLines?.[language] === line,
      };
    }
    const selected = campaign.contentSelectedOptOutLines;
    if (!record(selected) || !own(selected, language) || typeof selected[language] !== 'string') return undefined;
    return { line: selected[language], definition: campaign, proven: true };
  }
  const previous = Array.isArray(campaign.contentHistory)
    ? campaign.contentHistory.find((entry) => !!entry && entry.revision === revision)
    : undefined;
  if (!previous || !record(previous.selectedOptOutLines) || !own(previous.selectedOptOutLines, language))
    return undefined;
  const line = previous.selectedOptOutLines[language];
  if (typeof line !== 'string') return undefined;
  return {
    line,
    definition: { ...campaign, optOutLines: previous.optOutLines },
    proven: revision !== null || previous.optOutLines?.[language] === line,
  };
}
