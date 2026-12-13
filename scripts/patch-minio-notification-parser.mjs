import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// MinIO 8.0.7 uses the legacy stream-json 1.x JSONL entry point.
// The patched 3.9.0 release uses ESM and an asStream factory.
// Scope the bridge to the reviewed artifacts, and fail closed on drift.
const variants = {
  cjs: { file: 'dist/main/notification.js', before: ['require("stream-json/jsonl/Parser.js")', '_Parser.make()'], after: ['require("stream-json/jsonl/parser.js")', '_Parser.default.asStream()'] },
  esm: { file: 'dist/esm/notification.mjs', before: ["from 'stream-json/jsonl/Parser.js'", 'jsonLineParser.make()'], after: ["from 'stream-json/jsonl/parser.js'", 'jsonLineParser.asStream()'] },
};
export function patchNotificationParser(source, variant) {
  const spec = variants[variant];
  if (!spec) throw new Error('Unsupported MinIO notification format');
  const count = (needle) => source.split(needle).length - 1;
  if (spec.before.every(x => count(x) === 0) && spec.after.every(x => count(x) === 1)) return source;
  if (!spec.before.every(x => count(x) === 1) || !spec.after.every(x => count(x) === 0)) throw new Error('Unsupported MinIO notification source: ' + variant);
  return spec.before.reduce((value, needle, i) => value.replace(needle, spec.after[i]), source);
}
function packageVersion(req, name) {
  let dir = dirname(req.resolve(name));
  for (;;) {
    const file = join(dir, 'package.json');
    if (existsSync(file)) {
      const pkg = JSON.parse(readFileSync(file, 'utf8'));
      if (pkg.name === name) return pkg.version;
    }
    const parent = dirname(dir);
    if (parent === dir) throw new Error('Package manifest not found: ' + name);
    dir = parent;
  }
}
export function installNotificationParser(root = process.cwd()) {
  const rootRequire = createRequire(resolve(root, 'package.json'));
  const minioRequire = createRequire(rootRequire.resolve('minio'));
  if (packageVersion(rootRequire, 'minio') !== '8.0.7' || packageVersion(minioRequire, 'stream-json') !== '3.9.0') throw new Error('Unreviewed MinIO/stream-json version');
  if (typeof minioRequire('stream-json/jsonl/parser.js').default?.asStream !== 'function') throw new Error('Compatible JSONL Node stream export required');
  const packageRoot = dirname(rootRequire.resolve('minio/package.json'));
  // Validate both files before changing either.
  const files = Object.entries(variants).map(([name, spec]) => {
    const file = join(packageRoot, spec.file);
    const original = readFileSync(file, 'utf8');
    return { file, original, updated: patchNotificationParser(original, name) };
  });
  for (const {file, original, updated} of files) if (updated !== original) writeFileSync(file, updated);
  console.log('Verified MinIO JSONL notification parser compatibility guard');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) installNotificationParser();
