/** Accept only one syntactically valid HTTP media type. Axios may return non-string header values. */
export function httpContentType(value: unknown): string | false {
  if (typeof value !== 'string' || /[\r\n\0]/.test(value)) return false;
  const type = value.split(';', 1)[0].trim().toLowerCase();
  if (!/^[a-z0-9!#$&^_.+%*'~`|-]+\/[a-z0-9!#$&^_.+%*'~`|-]+$/.test(type) || type.includes('*')) return false;
  return type;
}
