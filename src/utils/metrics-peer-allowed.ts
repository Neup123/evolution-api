import { isIP } from 'node:net';

// Accept only explicit, valid IP addresses. Normalize IPv4-mapped IPv6
// peers and equivalent IPv6 spellings. Do not trust HTTP forwarding headers.
function canonicalAddress(value: string | undefined): string | undefined {
  const ip = value?.trim().toLowerCase();
  if (!ip) return undefined;
  if (isIP(ip) === 4) return ip;
  if (isIP(ip) !== 6 || ip.includes('%')) return undefined;
  const normalized = new URL('http://[' + ip + ']/').hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalized);
  if (!mapped) return normalized;
  const high = Number.parseInt(mapped[1], 16);
  const low = Number.parseInt(mapped[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

export function metricsPeerAllowed(peer: string | undefined, configured: string | undefined): boolean {
  const address = canonicalAddress(peer);
  if (!address) return false;
  return (configured ?? '127.0.0.1')
    .split(',')
    .some((value) => canonicalAddress(value) === address);
}
