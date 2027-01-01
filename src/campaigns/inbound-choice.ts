const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);

/** Use only matching projections from a native choice response. Form answers and payment data are excluded.
 * This extracts text only; it does not establish a parent, campaign, status or recipient identity. */
export function observedCampaignChoiceText(value: unknown): string | undefined {
  const row = object(value);
  const content = object(row?.message);
  if (
    !content ||
    !['buttonsResponseMessage', 'listResponseMessage', 'interactiveResponseMessage'].some(
      (key) => Object.prototype.hasOwnProperty.call(content, key) && content[key] != null,
    )
  )
    return undefined;
  const evidence = object(row?.interactiveResponseEvidence);
  const response = object(row?.interactiveResponse);
  if (!evidence || !response || evidence.type !== response.type) return undefined;
  if (!['buttons', 'list', 'native_flow'].includes(String(evidence.type))) return undefined;
  if (
    evidence.type === 'native_flow' &&
    (!['quick_reply', 'single_select'].includes(String(evidence.name)) || evidence.name !== response.name)
  )
    return undefined;
  const id = text(evidence.id);
  if (!id || id !== response.id) return undefined;
  const label = text(response.text) ?? text(response.title);
  return label && label.length <= 4096 ? label : undefined;
}
