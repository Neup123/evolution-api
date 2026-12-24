import { lookup } from 'node:dns/promises';
import { Agent } from 'node:https';
import { BlockList, isIP } from 'node:net';

import axios from 'axios';

const blocked = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) {
  blocked.addSubnet(address, prefix, 'ipv4');
}

/** IPv4-only initially: reject unsupported address families rather than allow an unchecked route. */
export function publicWebhookAddress(address: string): boolean {
  return isIP(address) === 4 && !blocked.check(address, 'ipv4');
}

type ResolveAddresses = (hostname: string) => Promise<readonly { address: string; family: number }[]>;

/** Resolve once, reject mixed public/private answers, and pin the validated address to the TLS connection. */
export async function createCampaignWebhookClient(
  target: string,
  resolve: ResolveAddresses = (hostname) => lookup(hostname, { all: true }),
) {
  const url = new URL(target);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('Invalid campaign webhook destination');
  }
  const host = url.hostname.replace(/^\\[|\\]$/g, '');
  const answers = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolve(host);
  if (!answers.length || answers.some((row) => row.family !== 4 || !publicWebhookAddress(row.address))) {
    throw new Error('Campaign webhook destination must resolve to public IPv4 addresses');
  }
  const address = answers[0].address;
  const agent = new Agent({
    lookup: (hostname, options, callback) => {
      if (hostname !== host) {
        callback(new Error('Unexpected campaign webhook hostname'), '', 4);
        return;
      }
      if (options.all) {
        callback(null, [{ address, family: 4 }]);
      } else {
        callback(null, address, 4);
      }
    },
  });
  return axios.create({
    baseURL: url.href,
    httpsAgent: agent,
    maxRedirects: 0,
    proxy: false,
    timeout: 10000,
  });
}
