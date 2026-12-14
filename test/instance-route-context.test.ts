import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { instanceCollectionOperation } from '../src/utils/instance-route-context.ts';
import { fixtureClass } from './helpers/production-method-fixture.ts';

test('authenticated path identity survives query and body spoofing on actual Express routes', async () => {
  const Broker = fixtureClass('src/api/abstract/abstract.router.ts', 'RouterBroker', ['dataValidate'], {
    instanceCollectionOperation, coerceFormValue: () => assert.fail('unexpected form'),
    validate: () => ({ valid: true }), logger: { error() {} }, BadRequestException: Error,
  });
  const broker = new Broker();
  const app = express();
  app.use(express.json());
  const router = express.Router();
  const run = async (req: express.Request, res: express.Response) => {
    const result = await broker.dataValidate({
      request: req, schema: null, ClassRef: class {},
      execute: async (instance: unknown) => ({ instance, operation: instanceCollectionOperation(req) ?? null }),
    });
    res.json(result);
  };
  router.post('/create', run);
  router.get('/fetchInstances', run);
  router.post('/restart/:instanceName', run);
  app.use('/instance', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/instance';
    const response = await fetch(base + '/restart/authorized?instanceName=other&live=true&marker=/instance/create', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instanceName: 'body-other' }),
    });
    assert.equal(response.status, 200);
    const result = await response.json() as any;
    assert.equal(result.instance.instanceName, 'authorized');
    assert.equal(result.instance.live, 'true');
    assert.equal(result.operation, null);
    const create = await fetch(base + '/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instanceName: 'new' }) });
    assert.deepEqual(await create.json(), { instance: { instanceName: 'new' }, operation: 'create' });
    const listing = await fetch(base + '/fetchInstances?instanceName=filter');
    assert.deepEqual(await listing.json(), { instance: { instanceName: 'filter' }, operation: 'fetch' });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
