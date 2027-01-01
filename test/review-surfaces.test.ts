import assert from 'node:assert/strict';
import fs from 'node:fs';
const html = fs.readFileSync('manager/dist/index.html', 'utf8');
const asset = html.match(/src="([^"]+\.js)"/)?.[1];
assert(asset, 'Manager JavaScript asset is referenced');
const js = fs.readFileSync(`manager/dist${asset.startsWith('/') ? asset : `/${asset}`}`, 'utf8');
for (const text of ['Settings templates', 'New template', 'Automation safety & pacing', 'Mistakes generator', 'Minimum letters', 'Chance (%)'])
  assert(js.includes(text), `embedded Manager contains ${text}`);
assert(!js.includes('label:"Concurrent sends"'), 'Manager must not expose the fixed concurrency selector');
assert(js.includes('The server allows one send at a time per instance.'), 'Manager explains fixed concurrency');
assert(!js.includes('maxConcurrentSends:4'), 'Manager must not default to legacy concurrency');
const routes = JSON.parse(fs.readFileSync('docs/runtime-routes.json', 'utf8'));
assert.equal(routes.length, 209);
for (const path of ['/message/requestLocation/{instanceName}', '/message/sendEvent/{instanceName}', '/message/sendTypedPoll/{instanceName}'])
  assert(routes.some((route: any) => route.path === path && route.method === 'post'), `documented Baileys 7.4 route ${path}`);
for (const path of ['/call/native/{instanceName}', '/call/nativeReceive/{instanceName}'])
  assert(routes.some((route: any) => route.path === path && route.method === 'post'), `documented native call route ${path}`);
const sendText = routes.find((route: any) => route.path === '/message/sendText/{instanceName}');
assert.deepEqual(Object.keys(sendText.operation.requestBody.content['application/json'].schema.properties), [
  'number',
  'settingsTemplateId',
  'text',
  'linkPreview',
  'delay',
  'quoted',
  'everyOne',
  'mentioned',
]);
assert(
  sendText.operation.responses['201'].content['application/json'].schema,
  'sendText has a documented success envelope',
);
console.log('review surface regression tests passed');
