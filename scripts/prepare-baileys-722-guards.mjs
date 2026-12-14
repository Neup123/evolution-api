import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

// Only prepare a candidate against the exact package; all existing guards
// continue to run. The new stage check does not validate the three buffers.
const pkg = JSON.parse(readFileSync('node_modules/baileys/package.json', 'utf8'));
assert.equal(pkg.version, '7.2.2');
const receive = readFileSync('node_modules/baileys/lib/Socket/messages-recv.js', 'utf8');
assert.match(receive, /if\s*\(linkCodeCompanionReg\?\.attrs\.stage !== 'primary_hello'\)\s*break;/);
const file = 'scripts/patch-baileys-stable-pairing.mjs';
let source = readFileSync(file, 'utf8');
const replaceOnce = (before, after) => {
  assert.equal(source.split(before).length, 2, 'Unexpected guard anchor: ' + before);
  source = source.replace(before, after);
};
replaceOnce("export const STABLE = '7.2.1';", "export const STABLE = '7.2.2';");
const stage = receive.match(/if\\s*\\(linkCodeCompanionReg\\?\\.attrs\\.stage !== 'primary_hello'\\)\\s*break;/)?.[0];
assert.ok(stage);
replaceOnce("const anchor = \"const linkCodeCompanionReg = getBinaryNodeChild(node, 'link_code_companion_reg');\";", "const anchor = " + JSON.stringify(stage) + ";");
writeFileSync(file, source);
