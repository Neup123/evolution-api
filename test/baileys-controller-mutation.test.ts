import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/baileys.controller.ts';
function fixture(failMutation = false, failCache = false) {
  let calls = 0;
  let invalidations = 0;
  const Controller = fixtureClass(path, 'BaileysController', ['invoke'], { supportsLocalRead: () => false });
  const result = { method: 'newsletterCreate', result: { id: '123@newsletter', name: 'Fixture' } };
  const instance = {
    baileysInvoke: async () => {
      calls++;
      if (failMutation) throw new Error('provider rejected');
      return result;
    },
  };
  const controller = Object.assign(new Controller(), {
    waMonitor: { waInstances: { fixture: instance } },
    localReadService: {
      execute: async ({ callLive }: any) => ({ value: await callLive(), source: 'live' }),
      invalidateByInstanceName: async (name: string, methods: string[]) => {
        assert.equal(name, 'fixture');
        assert.ok(methods.includes('newsletterMetadata'));
        invalidations++;
        if (failCache) throw new Error('synthetic database failure');
      },
    },
    logger: { warn() {} },
  });
  return { controller, result, counts: () => [calls, invalidations] };
}

test('accepted channel creation survives local cache invalidation failure without replay', async () => {
  const f = fixture(false, true);
  const response = await f.controller.invoke({ instanceName: 'fixture' }, 'newsletterCreate', ['Fixture']);
  assert.deepEqual(response.response, f.result);
  assert.match(response.cacheWarning, /live read/);
  assert.deepEqual(f.counts(), [1, 1]);
});

test('successful mutation retains existing response shape when cache invalidation succeeds', async () => {
  const f = fixture();
  const response = await f.controller.invoke({ instanceName: 'fixture' }, 'newsletterCreate', ['Fixture']);
  assert.deepEqual(response, { response: f.result, source: 'live', ageSeconds: undefined });
  assert.deepEqual(f.counts(), [1, 1]);
});

test('provider rejection is not mistaken for accepted mutation', async () => {
  const f = fixture(true, true);
  await assert.rejects(f.controller.invoke({ instanceName: 'fixture' }, 'newsletterCreate', ['Fixture']), /provider rejected/);
  assert.deepEqual(f.counts(), [1, 0]);
});
