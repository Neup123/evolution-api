import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Evolution 2.3.8 status ACK backport, adapted to rc14's offline-node processor.
// Exact anchors are intentional: a different package must fail installation,
// rather than silently producing a partially patched socket.
const mapBefore = "    const offlineNodeProcessor = makeOfflineNodeProcessor(new Map([\n        ['message', handleMessage],\n        ['call', handleCall],\n        ['receipt', handleReceipt],\n        ['notification', handleNotification]\n    ]), {";
const mapAfter = "    const handleStatus = async (node) => {\n        try {\n            await sendMessageAck(node);\n        }\n        catch (error) {\n            onUnexpectedError(error, 'acking status');\n        }\n    };\n" + mapBefore.replace("['notification', handleNotification]", "['notification', handleNotification],\n        ['status', handleStatus]");
const ignoreBefore = "        if (ignoreJid && ignoreJid !== S_WHATSAPP_NET && shouldIgnoreJid(ignoreJid)) {";
const ignoreAfter = "        if (type !== 'status' && ignoreJid && ignoreJid !== S_WHATSAPP_NET && shouldIgnoreJid(ignoreJid)) {";
const listenerBefore = "    ws.on('CB:notification', async (node) => {\n        await processNode('notification', node, 'handling notification', handleNotification);\n    });\n    ws.on('CB:ack,class:message',";
const listenerAfter = listenerBefore.replace("    ws.on('CB:ack,class:message',", "    ws.on('CB:status', async (node) => {\n        await processNode('status', node, 'handling status', handleStatus);\n    });\n    ws.on('CB:ack,class:message',");
const replacements = [[mapBefore, mapAfter], [ignoreBefore, ignoreAfter], [listenerBefore, listenerAfter]];

const occurrences = (source, needle) => source.split(needle).length - 1;

export function patchStatusAck(source) {
  const already = replacements.every(([, after]) => occurrences(source, after) === 1);
  if (already) return source;
  // Reject partial or unexpected versions before making any changes.
  if (replacements.some(([before, after]) => occurrences(source, before) !== 1 || occurrences(source, after) !== 0)) {
    throw new Error('Baileys rc14 status ACK: unexpected or partially patched messages-recv.js');
  }
  if (!source.includes('buildAckStanza(node, errorCode, authState.creds.me?.id)')) {
    throw new Error('Baileys rc14 status ACK requires the existing pre-pair ACK safety patch');
  }
  return replacements.reduce((result, [before, after]) => result.replace(before, after), source);
}

export async function patchInstalledStatusAck(root = process.cwd()) {
  const dir = join(root, 'node_modules', 'baileys');
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  if (pkg.version !== '7.0.0-rc14') {
    throw new Error(`Baileys rc14 status ACK patch requires 7.0.0-rc14, found ${pkg.version}. Reconcile with native status handling before upgrading.`);
  }
  const path = join(dir, 'lib', 'Socket', 'messages-recv.js');
  const source = await readFile(path, 'utf8');
  const patched = patchStatusAck(source);
  if (patched !== source) await writeFile(path, patched, 'utf8');
  console.log('Baileys rc14 status ACK: verified exact handler, offline dispatch and listener');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await patchInstalledStatusAck();
}
