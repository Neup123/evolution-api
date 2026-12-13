import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// MinIO 8.0.7 uses query-string 7.1.3 (CommonJS). Its vulnerable
// decode-uri-component 0.2.2 is overridden to 0.5.1 (ESM). Node 24's
// require(esm) returns a namespace, so use the reviewed default export.
// Fail closed rather than patching an unreviewed future dependency.
const original = "const decodeComponent = require('decode-uri-component');";
const replacement = "const decodeComponent = require('decode-uri-component').default;";
export function patchQueryDecoder(source) {
  const originals = source.split(original).length - 1;
  const patched = source.split(replacement).length - 1;
  if (originals === 0 && patched === 1) return source;
  if (originals !== 1 || patched !== 0) throw new Error('Unsupported query-string decoder source');
  return source.replace(original, replacement);
}

export function installQueryDecoder(root = process.cwd()) {
  const rootRequire = createRequire(resolve(root, 'package.json'));
  const minioRequire = createRequire(rootRequire.resolve('minio'));
  const query = minioRequire.resolve('query-string');
  const queryRequire = createRequire(query);
  const pkg = JSON.parse(readFileSync(join(dirname(query), 'package.json'), 'utf8'));
  const decoder = JSON.parse(readFileSync(join(dirname(queryRequire.resolve('decode-uri-component')), 'package.json'), 'utf8'));
  if (pkg.version !== '7.1.3' || decoder.version !== '0.5.1') throw new Error('Unreviewed query-string/decoder version');
  if (typeof queryRequire('decode-uri-component').default !== 'function') throw new Error('Compatible Node ESM decoder required');
  const source = readFileSync(query, 'utf8');
  const updated = patchQueryDecoder(source);
  if (updated !== source) writeFileSync(query, updated);
  console.log('Verified query-string decoder compatibility guard');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) installQueryDecoder();
