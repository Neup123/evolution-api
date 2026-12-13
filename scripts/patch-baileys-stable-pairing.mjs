import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const STABLE = '7.2.0';
const anchor = "const linkCodeCompanionReg = getBinaryNodeChild(node, 'link_code_companion_reg');";
const guard = "if (!linkCodeCompanionReg || !getBinaryNodeChildBuffer(linkCodeCompanionReg, 'primary_identity_pub') || !getBinaryNodeChildBuffer(linkCodeCompanionReg, 'link_code_pairing_ref') || !getBinaryNodeChildBuffer(linkCodeCompanionReg, 'link_code_pairing_wrapped_primary_ephemeral_pub')) { break; }";

export function patchStablePairing(receiveSource, socketSource) {
  // Native upstream fixes replace local RC14 patches, but fail closed if the
  // published artifact does not contain the expected behavior.
  for (const token of ["buildAckStanza(node, errorCode, authState.creds.me?.id)", "['status', handleStatus]", "ws.on('CB:status'"]) {
    if (!receiveSource.includes(token)) throw new Error('Stable Baileys missing expected native receive guard: ' + token);
  }
  for (const token of ["CB:notification,type:companion_reg_refresh", "'pair-device-rotate-qr'"]) {
    if (!socketSource.includes(token)) throw new Error('Stable Baileys missing expected native pairing guard: ' + token);
  }
  if (receiveSource.split(anchor).length !== 2) throw new Error('Unexpected stable pairing source anchor');
  const index = receiveSource.indexOf(anchor) + anchor.length;
  const patchedAnchor = anchor + '\n                ' + guard;
  if (receiveSource.includes(patchedAnchor)) return receiveSource;
  const next = receiveSource.slice(index);
  if (!/^\r?\n\s*const ref = toRequiredBuffer\(getBinaryNodeChildBuffer\(linkCodeCompanionReg, 'link_code_pairing_ref'\)\);/.test(next)) {
    throw new Error('Unexpected stable pairing branch; manual inspection required');
  }
  return receiveSource.replace(anchor, patchedAnchor);
}

// In Node 24, upstream streams uploads through https.request, whose agent
// must implement the Node Agent interface, not Undici's fetch dispatcher.
// Evolution already configures both on the same socket. Keep fetch transport
// unchanged and retain the configured dispatcher as a fail-closed fallback
// if a standalone caller supplied no Node agent.
export function patchStableMediaTransport(source) {
  const start = source.indexOf('export const getWAUploadToServer = ');
  const end = source.indexOf('const getMediaRetryKey = ', start);
  if (start < 0 || end < 0) throw new Error('Unsupported stable media upload source');
  const body = source.slice(start, end);
  const oldConfig = /\{\s*customUploadHosts,\s*fetchAgent,\s*logger,\s*options\s*\}/;
  const newConfig = /\{\s*customUploadHosts,\s*agent,\s*fetchAgent,\s*logger,\s*options\s*\}/;
  const oldAgent = 'agent: fetchAgent';
  const newAgent = 'agent: isNodeRuntime() ? (agent ?? fetchAgent) : fetchAgent';
  if (!source.includes('return uploadWithNodeHttp(params)') || !source.includes('return uploadWithFetch(params)')) {
    throw new Error('Unsupported stable media upload transport');
  }
  if (newConfig.test(body) && body.split(newAgent).length === 2 && !body.includes(oldAgent)) return source;
  if (!oldConfig.test(body) || body.split(oldAgent).length !== 2 || body.includes(newAgent)) {
    throw new Error('Unexpected stable upload agent anchor');
  }
  return source.slice(0, start) + body.replace(oldConfig, '{ customUploadHosts, agent, fetchAgent, logger, options }')
    .replace(oldAgent, newAgent) + source.slice(end);
}

export async function installBaileysGuards(root = process.cwd()) {
  const pkg = JSON.parse(await readFile(join(root, 'node_modules/baileys/package.json'), 'utf8'));
  if (pkg.version !== STABLE) throw new Error('Unsupported Baileys version: ' + pkg.version);
  const receive = join(root, 'node_modules/baileys/lib/Socket/messages-recv.js');
  const socket = join(root, 'node_modules/baileys/lib/Socket/socket.js');
  const original = await readFile(receive, 'utf8');
  const patched = patchStablePairing(original, await readFile(socket, 'utf8'));
  if (patched !== original) await writeFile(receive, patched);
  const media = join(root, 'node_modules/baileys/lib/Utils/messages-media.js');
  const mediaOriginal = await readFile(media, 'utf8');
  const mediaPatched = patchStableMediaTransport(mediaOriginal);
  if (mediaPatched !== mediaOriginal) await writeFile(media, mediaPatched);
  console.log('Stable Baileys native status, pairing and media transport guards verified');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await installBaileysGuards();
