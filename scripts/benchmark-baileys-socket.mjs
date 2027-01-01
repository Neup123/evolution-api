import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { arch, cpus } from 'node:os';
import { setImmediate as tick } from 'node:timers/promises';

assert(process.argv.includes('--synthetic-transport'), 'Synthetic transport only');
assert(typeof global.gc === 'function', 'Run with --expose-gc');
const require = createRequire(import.meta.url);
const version = require('baileys/package.json').version;
assert(['7.0.0-rc14', '7.2.0', '7.2.1', '7.2.2', '7.2.3', '7.2.4', '7.3.1', '7.4.0'].includes(version), 'Unreviewed dependency version');
if (version === '7.3.1' || version === '7.4.0') {
  assert.equal(JSON.parse(readFileSync('package.json', 'utf8')).dependencies.baileys, version, 'Installed package does not match exact pin');
}
const lib = name => pathToFileURL(join(dirname(require.resolve('baileys/package.json')), 'lib', name)).href;
const { AbstractSocketClient } = await import(lib('Socket/Client/types.js'));
class LoopbackTransport extends AbstractSocketClient {
  opened = false;
  get isOpen() { return this.opened; }
  get isClosed() { return !this.opened; }
  get isClosing() { return false; }
  get isConnecting() { return false; }
  connect() {
    assert.equal(this.url.hostname, '127.0.0.1');
    if (!this.opened) {
      activeTransports++;
      peakActiveTransports = Math.max(peakActiveTransports, activeTransports);
    }
    this.opened = true;
  }
  async close() { if (this.opened) activeTransports--; this.opened = false; }
  send(_data, callback) { callback?.(); return true; }
}
mock.module(lib('Socket/Client/index.js'), { namedExports: { AbstractSocketClient, WebSocketClient: LoopbackTransport } });
const { makeSocket } = await import(lib('Socket/socket.js'));
const { DEFAULT_CONNECTION_CONFIG } = await import(lib('Defaults/index.js'));
const { initAuthCreds } = await import(lib('Utils/auth-utils.js'));
const logger = { level: 'silent', trace(){}, debug(){}, info(){}, warn(){}, error(){}, fatal(){}, child(){ return this; } };
const sampleMemory = () => {
  global.gc();
  const { rss, heapUsed, external, arrayBuffers } = process.memoryUsage();
  return { rss, heapUsed, external, arrayBuffers };
};
const listeners = ws => Object.fromEntries(ws.eventNames().map(n => [String(n), ws.listenerCount(n)]).sort(([a],[b]) => a.localeCompare(b)));
const queries = 10;
const warmup = 10;
const cycles = 250;
let activeTransports = 0;
let peakActiveTransports = 0;
async function cycle(index) {
  const keys = { async get(){ return {}; }, async set(){} };
  const start = performance.now();
  const socket = makeSocket({ ...DEFAULT_CONNECTION_CONFIG, auth: { creds: initAuthCreds(), keys }, logger, autoConnect: true, reconnect: false, waWebSocketUrl: 'wss://127.0.0.1:1', defaultQueryTimeoutMs: 200 });
  const ws = socket.ws;
  assert(ws instanceof LoopbackTransport, 'Transport mock not used');
  const constructed = performance.now();
  try {
    assert.equal(ws.isOpen, true);
    for (let q = 0; q < queries; q++) {
      const id = 'benchmark-' + index + '-' + q;
      const response = socket.waitForMessage(id, 200);
      ws.emit('TAG:' + id, { tag: 'iq', attrs: { id } });
      assert.equal((await response)?.attrs?.id, id);
      assert.equal(ws.listenerCount('TAG:' + id), 0);
    }
    const queried = performance.now();
    const beforeClose = listeners(ws);
    await socket.end(undefined);
    await tick();
    assert.equal(ws.isClosed, true);
    assert.equal(activeTransports, 0, 'transport leaked');
    return { constructMs: constructed - start, queryMs: queried - constructed, closeMs: performance.now() - queried, beforeClose, afterClose: listeners(ws) };
  } finally { await socket.end(undefined); }
}
for (let i=0;i<warmup;i++) await cycle(-i-1);
const initial = sampleMemory();
const samples = [];
for (let i=0;i<cycles;i++) {
  const result = await cycle(i);
  if (i===0 || (i+1)%25===0) result.memory = sampleMemory();
  samples.push(result);
}
const final = sampleMemory();
const median = values => { const s = [...values].sort((a,b)=>a-b); return (s[Math.floor((s.length-1)/2)]+s[Math.ceil((s.length-1)/2)])/2; };
const count = counts => Object.values(counts).reduce((a,b)=>a+b,0);
const summary = Object.fromEntries(['constructMs','queryMs','closeMs'].map(k=>[k,median(samples.map(x=>x[k]))]));
assert(samples.every(s=>JSON.stringify(s.afterClose)===JSON.stringify(samples[0].afterClose)), 'Listener count drift across retired sockets');
console.log('SOCKET_BENCHMARK ' + JSON.stringify({
  version, revision: execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
  lockSha256: createHash('sha256').update(readFileSync('package-lock.json')).digest('hex'),
  node: process.version, arch: arch(), cpu: cpus()[0]?.model, warmup, cycles, queries,
  medianMs: summary, queryResponsesPerSecond: queries * cycles / samples.reduce((sum, s) => sum + s.queryMs, 0) * 1000,
  processPeakRssBytes: process.resourceUsage().maxRSS * 1024, peakActiveTransports, activeTransports,
  initial, final, memoryCurve: samples.flatMap((s,i)=>s.memory?[{cycle:i+1,...s.memory}]:[]),
  listenersBeforeClose: count(samples[0].beforeClose), listenersAfterClose: count(samples[0].afterClose),
  listenerNamesAfterClose: samples[0].afterClose,
  exclusions: ['real network/handshake','message encryption or delivery throughput','native reconnect reuse (separately tested on candidate)','native allocator-specific peak memory','production account']
}));
