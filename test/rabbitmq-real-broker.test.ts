import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import * as amqp from 'amqplib';
import { fixtureModule } from './helpers/production-method-fixture.ts';

// This fixture intentionally has no configurable host or credentials. Run only
// in the disposable Docker network created by the associated CI workflow.
const broker = 'rabbitmq-fixture';
const uri = 'amqp://fixture:fixture@' + broker + '/%2F';
const management = 'http://' + broker + ':15672/api/';
const auth = 'Basic ' + Buffer.from('fixture:fixture').toString('base64');
const event = 'message-receipt.update';
const localQueue = 'fixture-instance.' + event;
const globalQueue = 'fixture-global.' + event;

async function managementRequest(path: string, method = 'GET') {
  return fetch(management + path, { method, headers: { authorization: auth }, signal: AbortSignal.timeout(3000) });
}

async function until<T>(probe: () => T | Promise<T>, description: string, timeout = 20_000): Promise<T> {
  const end = Date.now() + timeout;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(100);
  }
  throw Error('Timed out: ' + description, { cause: last });
}

test('published dependencies and exact RabbitMQ controller recover from broker-forced connection closure', { timeout: 90_000 }, async () => {
  const overview = await until(async () => {
    const response = await managementRequest('overview');
    return response.ok ? response.json() : false;
  }, 'isolated broker management readiness', 30_000);
  console.log('BROKER_VERSION=' + (overview as any).rabbitmq_version);

  const config = {
    ENABLED: true, GLOBAL_ENABLED: true, URI: uri, FRAME_MAX: 8192,
    EXCHANGE_NAME: 'fixture-global-exchange', PREFIX_KEY: 'fixture-global',
    EVENTS: { MESSAGE_RECEIPT_UPDATE: true },
  };
  class Base {
    status = true;
    async get() { return { enabled: true, events: ['MESSAGE_RECEIPT_UPDATE'] }; }
  }
  const logs: string[] = [];
  class Logger {
    info(message: string) { logs.push(message); }
    warn() {}
    error() {}
    log() {}
  }
  const { RabbitmqController } = fixtureModule('src/api/integrations/event/rabbitmq/rabbitmq.controller.ts', {
    EventController: Base, Logger, amqp,
    configService: { get(key: string) { return key === 'RABBITMQ' ? config : { LEVEL: [] }; } },
  });
  const controller = new RabbitmqController({}, {});
  const emit = (sequence: string, name = event) =>
    controller.emit({ instanceName: 'fixture-instance', origin: 'fixture', event: name, data: { sequence } });

  async function assertDelivery(channel: amqp.Channel, sequence: string) {
    for (const queue of [localQueue, globalQueue]) {
      const message = await until(() => channel.get(queue, { noAck: true }), 'delivery to ' + queue);
      assert.ok(message);
      const body = JSON.parse((message as amqp.GetMessage).content.toString());
      assert.equal(body.event, event);
      assert.equal(body.instance, 'fixture-instance');
      assert.equal(body.data.sequence, sequence);
      assert.equal(await channel.get(queue, { noAck: true }), false, 'no duplicate in ' + queue);
    }
  }

  try {
    await controller.init();
    const initial: amqp.Channel = await until(() => controller.channel, 'initial channel');
    await emit('before');
    await assertDelivery(initial, 'before');
    await emit('disabled', 'contacts.update');
    assert.equal((await managementRequest('queues/%2F/fixture-instance.contacts.update')).status, 404);

    const connections = await until(async () => {
      const response = await managementRequest('connections');
      assert.ok(response.ok);
      const all = await response.json() as { name: string; user: string }[];
      const matching = all.filter(item => item.user === 'fixture');
      return matching.length === 1 ? matching : false;
    }, 'one real controller connection');
    const connectionName = (connections as { name: string }[])[0].name;
    const closed = await managementRequest('connections/' + encodeURIComponent(connectionName), 'DELETE');
    assert.equal(closed.status, 204, 'broker accepted force-close');
    await until(() => controller.channel === null, 'loss of channel');
    await emit('during-outage');
    const recovered: amqp.Channel = await until(() => controller.channel !== initial && controller.channel, 'new channel', 25_000);
    assert.notEqual(recovered, initial);
    for (const queue of [localQueue, globalQueue]) {
      assert.equal(await recovered.get(queue, { noAck: true }), false, 'outage event must not be replayed');
    }
    await emit('after');
    await assertDelivery(recovered, 'after');
    assert.equal(logs.filter(line => line === 'AMQP initialized successfully').length, 2);
    console.log('REAL_BROKER_RECOVERY_PASS: both routes, forced broker close, no replay, one recovered delivery per route');
  } finally {
    await controller.cleanup();
    assert.equal(controller.channel, null);
  }
});
