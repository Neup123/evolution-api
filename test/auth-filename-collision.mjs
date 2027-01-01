import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

// Evaluate the actual production filename codec in isolation, using synthetic identifiers.
const source = await readFile(new URL('../src/utils/use-multi-file-auth-state-prisma.ts', import.meta.url), 'utf8');
const match = source.match(/const fixFileName = \(file: string\): string \| undefined => \{[\s\S]*?\n\};/);
assert.ok(match, 'legacy filename codec was not found; update this proof');
const codec = runInNewContext(`${stripTypeScriptTypes(match[0])}\nfixFileName`);
assert.equal(codec('session-a:b.json'), codec('session-a-b.json'));
assert.equal(codec('session-a/b.json'), codec('session-a__b.json'));
assert.equal(`${'sender-key'}-${'memory-x'}.json`, `${'sender-key-memory'}-${'x'}.json`);
assert.notEqual('session-a:b.json', 'session-a-b.json');
assert.notEqual('session-a/b.json', 'session-a__b.json');
console.log('legacy auth filename collision proof passed');
