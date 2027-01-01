import rawApiPolicy from './baileys-raw-api.json';

/** Public raw protocol methods are disabled until a separately reviewed policy exists. */
export const RAW_BAILEYS_API_METHODS: readonly string[] = rawApiPolicy;

const rawApiMethods = new Set(RAW_BAILEYS_API_METHODS);

export function isRawBaileysApiMethod(method: string): boolean {
  return rawApiMethods.has(method);
}
