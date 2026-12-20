// Allow only bounded numeric codes and fixed phrases. Provider text may contain
// account identifiers, access tokens, signed URLs or other sensitive values.
const safeCode = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2147483647 ? value : undefined;

const safeMessages: Record<number, string> = {
  100: 'Invalid parameter',
  190: 'Invalid access token',
  200: 'Permission denied',
  400: 'Bad request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not found',
  429: 'Rate limited',
  500: 'Provider internal error',
};

export function safeCatalogGraphQLError(error: unknown) {
  if (!(error instanceof Error) || !error.message.startsWith('GraphQL server error:')) return undefined;
  const data = (error as Error & { data?: any }).data;
  const entry = Array.isArray(data?.errors) ? data.errors[0] : data;
  const code = safeCode(entry?.code) ?? safeCode(entry?.extensions?.error_code);
  const subcode = safeCode(entry?.error_subcode) ?? safeCode(entry?.extensions?.error_subcode);
  const httpStatus = safeCode(data?.httpStatus);
  const exactPhrase = error.message.slice('GraphQL server error:'.length).trim().toLowerCase();
  const safePhrase = Object.values(safeMessages).find((phrase) => phrase.toLowerCase() === exactPhrase);
  const message =
    (code !== undefined ? safeMessages[code] : undefined) ??
    (httpStatus !== undefined ? safeMessages[httpStatus] : undefined) ??
    safePhrase ??
    'Provider rejected the GraphQL operation';
  return {
    ...(code !== undefined ? { code } : {}),
    ...(subcode !== undefined ? { subcode } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    message,
  };
}
