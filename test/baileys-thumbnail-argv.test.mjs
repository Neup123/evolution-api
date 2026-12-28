// Adapted from WhiskeySockets/Baileys v7.2.0 messages-media-video.test.ts (MIT).
// The installed module must pass an input path as one argv element and never use a shell.
import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
import * as childProcess from 'node:child_process';
const require = createRequire(import.meta.url);
const root = dirname(require.resolve('baileys/package.json'));
let invocation;
mock.module('child_process', { namedExports: {
  ...childProcess,
  exec: () => { throw new Error('Shell invocation forbidden'); },
  execFile: (binary, args, options, callback) => {
    invocation = { binary, args, options };
    writeFileSync(args.at(-1), 'thumbnail fixture');
    callback(null);
  },
} });
const { generateThumbnail } = await import(pathToFileURL(join(root, 'lib/Utils/messages-media.js')).href);
test('installed thumbnail passes special characters as one argument without shell execution', async () => {
  const filename = 'video clip; final.mp4';
  const result = await generateThumbnail(filename, 'video', {});
  assert.equal(invocation.binary, 'ffmpeg');
  assert.equal(invocation.args[invocation.args.indexOf('-i') + 1], 'file:' + filename);
  assert.equal(invocation.args[invocation.args.indexOf('-protocol_whitelist') + 1], 'file');
  assert.equal(invocation.options.timeout, 60000);
  assert.equal(invocation.options.shell, undefined);
  assert.ok(invocation.args.at(-1).endsWith('.jpg'));
  assert.equal(result.thumbnail, Buffer.from('thumbnail fixture').toString('base64'));
});
