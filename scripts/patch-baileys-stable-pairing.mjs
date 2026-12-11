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

export async function installBaileysGuards(root = process.cwd()) {
  const pkg = JSON.parse(await readFile(join(root, 'node_modules/baileys/package.json'), 'utf8'));
  if (pkg.version !== STABLE) throw new Error('Unsupported Baileys version: ' + pkg.version);
  const receive = join(root, 'node_modules/baileys/lib/Socket/messages-recv.js');
  const socket = join(root, 'node_modules/baileys/lib/Socket/socket.js');
  const original = await readFile(receive, 'utf8');
  const patched = patchStablePairing(original, await readFile(socket, 'utf8'));
  if (patched !== original) await writeFile(receive, patched);
  console.log('Stable Baileys native status and pairing guards verified');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await installBaileysGuards();
