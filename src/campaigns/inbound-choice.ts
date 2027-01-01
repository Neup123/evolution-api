import { observedEvidenceIdentifier } from '../utils/native-message-evidence';

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);

/** Use only matching projections from a native choice response. Form answers and payment data are excluded.
 * This extracts text only; it does not establish a parent, campaign, status or recipient identity. */
export function observedCampaignChoiceText(value: unknown): string | undefined {
  const row = object(value);
  const content = object(row?.message);
  if (!content) return undefined;
  const types = [
    ['buttonsResponseMessage', 'buttons'],
    ['listResponseMessage', 'list'],
    ['interactiveResponseMessage', 'native_flow'],
  ] as const;
  const present = types.filter(([key]) => Object.prototype.hasOwnProperty.call(content, key) && content[key] != null);
  if (present.length !== 1) return undefined;
  const evidence = object(row?.interactiveResponseEvidence);
  const response = object(row?.interactiveResponse);
  if (!evidence || !response || evidence.type !== response.type || evidence.type !== present[0][1]) return undefined;
  if (
    evidence.type === 'native_flow' &&
    (!['quick_reply', 'single_select'].includes(String(evidence.name)) || evidence.name !== response.name)
  )
    return undefined;
  const id = observedEvidenceIdentifier(evidence.id);
  if (!id || id !== response.id) return undefined;
  const label = text(response.text) ?? text(response.title);
  return label && label.length <= 4096 ? label : undefined;
}
