import { extractUrlFromText, getUrlInfo } from 'baileys';

/** Resolve campaign preview explicitly; missing metadata sends the URL without a card. */
export async function resolveCampaignLinkPreview(
  text: string,
  enabled: boolean,
  lookup: typeof getUrlInfo = getUrlInfo,
) {
  if (!enabled) return false as const;
  const url = extractUrlFromText(text);
  if (!url) return false as const;
  try {
    return (await lookup(url)) ?? false;
  } catch {
    return false as const;
  }
}
