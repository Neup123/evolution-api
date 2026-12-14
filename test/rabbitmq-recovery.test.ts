import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { fixtureModule } from './helpers/production-method-fixture.ts';

function fixture(options: { failures?: number; failDeclaration?: boolean; stallDeclaration?: boolean } = {}) {
  const timers: { fn: () => void; delay: number; unref: () => void }[] = [];
  const connections: any[] = [];
  const calls: string[] = [];
  let attempts = 0;
  const config = { ENABLED: true, GLOBAL_ENABLED: false, URI: 'amqp://fixture:fixture@localhost/%2F', FRAME_MAX: 8192, EXCHANGE_NAME: 'evolution', EVENTS: {}, PREFIX_KEY: '' };
  class Channel extends EventEmitter {
    async assertExchange() { calls.push('exchange'); if (options.failDeclaration) throw Error('declaration rejected'); if (options.stallDeclaration) await new Promise(() => {}); }
    async assertQueue() { calls.push('queue'); }
    async bindQueue() { calls.push('bind'); }
    publish() { calls.push('publish'); return true; }
  }
  class Connection extends EventEmitter {
    channel = new Channel();
    async createChannel() { return this.channel; }
    async close() { this.emit('close'); this.channel.emit('close'); }
  }
  class Base {
    status = true;
    local = { enabled: true, events: ['MESSAGE_RECEIPT_UPDATE'] };
    async get() { return this.local; }
  }
  class Logger { info() {} warn() {} error() {} log() {} }
  const { RabbitmqController } = fixtureModule('src/api/integrations/event/rabbitmq/rabbitmq.controller.ts', {
    EventController: Base, Logger,
    amqp: { async connect(url: string) { attempts++; assert.equal(new URL(url).searchParams.get('heartbeat'), '30'); if (attempts <= (options.failures || 0)) throw Error('offline'); const conn = new Connection(); connections.push(conn); return conn; } },
    configService: { get(key: string) { return key === 'RABBITMQ' ? config : { LEVEL: [] }; } },
    setTimeout(fn: () => void, delay: number) { const timer = { fn, delay, unref() {} }; timers.push(timer); return timer; },
    clearTimeout(timer: any) { const i = timers.indexOf(timer); if (i !== -1) timers.splice(i, 1); },
  });
  const controller = new RabbitmqController({}, {});
  const tick = async () => { assert.equal(timers.length, 1); const timer = timers.shift()!; assert.ok(timer.delay <= 160_000); timer.fn(); await controller.connectTask; };
  const emit = (event = 'message-receipt.update') => controller.emit({ instanceName: 'fixture', origin: 'fixture', event, data: {} });
  return { controller, calls, connections, timers, tick, emit, get attempts() { return attempts; } };
}

test('recovery continues beyond ten failures with a single capped timer', async () => {
  const f = fixture({ failures: 12 });
  await f.controller.init();
  for (let i = 0; i < 12; i++) await f.tick();
  assert.equal(f.attempts, 13);
  assert.ok(f.controller.channel);
  assert.equal(f.timers.length, 0);
  await f.controller.cleanup();
});

test('duplicate loss and stale close cannot replace the active channel; cleanup cancels retries', async () => {
  const f = fixture();
  await f.controller.init();
  const old = f.connections[0];
  old.emit('error', Error('lost'));
  old.emit('close');
  assert.equal(f.timers.length, 1);
  await f.tick();
  const current = f.controller.channel;
  old.channel.emit('close');
  assert.equal(f.controller.channel, current);
  assert.equal(f.timers.length, 0);
  f.connections[1].emit('close');
  assert.equal(f.timers.length, 1);
  await f.controller.cleanup();
  assert.equal(f.timers.length, 0);
});

test('awaits declarations before a single publish; skips disabled events and broker-blocked events', async () => {
  const f = fixture();
  await f.controller.init();
  f.calls.length = 0;
  await f.emit('contacts.update');
  assert.deepEqual(f.calls, []);
  f.connections[0].emit('blocked');
  await f.emit();
  assert.deepEqual(f.calls, []);
  f.connections[0].emit('unblocked');
  await f.emit();
  assert.deepEqual(f.calls, ['exchange', 'queue', 'bind', 'publish']);
  await f.controller.cleanup();
});

test('failed setup never exposes a usable channel or throws an unhandled init rejection', async () => {
  const f = fixture({ failDeclaration: true });
  await f.controller.init();
  assert.equal(f.controller.channel, null);
  assert.equal(f.timers.length, 1);
  await f.controller.cleanup();
});

test('stalled topology declaration times out and releases the recovery loop', async () => {
  const f = fixture({ stallDeclaration: true });
  const init = f.controller.init();
  // Allow the synthetic connect and createChannel promises to settle.
  for (let i = 0; i < 10 && f.timers.length === 0; i++) await Promise.resolve();
  assert.equal(f.timers.length, 1);
  const deadline = f.timers.shift()!;
  assert.equal(deadline.delay, 15_000);
  deadline.fn();
  await init;
  assert.equal(f.controller.channel, null);
  assert.equal(f.timers.length, 1);
  assert.equal(f.timers[0].delay, 5_000);
  await f.controller.cleanup();
});
