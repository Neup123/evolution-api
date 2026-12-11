// Evolution upstream PR #2540: expose GIF playback metadata for video.
export const GIF_ATTRIBUTIONS = [0, 1, 2] as const;
export type GifAttribution = (typeof GIF_ATTRIBUTIONS)[number];

export type GifOptions = {
  mediatype: string;
  gifPlayback?: boolean | string;
  gifAttribution?: number | string;
};

export function hasGifOptions(options: GifOptions): boolean {
  return options.gifPlayback !== undefined || options.gifAttribution !== undefined;
}

export function normalizeVideoGifOptions(
  options: GifOptions,
): { gifPlayback: boolean; gifAttribution?: GifAttribution } | undefined {
  if (options.mediatype !== 'video') {
    if (hasGifOptions(options)) throw new Error('GIF options are only supported for video media');
    return undefined;
  }
  const playback = options.gifPlayback;
  if (
    playback !== undefined &&
    playback !== true &&
    playback !== false &&
    playback !== 'true' &&
    playback !== 'false'
  ) {
    throw new Error('gifPlayback must be true or false');
  }
  const gifPlayback = playback === true || playback === 'true';
  const attribution = options.gifAttribution;
  if (attribution === undefined) return { gifPlayback };
  const accepted = GIF_ATTRIBUTIONS.find((value) => attribution === value || attribution === String(value));
  if (accepted === undefined) throw new Error('gifAttribution must be 0, 1 or 2');
  return { gifPlayback, gifAttribution: accepted };
}
